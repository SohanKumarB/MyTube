import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { videos } from "../drizzle/schema";
import { getSessionCookieOptions } from "./_core/cookies";
import { assertProductionJwtSecret, ENV, validateProductionJwtSecret } from "./_core/env";
import { createApp, resolveTrustProxySetting } from "./_core/index";
import { recordWatchHistory } from "./activityDb";
import { closeDb, getDb, initializeDatabase, registerLocalUser } from "./db";

const tempDirs: string[] = [];

afterEach(() => {
  closeDb();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 5 Stage 0 production readiness", () => {
  it("rejects missing, short, repeating, and placeholder JWT secrets in production without leaking them", () => {
    expect(validateProductionJwtSecret("")).toEqual({ valid: false, reason: "missing" });
    expect(validateProductionJwtSecret("short-secret-123")).toEqual({ valid: false, reason: "too_short" });
    expect(validateProductionJwtSecret("change-me-to-a-long-random-secret")).toEqual({
      valid: false,
      reason: "placeholder",
    });
    expect(validateProductionJwtSecret("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toEqual({
      valid: false,
      reason: "low_entropy",
    });

    const leakedCandidate = "change-me-to-a-long-random-secret-DO-NOT-PRINT";
    expect(() => assertProductionJwtSecret(leakedCandidate, true)).toThrow(
      /Production startup blocked/
    );
    try {
      assertProductionJwtSecret(leakedCandidate, true);
    } catch (err) {
      expect(String(err)).not.toContain(leakedCandidate);
    }

    // Non-production dev/test environments remain permissive
    expect(() => assertProductionJwtSecret("dev-only", false)).not.toThrow();

    // Strong generated random secret passes
    const strongSecret = crypto.randomBytes(32).toString("hex");
    expect(validateProductionJwtSecret(strongSecret)).toEqual({ valid: true });
    expect(() => assertProductionJwtSecret(strongSecret, true)).not.toThrow();
  });

  it("falls back cleanly to JWT_SECRET when MANUS_JWT_SECRET is blank", () => {
    vi.stubEnv("MANUS_JWT_SECRET", "");
    vi.stubEnv("JWT_SECRET", "fallback-jwt-secret-value-over-32-chars-ok");
    expect(ENV.cookieSecret).toBe("fallback-jwt-secret-value-over-32-chars-ok");
  });

  it("blocks createApp startup in production with placeholder JWT_SECRET and succeeds with strong secret", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-stage0-"));
    tempDirs.push(dir);
    vi.stubEnv("DATABASE_URL", path.join(dir, "app.db"));
    vi.stubEnv("MEDIA_STORAGE_DIR", path.join(dir, "media"));
    vi.stubEnv("MANUS_JWT_SECRET", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("JWT_SECRET", "change-me-to-a-long-random-secret");

    await expect(createApp()).rejects.toThrow(/Production startup blocked/);

    const strongSecret = crypto.randomBytes(32).toString("hex");
    vi.stubEnv("JWT_SECRET", strongSecret);
    const app = await createApp();
    expect(app).toBeDefined();
  });

  it("enforces Secure + SameSite=None in production, prevents Host spoofing, and keeps local dev HTTP working", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(
      getSessionCookieOptions({
        protocol: "http",
        headers: { host: "localhost:3000" },
      } as never)
    ).toEqual({ httpOnly: true, path: "/", sameSite: "lax", secure: false });

    expect(
      getSessionCookieOptions({
        protocol: "http",
        headers: { host: "localhost.evil.com:3000" },
      } as never)
    ).toEqual({ httpOnly: true, path: "/", sameSite: "none", secure: true });

    expect(
      getSessionCookieOptions({
        protocol: "http",
        headers: { host: "localhost:3000", "x-forwarded-proto": "https" },
      } as never)
    ).toEqual({ httpOnly: true, path: "/", sameSite: "none", secure: true });

    vi.stubEnv("NODE_ENV", "production");
    expect(
      getSessionCookieOptions({
        protocol: "http",
        headers: { host: "localhost:3000" },
      } as never)
    ).toEqual({ httpOnly: true, path: "/", sameSite: "none", secure: true });
  });

  it("strictly accepts only false, 1, and loopback for TRUST_PROXY and blocks true / arbitrary values", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(resolveTrustProxySetting("")).toBe(false);
      expect(resolveTrustProxySetting("false")).toBe(false);
      expect(resolveTrustProxySetting("0")).toBe(false);
      expect(resolveTrustProxySetting("1")).toBe(1);
      expect(resolveTrustProxySetting(" 1 ")).toBe(1);
      expect(resolveTrustProxySetting("loopback")).toBe("loopback");
      expect(resolveTrustProxySetting(" LOOPBACK ")).toBe("loopback");

      // Unrestricted or unsupported values must safely fall back to false
      expect(resolveTrustProxySetting("true")).toBe(false);
      expect(resolveTrustProxySetting("2")).toBe(false);
      expect(resolveTrustProxySetting("99")).toBe(false);
      expect(resolveTrustProxySetting("uniquelocal")).toBe(false);
      expect(resolveTrustProxySetting("10.0.0.1")).toBe(false);
      expect(warnSpy).toHaveBeenCalledTimes(5);
    } finally {
      warnSpy.mockRestore();
    }

    // Verify Express app created with TRUST_PROXY=true does not trust spoofed X-Forwarded-For
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-proxy-"));
    tempDirs.push(dir);
    vi.stubEnv("DATABASE_URL", path.join(dir, "app.db"));
    vi.stubEnv("MEDIA_STORAGE_DIR", path.join(dir, "media"));
    vi.stubEnv("TRUST_PROXY", "true");
    const app = await createApp();
    let seenIp: string | undefined;
    app.get("/_test/ip", (req, res) => {
      seenIp = req.ip;
      res.json({ ip: req.ip });
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const port = (server.address() as AddressInfo).port;
      await fetch(`http://127.0.0.1:${port}/_test/ip`, {
        headers: { "X-Forwarded-For": "203.0.113.99" },
      });
      expect(seenIp).not.toBe("203.0.113.99");
      expect(app.get("trust proxy")).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("preserves existing positive watch history progress when initial open records 0", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-hist-zero-"));
    tempDirs.push(dir);
    vi.stubEnv("DATABASE_URL", path.join(dir, "app.db"));
    vi.stubEnv("MEDIA_STORAGE_DIR", path.join(dir, "media"));
    await initializeDatabase();

    const { user } = await registerLocalUser({
      name: "History Tester",
      email: "history-tester@example.com",
      password: "Password123!",
      handle: "historytester",
    });

    const db = await getDb();
    await db.insert(videos).values({
      publicId: "vid-unknown-dur",
      userId: user.id,
      title: "Unknown Duration Clip",
      videoUrl: "/api/media/video/vid-unknown-dur",
      durationSeconds: 0,
      visibility: "public",
      status: "ready",
    });

    // Save positive progress from an earlier session
    const saved = await recordWatchHistory(user, "vid-unknown-dur", 42);
    expect(saved.progressSeconds).toBe(42);

    // Subsequent open with 0 (when duration is unknown / ?t= rejected) must NOT reset progress to 0
    const afterInitialZero = await recordWatchHistory(user, "vid-unknown-dur", 0);
    expect(afterInitialZero.progressSeconds).toBe(42);

    // Normal playback progress advance still updates cleanly
    const updated = await recordWatchHistory(user, "vid-unknown-dur", 78);
    expect(updated.progressSeconds).toBe(78);

    // Out-of-order / smaller stale progress value must NOT regress saved progress downward
    const staleOverwriteAttempt = await recordWatchHistory(user, "vid-unknown-dur", 25);
    expect(staleOverwriteAttempt.progressSeconds).toBe(78);
  });
});
