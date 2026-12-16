import crypto from "node:crypto";
import type { TranscriptSourceType } from "../drizzle/schema";

export const MAX_TRANSCRIPT_BYTES = 512 * 1024; // 512 KB
export const MAX_TRANSCRIPT_CUES = 15_000;
export const MAX_CUE_TEXT_CHARS = 1_000;
export const MAX_TRANSCRIPT_TEXT_CHARS = 300_000;
export const MAX_TRANSCRIPT_DURATION_MS = 12 * 60 * 60 * 1000; // 12 hours
export const VIDEO_DURATION_GRACE_MS = 5_000;

export type TranscriptInputFormat = "vtt" | "srt" | "text";

export interface ParsedTranscriptSegment {
  cueIndex: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface ParsedTranscriptResult {
  sourceType: Extract<TranscriptSourceType, "creator_vtt" | "creator_srt" | "creator_text">;
  language: string;
  hasTimestamps: boolean;
  cueCount: number;
  wordCount: number;
  contentHash: string;
  fullText: string;
  vttText: string | null;
  segments: ParsedTranscriptSegment[];
}

export class TranscriptValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptValidationError";
  }
}

const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      if (Number.isInteger(code) && code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return code === 127 ? "" : String.fromCodePoint(code);
      }
      return full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      if (Number.isInteger(code) && code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return code === 127 ? "" : String.fromCodePoint(code);
      }
      return full;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named !== undefined ? named : full;
  });
}

function isTagStartChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[a-zA-Z/?!]/.test(ch);
}

