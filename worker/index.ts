import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import type { AnyD1Database } from "drizzle-orm/d1";
import type { User } from "../drizzle/schema";
import { recoverStaleProcessingAiJobs } from "../server/aiDb";
import { drainQueuedAiJobsBounded } from "../server/aiJobWorker";
import {
  consumeAiJobQueueBatch,
  createWorkerAiJobDispatcher,
  runWithAiJobDispatcher,
  type AiJobQueueBinding,
  type QueueBatchMessageLike,
} from "../server/aiQueueDispatcher";
import { runWithDbHandle, type AppDbHandle } from "../server/dbAdapter";
import { createD1DbHandle } from "../server/dbD1";
import * as db from "../server/dbCore";
import { runWithMediaStorage, type MediaStorageAdapter } from "../server/mediaAdapter";
import { createR2MediaStorageAdapter, type R2BucketLike } from "../server/mediaR2";
import { handleMediaRequestFetch } from "../server/mediaRoutesFetch";
import { runWithPlaybackTelemetry } from "../server/playbackTelemetry";
import { assertProductionJwtSecret, readRuntimeEnv, runWithRuntimeEnv } from "../server/_core/env";
import { isLoopbackHost } from "../server/_core/cookies";
import { verifySameOriginMutationRequest } from "../server/_core/csrf";
import { createFetchContext } from "../server/_core/fetchContext";
import { handleOAuthCallbackFetch } from "../server/_core/oauthFetch";
import {
  RateLimiterUnavailableError,
  runWithRateLimiter,
  type DistributedRateLimiter,
} from "../server/_core/rateLimit";
import { sdk } from "../server/_core/sdk";
import {
  createDoPlaybackTelemetryBackend,
  PlaybackTelemetryDO,
  type DurableObjectNamespaceLike,
} from "./playbackTelemetryDo";
import { createDoRateLimiter, RateLimiterDO } from "./rateLimiterDo";
import { workerAppRouter } from "./trpcRouter";

export { PlaybackTelemetryDO, RateLimiterDO };

export interface WorkerExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface WorkerEnv {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  DB?: AnyD1Database;
  MEDIA?: R2BucketLike;
  PLAYBACK_TELEMETRY?: DurableObjectNamespaceLike;
  RATE_LIMITER?: DurableObjectNamespaceLike;
  AI_JOBS_QUEUE?: AiJobQueueBinding;
  [key: string]: unknown;
}

