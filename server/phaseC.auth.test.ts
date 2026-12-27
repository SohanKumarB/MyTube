import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AnyD1Database } from "drizzle-orm/d1";
import superjson from "superjson";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { COOKIE_NAME, OAUTH_STATE_COOKIE, encodeOAuthState } from "../shared/const";
import workerEntry from "../worker/index";
import type { DurableObjectNamespaceLike, DurableObjectStateLike } from "../worker/playbackTelemetryDo";
import { RateLimiterDO } from "../worker/rateLimiterDo";

function createTestRateLimiterNs(): DurableObjectNamespaceLike {
  const instances = new Map<string, RateLimiterDO>();
  return {
    idFromName: (name: string) => name,
    get(id: unknown) {
      const key = String(id);
      let inst = instances.get(key);
      if (!inst) {
        const kv = new Map<string, unknown>();
        const state: DurableObjectStateLike = {
          storage: {
            async get<T = unknown>(k: string) { return kv.get(k) as T | undefined; },
            async put<T = unknown>(k: string, v: T) { kv.set(k, v); },
            async deleteAll() { kv.clear(); },
            async setAlarm() {},
          },
        };
        inst = new RateLimiterDO(state);
        instances.set(key, inst);
      }
      return { fetch: (input: RequestInfo | URL, init?: RequestInit) => inst!.fetch(input instanceof Request ? input : new Request(input.toString(), init)) };
    },
  };
}
import {
  createLocalSession,
  hashPassword,
  hashSessionToken,
  revokeLocalSession,
  verifyLocalSession,
  verifyPassword,
} from "./_core/localAuth";
import { createD1DbHandle } from "./dbD1";
import { eq } from "drizzle-orm";
import { userCredentials } from "../drizzle/schema";
import {
  authenticateLocalUser,
  getUserByOpenId,
  upsertUser,
} from "./dbCore";

type TestD1Database = AnyD1Database & {
  prepare(query: string): {
    all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    bind(...values: unknown[]): unknown;
  };
};

interface TestEnv {
  DB: TestD1Database;
  ASSETS: { fetch(req: Request): Promise<Response> };
  JWT_SECRET: string;
  MANUS_PROJECT_ID: string;
  MANUS_OAUTH_API_URL: string;
  NODE_ENV: string;
}

function splitMigrationStatements(sqlText: string): string[] {
  const rawChunks = sqlText.includes("--> statement-breakpoint")
    ? sqlText.split("--> statement-breakpoint")
    : sqlText.split(/;\s*(?:\r?\n|$)/);

  return rawChunks
    .map((chunk) => chunk.trim())
    .filter((chunk) => {
      if (!chunk) return false;
      const nonCommentLines = chunk
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("--"));
      return nonCommentLines.length > 0;
    });
}

