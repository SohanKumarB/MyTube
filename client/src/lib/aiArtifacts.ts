export const AI_ARTIFACT_TYPES = ["summary", "chapters", "learning_notes"] as const;
export type AiArtifactType = (typeof AI_ARTIFACT_TYPES)[number];

export const AI_ARTIFACT_STATUSES = [
  "ready",
  "insufficient_context",
  "skipped_no_timestamps",
] as const;
export type AiArtifactStatus = (typeof AI_ARTIFACT_STATUSES)[number];

export const AI_JOB_STATUSES = [
  "queued",
  "processing",
  "completed",
  "failed",
  "cancelled",
] as const;
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];

export interface SummaryArtifactPayload {
  insufficientContext: boolean;
  insufficientReason?: string;
  overview: string;
  keyTakeaways: string[];
  keyConcepts: string[];
}

export interface ChapterItem {
  startSeconds: number;
  title: string;
  summary?: string;
}

export interface ChaptersArtifactPayload {
  skippedNoTimestamps: boolean;
  skipReason?: string;
  chapters: ChapterItem[];
}

export interface LearningNoteConcept {
  term: string;
  definition: string;
  timestampSeconds?: number | null;
}

export interface LearningNotesArtifactPayload {
  insufficientContext: boolean;
  insufficientReason?: string;
  summaryParagraph: string;
  keyConcepts: LearningNoteConcept[];
  revisionPoints: string[];
  openQuestionsOrGaps: string[];
}

export type ArtifactParseResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export interface SnippetToken {
  text: string;
  highlighted: boolean;
}

export interface AiStatusPresentation {
  label: string;
  tone: "success" | "warning" | "danger" | "info" | "muted";
  description: string;
}

export interface AiJobStatusPresentation extends AiStatusPresentation {
  isActive: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readOptionalString(
  value: unknown
): { ok: true; value: string | undefined } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== "string") {
    return { ok: false };
  }
  const trimmed = value.trim();
  return { ok: true, value: trimmed.length > 0 ? trimmed : undefined };
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return null;
    const trimmed = entry.trim();
    if (trimmed.length > 0) {
      items.push(trimmed);
    }
  }
  return items;
}

/**
 * Safely validates and narrows a Summary artifact payload received from the backend.
 */
export function parseSummaryPayload(
  raw: unknown
): ArtifactParseResult<SummaryArtifactPayload> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "Summary payload must be an object." };
  }
  if (typeof raw.insufficientContext !== "boolean") {
    return { ok: false, error: "Summary payload is missing a valid insufficientContext flag." };
  }
  const insufficientReason = readOptionalString(raw.insufficientReason);
  if (!insufficientReason.ok) {
    return { ok: false, error: "Summary payload has an invalid insufficientReason value." };
  }
  const overview = readRequiredString(raw.overview);
  if (!overview) {
    return { ok: false, error: "Summary payload is missing overview text." };
  }
  const keyTakeaways = readStringArray(raw.keyTakeaways);
  if (!keyTakeaways) {
    return { ok: false, error: "Summary payload has invalid keyTakeaways." };
  }
  const keyConcepts = readStringArray(raw.keyConcepts);
  if (!keyConcepts) {
    return { ok: false, error: "Summary payload has invalid keyConcepts." };
  }

  return {
    ok: true,
    data: {
      insufficientContext: raw.insufficientContext,
      ...(insufficientReason.value !== undefined
        ? { insufficientReason: insufficientReason.value }
        : {}),
      overview,
      keyTakeaways,
      keyConcepts,
    },
  };
}

/**
 * Safely validates and narrows a Chapters artifact payload received from the backend.
 */
export function parseChaptersPayload(
  raw: unknown
): ArtifactParseResult<ChaptersArtifactPayload> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "Chapters payload must be an object." };
  }
  if (typeof raw.skippedNoTimestamps !== "boolean") {
    return { ok: false, error: "Chapters payload is missing skippedNoTimestamps." };
  }
  const skipReason = readOptionalString(raw.skipReason);
  if (!skipReason.ok) {
    return { ok: false, error: "Chapters payload has an invalid skipReason." };
  }
  if (!Array.isArray(raw.chapters)) {
    return { ok: false, error: "Chapters payload is missing a chapters array." };
  }

  const chapters: ChapterItem[] = [];
  for (const item of raw.chapters) {
    if (!isPlainRecord(item)) {
      return { ok: false, error: "Chapter item must be an object." };
    }
    if (
      typeof item.startSeconds !== "number" ||
      !Number.isFinite(item.startSeconds) ||
      item.startSeconds < 0
    ) {
      return { ok: false, error: "Chapter item has an invalid startSeconds timestamp." };
    }
    const title = readRequiredString(item.title);
    if (!title) {
      return { ok: false, error: "Chapter item is missing a title." };
    }
    const summary = readOptionalString(item.summary);
    if (!summary.ok) {
      return { ok: false, error: "Chapter item has an invalid summary value." };
    }

    chapters.push({
      startSeconds: Math.floor(item.startSeconds),
      title,
      ...(summary.value !== undefined ? { summary: summary.value } : {}),
    });
  }

  return {
    ok: true,
    data: {
      skippedNoTimestamps: raw.skippedNoTimestamps,
      ...(skipReason.value !== undefined ? { skipReason: skipReason.value } : {}),
      chapters,
    },
  };
}