async function resolveWorkerUser(
  request: Request,
  env: WorkerEnv,
  dbHandle?: AppDbHandle
): Promise<User | null> {
  if (!dbHandle) {
    return null;
  }

  try {
    const url = new URL(request.url);
    const cookieHeader = request.headers.get("cookie") ?? "";
    const authorization = request.headers.get("authorization");
    const reqShim = {
      headers: {
        cookie: cookieHeader,
        ...(authorization ? { authorization } : {}),
      },
      path: url.pathname,
    };
    return await sdk.authenticateRequest(reqShim, { envSource: env, dbHandle });
  } catch {
    return null;
  }
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    executionCtx?: WorkerExecutionContextLike
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json(
        { status: "ok", ok: true, runtime: "cloudflare-worker" },
        {
          status: 200,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    if (url.pathname === "/api/platform/config.js") {
      return env.ASSETS.fetch(request);
    }

    const runtimeEnv = readRuntimeEnv(env);
    const workerNodeEnv =
      typeof env.NODE_ENV === "string" ? env.NODE_ENV.trim().toLowerCase() : "";
    const isEffectiveProduction =
      workerNodeEnv === "production" ||
      (!isLoopbackHost(url.hostname) &&
        workerNodeEnv !== "development" &&
        workerNodeEnv !== "test");
    if (isEffectiveProduction && url.pathname.startsWith("/api/")) {
      const workerCookieSecret =
        (typeof env.MANUS_JWT_SECRET === "string" ? env.MANUS_JWT_SECRET.trim() : "") ||
        (typeof env.JWT_SECRET === "string" ? env.JWT_SECRET.trim() : "") ||
        runtimeEnv.cookieSecret;
      try {
        assertProductionJwtSecret(workerCookieSecret, true);
      } catch {
        return Response.json(
          { error: "Server configuration error: missing or invalid production JWT secret." },
          { status: 500, headers: { "Cache-Control": "no-store" } }
        );
      }
    }

    const dbHandle = env.DB ? createD1DbHandle(env.DB) : undefined;
    const mediaAdapter: MediaStorageAdapter | undefined = env.MEDIA
      ? createR2MediaStorageAdapter(env.MEDIA)
      : undefined;
    const telemetryBackend = env.PLAYBACK_TELEMETRY
      ? createDoPlaybackTelemetryBackend(env.PLAYBACK_TELEMETRY)
      : undefined;
    const aiDispatcher = createWorkerAiJobDispatcher({
      queue: env.AI_JOBS_QUEUE,
      waitUntil: executionCtx ? (p) => executionCtx.waitUntil(p) : undefined,
    });
    const hasValidRateLimiter = Boolean(
      env.RATE_LIMITER &&
        typeof env.RATE_LIMITER.idFromName === "function" &&
        typeof env.RATE_LIMITER.get === "function"
    );
    const rateLimiter: DistributedRateLimiter = hasValidRateLimiter
      ? createDoRateLimiter(env.RATE_LIMITER!)
      : async () => {
          throw new RateLimiterUnavailableError(
            "RATE_LIMITER Durable Object binding is missing or invalid."
          );
        };

    const withContext = async <T>(fn: () => Promise<T>): Promise<T> => {
      return runWithRuntimeEnv(env, () => {
        const runRateLimit = () => runWithRateLimiter(rateLimiter, fn);
        const runAi = () => runWithAiJobDispatcher(aiDispatcher, runRateLimit);
        const runTelemetry = () =>
          telemetryBackend ? runWithPlaybackTelemetry(telemetryBackend, runAi) : runAi();
        const runMedia = () =>
          mediaAdapter ? runWithMediaStorage(mediaAdapter, runTelemetry) : runTelemetry();
        return dbHandle ? runWithDbHandle(dbHandle, runMedia) : runMedia();
      });
    };

    if (url.pathname.startsWith("/api/")) {
      const csrfResult = verifySameOriginMutationRequest({
        method: request.method,
        pathname: url.pathname,
        headers: request.headers,
        requestOrigin: url.origin,
        envSource: env,
      });
      if (!csrfResult.ok) {
        return Response.json(
          { error: csrfResult.error },
          { status: csrfResult.status ?? 403 }
        );
      }
    }

    if (url.pathname === "/api/oauth/callback") {
      return withContext(() => handleOAuthCallbackFetch(request, env, dbHandle));
    }

    if (url.pathname.startsWith("/api/media/")) {
      return withContext(() =>
        handleMediaRequestFetch({
          request,
          env,
          dbHandle,
          mediaAdapter,
        })
      );
    }

    if (url.pathname === "/api/trpc" || url.pathname.startsWith("/api/trpc/")) {
      return withContext(async () => {
        const user = await resolveWorkerUser(request, env, dbHandle);
        return fetchRequestHandler({
          endpoint: "/api/trpc",
          req: request,
          router: workerAppRouter,
          createContext: ({ req, resHeaders, info }) =>
            createFetchContext({
              req,
              resHeaders,
              info,
              env,
              db: dbHandle,
              media: mediaAdapter,
              user,
            }),
        });
      });
    }

    if (url.pathname.startsWith("/api/")) {
      return Response.json(
        {
          error: "This API route is not migrated to Cloudflare Workers yet.",
        },
        { status: 501 }
      );
    }

    return env.ASSETS.fetch(request);
  },

  async queue(
    batch: { messages: readonly QueueBatchMessageLike<unknown>[] },
    env: WorkerEnv
  ): Promise<void> {
    if (!env.DB) return;
    const dbHandle = createD1DbHandle(env.DB);
    await runWithRuntimeEnv(env, () =>
      runWithDbHandle(dbHandle, async () => {
        await consumeAiJobQueueBatch(batch.messages);
      })
    );
  },

  async scheduled(
    _controller: { cron?: string; scheduledTime?: number },
    env: WorkerEnv
  ): Promise<void> {
    if (!env.DB) return;
    const dbHandle = createD1DbHandle(env.DB);
    const mediaAdapter = env.MEDIA
      ? createR2MediaStorageAdapter(env.MEDIA)
      : undefined;

    await runWithRuntimeEnv(env, () =>
      runWithDbHandle(dbHandle, async () => {
        await db.pruneAbandonedMediaUploads(24 * 60 * 60 * 1000, {
          dbHandle,
          onDeleteMediaFile: mediaAdapter
            ? (key) => mediaAdapter.delete(key)
            : undefined,
        });
        await recoverStaleProcessingAiJobs();
        await drainQueuedAiJobsBounded(5);
      })
    );
  },
};
