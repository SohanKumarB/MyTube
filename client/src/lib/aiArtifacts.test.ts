import { describe, expect, it } from "vitest";
import {
  describeAiArtifactStatus,
  describeAiJobStatus,
  formatAiTimestamp,
  getAiArtifactLabel,
  parseChaptersPayload,
  parseLearningNotesPayload,
  parseSummaryPayload,
  sanitizeUiErrorMessage,
  shouldPollAiJobs,
  tokenizeFtsSnippet,
} from "./aiArtifacts";

describe("aiArtifacts parsers & helpers", () => {
  describe("parseSummaryPayload", () => {
    it("parses valid summary payloads including optional fields and empty arrays", () => {
      const full = parseSummaryPayload({
        insufficientContext: false,
        overview: "  SQLite WAL enables concurrent reads while a single writer appends pages. ",
        keyTakeaways: ["Use busy_timeout", "Keep transactions short"],
        keyConcepts: ["WAL", "Transactions"],
      });
      expect(full).toEqual({
        ok: true,
        data: {
          insufficientContext: false,
          overview: "SQLite WAL enables concurrent reads while a single writer appends pages.",
          keyTakeaways: ["Use busy_timeout", "Keep transactions short"],
          keyConcepts: ["WAL", "Transactions"],
        },
      });

      const insufficient = parseSummaryPayload({
        insufficientContext: true,
        insufficientReason: "Too few words in transcript.",
        overview: "Too few words in transcript.",
        keyTakeaways: [],
        keyConcepts: [],
      });
      expect(insufficient).toEqual({
        ok: true,
        data: {
          insufficientContext: true,
          insufficientReason: "Too few words in transcript.",
          overview: "Too few words in transcript.",
          keyTakeaways: [],
          keyConcepts: [],
        },
      });
    });

    it("rejects null, primitives, missing properties, and invalid field types safely", () => {
      expect(parseSummaryPayload(null).ok).toBe(false);
      expect(parseSummaryPayload("not-an-object").ok).toBe(false);
      expect(parseSummaryPayload([]).ok).toBe(false);
      expect(
        parseSummaryPayload({
          overview: "Missing boolean flag",
          keyTakeaways: [],
          keyConcepts: [],
        }).ok
      ).toBe(false);
      expect(
        parseSummaryPayload({
          insufficientContext: "false",
          overview: "Wrong boolean type",
          keyTakeaways: [],
          keyConcepts: [],
        }).ok
      ).toBe(false);
      expect(
        parseSummaryPayload({
          insufficientContext: false,
          overview: "   ",
          keyTakeaways: [],
          keyConcepts: [],
        }).ok
      ).toBe(false);
      expect(
        parseSummaryPayload({
          insufficientContext: false,
          insufficientReason: 123,
          overview: "Valid overview",
          keyTakeaways: [],
          keyConcepts: [],
        }).ok
      ).toBe(false);
      expect(
        parseSummaryPayload({
          insufficientContext: false,
          overview: "Valid overview",
          keyTakeaways: [42],
          keyConcepts: [],
        }).ok
      ).toBe(false);
    });
  });

  describe("parseChaptersPayload", () => {
    it("parses valid chapters, optional summary, and skipped-no-timestamps state", () => {
      const valid = parseChaptersPayload({
        skippedNoTimestamps: false,
        chapters: [
          { startSeconds: 0, title: "Intro" },
          { startSeconds: 75.8, title: "Deep Dive", summary: "Covers checkpoint recovery" },
        ],
      });
      expect(valid).toEqual({
        ok: true,
        data: {
          skippedNoTimestamps: false,
          chapters: [
            { startSeconds: 0, title: "Intro" },
            { startSeconds: 75, title: "Deep Dive", summary: "Covers checkpoint recovery" },
          ],
        },
      });

      const skipped = parseChaptersPayload({
        skippedNoTimestamps: true,
        skipReason: "Plain-text transcripts do not include cue timings.",
        chapters: [],
      });
      expect(skipped).toEqual({
        ok: true,
        data: {
          skippedNoTimestamps: true,
          skipReason: "Plain-text transcripts do not include cue timings.",
          chapters: [],
        },
      });
    });

    it("rejects malformed chapter payloads and invalid timestamps", () => {
      expect(parseChaptersPayload(undefined).ok).toBe(false);
      expect(
        parseChaptersPayload({
          skippedNoTimestamps: false,
          chapters: "not-array",
        }).ok
      ).toBe(false);
      expect(
        parseChaptersPayload({
          skippedNoTimestamps: false,
          chapters: [{ startSeconds: -5, title: "Negative start" }],
        }).ok
      ).toBe(false);
      expect(
        parseChaptersPayload({
          skippedNoTimestamps: false,
          chapters: [{ startSeconds: Number.NaN, title: "NaN start" }],
        }).ok
      ).toBe(false);
      expect(
        parseChaptersPayload({
          skippedNoTimestamps: false,
          chapters: [{ startSeconds: 10, title: "" }],
        }).ok
      ).toBe(false);
      expect(
        parseChaptersPayload({
          skippedNoTimestamps: false,
          chapters: [{ startSeconds: 10, title: "Ok", summary: { bad: true } }],
        }).ok
      ).toBe(false);
    });
  });

  describe("parseLearningNotesPayload", () => {
    it("parses valid notes with null, undefined, and integer timestamps as well as insufficient context", () => {
      const res = parseLearningNotesPayload({
        insufficientContext: false,
        summaryParagraph: "Indexes trade write overhead for logarithmic lookup speed.",
        keyConcepts: [
          { term: "B-Tree", definition: "Balanced tree structure.", timestampSeconds: 42 },
          { term: "Covering Index", definition: "Index satisfies query columns.", timestampSeconds: null },
          { term: "Page Cache", definition: "In-memory hot pages." },
        ],
        revisionPoints: ["Measure query plans with EXPLAIN QUERY PLAN"],
        openQuestionsOrGaps: [],
      });
      expect(res).toEqual({
        ok: true,
        data: {
          insufficientContext: false,
          summaryParagraph: "Indexes trade write overhead for logarithmic lookup speed.",
          keyConcepts: [
            { term: "B-Tree", definition: "Balanced tree structure.", timestampSeconds: 42 },
            {
              term: "Covering Index",
              definition: "Index satisfies query columns.",
              timestampSeconds: null,
            },
            { term: "Page Cache", definition: "In-memory hot pages." },
          ],
          revisionPoints: ["Measure query plans with EXPLAIN QUERY PLAN"],
          openQuestionsOrGaps: [],
        },
      });

      const insufficient = parseLearningNotesPayload({
        insufficientContext: true,
        insufficientReason: "Insufficient transcript coverage.",
        summaryParagraph: "Insufficient transcript coverage.",
        keyConcepts: [],
        revisionPoints: [],
        openQuestionsOrGaps: ["Insufficient transcript coverage."],
      });
      expect(insufficient.ok).toBe(true);
    });

    it("rejects malformed concepts, non-integer timestamps, and wrong array types", () => {
      expect(parseLearningNotesPayload({}).ok).toBe(false);
      expect(
        parseLearningNotesPayload({
          insufficientContext: false,
          summaryParagraph: "Ok",
          keyConcepts: [{ term: "SQLite", definition: "DB", timestampSeconds: 12.5 }],
          revisionPoints: [],
          openQuestionsOrGaps: [],
        }).ok
      ).toBe(false);
      expect(
        parseLearningNotesPayload({
          insufficientContext: false,
          summaryParagraph: "Ok",
          keyConcepts: [{ term: "", definition: "DB" }],
          revisionPoints: [],
          openQuestionsOrGaps: [],
        }).ok
      ).toBe(false);
      expect(
        parseLearningNotesPayload({
          insufficientContext: false,
          summaryParagraph: "Ok",
          keyConcepts: [],
          revisionPoints: "not-array",
          openQuestionsOrGaps: [],
        }).ok
      ).toBe(false);
    });
  });

  describe("tokenizeFtsSnippet", () => {
    it("tokenizes FTS5 [match] markers and treats HTML literally", () => {
      expect(tokenizeFtsSnippet("...using [SQLite] and [WAL] mode...")).toEqual([
        { text: "...using ", highlighted: false },
        { text: "SQLite", highlighted: true },
        { text: " and ", highlighted: false },
        { text: "WAL", highlighted: true },
        { text: " mode...", highlighted: false },
      ]);

      const xss = tokenizeFtsSnippet("<script>alert('xss')</script> with [payload] & <img onerror=1>");
      expect(xss).toEqual([
        { text: "<script>alert('xss')</script> with ", highlighted: false },
        { text: "payload", highlighted: true },
        { text: " & <img onerror=1>", highlighted: false },
      ]);
      expect(xss.map((t) => t.text).join("")).toBe(
        "<script>alert('xss')</script> with payload & <img onerror=1>"
      );
    });

    it("handles missing, unmatched, nested, and empty bracket markers safely without dropping text", () => {
      expect(tokenizeFtsSnippet(null)).toEqual([]);
      expect(tokenizeFtsSnippet(undefined)).toEqual([]);
      expect(tokenizeFtsSnippet("")).toEqual([]);

      expect(tokenizeFtsSnippet("Prefix [unclosed marker text")).toEqual([
        { text: "Prefix [unclosed marker text", highlighted: false },
      ]);

      expect(tokenizeFtsSnippet("stray ] closing bracket")).toEqual([
        { text: "stray ] closing bracket", highlighted: false },
      ]);

      const nested = tokenizeFtsSnippet("Check [outer [inner] tail");
      expect(nested).toEqual([
        { text: "Check [outer ", highlighted: false },
        { text: "inner", highlighted: true },
        { text: " tail", highlighted: false },
      ]);

      expect(tokenizeFtsSnippet("Empty [] brackets")).toEqual([
        { text: "Empty [] brackets", highlighted: false },
      ]);
    });
  });

  describe("timestamp, status, and polling helpers", () => {
    it("formats timestamps accurately and handles invalid values safely", () => {
      expect(formatAiTimestamp(0)).toBe("0:00");
      expect(formatAiTimestamp(9)).toBe("0:09");
      expect(formatAiTimestamp(75.9)).toBe("1:15");
      expect(formatAiTimestamp(3665)).toBe("1:01:05");
      expect(formatAiTimestamp(-1)).toBe("—");
      expect(formatAiTimestamp(Number.NaN)).toBe("—");
      expect(formatAiTimestamp(Number.POSITIVE_INFINITY)).toBe("—");
      expect(formatAiTimestamp(null)).toBe("—");
      expect(formatAiTimestamp(undefined)).toBe("—");
    });

    it("interprets artifact statuses, stale/hidden states, and labels", () => {
      expect(getAiArtifactLabel("summary")).toBe("AI Summary");
      expect(getAiArtifactLabel("chapters")).toBe("Chapters");
      expect(getAiArtifactLabel("learning_notes")).toBe("Learning Notes");

      expect(describeAiArtifactStatus("ready").tone).toBe("success");
      expect(describeAiArtifactStatus("ready", { isStale: true }).label).toBe("Outdated");
      expect(describeAiArtifactStatus("ready", { publiclyVisible: false }).label).toBe(
        "Hidden from viewers"
      );
      expect(describeAiArtifactStatus("insufficient_context").tone).toBe("warning");
      expect(describeAiArtifactStatus("skipped_no_timestamps").tone).toBe("muted");
      expect(describeAiArtifactStatus("unexpected").label).toBe("Unknown");
    });

    it("interprets all five job states and evaluates shouldPollAiJobs strictly", () => {
      expect(describeAiJobStatus("queued")).toMatchObject({ label: "Queued", isActive: true });
      expect(describeAiJobStatus("processing")).toMatchObject({
        label: "Processing",
        isActive: true,
      });
      expect(describeAiJobStatus("completed")).toMatchObject({
        label: "Completed",
        isActive: false,
        tone: "success",
      });
      expect(describeAiJobStatus("failed", "Provider timed out.")).toMatchObject({
        label: "Failed",
        isActive: false,
        tone: "danger",
        description: "Provider timed out.",
      });
      expect(describeAiJobStatus("cancelled")).toMatchObject({
        label: "Cancelled",
        isActive: false,
      });

      expect(shouldPollAiJobs(null)).toBe(false);
      expect(shouldPollAiJobs(undefined)).toBe(false);
      expect(shouldPollAiJobs([])).toBe(false);
      expect(
        shouldPollAiJobs([{ status: "completed" }, { status: "failed" }, { status: "cancelled" }])
      ).toBe(false);
      expect(shouldPollAiJobs([{ status: "completed" }, { status: "queued" }])).toBe(true);
      expect(shouldPollAiJobs([{ status: "processing" }])).toBe(true);
    });

    it("sanitizes and bounds UI error messages to avoid leaking tokens or long internals", () => {
      expect(sanitizeUiErrorMessage(null)).toBeNull();
      expect(sanitizeUiErrorMessage("   ")).toBeNull();

      const scrubbed = sanitizeUiErrorMessage(
        "Request failed with Bearer secretToken123, sk-abc1234567890, AIzaSyD1234567890abcdef, apiKey=mySecretValue"
      );
      expect(scrubbed).not.toContain("secretToken123");
      expect(scrubbed).not.toContain("sk-abc1234567890");
      expect(scrubbed).not.toContain("AIzaSyD1234567890abcdef");
      expect(scrubbed).not.toContain("mySecretValue");
      expect(scrubbed).toContain("[redacted");

      const longMsg = sanitizeUiErrorMessage("x".repeat(300), 100);
      expect(longMsg?.length).toBeLessThanOrEqual(100);
      expect(longMsg?.endsWith("...")).toBe(true);

      const job = describeAiJobStatus("failed", "Failed using sk-topsecret123456");
      expect(job.description).not.toContain("sk-topsecret123456");
    });
  });
});
