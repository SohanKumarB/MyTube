import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateAIText, getAIStatus } from "./_core/ai";
import { closeDb, getUserByOpenId, initializeDatabase, listCategories, upsertUser } from "./db";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

function createPublicContext(): TrpcContext {
  return {
    user: null,
    req: { protocol: "http", headers: {} } as TrpcContext["req"],
    res: {} as TrpcContext["res"],
  };
}

describe("SQLite & Drizzle foundation", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    closeDb();
    vi.unstubAllEnvs();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("initializes SQLite migrations, seeds default categories idempotently, and upserts users", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-sqlite-"));
    tempDirs.push(tmpDir);
    const dbFile = path.join(tmpDir, "test.db");
    vi.stubEnv("DATABASE_URL", dbFile);

    await initializeDatabase();
    // Calling initializeDatabase twice should remain idempotent.
    await initializeDatabase();

    expect(fs.existsSync(dbFile)).toBe(true);
    const cats = await listCategories();
    expect(cats.length).toBeGreaterThanOrEqual(8);
    expect(cats.some((c) => c.slug === "education")).toBe(true);

    await upsertUser({
      openId: "sqlite-user-1",
      name: "Test Learner",
      email: "learner@example.com",
      loginMethod: "local",
    });

    const user = await getUserByOpenId("sqlite-user-1");
    expect(user).toBeDefined();
    expect(user?.name).toBe("Test Learner");
    expect(user?.role).toBe("user");
  });

  it("serves seeded categories through tRPC categories.list", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-trpc-"));
    tempDirs.push(tmpDir);
    vi.stubEnv("DATABASE_URL", path.join(tmpDir, "test.db"));
    await initializeDatabase();

    const caller = appRouter.createCaller(createPublicContext());
    const categories = await caller.categories.list();
    expect(categories.length).toBeGreaterThanOrEqual(8);
  });
});

describe("AI provider abstraction", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reports unconfigured status and returns graceful fallback without API keys", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("MANUS_API_KEY", "");
    vi.stubEnv("MANUS_API_URL", "");

    const status = getAIStatus();
    expect(status.configured).toBe(false);
    expect(status.activeProvider).toBeNull();
    expect(status.providers.map((p) => p.id)).toEqual(["openai", "gemini", "manus"]);

    const result = await generateAIText({ prompt: "Summarize this video" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("AI_NOT_CONFIGURED");
      expect(result.message).toContain("OPENAI_API_KEY");
    }
  });

  it("exposes AI availability via system.aiStatus without leaking keys", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-secret-do-not-expose");
    vi.stubEnv("GEMINI_API_KEY", "");

    const caller = appRouter.createCaller(createPublicContext());
    const status = await caller.system.aiStatus();

    expect(status.configured).toBe(true);
    expect(status.activeProvider).toBe("openai");
    expect(JSON.stringify(status)).not.toContain("sk-secret-do-not-expose");
  });

  it("sends Gemini API key in x-goog-api-key header rather than URL query parameters and sanitizes errors", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("GEMINI_API_KEY", "AIzaSy-secret-gemini-key-never-url");
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Gemini OK" }] } }],
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await generateAIText({
      prompt: "Test prompt",
      preferredProvider: "gemini",
      timeoutMs: 5000,
    });
    expect(res).toMatchObject({ ok: true, provider: "gemini", text: "Gemini OK" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    expect(String(calledUrl)).not.toContain("?key=");
    expect(String(calledUrl)).not.toContain("AIzaSy-secret-gemini-key-never-url");
    expect((calledInit.headers as Record<string, string>)["x-goog-api-key"]).toBe(
      "AIzaSy-secret-gemini-key-never-url"
    );

    // Ensure thrown network errors containing secrets are redacted
    fetchMock.mockRejectedValueOnce(
      new Error("Request failed to https://example.test/?key=AIzaSy-secret-gemini-key-never-url")
    );
    const errRes = await generateAIText({
      prompt: "Test prompt",
      preferredProvider: "gemini",
    });
    expect(errRes.ok).toBe(false);
    if (!errRes.ok) {
      expect(errRes.message).not.toContain("AIzaSy-secret-gemini-key-never-url");
    }
    vi.unstubAllGlobals();
  });
});
