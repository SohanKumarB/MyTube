import { nanoid } from "nanoid";
import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { ENV } from "./_core/env";

export type MediaKind = "video" | "image";
export type MediaBucket = "videos" | "thumbnails" | "avatars" | "banners";

const STORAGE_KEY_REGEX =
  /^(videos|thumbnails|avatars|banners)\/[a-zA-Z0-9_-]+\.(mp4|webm|mov|ogv|ogg|png|jpg|jpeg|webp)$/;

const MIME_MAP: Record<string, { kind: MediaKind; ext: string; mime: string }> = {
  "video/mp4": { kind: "video", ext: "mp4", mime: "video/mp4" },
  "video/quicktime": { kind: "video", ext: "mov", mime: "video/quicktime" },
  "video/webm": { kind: "video", ext: "webm", mime: "video/webm" },
  "video/ogg": { kind: "video", ext: "ogv", mime: "video/ogg" },
  "image/png": { kind: "image", ext: "png", mime: "image/png" },
  "image/jpeg": { kind: "image", ext: "jpg", mime: "image/jpeg" },
  "image/webp": { kind: "image", ext: "webp", mime: "image/webp" },
};

const EXT_TO_MIME: Record<string, string> = {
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
    this.statusCode = statusCode;
  }
}

export function getMediaStorageRoot(): string {
  const configured = ENV.mediaStorageDir.trim() || "./storage/media";
  return path.isAbsolute(configured)
    ? path.resolve(configured)
    : path.resolve(process.cwd(), configured);
}

