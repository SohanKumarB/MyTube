export type MediaKind = "video" | "image";
export type MediaBucket = "videos" | "thumbnails" | "avatars" | "banners";

export const STORAGE_KEY_REGEX =
  /^(videos|thumbnails|avatars|banners)\/[a-zA-Z0-9_-]+\.(mp4|webm|mov|ogv|ogg|png|jpg|jpeg|webp)$/;

export const MIME_MAP: Record<string, { kind: MediaKind; ext: string; mime: string }> = {
  "video/mp4": { kind: "video", ext: "mp4", mime: "video/mp4" },
  "video/quicktime": { kind: "video", ext: "mov", mime: "video/quicktime" },
  "video/webm": { kind: "video", ext: "webm", mime: "video/webm" },
  "video/ogg": { kind: "video", ext: "ogv", mime: "video/ogg" },
  "image/png": { kind: "image", ext: "png", mime: "image/png" },
  "image/jpeg": { kind: "image", ext: "jpg", mime: "image/jpeg" },
  "image/webp": { kind: "image", ext: "webp", mime: "image/webp" },
};

export const EXT_TO_MIME: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ogv: "video/ogg",
  ogg: "video/ogg",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

const ALLOWED_STREAM_MIMES = new Set(Object.values(EXT_TO_MIME));

export function isAllowedMediaMime(mime: string | null | undefined): mime is string {
  if (!mime) return false;
  return ALLOWED_STREAM_MIMES.has(mime.trim().toLowerCase());
}

export class MediaValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "MediaValidationError";
    this.statusCode = statusCode;
  }
}

export function normalizeStorageKey(storageKey: string): string {
  if (!storageKey || storageKey.includes("\0") || storageKey.includes("\\")) {
    throw new MediaValidationError("Invalid storage key.", 400);
  }
  const normalized = storageKey.replace(/^\/+/, "");
  if (!STORAGE_KEY_REGEX.test(normalized)) {
    throw new MediaValidationError("Invalid media storage key format.", 400);
  }
  return normalized;
}

export function getMimeFromStorageKey(storageKey: string): string {
  const normalized = storageKey.trim();
  const lastDot = normalized.lastIndexOf(".");
  const ext = lastDot >= 0 ? normalized.slice(lastDot + 1).toLowerCase() : "";
  return EXT_TO_MIME[ext] ?? "application/octet-stream";
}

export function getDefaultExtensionForMime(
  declaredMimeRaw: string | undefined,
  expectedKind: MediaKind
): string {
  const normalized = (declaredMimeRaw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized && normalized !== "application/octet-stream") {
    const info = MIME_MAP[normalized];
    if (!info || info.kind !== expectedKind) {
      throw new MediaValidationError(`Unsupported ${expectedKind} MIME type: ${normalized}`, 415);
    }
    return info.ext;
  }
  return expectedKind === "video" ? "mp4" : "jpg";
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  const limit = Math.min(end, bytes.length);
  for (let i = start; i < limit; i += 1) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

export function detectMagicSignature(
  header: Uint8Array
): { kind: MediaKind; mime: string; ext: string } | null {
  if (header.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return { kind: "image", mime: "image/png", ext: "png" };
  }

  // JPEG: FF D8 FF
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  }

  // WEBP: RIFF....WEBP
  if (readAscii(header, 0, 4) === "RIFF" && readAscii(header, 8, 12) === "WEBP") {
    return { kind: "image", mime: "image/webp", ext: "webp" };
  }

  // WebM / Matroska EBML: 1A 45 DF A3
  if (
    header[0] === 0x1a &&
    header[1] === 0x45 &&
    header[2] === 0xdf &&
    header[3] === 0xa3
  ) {
    return { kind: "video", mime: "video/webm", ext: "webm" };
  }

  // Ogg: OggS
  if (readAscii(header, 0, 4) === "OggS") {
    return { kind: "video", mime: "video/ogg", ext: "ogv" };
  }

  // ISO BMFF (MP4 / QuickTime MOV): ....ftyp
  if (readAscii(header, 4, 8) === "ftyp") {
    const majorBrand = readAscii(header, 8, 12);
    if (majorBrand === "qt  ") {
      return { kind: "video", mime: "video/quicktime", ext: "mov" };
    }
    if (["avif", "avis", "heic", "heix", "mif1"].includes(majorBrand)) {
      return null;
    }
    return { kind: "video", mime: "video/mp4", ext: "mp4" };
  }

  return null;
}

export function validateMagicHeaderBytes(
  headerBytes: Uint8Array,
  expectedKind: MediaKind,
  declaredMimeRaw?: string
): { mimeType: string; ext: string } {
  const declaredMime = (declaredMimeRaw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (declaredMime && declaredMime !== "application/octet-stream") {
    const allowed = MIME_MAP[declaredMime];
    if (!allowed || allowed.kind !== expectedKind) {
      throw new MediaValidationError(`Unsupported ${expectedKind} MIME type: ${declaredMime}`, 415);
    }
  }

  const detected = detectMagicSignature(headerBytes);
  if (!detected || detected.kind !== expectedKind) {
    throw new MediaValidationError(
      `Invalid or unrecognized ${expectedKind} file signature.`,
      400
    );
  }

  if (declaredMime && declaredMime !== "application/octet-stream") {
    const compatibleMp4 =
      (declaredMime === "video/mp4" || declaredMime === "video/quicktime") &&
      (detected.mime === "video/mp4" || detected.mime === "video/quicktime");
    if (!compatibleMp4 && declaredMime !== detected.mime) {
      throw new MediaValidationError(
        `File signature (${detected.mime}) does not match Content-Type (${declaredMime}).`,
        400
      );
    }
  }

  return { mimeType: detected.mime, ext: detected.ext };
}

export type ParsedByteRange =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "range"; start: number; end: number };

export function parseByteRange(
  rangeHeader: string | undefined,
  fileSize: number
): ParsedByteRange {
  if (!rangeHeader) return { kind: "none" };
  if (fileSize <= 0) return { kind: "invalid" };

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { kind: "invalid" };

  const [, startStr, endStr] = match;
  if (startStr === "" && endStr === "") return { kind: "invalid" };

  if (startStr === "") {
    const suffixLength = Number(endStr);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return { kind: "invalid" };
    const start = Math.max(0, fileSize - suffixLength);
    return { kind: "range", start, end: fileSize - 1 };
  }

  const start = Number(startStr);
  const end = endStr === "" ? fileSize - 1 : Math.min(fileSize - 1, Number(endStr));

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start >= fileSize ||
    end < start
  ) {
    return { kind: "invalid" };
  }

  return { kind: "range", start, end };
}
