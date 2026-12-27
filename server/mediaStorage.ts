import { nanoid } from "nanoid";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { ENV } from "./_core/env";
import {
  registerDefaultMediaStorageAdapter,
  type MediaStorageAdapter,
} from "./mediaAdapter";
import {
  detectMagicSignature,
  getMimeFromStorageKey,
  isAllowedMediaMime,
  MediaValidationError,
  normalizeStorageKey,
  parseByteRange,
  validateMagicHeaderBytes,
  type MediaBucket,
  type MediaKind,
  type ParsedByteRange,
} from "./mediaValidation";

export {
  detectMagicSignature,
  getMimeFromStorageKey,
  isAllowedMediaMime,
  MediaValidationError,
  parseByteRange,
  type MediaBucket,
  type MediaKind,
  type ParsedByteRange,
};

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
  const normalized = normalizeStorageKey(storageKey);
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, normalized);
  if (!resolved.startsWith(resolvedRoot + path.sep)) {
    throw new MediaValidationError("Path traversal attempt blocked.", 400);
  }
  return resolved;
}

export async function validateMediaFileHeader(
  filePath: string,
  expectedKind: MediaKind,
  declaredMimeRaw: string | undefined
): Promise<{ mimeType: string; ext: string }> {
  const fd = await fs.promises.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(32);
    const { bytesRead } = await fd.read(buffer, 0, 32, 0);
    return validateMagicHeaderBytes(buffer.subarray(0, bytesRead), expectedKind, declaredMimeRaw);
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

export function createNodeMediaStorageAdapter(
  rootOverride?: string
): MediaStorageAdapter {
  const resolveRoot = () => rootOverride ?? getMediaStorageRoot();
  return {
    kind: "node-fs",
    async head(storageKey: string) {
      try {
        const filePath = resolveSafeStoragePath(storageKey, resolveRoot());
        const stat = await fs.promises.stat(filePath);
        return {
          size: stat.size,
          contentType: getMimeFromStorageKey(storageKey),
        };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          return null;
        }
        throw err;
      }
    },
    async readHeader(storageKey: string, maxBytes = 32) {
      try {
        const filePath = resolveSafeStoragePath(storageKey, resolveRoot());
        const fd = await fs.promises.open(filePath, "r");
        try {
          const buf = Buffer.alloc(Math.max(12, maxBytes));
          const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
          return new Uint8Array(buf.subarray(0, bytesRead));
        } finally {
          await fd.close();
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          return null;
        }
        throw err;
      }
    },
    async getRange(storageKey: string, range?: { offset?: number; length?: number }) {
      try {
        const filePath = resolveSafeStoragePath(storageKey, resolveRoot());
        const stat = await fs.promises.stat(filePath);
        if (stat.size <= 0) {
          if (range && ((range.offset ?? 0) > 0 || (range.length ?? 0) > 0)) {
            return null;
          }
          const emptyStream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close();
            },
          });
          return {
            body: emptyStream,
            size: 0,
            contentType: getMimeFromStorageKey(storageKey),
          };
        }
        const start = range?.offset ?? 0;
        if (start < 0 || start >= stat.size) {
          return null;
        }
        const end =
          range?.length !== undefined
            ? Math.min(stat.size - 1, start + Math.max(0, range.length - 1))
            : stat.size - 1;
        if (end < start) {
          return null;
        }
        const nodeStream = fs.createReadStream(filePath, { start, end });
        const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
        return {
          body: webStream,
          size: stat.size,
          contentType: getMimeFromStorageKey(storageKey),
        };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          return null;
        }
        throw err;
      }
    },
    async put(storageKey: string, data) {
      const rootDir = resolveRoot();
      ensureMediaDirectories(rootDir);
      const filePath = resolveSafeStoragePath(storageKey, rootDir);
      if (data instanceof ReadableStream) {
        const reader = data.getReader();
        const chunks: Uint8Array[] = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) chunks.push(value);
        }
        await fs.promises.writeFile(filePath, Buffer.concat(chunks));
      } else if (ArrayBuffer.isView(data)) {
        await fs.promises.writeFile(
          filePath,
          Buffer.from(data.buffer, data.byteOffset, data.byteLength)
        );
      } else {
        await fs.promises.writeFile(filePath, Buffer.from(data));
      }
    },
    async delete(storageKey: string) {
      try {
        const fullPath = resolveSafeStoragePath(storageKey, resolveRoot());
        await fs.promises.unlink(fullPath);
      } catch {
        // Ignore missing or invalid keys
      }
    },
  };
}

registerDefaultMediaStorageAdapter(createNodeMediaStorageAdapter());