function stripTagsOnce(raw: string): string {
  let out = "";
  let i = 0;
  const len = raw.length;

  while (i < len) {
    const ch = raw[i]!;
    if (ch === "<") {
      const next = raw[i + 1];
      const looksLikeTimestampTag =
        next !== undefined && /\d/.test(next) && raw.slice(i + 1, i + 20).includes(":");
      if (isTagStartChar(next) || looksLikeTimestampTag) {
        let j = i + 1;
        let quote: "'" | '"' | null = null;
        let tagName = "";
        let readingName = true;
        let nestedTagIndex = -1;

        while (j < len) {
          const c = raw[j]!;
          if (quote) {
            if (c === quote) quote = null;
          } else {
            if (c === "'" || c === '"') {
              quote = c;
            } else if (c === "<" && isTagStartChar(raw[j + 1])) {
              nestedTagIndex = j;
              break;
            } else if (c === ">") {
              break;
            } else if (readingName) {
              if (/[\s/]/.test(c)) {
                if (tagName.length > 0) readingName = false;
              } else {
                tagName += c.toLowerCase();
              }
            }
          }
          j += 1;
        }

        if (nestedTagIndex !== -1) {
          out += raw.slice(i, nestedTagIndex);
          i = nestedTagIndex;
          continue;
        }

        // Unclosed malformed tag: drop the remainder defensively
        if (j >= len) {
          break;
        }

        // If <script> or <style>, consume until matching closing tag so inline script text is dropped
        if (tagName === "script" || tagName === "style") {
          const closeMarker = `</${tagName}`;
          const restLower = raw.slice(j + 1).toLowerCase();
          const closeIdx = restLower.indexOf(closeMarker);
          if (closeIdx === -1) {
            break;
          }
          const afterClose = raw.indexOf(">", j + 1 + closeIdx);
          if (afterClose === -1) {
            break;
          }
          i = afterClose + 1;
          continue;
        }

        // Preserve word separation if stripping a tag sits between word characters
        if (
          out.length > 0 &&
          !/\s/.test(out[out.length - 1]!) &&
          j + 1 < len &&
          !/\s/.test(raw[j + 1]!)
        ) {
          out += " ";
        }
        i = j + 1;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Deterministic state-machine sanitizer that strips HTML and WebVTT inline cue tags
 * (including quoted attributes, nested/malformed <script>/<style> blocks, and inline
 * <HH:MM:SS.mmm> timestamps) without regex-only tag stripping vulnerabilities.
 */
export function sanitizeCueText(raw: string): string {
  let stripped = raw;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = stripTagsOnce(stripped);
    if (next === stripped) break;
    stripped = next;
  }

  const decoded = decodeHtmlEntities(stripped);
  return decoded
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .trim();
}

function escapeVttText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function formatVttTimestamp(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1_000);
  const millis = safe % 1_000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

function parseTimestampToMs(raw: string, allowCommaMillis: boolean): number | null {
  const trimmed = raw.trim();
  const pattern = allowCommaMillis
    ? /^(?:(\d{1,3}):)?(\d{2}):(\d{2})[.,](\d{3})$/
    : /^(?:(\d{1,3}):)?(\d{2}):(\d{2})\.(\d{3})$/;
  const match = pattern.exec(trimmed);
  if (!match) return null;

  const hours = match[1] !== undefined ? Number.parseInt(match[1], 10) : 0;
  const minutes = Number.parseInt(match[2]!, 10);
  const seconds = Number.parseInt(match[3]!, 10);
  const millis = Number.parseInt(match[4]!, 10);

  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds) ||
    !Number.isFinite(millis)
  ) {
    return null;
  }
  if (hours < 0 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
    return null;
  }

  const totalMs = hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + millis;
  if (totalMs < 0 || totalMs > MAX_TRANSCRIPT_DURATION_MS) {
    return null;
  }
  return totalMs;
}

function parseTimingLine(
  line: string,
  allowCommaMillis: boolean
): { startMs: number; endMs: number } | null {
  const arrowIdx = line.indexOf("-->");
  if (arrowIdx === -1) return null;

  const leftPart = line.slice(0, arrowIdx).trim();
  const rightTokens = line.slice(arrowIdx + 3).trim().split(/\s+/);
  const rightPart = rightTokens[0] ?? "";
  if (!leftPart || !rightPart) return null;

  const startMs = parseTimestampToMs(leftPart, allowCommaMillis);
  const endMs = parseTimestampToMs(rightPart, allowCommaMillis);
  if (startMs === null || endMs === null) return null;
  if (endMs <= startMs) return null;

  return { startMs, endMs };
}

function normalizeAndValidateRawInput(rawContent: string): string {
  if (typeof rawContent !== "string") {
    throw new TranscriptValidationError("Transcript content must be UTF-8 text.");
  }

  const byteLen = Buffer.byteLength(rawContent, "utf8");
  if (byteLen === 0) {
    throw new TranscriptValidationError("Transcript content cannot be empty.");
  }
  if (byteLen > MAX_TRANSCRIPT_BYTES) {
    throw new TranscriptValidationError(
      `Transcript exceeds the ${Math.floor(MAX_TRANSCRIPT_BYTES / 1024)} KB maximum size.`
    );
  }

  if (rawContent.includes("\uFFFD")) {
    throw new TranscriptValidationError(
      "Transcript contains invalid UTF-8 sequences. Please save the file as UTF-8 and retry."
    );
  }

  const withoutBom = rawContent.startsWith("\uFEFF") ? rawContent.slice(1) : rawContent;
  const normalized = withoutBom.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  if (CONTROL_CHAR_REGEX.test(normalized)) {
    throw new TranscriptValidationError("Transcript contains unsupported control characters.");
  }

  if (normalized.trim().length === 0) {
    throw new TranscriptValidationError("Transcript content cannot be empty.");
  }

  return normalized;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function validateTimingAgainstLimits(
  startMs: number,
  endMs: number,
  prevStartMs: number,
  videoDurationSeconds: number,
  cueLabel: string
): void {
  if (endMs > MAX_TRANSCRIPT_DURATION_MS) {
    throw new TranscriptValidationError(
      `${cueLabel}: cue end time exceeds the 12-hour maximum allowed duration.`
    );
  }
  if (startMs < prevStartMs) {
    throw new TranscriptValidationError(
      `${cueLabel}: cue timestamps must appear in non-decreasing chronological order.`
    );
  }
  if (videoDurationSeconds > 0) {
    const limitMs = Math.min(
      MAX_TRANSCRIPT_DURATION_MS,
      videoDurationSeconds * 1_000 + VIDEO_DURATION_GRACE_MS
    );
    if (endMs > limitMs) {
      throw new TranscriptValidationError(
        `${cueLabel}: cue timestamp (${formatVttTimestamp(endMs)}) exceeds video duration.`
      );
    }
  }
}

export function normalizeLanguageCode(raw?: string): string {
  const candidate = (raw ?? "en").trim();
  if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(candidate)) {
    throw new TranscriptValidationError(
      "Invalid caption language code (expected BCP-47 short tag such as 'en' or 'en-US')."
    );
  }
  const parts = candidate.split("-");
  return parts.length === 1
    ? parts[0]!.toLowerCase()
    : `${parts[0]!.toLowerCase()}-${parts[1]!}`;
}

export function parseAndNormalizeTranscript(params: {
  format: TranscriptInputFormat;
  content: string;
  language?: string;
  videoDurationSeconds?: number;
}): ParsedTranscriptResult {
  const language = normalizeLanguageCode(params.language);
  const videoDurationSeconds =
    typeof params.videoDurationSeconds === "number" &&
    Number.isFinite(params.videoDurationSeconds) &&
    params.videoDurationSeconds > 0
      ? Math.floor(params.videoDurationSeconds)
      : 0;
  const normalized = normalizeAndValidateRawInput(params.content);

  if (params.format === "text") {
    const cleanText = sanitizeCueText(normalized);
    if (!cleanText) {
      throw new TranscriptValidationError("Transcript text cannot be empty.");
    }
    if (cleanText.length > MAX_TRANSCRIPT_TEXT_CHARS) {
      throw new TranscriptValidationError(
        `Transcript text cannot exceed ${MAX_TRANSCRIPT_TEXT_CHARS.toLocaleString()} characters.`
      );
    }
    const wordCount = countWords(cleanText);
    if (wordCount === 0) {
      throw new TranscriptValidationError("Transcript text cannot be empty.");
    }
    const contentHash = crypto
      .createHash("sha256")
      .update(`creator_text|${language}|${cleanText}`)
      .digest("hex");

    return {
      sourceType: "creator_text",
      language,
      hasTimestamps: false,
      cueCount: 0,
      wordCount,
      contentHash,
      fullText: cleanText,
      vttText: null,
      segments: [],
    };
  }

  const lines = normalized.split("\n");
  let startIdx = 0;

  if (params.format === "vtt") {
    while (startIdx < lines.length && lines[startIdx]!.trim() === "") {
      startIdx += 1;
    }
    const header = lines[startIdx]?.trim() ?? "";
    if (!(header === "WEBVTT" || header.startsWith("WEBVTT ") || header.startsWith("WEBVTT\t"))) {
      throw new TranscriptValidationError("Invalid WebVTT file: missing WEBVTT header on first line.");
    }
    startIdx += 1;
  }

  // Split remaining content into blank-line-delimited blocks
  const blocks: Array<{ startLine: number; lines: string[] }> = [];
  let currentBlock: string[] = [];
  let currentBlockStart = startIdx + 1;

  for (let i = startIdx; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.trim() === "") {
      if (currentBlock.length > 0) {
        blocks.push({ startLine: currentBlockStart, lines: currentBlock });
        currentBlock = [];
      }
      currentBlockStart = i + 2;
    } else {
      if (currentBlock.length === 0) currentBlockStart = i + 1;
      currentBlock.push(line);
    }
  }
  if (currentBlock.length > 0) {
    blocks.push({ startLine: currentBlockStart, lines: currentBlock });
  }

  const segments: ParsedTranscriptSegment[] = [];
  let prevStartMs = 0;
  let totalTextChars = 0;

  for (const block of blocks) {
    const first = block.lines[0]?.trim() ?? "";

    if (params.format === "vtt") {
      if (
        first === "NOTE" ||
        first.startsWith("NOTE ") ||
        first.startsWith("NOTE\t") ||
        first === "STYLE" ||
        first.startsWith("STYLE ") ||
        first === "REGION" ||
        first.startsWith("REGION ")
      ) {
        continue;
      }
    }

    let timingLineIdx = -1;
    for (let idx = 0; idx < block.lines.length; idx += 1) {
      if (block.lines[idx]!.includes("-->")) {
        timingLineIdx = idx;
        break;
      }
    }

    if (timingLineIdx === -1) {
      throw new TranscriptValidationError(
        `Block at line ${block.startLine} is missing a valid timestamp range (-->).`
      );
    }

    if (params.format === "srt") {
      if (timingLineIdx !== 1 || !/^\d+$/.test(first)) {
        throw new TranscriptValidationError(
          `SRT cue at line ${block.startLine} must begin with a numeric sequence index followed by a timestamp line.`
        );
      }
    } else if (timingLineIdx > 1) {
      throw new TranscriptValidationError(
        `WebVTT cue at line ${block.startLine} has unexpected lines before the timestamp.`
      );
    }

    const timing = parseTimingLine(block.lines[timingLineIdx]!, params.format === "srt");
    if (!timing) {
      throw new TranscriptValidationError(
        `Invalid timestamp range at line ${block.startLine + timingLineIdx}.`
      );
    }

    const cueLabel = `Line ${block.startLine + timingLineIdx}`;
    validateTimingAgainstLimits(
      timing.startMs,
      timing.endMs,
      prevStartMs,
      videoDurationSeconds,
      cueLabel
    );

    const rawCueBody = block.lines.slice(timingLineIdx + 1).join("\n");
    const cleanCueText = sanitizeCueText(rawCueBody);
    if (!cleanCueText) {
      continue;
    }

    if (cleanCueText.length > MAX_CUE_TEXT_CHARS) {
      throw new TranscriptValidationError(
        `${cueLabel}: cue text exceeds ${MAX_CUE_TEXT_CHARS} characters.`
      );
    }

    if (segments.length >= MAX_TRANSCRIPT_CUES) {
      throw new TranscriptValidationError(
        `Transcript exceeds the ${MAX_TRANSCRIPT_CUES.toLocaleString()} cue limit.`
      );
    }

    totalTextChars += cleanCueText.length;
    if (totalTextChars > MAX_TRANSCRIPT_TEXT_CHARS) {
      throw new TranscriptValidationError(
        `Transcript text exceeds the ${MAX_TRANSCRIPT_TEXT_CHARS.toLocaleString()} character limit.`
      );
    }

    prevStartMs = timing.startMs;
    segments.push({
      cueIndex: segments.length,
      startMs: timing.startMs,
      endMs: timing.endMs,
      text: cleanCueText,
    });
  }

  if (segments.length === 0) {
    throw new TranscriptValidationError("Transcript contains no valid caption cues.");
  }

  const fullText = segments.map((s) => s.text).join("\n");
  const wordCount = countWords(fullText);
  const canonicalCues = segments
    .map(
      (s) =>
        `${formatVttTimestamp(s.startMs)} --> ${formatVttTimestamp(s.endMs)}\n${escapeVttText(s.text)}`
    )
    .join("\n\n");
  const vttText = `WEBVTT\n\n${canonicalCues}\n`;

  const sourceType = params.format === "vtt" ? "creator_vtt" : "creator_srt";
  const contentHash = crypto
    .createHash("sha256")
    .update(`${sourceType}|${language}|${vttText}`)
    .digest("hex");

  return {
    sourceType,
    language,
    hasTimestamps: true,
    cueCount: segments.length,
    wordCount,
    contentHash,
    fullText,
    vttText,
    segments,
  };
}
