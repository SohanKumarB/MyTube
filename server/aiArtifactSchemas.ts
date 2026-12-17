import { z } from "zod";

export const DEFAULT_MAX_CHUNK_CHARS = 8_000;
export const DEFAULT_CHUNK_OVERLAP_CHARS = 400;
export const DEFAULT_MAX_CHUNKS = 48;
export const MIN_ADEQUATE_TRANSCRIPT_WORDS = 25;
export const MIN_ADEQUATE_TRANSCRIPT_CHARS = 80;
export const MIN_TIMED_CUES_FOR_CHAPTERS = 3;
export const MIN_CHAPTER_GAP_SECONDS = 15;
export const MAX_CHAPTERS = 25;

export const summaryArtifactSchema = z.object({
  insufficientContext: z.boolean(),
  insufficientReason: z.string().trim().max(300).optional(),
  overview: z.string().trim().min(1).max(2000),
  keyTakeaways: z.array(z.string().trim().min(1).max(300)).max(10),
  keyConcepts: z.array(z.string().trim().min(1).max(120)).max(15),
});

export type SummaryArtifactPayload = z.infer<typeof summaryArtifactSchema>;

export const chapterItemSchema = z.object({
  startSeconds: z.number().finite().nonnegative(),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(240).optional(),
});

export type ChapterItem = z.infer<typeof chapterItemSchema>;

export const chaptersArtifactSchema = z.object({
  skippedNoTimestamps: z.boolean(),
  skipReason: z.string().trim().max(300).optional(),
  chapters: z.array(chapterItemSchema).max(MAX_CHAPTERS),
});

export type ChaptersArtifactPayload = z.infer<typeof chaptersArtifactSchema>;

export const learningNoteConceptSchema = z.object({
  term: z.string().trim().min(1).max(120),
  definition: z.string().trim().min(1).max(400),
  timestampSeconds: z.number().int().nonnegative().nullable().optional(),
});

export const learningNotesArtifactSchema = z.object({
  insufficientContext: z.boolean(),
  insufficientReason: z.string().trim().max(300).optional(),
  summaryParagraph: z.string().trim().min(1).max(2000),
  keyConcepts: z.array(learningNoteConceptSchema).max(15),
  revisionPoints: z.array(z.string().trim().min(1).max(300)).max(15),
  openQuestionsOrGaps: z.array(z.string().trim().min(1).max(300)).max(10),
});

export type LearningNotesArtifactPayload = z.infer<typeof learningNotesArtifactSchema>;

export const chunkIntermediateSchema = z.object({
  overview: z.string().trim().min(1).max(1200),
  keyPoints: z.array(z.string().trim().min(1).max(260)).max(8),
  keyConcepts: z.array(z.string().trim().min(1).max(120)).max(10),
  candidateChapters: z.array(chapterItemSchema).max(8).optional(),
  definitions: z.array(learningNoteConceptSchema).max(8).optional(),
});

export type ChunkIntermediatePayload = z.infer<typeof chunkIntermediateSchema>;

export class TranscriptChunkLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptChunkLimitError";
  }
}

