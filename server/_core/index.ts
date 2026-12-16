import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { initializeDatabase, pruneAbandonedMediaUploads } from "../db";
import { recoverStaleProcessingAiJobs } from "../aiDb";
import { startAiJobWorker, stopAiJobWorker } from "../aiJobWorker";
import { registerMediaRoutes } from "../mediaRoutes";
import { cleanupStaleTempUploads, ensureMediaDirectories } from "../mediaStorage";
import { createContext } from "./context";
import { assertProductionJwtSecret, ENV } from "./env";
import { pruneExpiredSessions } from "./localAuth";
import { serveStatic, setupVite } from "./vite";

/**
 * Parses Express trust proxy config strictly.
 * Only "false" / unset, "1", and "loopback" are supported so misconfigured or arbitrary
 * values (including "true") cannot accidentally enable unrestricted proxy header trust.
 */
export function resolveTrustProxySetting(raw: string): false | 1 | "loopback" {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "false" || trimmed === "0") return false;
  if (trimmed === "1") return 1;
  if (trimmed === "loopback") return "loopback";
  console.warn(
    "[Config] Unsupported TRUST_PROXY value ignored; proxy trust disabled (allowed: false, 1, loopback)."
  );
  return false;
}

export async function createApp() {
  assertProductionJwtSecret();
  await initializeDatabase();
  ensureMediaDirectories();
  await Promise.allSettled([
    pruneExpiredSessions(),
    cleanupStaleTempUploads(),
    pruneAbandonedMediaUploads(),
    recoverStaleProcessingAiJobs(),
  ]);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", resolveTrustProxySetting(ENV.trustProxy));
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  // Media upload and Range streaming routes must run before express.json()
  // so raw binary upload streams are not pre-buffered in memory.
  registerMediaRoutes(app);

  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ limit: "10mb", extended: true }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/platform/config.js", (_req, res) => {
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript());
  });
  registerOAuthRoutes(app);

  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );

  return app;
}

async function startServer() {
  assertProductionJwtSecret();
  const app = await createApp();
  const server = createServer(app);

  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", (error) => {
    console.error("Server failed:", error.message);
    process.exit(1);
  });

  const handleShutdown = () => {
    void stopAiJobWorker().finally(() => {
      server.close(() => process.exit(0));
    });
  };
  process.once("SIGINT", handleShutdown);
  process.once("SIGTERM", handleShutdown);

  server.listen(port, "0.0.0.0", () => {
    console.log(`Server listening on port ${port}`);
    void startAiJobWorker();
  });
}

const isEntrypoint =
  process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() ?? "");

if (isEntrypoint || (!process.env.VITEST && process.env.NODE_ENV !== "test")) {
  startServer().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