/**
 * Safely validates and narrows a Learning Notes artifact payload received from the backend.
 */
export function parseLearningNotesPayload(
  raw: unknown
): ArtifactParseResult<LearningNotesArtifactPayload> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "Learning notes payload must be an object." };
  }
  if (typeof raw.insufficientContext !== "boolean") {
    return {
      ok: false,
      error: "Learning notes payload is missing a valid insufficientContext flag.",
    };
  }
  const insufficientReason = readOptionalString(raw.insufficientReason);
  if (!insufficientReason.ok) {
    return { ok: false, error: "Learning notes payload has an invalid insufficientReason." };
  }
  const summaryParagraph = readRequiredString(raw.summaryParagraph);
  if (!summaryParagraph) {
    return { ok: false, error: "Learning notes payload is missing summaryParagraph." };
  }
  if (!Array.isArray(raw.keyConcepts)) {
    return { ok: false, error: "Learning notes payload has invalid keyConcepts." };
  }

  const keyConcepts: LearningNoteConcept[] = [];
  for (const entry of raw.keyConcepts) {
    if (!isPlainRecord(entry)) {
      return { ok: false, error: "Learning note concept must be an object." };
    }
    const term = readRequiredString(entry.term);
    const definition = readRequiredString(entry.definition);
    if (!term || !definition) {
      return { ok: false, error: "Learning note concept requires term and definition." };
    }

    let timestampSeconds: number | null | undefined;
    if (entry.timestampSeconds === undefined || entry.timestampSeconds === null) {
      timestampSeconds = entry.timestampSeconds;
    } else if (
      typeof entry.timestampSeconds === "number" &&
      Number.isInteger(entry.timestampSeconds) &&
      entry.timestampSeconds >= 0
    ) {
      timestampSeconds = entry.timestampSeconds;
    } else {
      return { ok: false, error: "Learning note concept has an invalid timestampSeconds." };
    }

    keyConcepts.push({
      term,
      definition,
      ...(entry.timestampSeconds !== undefined ? { timestampSeconds } : {}),
    });
  }

  const revisionPoints = readStringArray(raw.revisionPoints);
  if (!revisionPoints) {
    return { ok: false, error: "Learning notes payload has invalid revisionPoints." };
  }
  const openQuestionsOrGaps = readStringArray(raw.openQuestionsOrGaps);
  if (!openQuestionsOrGaps) {
    return { ok: false, error: "Learning notes payload has invalid openQuestionsOrGaps." };
  }

  return {
    ok: true,
    data: {
      insufficientContext: raw.insufficientContext,
      ...(insufficientReason.value !== undefined
        ? { insufficientReason: insufficientReason.value }
        : {}),
      summaryParagraph,
      keyConcepts,
      revisionPoints,
      openQuestionsOrGaps,
    },
  };
}

/**
 * Safely tokenizes FTS5 `[match]` snippets into plain React-renderable text segments.
 * Never interprets HTML; unmatched or nested brackets are preserved literally.
 */
export function tokenizeFtsSnippet(snippet: string | null | undefined): SnippetToken[] {
  if (typeof snippet !== "string" || snippet.length === 0) {
    return [];
  }

  const tokens: SnippetToken[] = [];
  const pushToken = (text: string, highlighted: boolean) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && !prev.highlighted && !highlighted) {
      prev.text += text;
      return;
    }
    tokens.push({ text, highlighted });
  };

  let cursor = 0;
  while (cursor < snippet.length) {
    const openIdx = snippet.indexOf("[", cursor);
    if (openIdx === -1) {
      pushToken(snippet.slice(cursor), false);
      break;
    }

    const closeIdx = snippet.indexOf("]", openIdx + 1);
    if (closeIdx === -1) {
      pushToken(snippet.slice(cursor), false);
      break;
    }

    const innerOpenIdx = snippet.indexOf("[", openIdx + 1);
    if (innerOpenIdx !== -1 && innerOpenIdx < closeIdx) {
      pushToken(snippet.slice(cursor, innerOpenIdx), false);
      cursor = innerOpenIdx;
      continue;
    }

    if (openIdx > cursor) {
      pushToken(snippet.slice(cursor, openIdx), false);
    }

    const inner = snippet.slice(openIdx + 1, closeIdx);
    if (inner.length === 0) {
      pushToken("[]", false);
    } else {
      pushToken(inner, true);
    }

    cursor = closeIdx + 1;
  }

  return tokens;
}

