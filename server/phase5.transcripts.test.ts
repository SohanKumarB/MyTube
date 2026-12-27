import { COOKIE_NAME } from "@shared/const";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { users, videoTranscriptSegments, videoTranscripts, videos } from "../drizzle/schema";
import { createApp } from "./_core/index";
import { clearRateLimits } from "./_core/rateLimit";
import { closeDb, getDb } from "./db";
import { assertExternalAiTranscriptConsent } from "./transcriptDb";
import {
  MAX_TRANSCRIPT_BYTES,
  parseAndNormalizeTranscript,
  sanitizeCueText,
  TranscriptValidationError,
} from "./transcriptParser";

function makeSampleMp4(payload = "TRANSCRIPT-MP4-DATA"): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14,
    0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d,
    0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d,
  ]);
  return Buffer.concat([header, Buffer.from(payload, "utf8")]);
}

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) throw new Error("Missing Set-Cookie header");
  const firstPart = setCookieHeader.split(";")[0] ?? "";
  const eqIdx = firstPart.indexOf("=");
  if (eqIdx === -1) throw new Error(`Invalid Set-Cookie header: ${setCookieHeader}`);
  return firstPart.slice(eqIdx + 1);
}

async function trpcCall(
  baseUrl: string,
  proc: string,
  opts: { method?: "GET" | "POST"; cookie?: string; input?: unknown } = {}
) {
  const method = opts.method ?? "POST";
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = `${COOKIE_NAME}=${opts.cookie}`;

  let url = `${baseUrl}/api/trpc/${proc}`;
  let body: string | undefined;

  if (method === "GET") {
    if (opts.input !== undefined) {
      url += `?input=${encodeURIComponent(JSON.stringify({ json: opts.input }))}`;
    }
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ json: opts.input ?? {} });
  }

  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

async function createTempApp() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mytube-stage1-"));
  vi.stubEnv("DATABASE_URL", path.join(tempDir, "app.db"));
  vi.stubEnv("MEDIA_STORAGE_DIR", path.join(tempDir, "media"));
  vi.stubEnv("TRUST_PROXY", "false");
  const app = await createApp();
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    tempDir,
    cleanup: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeDb();
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

async function registerUser(
  baseUrl: string,
  opts: { name: string; email: string; handle: string }
) {
  const reg = await trpcCall(baseUrl, "auth.register", {
    input: {
      name: opts.name,
      email: opts.email,
      password: "Password123!",
      handle: opts.handle,
    },
  });
  const cookie = extractCookie(reg.headers.get("set-cookie"));
  const userId = reg.body.result.data.json.user.id as number;
  return { cookie, userId };
}

async function uploadAndCreateVideo(
  baseUrl: string,
  cookie: string,
  opts: {
    title: string;
    visibility?: "public" | "unlisted" | "private";
    durationSeconds?: number;
  }
): Promise<string> {
  const up = (await (
    await fetch(`${baseUrl}/api/media/upload/video`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", Cookie: `${COOKIE_NAME}=${cookie}` },
      body: makeSampleMp4(opts.title),
    })
  ).json()) as { storageKey: string };

  const created = await trpcCall(baseUrl, "video.create", {
    cookie,
    input: {
      title: opts.title,
      visibility: opts.visibility ?? "public",
      durationSeconds: opts.durationSeconds ?? 120,
      videoStorageKey: up.storageKey,
    },
  });
  return created.body.result.data.json.publicId as string;
}