function extractCookieValue(setCookieHeaders: string[], name: string): string | null {
  for (const header of setCookieHeaders) {
    const firstPart = header.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${name}=`)) {
      return decodeURIComponent(firstPart.slice(name.length + 1));
    }
  }
  return null;
}

describe("Phase C — Workers Web Crypto Auth, Cookies & OAuth Fetch Handler", () => {
  let proxy: PlatformProxy<TestEnv>;
  let tempXdgDir: string;
  let previousXdgConfigHome: string | undefined;

  const rateLimiterNs = createTestRateLimiterNs();

  const baseTestEnv = () => ({
    ASSETS: {
      fetch: async () => new Response("asset-ok", { status: 200 }),
    },
    DB: proxy.env.DB,
    RATE_LIMITER: rateLimiterNs,
    JWT_SECRET: "test-worker-jwt-secret-with-at-least-32-chars!!",
    MANUS_PROJECT_ID: "mytube-test-app",
    MANUS_OAUTH_API_URL: "https://oauth.example.test",
    NODE_ENV: "production",
  });

  beforeAll(async () => {
    tempXdgDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-phasec-test-"));
    previousXdgConfigHome = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = tempXdgDir;

    proxy = await getPlatformProxy<TestEnv>({
      configPath: path.resolve(process.cwd(), "wrangler.jsonc"),
      persist: false,
    });

    const migrationsDir = path.resolve(process.cwd(), "drizzle-d1");
    const migrationFiles = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));

    for (const file of migrationFiles) {
      const sqlContent = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      const statements = splitMigrationStatements(sqlContent);
      if (statements.length === 0) continue;
      const prepared = statements.map((stmt) => proxy.env.DB.prepare(stmt));
      await proxy.env.DB.batch(
        prepared as unknown as Parameters<AnyD1Database["batch"]>[0]
      );
    }
  }, 45_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    if (proxy) {
      await proxy.dispose();
    }
    if (previousXdgConfigHome === undefined) {
      delete process.env.XDG_CONFIG_HOME;
    } else {
      process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
    }
    fs.rmSync(tempXdgDir, { recursive: true, force: true });
  });

  it("hashes and verifies PBKDF2-SHA256 passwords via Web Crypto while keeping scrypt compatibility", async () => {
    const pbkdf2Hash = await hashPassword("WorkerSecret#2026", { algorithm: "pbkdf2" });
    expect(pbkdf2Hash).toMatch(/^pbkdf2_sha256:100000:[a-f0-9]{32}:[a-f0-9]{64}$/);
    expect(await verifyPassword("WorkerSecret#2026", pbkdf2Hash)).toBe(true);
    expect(await verifyPassword("WrongPassword", pbkdf2Hash)).toBe(false);
    expect(await verifyPassword("WorkerSecret#2026", "pbkdf2_sha256:100:abcd:1234")).toBe(false);

    const scryptHash = await hashPassword("LegacyNode#2026", { algorithm: "scrypt" });
    expect(scryptHash).toMatch(/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
    expect(await verifyPassword("LegacyNode#2026", scryptHash)).toBe(true);
    expect(await verifyPassword("WrongNodePass", scryptHash)).toBe(false);

    const digest1 = await hashSessionToken("mts_sample_token");
    const digest2 = await hashSessionToken("mts_sample_token");
    expect(digest1).toMatch(/^[a-f0-9]{64}$/);
    expect(digest1).toBe(digest2);
  });

  it("creates, verifies, and revokes D1 sessions cleanly", async () => {
    const dbHandle = createD1DbHandle(proxy.env.DB);
    await upsertUser(
      {
        openId: "phasec-session-user",
        name: "Session Tester",
        email: "session@worker.test",
        loginMethod: "email",
      },
      dbHandle
    );
    const user = await getUserByOpenId("phasec-session-user", dbHandle);
    expect(user).toBeTruthy();

    const created = await createLocalSession(user!.id, 60_000, dbHandle);
    expect(created.token.startsWith("mts_")).toBe(true);

    const verified = await verifyLocalSession(created.token, dbHandle);
    expect(verified?.openId).toBe("phasec-session-user");

    await revokeLocalSession(created.token, dbHandle);
    expect(await verifyLocalSession(created.token, dbHandle)).toBeNull();
  });

  it("handles auth.register, auth.me, auth.login, and auth.logout over Worker Fetch tRPC + D1", async () => {
    const env = baseTestEnv();

    // 1. Register
    const registerReq = new Request("https://mytube.example.com/api/trpc/auth.register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.42",
      },
      body: JSON.stringify(
        superjson.serialize({
          name: "Cloudflare Creator",
          email: "cfcreator@example.com",
          password: "StrongPassword123!",
          handle: "cfcreator",
        })
      ),
    });

    const registerRes = await workerEntry.fetch(registerReq, env);
    expect(registerRes.status).toBe(200);
    const registerJson = (await registerRes.json()) as {
      result: { data: ReturnType<typeof superjson.serialize> };
    };
    const registerData = superjson.deserialize<{
      user: { openId: string; email: string };
      channel: { handle: string };
    }>(registerJson.result.data);
    expect(registerData.user.email).toBe("cfcreator@example.com");
    expect(registerData.channel.handle).toBe("cfcreator");

    const regCookies = registerRes.headers.getSetCookie();
    const sessionToken = extractCookieValue(regCookies, COOKIE_NAME);
    expect(sessionToken?.startsWith("mts_")).toBe(true);

    // 2. Authenticated auth.me with session cookie
    const meReq = new Request("https://mytube.example.com/api/trpc/auth.me", {
      method: "GET",
      headers: {
        Cookie: `${COOKIE_NAME}=${sessionToken}`,
      },
    });
    const meRes = await workerEntry.fetch(meReq, env);
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      result: { data: ReturnType<typeof superjson.serialize> };
    };
    const meUser = superjson.deserialize<{ openId: string } | null>(meJson.result.data);
    expect(meUser?.openId).toBe(registerData.user.openId);

    // 3. Logout revokes session and clears cookie
    const logoutReq = new Request("https://mytube.example.com/api/trpc/auth.logout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify(superjson.serialize(undefined)),
    });
    const logoutRes = await workerEntry.fetch(logoutReq, env);
    expect(logoutRes.status).toBe(200);
    const clearedHeader = logoutRes.headers.getSetCookie().join("; ");
    expect(clearedHeader).toContain(`${COOKIE_NAME}=`);
    expect(clearedHeader).toContain("Max-Age=0");

    // 4. Subsequent auth.me with revoked token returns null
    const afterLogoutMeRes = await workerEntry.fetch(meReq, env);
    expect(afterLogoutMeRes.status).toBe(200);
    const afterLogoutJson = (await afterLogoutMeRes.json()) as {
      result: { data: ReturnType<typeof superjson.serialize> };
    };
    expect(superjson.deserialize(afterLogoutJson.result.data)).toBeNull();

    // 5. Login issues a fresh session cookie
    const loginReq = new Request("https://mytube.example.com/api/trpc/auth.login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.43",
      },
      body: JSON.stringify(
        superjson.serialize({
          email: "cfcreator@example.com",
          password: "StrongPassword123!",
        })
      ),
    });
    const loginRes = await workerEntry.fetch(loginReq, env);
    expect(loginRes.status).toBe(200);
    const loginToken = extractCookieValue(loginRes.headers.getSetCookie(), COOKIE_NAME);
    expect(loginToken?.startsWith("mts_")).toBe(true);
    expect(loginToken).not.toBe(sessionToken);
  });

  it("enforces OAuth CSRF state validation and creates JWT session cookie in Worker /api/oauth/callback", async () => {
    const env = baseTestEnv();

    // Missing params -> 400
    const badReq = new Request("https://mytube.example.com/api/oauth/callback");
    const badRes = await workerEntry.fetch(badReq, env);
    expect(badRes.status).toBe(400);

    // Mismatched CSRF cookie -> 403
    const state = encodeOAuthState({
      redirectUri: "https://mytube.example.com/api/oauth/callback",
      nonce: "nonce-123",
    });
    const csrfMismatchReq = new Request(
      `https://mytube.example.com/api/oauth/callback?code=auth-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          Cookie: `${OAUTH_STATE_COOKIE}=wrong-nonce`,
        },
      }
    );
    const csrfMismatchRes = await workerEntry.fetch(csrfMismatchReq, env);
    expect(csrfMismatchRes.status).toBe(403);

    // Valid CSRF cookie -> exchanges code + upserts user + issues JWT session cookie
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const target = typeof input === "string" ? input : input.toString();
      if (target.endsWith("/ExchangeToken")) {
        return Response.json({
          accessToken: "oauth-access-token",
          tokenType: "Bearer",
          expiresIn: 3600,
          scope: "profile",
          idToken: "id-tok",
        });
      }
      if (target.endsWith("/GetUserInfo")) {
        return Response.json({
          openId: "oauth-worker-user-1",
          name: "OAuth Worker User",
          email: "oauth@worker.test",
          platforms: ["REGISTERED_PLATFORM_GOOGLE"],
        });
      }
      return new Response("unexpected fetch", { status: 500 });
    });

    const validCallbackReq = new Request(
      `https://mytube.example.com/api/oauth/callback?code=auth-code&state=${encodeURIComponent(state)}`,
      {
        headers: {
          Cookie: `${OAUTH_STATE_COOKIE}=nonce-123`,
        },
      }
    );
    const callbackRes = await workerEntry.fetch(validCallbackReq, env);
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get("Location")).toBe("https://mytube.example.com/");

    const setCookies = callbackRes.headers.getSetCookie();
    const jwtCookie = extractCookieValue(setCookies, COOKIE_NAME);
    expect(jwtCookie).toBeTruthy();
    expect(jwtCookie?.startsWith("mts_")).toBe(false);
    fetchSpy.mockRestore();

    // Verify JWT session authenticates against D1 user via auth.me
    const meReq = new Request("https://mytube.example.com/api/trpc/auth.me", {
      headers: {
        Cookie: `${COOKIE_NAME}=${jwtCookie}`,
      },
    });
    const meRes = await workerEntry.fetch(meReq, env);
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      result: { data: ReturnType<typeof superjson.serialize> };
    };
    const user = superjson.deserialize<{ openId: string; loginMethod: string } | null>(
      meJson.result.data
    );
    expect(user?.openId).toBe("oauth-worker-user-1");
    expect(user?.loginMethod).toBe("google");

    // Calling auth.logout revokes the server-tracked OAuth JWT in D1
    const oauthLogoutRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${COOKIE_NAME}=${jwtCookie}`,
        },
        body: JSON.stringify(superjson.serialize(undefined)),
      }),
      env
    );
    expect(oauthLogoutRes.status).toBe(200);

    // Replaying the revoked OAuth JWT cookie must no longer authenticate
    const afterLogoutOAuthMe = await workerEntry.fetch(meReq, env);
    expect(afterLogoutOAuthMe.status).toBe(200);
    const afterLogoutData = (await afterLogoutOAuthMe.json()) as {
      result: { data: ReturnType<typeof superjson.serialize> };
    };
    expect(superjson.deserialize(afterLogoutData.result.data)).toBeNull();
  });

  it("blocks production Worker requests with missing/weak JWT_SECRET and upgrades legacy scrypt logins cleanly", async () => {
    // 1. Missing JWT_SECRET on non-loopback Worker host fails closed even when NODE_ENV is unset
    const missingSecretEnv = {
      ASSETS: { fetch: async () => new Response("asset-ok", { status: 200 }) },
      DB: proxy.env.DB,
      MANUS_PROJECT_ID: "mytube-test-app",
    };
    const missingRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.me"),
      missingSecretEnv
    );
    expect(missingRes.status).toBe(500);

    // Placeholder JWT_SECRET on NODE_ENV=production also fails closed
    const weakRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.me"),
      {
        ...missingSecretEnv,
        NODE_ENV: "production",
        JWT_SECRET: "change-me-to-a-long-random-secret",
      }
    );
    expect(weakRes.status).toBe(500);

    // 2. Legacy scrypt account: wrong password fails without upgrade; valid password succeeds and upgrades to PBKDF2
    const dbHandle = createD1DbHandle(proxy.env.DB);
    const legacyEmail = "legacyscrypt@example.com";
    const env = baseTestEnv();
    const regReq = new Request("https://mytube.example.com/api/trpc/auth.register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.77",
      },
      body: JSON.stringify(
        superjson.serialize({
          name: "Legacy Scrypt",
          email: legacyEmail,
          password: "TempPassword123!",
          handle: "legacyscrypt",
        })
      ),
    });
    const regRes = await workerEntry.fetch(regReq, env);
    expect(regRes.status).toBe(200);

    const legacyHash = await hashPassword("LegacyPass#2026", { algorithm: "scrypt" });
    await dbHandle.drizzle
      .update(userCredentials)
      .set({ passwordHash: legacyHash })
      .where(eq(userCredentials.email, legacyEmail));

    // Wrong password rejected and scrypt hash preserved
    const wrongLoginRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.78",
        },
        body: JSON.stringify(
          superjson.serialize({ email: legacyEmail, password: "WrongLegacyPassword" })
        ),
      }),
      env
    );
    expect(wrongLoginRes.status).toBe(401);
    const stillScrypt = (
      await dbHandle.drizzle
        .select({ passwordHash: userCredentials.passwordHash })
        .from(userCredentials)
        .where(eq(userCredentials.email, legacyEmail))
        .limit(1)
    )[0];
    expect(stillScrypt?.passwordHash).toBe(legacyHash);

    // Valid legacy login with Worker upgrade enabled upgrades stored credential to pbkdf2_sha256
    const upgradedAuth = await authenticateLocalUser(
      { email: legacyEmail, password: "LegacyPass#2026" },
      dbHandle,
      { upgradeLegacyScrypt: true }
    );
    expect(upgradedAuth?.user.email).toBe(legacyEmail);

    const afterUpgrade = (
      await dbHandle.drizzle
        .select({ passwordHash: userCredentials.passwordHash })
        .from(userCredentials)
        .where(eq(userCredentials.email, legacyEmail))
        .limit(1)
    )[0];
    expect(afterUpgrade?.passwordHash).toMatch(/^pbkdf2_sha256:100000:/);

    // Subsequent login via Worker endpoint works with the upgraded PBKDF2 hash
    const okLoginRes = await workerEntry.fetch(
      new Request("https://mytube.example.com/api/trpc/auth.login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.79",
        },
        body: JSON.stringify(
          superjson.serialize({ email: legacyEmail, password: "LegacyPass#2026" })
        ),
      }),
      env
    );
    expect(okLoginRes.status).toBe(200);
  });
});
