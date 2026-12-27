import type { TranscriptSourceType } from "../drizzle/schema";

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
  const bitLenLo = (bytes.length * 8) >>> 0;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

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

  const byteLen = new TextEncoder().encode(rawContent).byteLength;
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
    const contentHash = sha256Hex(`creator_text|${language}|${cleanText}`);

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
  const contentHash = sha256Hex(`${sourceType}|${language}|${vttText}`);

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