describe("Stage 1: Transcript Parser & Sanitizer", () => {
  it("parses valid VTT, SRT, and plain text cleanly and regenerates canonical sanitized WebVTT", () => {
    const vtt = [
      "\uFEFFWEBVTT - Lesson Captions",
      "",
      "NOTE Skip this comment",
      "",
      "STYLE",
      "::cue { color: red; }",
      "",
      "cue-1",
      "00:01.000 --> 00:05.500 align:start",
      "<v Instructor><i>Hello</i> world &amp; welcome <00:00:02.000>students</v>",
      "",
      "00:00:06.000 --> 00:00:10.000",
      "Math check: 3 < 5 and 8 > 2",
    ].join("\n");

    const parsedVtt = parseAndNormalizeTranscript({
      format: "vtt",
      content: vtt,
      language: "en-US",
      videoDurationSeconds: 60,
    });
    expect(parsedVtt.sourceType).toBe("creator_vtt");
    expect(parsedVtt.language).toBe("en-US");
    expect(parsedVtt.hasTimestamps).toBe(true);
    expect(parsedVtt.cueCount).toBe(2);
    expect(parsedVtt.segments[0]?.startMs).toBe(1000);
    expect(parsedVtt.segments[0]?.endMs).toBe(5500);
    expect(parsedVtt.segments[0]?.text).toBe("Hello world & welcome students");
    expect(parsedVtt.segments[1]?.text).toBe("Math check: 3 < 5 and 8 > 2");
    expect(parsedVtt.vttText).toContain("WEBVTT\n\n00:00:01.000 --> 00:00:05.500");
    expect(parsedVtt.vttText).toContain("Math check: 3 &lt; 5 and 8 &gt; 2");
    expect(parsedVtt.vttText).not.toContain("STYLE");

    const srt = [
      "1",
      "00:00:01,250 --> 00:00:04,500",
      "First SRT line",
      "Second SRT line",
      "",
      "2",
      "00:00:05,000 --> 00:00:08,000",
      "Next cue",
    ].join("\n");

    const parsedSrt = parseAndNormalizeTranscript({
      format: "srt",
      content: srt,
      language: "en",
      videoDurationSeconds: 30,
    });
    expect(parsedSrt.sourceType).toBe("creator_srt");
    expect(parsedSrt.cueCount).toBe(2);
    expect(parsedSrt.segments[0]?.text).toBe("First SRT line\nSecond SRT line");
    expect(parsedSrt.vttText).toContain("00:00:01.250 --> 00:00:04.500");

    const parsedText = parseAndNormalizeTranscript({
      format: "text",
      content: "Welcome to MyTube.\n\nThis is plain text.",
      language: "es",
    });
    expect(parsedText.sourceType).toBe("creator_text");
    expect(parsedText.hasTimestamps).toBe(false);
    expect(parsedText.vttText).toBeNull();
    expect(parsedText.cueCount).toBe(0);
    expect(parsedText.wordCount).toBe(7);
  });

  it("strips script/style/nested markup safely with state-machine scanning (no fragile regex bugs)", () => {
    expect(sanitizeCueText(`<script>alert(1)</script>Hello`)).toBe("Hello");
    expect(sanitizeCueText(`<scr<script>ipt>alert(1)</script>`)).toBe("");
    expect(sanitizeCueText(`<img src="x>y" onerror="alert(1)">Safe cue`)).toBe("Safe cue");
    expect(sanitizeCueText(`Hello <script unclosed`)).toBe("Hello");
  });

  it("rejects malformed timestamps, invalid encoding, empty payloads, and oversized inputs", () => {
    // Missing WEBVTT header
    expect(() =>
      parseAndNormalizeTranscript({ format: "vtt", content: "00:01.000 --> 00:02.000\nHi" })
    ).toThrow(TranscriptValidationError);

    // End before start
    expect(() =>
      parseAndNormalizeTranscript({
        format: "vtt",
        content: "WEBVTT\n\n00:05.000 --> 00:02.000\nBackwards",
      })
    ).toThrow(TranscriptValidationError);

    // Non-chronological out-of-order cues
    expect(() =>
      parseAndNormalizeTranscript({
        format: "vtt",
        content: "WEBVTT\n\n00:10.000 --> 00:12.000\nSecond\n\n00:02.000 --> 00:04.000\nFirst",
      })
    ).toThrow(TranscriptValidationError);

    // Exceeds video duration + 5s grace
    expect(() =>
      parseAndNormalizeTranscript({
        format: "vtt",
        content: "WEBVTT\n\n02:00.000 --> 02:10.000\nToo late",
        videoDurationSeconds: 60,
      })
    ).toThrow(TranscriptValidationError);

    // Exceeds 12-hour cap
    expect(() =>
      parseAndNormalizeTranscript({
        format: "vtt",
        content: "WEBVTT\n\n12:00:00.000 --> 12:05:00.000\nToo long",
      })
    ).toThrow(TranscriptValidationError);

    // Invalid UTF-8 replacement character or NUL byte
    expect(() =>
      parseAndNormalizeTranscript({ format: "text", content: "bad \uFFFD encoding" })
    ).toThrow(TranscriptValidationError);
    expect(() =>
      parseAndNormalizeTranscript({ format: "text", content: "bad\u0000byte" })
    ).toThrow(TranscriptValidationError);

    // Empty / whitespace
    expect(() => parseAndNormalizeTranscript({ format: "text", content: "   \n\t  " })).toThrow(
      TranscriptValidationError
    );

    // Oversized file (> 512 KB)
    const huge = "a".repeat(MAX_TRANSCRIPT_BYTES + 10);
    expect(() => parseAndNormalizeTranscript({ format: "text", content: huge })).toThrow(
      TranscriptValidationError
    );

    // Over 15,000 cues limit (using compact MM:SS.mmm cues under 512 KB byte cap)
    const manyCues = Array.from({ length: 15_001 }, () => "00:01.000 --> 00:02.000\na").join(
      "\n\n"
    );
    expect(() =>
      parseAndNormalizeTranscript({ format: "vtt", content: `WEBVTT\n\n${manyCues}` })
    ).toThrow(/15,000 cue limit/);

    // Multi-byte Unicode UTF-8 byte-length boundary check via TextEncoder without global Buffer
    const maxExactMultiByte = "😀".repeat(MAX_TRANSCRIPT_BYTES / 4); // 131,072 chars = 524,288 bytes <= MAX_TRANSCRIPT_BYTES
    expect(new TextEncoder().encode(maxExactMultiByte).byteLength).toBe(MAX_TRANSCRIPT_BYTES);
    // Note: char length < MAX_TRANSCRIPT_TEXT_CHARS (300,000), so byte-cap check is exact!
    vi.stubGlobal("Buffer", undefined);
    try {
      const parsedMax = parseAndNormalizeTranscript({
        format: "text",
        content: maxExactMultiByte,
      });
      expect(parsedMax.wordCount).toBe(1);
      expect(parsedMax.contentHash).toMatch(/^[a-f0-9]{64}$/);

      // Adding just 1 ASCII byte exceeds MAX_TRANSCRIPT_BYTES even though string.length < 300,000
      expect(() =>
        parseAndNormalizeTranscript({
          format: "text",
          content: `${maxExactMultiByte}a`,
        })
      ).toThrow(/512 KB maximum size/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Stage 1: Transcript APIs, Caption Delivery, Authorization, Consent & Cascade", () => {
  let cleanups: Array<() => Promise<void>> = [];

  beforeEach(() => {
    clearRateLimits();
  });

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
    vi.unstubAllEnvs();
  });

  it("supports save, duplicate prevention, replacement versioning, consent gating/revocation, and delete cascade", async () => {
    const appCtx = await createTempApp();
    cleanups.push(appCtx.cleanup);

    const owner = await registerUser(appCtx.baseUrl, {
      name: "Creator Owner",
      email: "owner@example.com",
      handle: "creatorowner",
    });
    const other = await registerUser(appCtx.baseUrl, {
      name: "Other User",
      email: "other@example.com",
      handle: "otheruser",
    });

    const pubId = await uploadAndCreateVideo(appCtx.baseUrl, owner.cookie, {
      title: "Public Lesson",
      visibility: "public",
      durationSeconds: 120,
    });

    // Non-owner cannot save transcript
    const forbidSave = await trpcCall(appCtx.baseUrl, "transcript.save", {
      cookie: other.cookie,
      input: { format: "text", content: "Hijack", publicId: pubId },
    });
    expect(forbidSave.status).toBe(403);

    // Save initial VTT (consent defaults to false)
    const vtt1 = "WEBVTT\n\n00:01.000 --> 00:04.000\nIntro cue";
    const save1 = await trpcCall(appCtx.baseUrl, "transcript.save", {
      cookie: owner.cookie,
      input: { publicId: pubId, format: "vtt", content: vtt1, language: "en" },
    });
    expect(save1.status).toBe(200);
    expect(save1.body.result.data.json.unchanged).toBe(false);
    expect(save1.body.result.data.json.transcript.version).toBe(1);
    expect(save1.body.result.data.json.transcript.allowExternalAi).toBe(false);

    // Even public video cannot be processed externally without explicit consent
    await expect(assertExternalAiTranscriptConsent(pubId)).rejects.toThrow(
      /Explicit creator consent is required/
    );

    // Duplicate identical upload does not bump version
    const dupSave = await trpcCall(appCtx.baseUrl, "transcript.save", {
      cookie: owner.cookie,
      input: { publicId: pubId, format: "vtt", content: vtt1, language: "en" },
    });
    expect(dupSave.body.result.data.json.unchanged).toBe(true);
    expect(dupSave.body.result.data.json.transcript.version).toBe(1);

    // Grant consent -> assertExternalAiTranscriptConsent passes with timestamp/purpose/version
    const consentGrant = await trpcCall(appCtx.baseUrl, "transcript.updateConsent", {
      cookie: owner.cookie,
      input: { publicId: pubId, allowExternalAi: true },
    });
    expect(consentGrant.status).toBe(200);
    expect(consentGrant.body.result.data.json.allowExternalAi).toBe(true);
    expect(consentGrant.body.result.data.json.externalAiConsentPurpose).toBe("video_ai_processing");
    expect(consentGrant.body.result.data.json.externalAiDisclosureVersion).toBe("v1");
    expect(await assertExternalAiTranscriptConsent(pubId)).toMatchObject({
      transcriptVersion: 1,
    });

    // Replace transcript with SRT -> increments version to 2 and leaves zero orphaned segments
    const srt2 = "1\n00:00:01,000 --> 00:00:03,000\nUpdated cue A\n\n2\n00:00:04,000 --> 00:00:07,000\nUpdated cue B";
    const save2 = await trpcCall(appCtx.baseUrl, "transcript.save", {
      cookie: owner.cookie,
      input: { publicId: pubId, format: "srt", content: srt2, language: "en" },
    });
    expect(save2.body.result.data.json.unchanged).toBe(false);
    expect(save2.body.result.data.json.transcript.version).toBe(2);
    expect(save2.body.result.data.json.transcript.cueCount).toBe(2);

    const db = await getDb();
    const allSegs = await db.select().from(videoTranscriptSegments);
    expect(allSegs).toHaveLength(2);

    // Caption delivery returns sanitized WebVTT + nosniff
    const capRes = await fetch(`${appCtx.baseUrl}/api/media/captions/${pubId}?v=2`);
    expect(capRes.status).toBe(200);
    expect(capRes.headers.get("content-type")).toContain("text/vtt");
    expect(capRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(capRes.headers.get("cache-control")).toBe("public, max-age=3600");
    const vttBody = await capRes.text();
    expect(vttBody).toContain("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nUpdated cue A");

    // Viewer transcript.get never exposes owner-only consent metadata to other users
    const publicView = await trpcCall(appCtx.baseUrl, "transcript.get", {
      method: "GET",
      cookie: other.cookie,
      input: { publicId: pubId },
    });
    expect(publicView.status).toBe(200);
    expect(publicView.body.result.data.json.transcript.allowExternalAi).toBeUndefined();

    // Revoking consent clears audit fields and blocks external AI processing again
    const consentRevoke = await trpcCall(appCtx.baseUrl, "transcript.updateConsent", {
      cookie: owner.cookie,
      input: { publicId: pubId, allowExternalAi: false },
    });
    expect(consentRevoke.body.result.data.json.allowExternalAi).toBe(false);
    expect(consentRevoke.body.result.data.json.externalAiConsentAt).toBeNull();
    await expect(assertExternalAiTranscriptConsent(pubId)).rejects.toThrow(/consent is required/);

    // Deleting the video cascades transcript + segment cleanup
    const delVideo = await trpcCall(appCtx.baseUrl, "video.delete", {
      cookie: owner.cookie,
      input: { publicId: pubId },
    });
    expect(delVideo.status).toBe(200);
    expect(await db.select().from(videoTranscripts)).toHaveLength(0);
    expect(await db.select().from(videoTranscriptSegments)).toHaveLength(0);

    const capAfterDelete = await fetch(`${appCtx.baseUrl}/api/media/captions/${pubId}`);
    expect(capAfterDelete.status).toBe(404);
  });

  it("enforces private, unlisted, and blocked moderation restrictions on transcripts and captions", async () => {
    const appCtx = await createTempApp();
    cleanups.push(appCtx.cleanup);

    const owner = await registerUser(appCtx.baseUrl, {
      name: "Private Owner",
      email: "powner@example.com",
      handle: "powner",
    });
    const stranger = await registerUser(appCtx.baseUrl, {
      name: "Stranger",
      email: "stranger@example.com",
      handle: "stranger",
    });
    const admin = await registerUser(appCtx.baseUrl, {
      name: "Mod Admin",
      email: "mod@example.com",
      handle: "modadmin",
    });

    const db = await getDb();
    await db.update(users).set({ role: "admin" }).where(eq(users.id, admin.userId));

    const privId = await uploadAndCreateVideo(appCtx.baseUrl, owner.cookie, {
      title: "Private Video",
      visibility: "private",
    });
    const unlistedId = await uploadAndCreateVideo(appCtx.baseUrl, owner.cookie, {
      title: "Unlisted Video",
      visibility: "unlisted",
    });

    const sampleVtt = "WEBVTT\n\n00:01.000 --> 00:03.000\nSecret line";
    await trpcCall(appCtx.baseUrl, "transcript.save", {
      cookie: owner.cookie,
      input: { publicId: privId, format: "vtt", content: sampleVtt },
    });
    await trpcCall(appCtx.baseUrl, "transcript.save", {
      cookie: owner.cookie,
      input: { publicId: unlistedId, format: "vtt", content: sampleVtt },
    });

    // Private captions denied for anon & stranger, allowed with private no-store for owner
    expect((await fetch(`${appCtx.baseUrl}/api/media/captions/${privId}`)).status).toBe(403);
    expect(
      (
        await fetch(`${appCtx.baseUrl}/api/media/captions/${privId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${stranger.cookie}` },
        })
      ).status
    ).toBe(403);
    const ownerPrivCap = await fetch(`${appCtx.baseUrl}/api/media/captions/${privId}`, {
      headers: { Cookie: `${COOKIE_NAME}=${owner.cookie}` },
    });
    expect(ownerPrivCap.status).toBe(200);
    expect(ownerPrivCap.headers.get("cache-control")).toBe("private, no-store");

    // Unlisted captions allowed but never publicly cached
    const unlistedCap = await fetch(`${appCtx.baseUrl}/api/media/captions/${unlistedId}`);
    expect(unlistedCap.status).toBe(200);
    expect(unlistedCap.headers.get("cache-control")).toBe("private, no-store");

    // Admin blocks unlisted video -> captions, get, save, delete all blocked (403)
    await db.update(videos).set({ status: "blocked" }).where(eq(videos.publicId, unlistedId));

    expect((await fetch(`${appCtx.baseUrl}/api/media/captions/${unlistedId}`)).status).toBe(403);
    expect(
      (
        await fetch(`${appCtx.baseUrl}/api/media/captions/${unlistedId}`, {
          headers: { Cookie: `${COOKIE_NAME}=${owner.cookie}` },
        })
      ).status
    ).toBe(403);
    const ownerBlockedGet = await trpcCall(appCtx.baseUrl, "transcript.get", {
      method: "GET",
      cookie: owner.cookie,
      input: { publicId: unlistedId },
    });
    expect(ownerBlockedGet.status).toBe(403);

    const ownerBlockedSave = await trpcCall(appCtx.baseUrl, "transcript.save", {
      cookie: owner.cookie,
      input: { publicId: unlistedId, format: "text", content: "Cannot update blocked" },
    });
    expect(ownerBlockedSave.status).toBe(403);

    const ownerBlockedDelete = await trpcCall(appCtx.baseUrl, "transcript.delete", {
      cookie: owner.cookie,
      input: { publicId: unlistedId },
    });
    expect(ownerBlockedDelete.status).toBe(403);
  });

  it("enforces authentication and rate limits (HTTP 429) on transcript writes", async () => {
    const appCtx = await createTempApp();
    cleanups.push(appCtx.cleanup);

    // Anonymous save rejected (401)
    const anonRes = await trpcCall(appCtx.baseUrl, "transcript.save", {
      input: { publicId: "doesnotmatter", format: "text", content: "Hello world" },
    });
    expect(anonRes.status).toBe(401);

    const creator = await registerUser(appCtx.baseUrl, {
      name: "Rate Creator",
      email: "ratecreator@example.com",
      handle: "ratecreator",
    });
    const pubId = await uploadAndCreateVideo(appCtx.baseUrl, creator.cookie, {
      title: "Rate Video",
    });

    // Exhaust 30 writes / 15m per-user limit -> 31st returns HTTP 429
    for (let i = 0; i < 30; i += 1) {
      const okRes = await trpcCall(appCtx.baseUrl, "transcript.save", {
        cookie: creator.cookie,
        input: { publicId: pubId, format: "text", content: `Transcript revision ${i}` },
      });
      expect(okRes.status).toBe(200);
    }

    const limitedRes = await trpcCall(appCtx.baseUrl, "transcript.save", {
      cookie: creator.cookie,
      input: { publicId: pubId, format: "text", content: "Over limit" },
    });
    expect(limitedRes.status).toBe(429);
  });
});