export function ensureMediaDirectories(root: string = getMediaStorageRoot()): void {
  for (const sub of ["videos", "thumbnails", "avatars", "banners", "tmp"]) {
    const dir = path.join(root, sub);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export function resolveSafeStoragePath(
  storageKey: string,
  root: string = getMediaStorageRoot()
): string {
  if (!storageKey || storageKey.includes("\0") || storageKey.includes("\\")) {
    throw new MediaValidationError("Invalid storage key.", 400);
  }
  const normalized = storageKey.replace(/^\/+/, "");
  if (!STORAGE_KEY_REGEX.test(normalized)) {
    throw new MediaValidationError("Invalid media storage key format.", 400);
  }
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, normalized);
  if (!resolved.startsWith(resolvedRoot + path.sep)) {
    throw new MediaValidationError("Path traversal attempt blocked.", 400);
  }
  return resolved;
}

export function getMimeFromStorageKey(storageKey: string): string {
  const ext = path.extname(storageKey).slice(1).toLowerCase();
  return EXT_TO_MIME[ext] ?? "application/octet-stream";
}

export function detectMagicSignature(
  header: Buffer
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
  if (
    header.subarray(0, 4).toString("ascii") === "RIFF" &&
    header.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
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
  if (header.subarray(0, 4).toString("ascii") === "OggS") {
    return { kind: "video", mime: "video/ogg", ext: "ogv" };
  }

  // ISO BMFF (MP4 / QuickTime MOV): ....ftyp
  if (header.subarray(4, 8).toString("ascii") === "ftyp") {
    const majorBrand = header.subarray(8, 12).toString("ascii");
    if (majorBrand === "qt  ") {
      return { kind: "video", mime: "video/quicktime", ext: "mov" };
    }
    // Reject image-only HEIF/AVIF brands disguised as video
    if (["avif", "avis", "heic", "heix", "mif1"].includes(majorBrand)) {
      return null;
    }
    return { kind: "video", mime: "video/mp4", ext: "mp4" };
  }

  return null;
}

export async function validateMediaFileHeader(
  filePath: string,
  expectedKind: MediaKind,
  declaredMimeRaw: string | undefined
): Promise<{ mimeType: string; ext: string }> {
  const declaredMime = (declaredMimeRaw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (declaredMime && declaredMime !== "application/octet-stream") {
    const allowed = MIME_MAP[declaredMime];
    if (!allowed || allowed.kind !== expectedKind) {
      throw new MediaValidationError(`Unsupported ${expectedKind} MIME type: ${declaredMime}`, 415);
    }
  }

  const fd = await fs.promises.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(32);
    const { bytesRead } = await fd.read(buffer, 0, 32, 0);
    const detected = detectMagicSignature(buffer.subarray(0, bytesRead));
    if (!detected || detected.kind !== expectedKind) {
      throw new MediaValidationError(
        `Invalid or unrecognized ${expectedKind} file signature.`,
        400
      );
    }

    // Ensure declared MIME is compatible with detected container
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
  } finally {
    await fd.close();
  }
}

export async function saveStreamToMediaStorage(
  inputStream: Readable,
  options: {
    kind: MediaKind;
    bucket: MediaBucket;
    declaredMime?: string;
    maxBytes: number;
  }
): Promise<{
  storageKey: string;
  filePath: string;
  mimeType: string;
  fileSizeBytes: number;
}> {
  const root = getMediaStorageRoot();
  ensureMediaDirectories(root);

  const tmpPath = path.join(root, "tmp", `upload-${nanoid(16)}.part`);
  let totalBytes = 0;
  let abortedForSize = false;

  await new Promise<void>((resolve, reject) => {
    const writeStream = fs.createWriteStream(tmpPath, { flags: "wx" });

    const cleanupError = (err: unknown, drainInput = false) => {
      if (drainInput) {
        inputStream.unpipe(writeStream);
        inputStream.resume();
      } else {
        inputStream.destroy();
      }
      writeStream.destroy();
      fs.promises.unlink(tmpPath).catch(() => {});
      reject(err);
    };

    inputStream.on("data", (chunk: Buffer | string) => {
      if (abortedForSize) return;
      const len = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
      totalBytes += len;
      if (totalBytes > options.maxBytes) {
        abortedForSize = true;
        cleanupError(
          new MediaValidationError(
            `File exceeds maximum allowed size (${Math.round(options.maxBytes / (1024 * 1024))} MB).`,
            413
          ),
          true
        );
      }
    });

    inputStream.on("error", (err) => {
      if (!abortedForSize) cleanupError(err);
    });
    writeStream.on("error", (err) => {
      if (!abortedForSize) cleanupError(err);
    });
    writeStream.on("finish", () => {
      if (!abortedForSize) resolve();
    });

    inputStream.pipe(writeStream);
  });

  if (totalBytes === 0) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw new MediaValidationError("Uploaded file is empty.", 400);
  }

  try {
    const { mimeType, ext } = await validateMediaFileHeader(
      tmpPath,
      options.kind,
      options.declaredMime
    );
    const storageKey = `${options.bucket}/${nanoid(16)}.${ext}`;
    const finalPath = resolveSafeStoragePath(storageKey, root);
    await fs.promises.rename(tmpPath, finalPath);
    return {
      storageKey,
      filePath: finalPath,
      mimeType,
      fileSizeBytes: totalBytes,
    };
  } catch (error) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export async function deleteMediaFile(storageKey: string | null | undefined): Promise<void> {
  if (!storageKey) return;
  try {
    const fullPath = resolveSafeStoragePath(storageKey);
    await fs.promises.unlink(fullPath);
  } catch {
    // Ignore missing or invalid keys on cleanup
  }
}

export async function cleanupStaleTempUploads(
  maxAgeMs: number = 60 * 60 * 1000,
  root: string = getMediaStorageRoot()
): Promise<number> {
  const tmpDir = path.join(path.resolve(root), "tmp");
  if (!fs.existsSync(tmpDir)) return 0;

  let removed = 0;
  const cutoff = Date.now() - maxAgeMs;
  const entries = await fs.promises.readdir(tmpDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith("upload-")) continue;
    const fullPath = path.join(tmpDir, entry.name);
    try {
      const stat = await fs.promises.stat(fullPath);
      if (stat.mtimeMs <= cutoff) {
        await fs.promises.unlink(fullPath);
        removed += 1;
      }
    } catch {
      // ignore concurrent unlink
    }
  }
  return removed;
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
