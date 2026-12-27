import { describe, expect, it } from "vitest";
import superjson from "superjson";
import {
  formatClearCookieHeader,
  formatSetCookieHeader,
  getSessionCookieOptionsFromRequest,
} from "../server/_core/cookies";
import { createFetchContext } from "../server/_core/fetchContext";
import worker from "../worker/index";

describe("Phase A — Worker API Foundation", () => {
  it("computes cookie flags safely for HTTP loopback vs HTTPS and formats Set-Cookie headers", () => {
    const localReq = new Request("http://localhost:8787/api/trpc/system.health", {
      headers: { host: "localhost:8787" },
    });
    const localOpts = getSessionCookieOptionsFromRequest(localReq, false);
    expect(localOpts).toEqual({
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: false,
    });

    const prodReq = new Request("https://mytube.example.com/api/trpc/system.health", {
      headers: { host: "mytube.example.com" },
    });
    const prodOpts = getSessionCookieOptionsFromRequest(prodReq, true);
    expect(prodOpts).toEqual({
      httpOnly: true,
      path: "/",
      sameSite: "none",
      secure: true,
    });

    const setHeader = formatSetCookieHeader("webdev_app_session", "tok_123", {
      ...prodOpts,
      maxAgeMs: 60_000,
    });
    expect(setHeader).toContain("webdev_app_session=tok_123");
    expect(setHeader).toContain("HttpOnly");
    expect(setHeader).toContain("SameSite=None");
    expect(setHeader).toContain("Secure");
    expect(setHeader).toContain("Max-Age=60");

    const clearHeader = formatClearCookieHeader("webdev_app_session", prodOpts);
    expect(clearHeader).toContain("webdev_app_session=;");
    expect(clearHeader).toContain("Max-Age=0");
  });

  it("extracts CF-Connecting-IP without trusting X-Forwarded-For and leaves user null in Fetch context", () => {
    const resHeaders = new Headers();
    const ctx = createFetchContext({
      req: new Request("https://mytube.example.com/api/trpc/system.health", {
        headers: {
          "cf-connecting-ip": "203.0.113.42",
          "x-forwarded-for": "198.51.100.9",
        },
      }),
      resHeaders,
      info: {} as never,
      env: { OPENAI_API_KEY: "test-key" },
    });

    expect(ctx.user).toBeNull();
    expect(ctx.platform?.runtime).toBe("cloudflare");
    expect(ctx.platform?.clientIp).toBe("203.0.113.42");

    ctx.platform?.setCookie("session_test", "abc", {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: false,
      maxAgeMs: 30_000,
    });
    expect(resHeaders.get("set-cookie")).toContain("session_test=abc");
  });

  it("handles /api/health, /api/platform/config.js, SuperJSON tRPC system queries, and honest 501 for unmigrated REST routes", async () => {
    const env = {
      ASSETS: {
        fetch: async (req: Request) =>
          new Response(`asset:${new URL(req.url).pathname}`, {
            status: 200,
            headers: { "Content-Type": "text/javascript; charset=utf-8" },
          }),
      },
      OPENAI_API_KEY: "sk-worker-phase-a",
    };

    const healthRes = await worker.fetch(
      new Request("http://127.0.0.1:8787/api/health"),
      env
    );
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({
      status: "ok",
      ok: true,
      runtime: "cloudflare-worker",
    });

    const configRes = await worker.fetch(
      new Request("http://127.0.0.1:8787/api/platform/config.js"),
      env
    );
    expect(configRes.status).toBe(200);
    expect(await configRes.text()).toBe("asset:/api/platform/config.js");

    const trpcInput = encodeURIComponent(
      JSON.stringify({ "0": { json: { timestamp: 12345 } } })
    );
    const trpcRes = await worker.fetch(
      new Request(
        `http://127.0.0.1:8787/api/trpc/system.health,system.aiStatus?batch=1&input=${trpcInput}`
      ),
      env
    );
    expect(trpcRes.status).toBe(200);
    const parsedBatch = (await trpcRes.json()) as Array<{
      result: { data: unknown };
    }>;
    const healthData = superjson.deserialize(parsedBatch[0].result.data as never);
    const aiStatusData = superjson.deserialize(parsedBatch[1].result.data as never) as {
      configured: boolean;
      activeProvider: string | null;
    };
    expect(healthData).toEqual({ ok: true });
    expect(aiStatusData.configured).toBe(true);
    expect(aiStatusData.activeProvider).toBe("openai");

    const unmigratedRes = await worker.fetch(
      new Request("http://127.0.0.1:8787/api/unmigrated/probe"),
      env
    );
    expect(unmigratedRes.status).toBe(501);
  });
});