/**
 * Formats non-negative seconds into `M:SS` or `H:MM:SS` (`—` when invalid or negative).
 */
export function formatAiTimestamp(seconds: number | null | undefined): string {
  if (
    seconds === null ||
    seconds === undefined ||
    typeof seconds !== "number" ||
    !Number.isFinite(seconds) ||
    seconds < 0
  ) {
    return "—";
  }

  const safe = Math.floor(seconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function getAiArtifactLabel(type: AiArtifactType | string): string {
  switch (type) {
    case "summary":
      return "AI Summary";
    case "chapters":
      return "Chapters";
    case "learning_notes":
      return "Learning Notes";
    default:
      return "AI Artifact";
  }
}

export function describeAiArtifactStatus(
  status: AiArtifactStatus | string,
  options: { isStale?: boolean; publiclyVisible?: boolean } = {}
): AiStatusPresentation {
  if (options.isStale) {
    return {
      label: "Outdated",
      tone: "warning",
      description:
        "Generated for an earlier transcript version. Regenerate to update for viewers.",
    };
  }

  switch (status) {
    case "ready":
      return options.publiclyVisible === false
        ? {
            label: "Hidden from viewers",
            tone: "muted",
            description:
              "Ready, but hidden until external AI consent is active and video status is ready.",
          }
        : {
            label: "Ready",
            tone: "success",
            description: "Available and synced with the active transcript.",
          };
    case "insufficient_context":
      return {
        label: "Limited Context",
        tone: "warning",
        description: "Transcript had too little spoken content to extract detailed insights.",
      };
    case "skipped_no_timestamps":
      return {
        label: "Needs Timestamps",
        tone: "muted",
        description: "Automatic chapters require a timestamped .vtt or .srt transcript.",
      };
    default:
      return {
        label: "Unknown",
        tone: "muted",
        description: "Unrecognized artifact status.",
      };
  }
}

export function sanitizeUiErrorMessage(
  raw: string | null | undefined,
  maxLength = 220
): string | null {
  if (typeof raw !== "string") return null;
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;

  const redacted = collapsed
    .replace(/\bBearer\s+[A-Za-z0-9._\-+=]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted-key]")
    .replace(/\bAIza[A-Za-z0-9_-]{12,}\b/g, "[redacted-key]")
    .replace(/\b(api[_-]?key|token|secret|password)\s*[:=]\s*\S+/gi, "$1=[redacted]");

  if (redacted.length <= maxLength) {
    return redacted;
  }
  return `${redacted.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
}

export function describeAiJobStatus(
  status: AiJobStatus | string,
  errorMessage?: string | null
): AiJobStatusPresentation {
  const safeError = sanitizeUiErrorMessage(errorMessage);
  switch (status) {
    case "queued":
      return {
        label: "Queued",
        tone: "info",
        isActive: true,
        description: "Waiting in the background AI worker queue.",
      };
    case "processing":
      return {
        label: "Processing",
        tone: "info",
        isActive: true,
        description: "Generating structured insights from your consented transcript.",
      };
    case "completed":
      return {
        label: "Completed",
        tone: "success",
        isActive: false,
        description: "Generation completed successfully.",
      };
    case "failed":
      return {
        label: "Failed",
        tone: "danger",
        isActive: false,
        description: safeError || "AI generation failed. You can retry later.",
      };
    case "cancelled":
      return {
        label: "Cancelled",
        tone: "muted",
        isActive: false,
        description:
          safeError || "Cancelled after transcript replacement or consent revocation.",
      };
    default:
      return {
        label: "Unknown",
        tone: "muted",
        isActive: false,
        description: "Unrecognized job state.",
      };
  }
}

/**
 * Pure polling predicate: poll only when at least one AI job is queued or processing.
 */
export function shouldPollAiJobs(
  jobs: ReadonlyArray<{ status?: string | null }> | null | undefined
): boolean {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return false;
  }
  return jobs.some((job) => job?.status === "queued" || job?.status === "processing");
}
