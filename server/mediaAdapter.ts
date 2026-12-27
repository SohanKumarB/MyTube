import { AsyncLocalStorage } from "node:async_hooks";
import {
  MediaValidationError,
  normalizeStorageKey,
  validateMagicHeaderBytes,
  type MediaKind,
} from "./mediaValidation";

export interface MediaHeadResult {
  size: number;
  contentType?: string;
}

export interface MediaStreamResult {
  body: ReadableStream<Uint8Array>;
  size: number;
  contentType?: string;
}

export interface MediaStorageAdapter {
  readonly kind: "node-fs" | "r2";
  head(storageKey: string): Promise<MediaHeadResult | null>;
  readHeader(storageKey: string, maxBytes?: number): Promise<Uint8Array | null>;
  getRange(
    storageKey: string,
    range?: { offset?: number; length?: number }
  ): Promise<MediaStreamResult | null>;
  put(
    storageKey: string,
    data: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView,
    contentType: string
  ): Promise<void>;
  delete(storageKey: string): Promise<void>;
}

const scopedMediaStorage = new AsyncLocalStorage<MediaStorageAdapter>();
let defaultMediaStorageAdapter: MediaStorageAdapter | null = null;

export function registerDefaultMediaStorageAdapter(adapter: MediaStorageAdapter): void {
  defaultMediaStorageAdapter = adapter;
}

export function runWithMediaStorage<T>(adapter: MediaStorageAdapter, fn: () => T): T {
  return scopedMediaStorage.run(adapter, fn);
}

export function resolveMediaStorage(override?: MediaStorageAdapter): MediaStorageAdapter {
  if (override) return override;
  const scoped = scopedMediaStorage.getStore();
  if (scoped) return scoped;
  if (!defaultMediaStorageAdapter) {
    throw new Error("Media storage adapter is not initialized.");
  }
  return defaultMediaStorageAdapter;
}

export async function inspectAndValidateMediaObject(
  adapter: MediaStorageAdapter,
  storageKey: string,
  expectedKind: MediaKind,
  declaredMime?: string
): Promise<{ mimeType: string; ext: string; fileSizeBytes: number }> {
  const normalizedKey = normalizeStorageKey(storageKey);
  const head = await adapter.head(normalizedKey);
  if (!head || head.size <= 0) {
    throw new MediaValidationError("Uploaded media file was not found.", 400);
  }
  const headerBytes = await adapter.readHeader(normalizedKey, 32);
  if (!headerBytes || headerBytes.length < 12) {
    throw new MediaValidationError(`Invalid or unrecognized ${expectedKind} file signature.`, 400);
  }
  const validated = validateMagicHeaderBytes(headerBytes, expectedKind, declaredMime);
  return {
    mimeType: validated.mimeType,
    ext: validated.ext,
    fileSizeBytes: head.size,
  };
}