export interface TranscriptSegmentInput {
  cueIndex: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface TranscriptChunk {
  index: number;
  text: string;
  startMs: number | null;
  endMs: number | null;
  cueCount: number;
}

export function formatSecondsTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function assessTranscriptContextAdequacy(
  fullText: string,
  wordCount: number
): { adequate: true } | { adequate: false; reason: string } {
  const trimmedLen = fullText.trim().length;
  if (wordCount < MIN_ADEQUATE_TRANSCRIPT_WORDS || trimmedLen < MIN_ADEQUATE_TRANSCRIPT_CHARS) {
    return {
      adequate: false,
      reason:
        "Transcript contains too little spoken content to generate reliable AI insights without guessing.",
    };
  }
  return { adequate: true };
}

export function buildInsufficientSummaryPayload(reason: string): SummaryArtifactPayload {
  return {
    insufficientContext: true,
    insufficientReason: reason,
    overview: reason,
    keyTakeaways: [],
    keyConcepts: [],
  };
}

export function buildInsufficientNotesPayload(reason: string): LearningNotesArtifactPayload {
  return {
    insufficientContext: true,
    insufficientReason: reason,
    summaryParagraph: reason,
    keyConcepts: [],
    revisionPoints: [],
    openQuestionsOrGaps: [reason],
  };
}

export function buildSkippedNoTimestampsChaptersPayload(reason?: string): ChaptersArtifactPayload {
  return {
    skippedNoTimestamps: true,
    skipReason:
      reason ??
      "Automatic chapters require a timestamped .vtt or .srt caption file. Plain-text transcripts do not include cue timings.",
    chapters: [],
  };
}

function splitLongPiece(text: string, maxChars: number): string[] {
  const normalized = text.trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const parts: string[] = [];
  let cursor = 0;
  while (cursor < normalized.length) {
    let end = Math.min(normalized.length, cursor + maxChars);
    if (end < normalized.length) {
      const lastSpace = normalized.lastIndexOf(" ", end);
      if (lastSpace > cursor + Math.floor(maxChars * 0.4)) {
        end = lastSpace;
      }
    }
    const piece = normalized.slice(cursor, end).trim();
    if (piece.length > 0) {
      parts.push(piece);
    }
    cursor = Math.max(cursor + 1, end);
    while (cursor < normalized.length && normalized[cursor] === " ") {
      cursor += 1;
    }
  }
  return parts;
}

/**
 * Splits transcript text or timestamped cues into bounded chunks without silently truncating.
 * Throws TranscriptChunkLimitError if the transcript exceeds maxChunks * maxChunkChars.
 */
export function chunkTranscriptContent(options: {
  fullText: string;
  hasTimestamps: boolean;
  segments: TranscriptSegmentInput[];
  maxChunkChars?: number;
  overlapChars?: number;
  maxChunks?: number;
}): TranscriptChunk[] {
  const maxChunkChars = Math.max(200, options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS);
  const overlapChars = Math.min(
    Math.floor(maxChunkChars / 3),
    Math.max(0, options.overlapChars ?? DEFAULT_CHUNK_OVERLAP_CHARS)
  );
  const maxChunks = Math.max(1, options.maxChunks ?? DEFAULT_MAX_CHUNKS);

  const chunks: TranscriptChunk[] = [];

  if (options.hasTimestamps && options.segments.length > 0) {
    const entries: Array<{ line: string; startMs: number; endMs: number }> = [];
    for (const seg of options.segments) {
      const cleanText = seg.text.replace(/\s+/g, " ").trim();
      if (!cleanText) continue;
      const prefix = `[${formatSecondsTimestamp(Math.floor(seg.startMs / 1000))}] `;
      const formatted = `${prefix}${cleanText}`;
      if (formatted.length <= maxChunkChars) {
        entries.push({ line: formatted, startMs: seg.startMs, endMs: seg.endMs });
      } else {
        const subBudget = Math.max(60, maxChunkChars - prefix.length);
        for (const piece of splitLongPiece(cleanText, subBudget)) {
          entries.push({
            line: `${prefix}${piece}`,
            startMs: seg.startMs,
            endMs: seg.endMs,
          });
        }
      }
    }

    let currentLines: string[] = [];
    let currentLen = 0;
    let startMs: number | null = null;
    let endMs: number | null = null;

    const flush = () => {
      if (currentLines.length === 0) return;
      if (chunks.length >= maxChunks) {
        throw new TranscriptChunkLimitError(
          `Transcript exceeds maximum processing limit of ${maxChunks} chunks.`
        );
      }
      chunks.push({
        index: chunks.length,
        text: currentLines.join("\n"),
        startMs,
        endMs,
        cueCount: currentLines.length,
      });
      currentLines = [];
      currentLen = 0;
      startMs = null;
      endMs = null;
    };

    for (const entry of entries) {
      const addedLen = currentLines.length === 0 ? entry.line.length : entry.line.length + 1;
      if (currentLines.length > 0 && currentLen + addedLen > maxChunkChars) {
        flush();
      }
      if (currentLines.length === 0) {
        startMs = entry.startMs;
      }
      currentLines.push(entry.line);
      currentLen += currentLines.length === 1 ? entry.line.length : entry.line.length + 1;
      endMs = entry.endMs;
    }
    flush();
    return chunks;
  }

  // Plain-text boundary-aware chunking with controlled overlap and strict upper bound.
  const normalized = options.fullText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  let cursor = 0;
  while (cursor < normalized.length) {
    if (chunks.length >= maxChunks) {
      throw new TranscriptChunkLimitError(
        `Transcript exceeds maximum processing limit of ${maxChunks} chunks.`
      );
    }

    let end = Math.min(normalized.length, cursor + maxChunkChars);
    if (end < normalized.length) {
      const window = normalized.slice(cursor, end);
      const minBreak = Math.floor(maxChunkChars * 0.5);
      const paraIdx = window.lastIndexOf("\n\n");
      const lineIdx = window.lastIndexOf("\n");
      const sentenceIdx = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! "));
      const spaceIdx = window.lastIndexOf(" ");

      let chosenBreak = -1;
      if (paraIdx >= minBreak) chosenBreak = paraIdx + 2;
      else if (lineIdx >= minBreak) chosenBreak = lineIdx + 1;
      else if (sentenceIdx >= minBreak) chosenBreak = sentenceIdx + 2;
      else if (spaceIdx >= minBreak) chosenBreak = spaceIdx + 1;

      if (chosenBreak > 0) {
        end = cursor + chosenBreak;
      }
    }

    const slice = normalized.slice(cursor, end).trim();
    if (slice.length > 0) {
      chunks.push({
        index: chunks.length,
        text: slice,
        startMs: null,
        endMs: null,
        cueCount: 0,
      });
    }

    if (end >= normalized.length) {
      break;
    }

    const nextCursor = overlapChars > 0 ? Math.max(cursor + 1, end - overlapChars) : end;
    cursor = nextCursor;
    while (cursor < normalized.length && /\s/.test(normalized[cursor]!)) {
      cursor += 1;
    }
  }

  return chunks;
}

/**
 * Enforces strictly ordered, deduplicated, gap-filtered, duration-bounded chapters.
 */
export function normalizeAndValidateChapters(
  rawChapters: Array<{ startSeconds: number; title: string; summary?: string }>,
  maxDurationSeconds: number
): ChapterItem[] {
  const candidates = rawChapters
    .filter(
      (item) =>
        Number.isFinite(item.startSeconds) &&
        item.startSeconds >= 0 &&
        (maxDurationSeconds <= 0 || item.startSeconds < maxDurationSeconds)
    )
    .map((item) => ({
      startSeconds: Math.floor(item.startSeconds),
      title: item.title.replace(/\s+/g, " ").trim().slice(0, 120),
      ...(item.summary ? { summary: item.summary.replace(/\s+/g, " ").trim().slice(0, 240) } : {}),
    }))
    .filter((item) => item.title.length > 0)
    .sort((a, b) => a.startSeconds - b.startSeconds);

  const normalized: ChapterItem[] = [];
  const seenTitles = new Set<string>();

  for (const item of candidates) {
    const titleKey = item.title.toLowerCase();
    if (seenTitles.has(titleKey)) continue;

    const prev = normalized[normalized.length - 1];
    if (prev && item.startSeconds - prev.startSeconds < MIN_CHAPTER_GAP_SECONDS) {
      continue;
    }

    normalized.push(item);
    seenTitles.add(titleKey);
    if (normalized.length >= MAX_CHAPTERS) break;
  }

  return normalized;
}

const RESERVED_PROMPT_TAGS: ReadonlyArray<{ tag: string; token: string }> = [
  { tag: "untrusted_transcript_data", token: "transcript_tag_removed" },
  { tag: "untrusted_user_question", token: "question_tag_removed" },
  { tag: "untrusted_conversation_history", token: "history_tag_removed" },
  { tag: "untrusted_ai_artifacts", token: "artifact_tag_removed" },
];

function sanitizePromptDelimiter(content: string): string {
  let clean = content;
  for (const { tag, token } of RESERVED_PROMPT_TAGS) {
    const openCloseRegex = new RegExp(`<\\s*\\/?\\s*${tag}\\s*>`, "gi");
    clean = clean.replace(openCloseRegex, `[${token}]`);
  }
  return clean.trim();
}

/**
 * Escapes all reserved prompt data delimiters so malicious inputs cannot break out
 * of untrusted-data framing or spoof sibling blocks.
 */
export function wrapUntrustedTranscript(content: string): string {
  const sanitized = sanitizePromptDelimiter(content);
  return `<untrusted_transcript_data>\n${sanitized}\n</untrusted_transcript_data>`;
}

export const ASK_AI_EVIDENCE_STATES = ["supported", "insufficient", "conflicting"] as const;
export type AskAiEvidenceState = (typeof ASK_AI_EVIDENCE_STATES)[number];

export const ASK_AI_MAX_HISTORY_TURNS = 4;
export const ASK_AI_MAX_HISTORY_QUESTION_CHARS = 300;
export const ASK_AI_MAX_HISTORY_ANSWER_CHARS = 800;

export const askAiHistoryTurnSchema = z.object({
  question: z.string().trim().min(1).max(ASK_AI_MAX_HISTORY_QUESTION_CHARS),
  answer: z.string().trim().min(1).max(ASK_AI_MAX_HISTORY_ANSWER_CHARS),
});

export type AskAiHistoryTurn = z.infer<typeof askAiHistoryTurnSchema>;

export const askAiHistorySchema = z.array(askAiHistoryTurnSchema).max(ASK_AI_MAX_HISTORY_TURNS);

export const askAiCitationSchema = z.object({
  startSeconds: z.number().finite().nonnegative().nullable(),
  quote: z.string().trim().min(1).max(260),
});

export type AskAiCitation = z.infer<typeof askAiCitationSchema>;

export const askAiResponseSchema = z.object({
  answer: z.string().trim().min(1).max(2000),
  insufficientContext: z.boolean(),
  evidenceState: z.enum(ASK_AI_EVIDENCE_STATES).optional(),
  citations: z.array(askAiCitationSchema).max(6),
});

export type AskAiResponsePayload = z.infer<typeof askAiResponseSchema>;

export function wrapUntrustedQuestion(question: string): string {
  const sanitized = sanitizePromptDelimiter(question);
  return `<untrusted_user_question>\n${sanitized}\n</untrusted_user_question>`;
}

export function wrapUntrustedHistory(turns: readonly AskAiHistoryTurn[]): string {
  const formatted = turns
    .map((turn, idx) => {
      const q = sanitizePromptDelimiter(turn.question);
      const a = sanitizePromptDelimiter(turn.answer);
      return `Turn ${idx + 1} Viewer Question: ${q}\nTurn ${idx + 1} Previous Answer: ${a}`;
    })
    .join("\n\n");
  return `<untrusted_conversation_history>\n${formatted}\n</untrusted_conversation_history>`;
}

export function wrapUntrustedArtifacts(content: string): string {
  const sanitized = sanitizePromptDelimiter(content);
  return `<untrusted_ai_artifacts>\n${sanitized}\n</untrusted_ai_artifacts>`;
}

/**
 * Normalizes whitespace and punctuation lightly for deterministic quote verification.
 */
export function normalizeTextForQuoteMatch(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\p{L}\p{N}'"]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
