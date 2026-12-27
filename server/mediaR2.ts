import type { MediaStorageAdapter } from "./mediaAdapter";
import { normalizeStorageKey } from "./mediaValidation";

export interface R2ObjectLike {
  size: number;
  httpMetadata?: {
    contentType?: string;
  };
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>;
  get(
    key: string,
    options?: {
      range?: { offset?: number; length?: number };
    }
  ): Promise<R2ObjectBodyLike | null>;
  put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string,
    options?: {
      httpMetadata?: { contentType?: string };
    }
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

export function createR2MediaStorageAdapter(bucket: R2BucketLike): MediaStorageAdapter {
  return {
    kind: "r2",
    async head(storageKey: string) {
      const normalized = normalizeStorageKey(storageKey);
      const obj = await bucket.head(normalized);
      if (!obj) return null;
      return {
        size: obj.size,
        contentType: obj.httpMetadata?.contentType,
      };
    },
    async readHeader(storageKey: string, maxBytes = 32) {
      const normalized = normalizeStorageKey(storageKey);
      const obj = await bucket.get(normalized, {
        range: { offset: 0, length: Math.max(12, maxBytes) },
      });
      if (!obj) return null;
      const buf = await obj.arrayBuffer();
      return new Uint8Array(buf);
    },
    async getRange(storageKey: string, range?: { offset?: number; length?: number }) {
      const normalized = normalizeStorageKey(storageKey);
      const obj = await bucket.get(
        normalized,
        range ? { range } : undefined
      );
      if (!obj) return null;
      return {
        body: obj.body,
        size: obj.size,
        contentType: obj.httpMetadata?.contentType,
      };
    },
    async put(storageKey: string, data, contentType: string) {
      const normalized = normalizeStorageKey(storageKey);
      await bucket.put(normalized, data, {
        httpMetadata: { contentType },
      });
    },
    async delete(storageKey: string) {
      try {
        const normalized = normalizeStorageKey(storageKey);
        await bucket.delete(normalized);
      } catch {
        // Ignore missing/invalid cleanup keys
      }
    },
  };
}
