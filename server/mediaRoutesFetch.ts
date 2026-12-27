import { nanoid } from "nanoid";
import type { User } from "../drizzle/schema";
import { verifySameOriginMutationRequest } from "./_core/csrf";
import { readRuntimeEnv, type RuntimeEnvSource } from "./_core/env";
import {
  abortR2MultipartUpload,
  completeR2MultipartUpload,
  initiateR2MultipartUpload,
  isValidMultipartEtag,
  isValidMultipartUploadId,
  presignR2Url,
  resolveR2S3Config,
  sha256Hex,
} from "./_core/r2Presign";
import {
  checkRateLimitDistributed,
  RateLimiterUnavailableError,
} from "./_core/rateLimit";
import { sdk } from "./_core/sdk";
import type { AppDbHandle } from "./dbAdapter";
import * as db from "./dbCore";
import {
  inspectAndValidateMediaObject,
  type MediaStorageAdapter,
} from "./mediaAdapter";
import {
  getDefaultExtensionForMime,
  getMimeFromStorageKey,
  isAllowedMediaMime,
  MediaValidationError,
  normalizeStorageKey,
  parseByteRange,
  validateMagicHeaderBytes,
  type MediaBucket,
  type MediaKind,
} from "./mediaValidation";
import { getAuthorizedCaptionsPayload, TranscriptDbError } from "./transcriptDb";

export const WORKER_DIRECT_UPLOAD_MAX_BYTES = 95 * 1024 * 1024; // Leave headroom under 100 MB Worker body limit
export const R2_MULTIPART_PART_SIZE_BYTES = 16 * 1024 * 1024; // 16 MB parts (>= 5 MB S3 minimum)

const IMAGE_BUCKETS: readonly MediaBucket[] = ["thumbnails", "avatars", "banners"];

async function tryAuthenticateRequest(
  request: Request,
  env: RuntimeEnvSource,
  dbHandle?: AppDbHandle
): Promise<User | null> {
  try {
    const url = new URL(request.url);
    return await sdk.authenticateRequest(
      {
        headers: {
          cookie: request.headers.get("cookie") ?? "",
          ...(request.headers.get("authorization")
            ? { authorization: request.headers.get("authorization")! }
            : {}),
        },
        path: url.pathname,
      },
      { envSource: env, dbHandle }
    );
  } catch {
    return null;
  }
}

function getWorkerClientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip")?.trim() || "local";
}

function getMaxBytesForKind(kind: MediaKind, envSource?: RuntimeEnvSource): number {
  const env = readRuntimeEnv(envSource);
  return kind === "video"
    ? env.maxVideoUploadMb * 1024 * 1024
    : env.maxImageUploadMb * 1024 * 1024;
}

async function readBoundedBody(
  request: Request,
  maxBytes: number
): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new MediaValidationError(
      `File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
      413
    );
  }

  if (!request.body) {
    throw new MediaValidationError("Uploaded file is empty.", 400);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new MediaValidationError(
        `File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
        413
      );
    }
    chunks.push(value);
  }

  if (total === 0) {
    throw new MediaValidationError("Uploaded file is empty.", 400);
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function streamObjectWithRangeSupport(
  request: Request,
  adapter: MediaStorageAdapter,
  storageKey: string,
  mimeType: string,
  cacheControl: string
): Promise<Response> {
  const head = await adapter.head(storageKey);
  if (!head) {
    return Response.json({ error: "Media file not found." }, { status: 404 });
  }

  const fileSize = head.size;
  const parsedRange = parseByteRange(
    request.headers.get("range") ?? undefined,
    fileSize
  );

  const baseHeaders = new Headers({
    "Accept-Ranges": "bytes",
    "Content-Type": mimeType,
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  });

  if (parsedRange.kind === "invalid") {
    baseHeaders.set("Content-Range", `bytes */${fileSize}`);
    return new Response(null, { status: 416, headers: baseHeaders });
  }

  if (parsedRange.kind === "range") {
    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;
    baseHeaders.set("Content-Range", `bytes ${start}-${end}/${fileSize}`);
    baseHeaders.set("Content-Length", String(chunkSize));

    if (request.method === "HEAD") {
      return new Response(null, { status: 206, headers: baseHeaders });
    }

    const obj = await adapter.getRange(storageKey, {
      offset: start,
      length: chunkSize,
    });
    if (!obj) {
      return Response.json({ error: "Media file not found." }, { status: 404 });
    }
    return new Response(obj.body, { status: 206, headers: baseHeaders });
  }

  baseHeaders.set("Content-Length", String(fileSize));
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: baseHeaders });
  }

  const obj = await adapter.getRange(storageKey);
  if (!obj) {
    return Response.json({ error: "Media file not found." }, { status: 404 });
  }
  return new Response(obj.body, { status: 200, headers: baseHeaders });
}

function assertKindAndBucket(
  kindRaw: unknown,
  bucketRaw: unknown
): { kind: MediaKind; bucket: MediaBucket } {
  if (kindRaw !== "video" && kindRaw !== "image") {
    throw new MediaValidationError("Invalid media kind.", 400);
  }
  if (kindRaw === "video") {
    if (bucketRaw !== undefined && bucketRaw !== "videos") {
      throw new MediaValidationError("Invalid video bucket.", 400);
    }
    return { kind: "video", bucket: "videos" };
  }
  const bucket = (bucketRaw ?? "thumbnails") as MediaBucket;
  if (!IMAGE_BUCKETS.includes(bucket)) {
    throw new MediaValidationError("Invalid image bucket.", 400);
  }
  return { kind: "image", bucket };
}

async function buildMultipartBinding(
  storageKey: string,
  userId: number,
  uploadId: string,
  totalParts: number
): Promise<string> {
  const hash = await sha256Hex(`${storageKey}:${userId}:${uploadId}`);
  return `pending:multipart:${totalParts}:${hash}`;
}

function parsePendingExpectedBytes(mimeType: string): number | null {
  if (!mimeType.startsWith("pending:put:")) return null;
  const parsed = Number(mimeType.slice("pending:put:".length));
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

async function verifyMultipartReservation(input: {
  pending: Awaited<ReturnType<typeof db.getMediaUploadByKey>>;
  userId: number;
  storageKey: string;
  uploadId: unknown;
}): Promise<{ totalParts: number; uploadId: string }> {
  const { pending, userId, storageKey, uploadId } = input;
  if (
    !pending ||
    pending.userId !== userId ||
    pending.claimedAt !== null ||
    pending.fileSizeBytes !== 0 ||
    !pending.mimeType.startsWith("pending:multipart:")
  ) {
    throw new MediaValidationError("Upload reservation not found.", 403);
  }
  if (!isValidMultipartUploadId(uploadId)) {
    throw new MediaValidationError("Invalid multipart uploadId.", 400);
  }
  const rest = pending.mimeType.slice("pending:multipart:".length);
  const sepIdx = rest.indexOf(":");
  const totalParts = sepIdx > 0 ? Number(rest.slice(0, sepIdx)) : NaN;
  if (!Number.isInteger(totalParts) || totalParts < 1 || totalParts > 10_000) {
    throw new MediaValidationError("Invalid multipart reservation state.", 403);
  }
  const expectedBinding = await buildMultipartBinding(storageKey, userId, uploadId, totalParts);
  if (pending.mimeType !== expectedBinding) {
    throw new MediaValidationError("Multipart uploadId does not match reservation.", 403);
  }
  return { totalParts, uploadId };
}

function safeDecodeUriSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new MediaValidationError("Malformed URI encoding.", 400);
  }
}

export async function handleMediaRequestFetch(input: {
  request: Request;
  env: RuntimeEnvSource;
  dbHandle?: AppDbHandle;
  mediaAdapter?: MediaStorageAdapter;
}): Promise<Response> {
  const { request, env, dbHandle, mediaAdapter } = input;
  const url = new URL(request.url);
  const path = url.pathname;

  const csrfResult = verifySameOriginMutationRequest({
    method: request.method,
    pathname: path,
    headers: request.headers,
    requestOrigin: url.origin,
    envSource: env,
  });
  if (!csrfResult.ok) {
    return Response.json(
      { error: csrfResult.error },
      { status: csrfResult.status ?? 403 }
    );
  }

  if (!mediaAdapter && !path.startsWith("/api/media/captions/")) {
    return Response.json(
      { error: "R2 MEDIA binding is not configured." },
      { status: 500 }
    );
  }

  try {
    // 1. Upload initialization (returns presigned R2 PUT / multipart or worker-direct <= 95 MB)
    if (path === "/api/media/upload/init" && request.method === "POST") {
      const rate = await checkRateLimitDistributed(getWorkerClientIp(request), {
        keyPrefix: "media-upload",
        maxRequests: 30,
        windowMs: 15 * 60 * 1000,
      });
      if (!rate.allowed) {
        return Response.json(
          { error: "Too many upload requests.", retryAfterSeconds: rate.retryAfterSeconds },
          { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
        );
      }

      const user = await tryAuthenticateRequest(request, env, dbHandle);
      if (!user) {
        return Response.json({ error: "Authentication required." }, { status: 401 });
      }

      const body = (await request.json().catch(() => null)) as {
        kind?: unknown;
        bucket?: unknown;
        contentType?: string;
        fileSizeBytes?: number;
      } | null;

      const { kind, bucket } = assertKindAndBucket(body?.kind, body?.bucket);
      const declaredMime =
        typeof body?.contentType === "string" && body.contentType.trim()
          ? body.contentType.trim().toLowerCase()
          : kind === "video"
            ? "video/mp4"
            : "image/jpeg";

      const fileSizeBytes = Number(body?.fileSizeBytes ?? 0);
      if (!Number.isInteger(fileSizeBytes) || fileSizeBytes <= 0) {
        return Response.json({ error: "Valid positive integer fileSizeBytes is required." }, { status: 400 });
      }

      const maxBytes = getMaxBytesForKind(kind, env);
      if (fileSizeBytes > maxBytes) {
        return Response.json(
          { error: `File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).` },
          { status: 413 }
        );
      }

      const ext = getDefaultExtensionForMime(declaredMime, kind);
      const storageKey = `${bucket}/${nanoid(16)}.${ext}`;
      const s3Config = resolveR2S3Config(env);

      if (!s3Config && fileSizeBytes > WORKER_DIRECT_UPLOAD_MAX_BYTES) {
        return Response.json(
          {
            error:
              "Direct R2 S3 presigning credentials are required for uploads exceeding 95 MB on Cloudflare Workers.",
          },
          { status: 503 }
        );
      }

      if (s3Config) {
        if (fileSizeBytes > WORKER_DIRECT_UPLOAD_MAX_BYTES) {
          const uploadId = await initiateR2MultipartUpload({
            config: s3Config,
            storageKey,
            contentType: declaredMime,
          });
          const partSizeBytes = R2_MULTIPART_PART_SIZE_BYTES;
          const totalParts = Math.ceil(fileSizeBytes / partSizeBytes);
          const multipartBinding = await buildMultipartBinding(
            storageKey,
            user.id,
            uploadId,
            totalParts
          );
          await db.recordPendingUpload(
            {
              storageKey,
              userId: user.id,
              kind,
              bucket,
              mimeType: multipartBinding,
              fileSizeBytes: 0,
            },
            dbHandle
          );
          return Response.json({
            mode: "r2-multipart",
            storageKey,
            uploadId,
            partSizeBytes,
            totalParts,
            completeUrl: "/api/media/upload/complete",
          });
        }

        await db.recordPendingUpload(
          {
            storageKey,
            userId: user.id,
            kind,
            bucket,
            mimeType: `pending:put:${fileSizeBytes}`,
            fileSizeBytes: 0,
          },
          dbHandle
        );
        const uploadUrl = await presignR2Url({
          config: s3Config,
          method: "PUT",
          storageKey,
          contentType: declaredMime,
          contentLength: fileSizeBytes,
        });
        return Response.json({
          mode: "presigned-put",
          storageKey,
          uploadUrl,
          headers: { "Content-Type": declaredMime },
          completeUrl: "/api/media/upload/complete",
        });
      }

      await db.recordPendingUpload(
        {
          storageKey,
          userId: user.id,
          kind,
          bucket,
          mimeType: "application/octet-stream",
          fileSizeBytes: 0,
        },
        dbHandle
      );

      return Response.json({
        mode: "worker-direct",
        storageKey,
        uploadUrl: `/api/media/upload/direct?key=${encodeURIComponent(storageKey)}`,
        completeUrl: "/api/media/upload/complete",
      });
    }

    // 2. Sign a single S3 multipart upload part
    if (path === "/api/media/upload/multipart/part" && request.method === "POST") {
      const user = await tryAuthenticateRequest(request, env, dbHandle);
      if (!user) return Response.json({ error: "Authentication required." }, { status: 401 });

      const s3Config = resolveR2S3Config(env);
      if (!s3Config) {
        return Response.json({ error: "R2 S3 credentials are not configured." }, { status: 503 });
      }

      const body = (await request.json().catch(() => null)) as {
        storageKey?: string;
        uploadId?: string;
        partNumber?: number;
      } | null;

      const storageKey = normalizeStorageKey(body?.storageKey ?? "");
      const pending = await db.getMediaUploadByKey(storageKey, dbHandle);
      const { totalParts, uploadId } = await verifyMultipartReservation({
        pending,
        userId: user.id,
        storageKey,
        uploadId: body?.uploadId,
      });

      if (
        !Number.isInteger(body?.partNumber) ||
        (body?.partNumber ?? 0) < 1 ||
        (body?.partNumber ?? 0) > totalParts ||
        (body?.partNumber ?? 0) > 10_000
      ) {
        return Response.json({ error: "Invalid multipart parameters." }, { status: 400 });
      }

      const uploadUrl = await presignR2Url({
        config: s3Config,
        method: "PUT",
        storageKey,
        queryParams: {
          partNumber: String(body!.partNumber),
          uploadId,
        },
      });
      return Response.json({ uploadUrl });
    }

    // 3. Complete R2 S3 multipart upload
    if (path === "/api/media/upload/multipart/complete" && request.method === "POST") {
      const user = await tryAuthenticateRequest(request, env, dbHandle);
      if (!user) return Response.json({ error: "Authentication required." }, { status: 401 });

      const s3Config = resolveR2S3Config(env);
      if (!s3Config) {
        return Response.json({ error: "R2 S3 credentials are not configured." }, { status: 503 });
      }

      const body = (await request.json().catch(() => null)) as {
        storageKey?: string;
        uploadId?: string;
        parts?: Array<{ partNumber?: unknown; etag?: unknown }>;
      } | null;

      const storageKey = normalizeStorageKey(body?.storageKey ?? "");
      const pending = await db.getMediaUploadByKey(storageKey, dbHandle);
      const { totalParts, uploadId } = await verifyMultipartReservation({
        pending,
        userId: user.id,
        storageKey,
        uploadId: body?.uploadId,
      });

      if (
        !Array.isArray(body?.parts) ||
        body.parts.length === 0 ||
        body.parts.length > totalParts ||
        body.parts.length > 10_000
      ) {
        return Response.json({ error: "Invalid multipart completion payload." }, { status: 400 });
      }

      const seenPartNumbers = new Set<number>();
      const validatedParts: Array<{ partNumber: number; etag: string }> = [];
      for (const rawPart of body.parts) {
        const partNum = rawPart?.partNumber;
        const etag = rawPart?.etag;
        if (
          typeof partNum !== "number" ||
          !Number.isInteger(partNum) ||
          partNum < 1 ||
          partNum > totalParts ||
          partNum > 10_000 ||
          seenPartNumbers.has(partNum) ||
          !isValidMultipartEtag(etag)
        ) {
          return Response.json({ error: "Invalid multipart completion parts." }, { status: 400 });
        }
        seenPartNumbers.add(partNum);
        validatedParts.push({ partNumber: partNum, etag: etag.trim() });
      }

      await completeR2MultipartUpload({
        config: s3Config,
        storageKey,
        uploadId,
        parts: validatedParts,
      });
      return Response.json({ ok: true });
    }

    // 4. Abort R2 S3 multipart upload
    if (path === "/api/media/upload/multipart/abort" && request.method === "POST") {
      const user = await tryAuthenticateRequest(request, env, dbHandle);
      if (!user) return Response.json({ error: "Authentication required." }, { status: 401 });

      const s3Config = resolveR2S3Config(env);
      const body = (await request.json().catch(() => null)) as {
        storageKey?: string;
        uploadId?: string;
      } | null;

      if (body?.storageKey && body?.uploadId && s3Config) {
        const storageKey = normalizeStorageKey(body.storageKey);
        const pending = await db.getMediaUploadByKey(storageKey, dbHandle);
        if (pending && pending.userId === user.id && pending.claimedAt === null) {
          const { uploadId } = await verifyMultipartReservation({
            pending,
            userId: user.id,
            storageKey,
            uploadId: body.uploadId,
          });
          await abortR2MultipartUpload({
            config: s3Config,
            storageKey,
            uploadId,
          });
          await db.deletePendingUploadRecord(storageKey, user.id, dbHandle);
        }
      }
      return Response.json({ ok: true });
    }

    // 5. Worker-direct small upload (< 95 MB) PUT for local R2 dev/emulation
    if (path === "/api/media/upload/direct" && request.method === "PUT") {
      const user = await tryAuthenticateRequest(request, env, dbHandle);
      if (!user) return Response.json({ error: "Authentication required." }, { status: 401 });

      const storageKey = normalizeStorageKey(url.searchParams.get("key") ?? "");
      const pending = await db.getMediaUploadByKey(storageKey, dbHandle);
      if (
        !pending ||
        pending.userId !== user.id ||
        pending.claimedAt !== null ||
        pending.fileSizeBytes !== 0
      ) {
        return Response.json({ error: "Invalid or expired upload reservation." }, { status: 403 });
      }

      const maxBytes = Math.min(
        getMaxBytesForKind(pending.kind, env),
        WORKER_DIRECT_UPLOAD_MAX_BYTES
      );
      const bytes = await readBoundedBody(request, maxBytes);
      const declaredMime = request.headers.get("content-type") ?? undefined;
      const validated = validateMagicHeaderBytes(
        bytes.subarray(0, 32),
        pending.kind,
        declaredMime
      );

      await mediaAdapter!.put(storageKey, bytes, validated.mimeType);
      const updated = await db.finalizePendingUpload(
        {
          storageKey,
          userId: user.id,
          mimeType: validated.mimeType,
          fileSizeBytes: bytes.byteLength,
        },
        dbHandle
      );

      if (!updated) {
        await mediaAdapter!.delete(storageKey);
        return Response.json({ error: "Upload reservation was claimed or removed." }, { status: 409 });
      }

      return Response.json(
        {
          storageKey,
          mimeType: validated.mimeType,
          fileSizeBytes: bytes.byteLength,
          ...(pending.bucket === "avatars" || pending.bucket === "banners"
            ? { url: `/api/media/asset/${storageKey}` }
            : {}),
        },
        { status: 201 }
      );
    }

    // 6. Complete & verify direct-to-R2 presigned/multipart upload via head + 32-byte magic bytes
    if (path === "/api/media/upload/complete" && request.method === "POST") {
      const user = await tryAuthenticateRequest(request, env, dbHandle);
      if (!user) return Response.json({ error: "Authentication required." }, { status: 401 });

      const body = (await request.json().catch(() => null)) as {
        storageKey?: string;
        declaredMime?: string;
      } | null;

      const storageKey = normalizeStorageKey(body?.storageKey ?? "");
      const pending = await db.getMediaUploadByKey(storageKey, dbHandle);
      if (!pending || pending.userId !== user.id || pending.claimedAt !== null) {
        return Response.json({ error: "Upload reservation not found." }, { status: 403 });
      }
      if (pending.fileSizeBytes !== 0) {
        return Response.json({ error: "Upload reservation has already been finalized." }, { status: 409 });
      }

      const maxBytes = getMaxBytesForKind(pending.kind, env);
      const expectedPutBytes = parsePendingExpectedBytes(pending.mimeType);
      let validated: { mimeType: string; ext: string; fileSizeBytes: number };
      try {
        // Never trust client-declared MIME or sizes; derive authoritatively from R2 bytes + head.size.
        validated = await inspectAndValidateMediaObject(
          mediaAdapter!,
          storageKey,
          pending.kind,
          undefined
        );
        if (validated.fileSizeBytes > maxBytes) {
          throw new MediaValidationError(
            `File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
            413
          );
        }
        if (expectedPutBytes !== null && validated.fileSizeBytes !== expectedPutBytes) {
          throw new MediaValidationError(
            "Uploaded object size does not match reserved upload size.",
            400
          );
        }
      } catch (err) {
        await mediaAdapter!.delete(storageKey);
        await db.deletePendingUploadRecord(storageKey, user.id, dbHandle);
        throw err;
      }

      const finalized = await db.finalizePendingUpload(
        {
          storageKey,
          userId: user.id,
          mimeType: validated.mimeType,
          fileSizeBytes: validated.fileSizeBytes,
        },
        dbHandle
      );
      if (!finalized) {
        await mediaAdapter!.delete(storageKey);
        return Response.json({ error: "Upload reservation expired." }, { status: 409 });
      }

      return Response.json(
        {
          storageKey,
          mimeType: validated.mimeType,
          fileSizeBytes: validated.fileSizeBytes,
          ...(pending.bucket === "avatars" || pending.bucket === "banners"
            ? { url: `/api/media/asset/${storageKey}` }
            : {}),
        },
        { status: 201 }
      );
    }

    // 7. Legacy single-request small upload endpoints (< 95 MB)
    if (
      (path === "/api/media/upload/video" || path === "/api/media/upload/image") &&
      request.method === "POST"
    ) {
      const rate = await checkRateLimitDistributed(getWorkerClientIp(request), {
        keyPrefix: "media-upload",
        maxRequests: 30,
        windowMs: 15 * 60 * 1000,
      });
      if (!rate.allowed) {
        return Response.json(
          { error: "Too many requests. Please wait and try again.", retryAfterSeconds: rate.retryAfterSeconds },
          { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } }
        );
      }

      const kind: MediaKind = path.endsWith("/video") ? "video" : "image";
      const user = await tryAuthenticateRequest(request, env, dbHandle);
      if (!user) {
        return Response.json(
          { error: `Authentication required to upload ${kind}s.` },
          { status: 401 }
        );
      }

      const rawBucket =
        kind === "video" ? "videos" : url.searchParams.get("bucket") ?? "thumbnails";
      const { bucket } = assertKindAndBucket(kind, rawBucket);
      const maxBytes = Math.min(getMaxBytesForKind(kind, env), WORKER_DIRECT_UPLOAD_MAX_BYTES);
      const bytes = await readBoundedBody(request, maxBytes);
      const declaredMime = request.headers.get("content-type") ?? undefined;
      const validated = validateMagicHeaderBytes(bytes.subarray(0, 32), kind, declaredMime);
      const storageKey = `${bucket}/${nanoid(16)}.${validated.ext}`;

      await mediaAdapter!.put(storageKey, bytes, validated.mimeType);
      try {
        await db.recordPendingUpload(
          {
            storageKey,
            userId: user.id,
            kind,
            bucket,
            mimeType: validated.mimeType,
            fileSizeBytes: bytes.byteLength,
          },
          dbHandle
        );
      } catch (dbErr) {
        await mediaAdapter!.delete(storageKey);
        throw dbErr;
      }

      return Response.json(
        {
          storageKey,
          mimeType: validated.mimeType,
          fileSizeBytes: bytes.byteLength,
          ...(bucket === "avatars" || bucket === "banners"
            ? { url: `/api/media/asset/${storageKey}` }
            : {}),
        },
        { status: 201 }
      );
    }

    // 8. Video Range streaming
    if (path.startsWith("/api/media/video/") && (request.method === "GET" || request.method === "HEAD")) {
      const publicId = safeDecodeUriSegment(path.slice("/api/media/video/".length));
      const video = await db.getVideoRecordByPublicId(publicId, dbHandle);
      if (!video || !video.videoStorageKey) {
        return Response.json({ error: "Video not found." }, { status: 404 });
      }
      if (video.status === "blocked") {
        return Response.json({ error: "This video is unavailable." }, { status: 403 });
      }

      const user = await tryAuthenticateRequest(request, env, dbHandle);
      const isOwner = Boolean(user && (user.id === video.userId || user.role === "admin"));

      if (video.visibility === "private" && !isOwner) {
        return Response.json({ error: "This video is private." }, { status: 403 });
      }
      if (video.status !== "ready" && !isOwner) {
        return Response.json({ error: "This video is unavailable." }, { status: 403 });
      }

      const derivedMime = getMimeFromStorageKey(video.videoStorageKey);
      const mimeType = isAllowedMediaMime(video.mimeType) ? video.mimeType : derivedMime;
      const cacheControl =
        video.visibility === "public" && video.status === "ready"
          ? "public, max-age=3600"
          : "private, no-store";

      return streamObjectWithRangeSupport(
        request,
        mediaAdapter!,
        video.videoStorageKey,
        mimeType,
        cacheControl
      );
    }

    // 9. Thumbnail streaming (same visibility/blocked/ready guard)
    if (
      path.startsWith("/api/media/thumbnail/") &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      const publicId = safeDecodeUriSegment(path.slice("/api/media/thumbnail/".length));
      const video = await db.getVideoRecordByPublicId(publicId, dbHandle);
      if (!video || !video.thumbnailStorageKey) {
        return Response.json({ error: "Thumbnail not found." }, { status: 404 });
      }
      if (video.status === "blocked") {
        return Response.json({ error: "Forbidden." }, { status: 403 });
      }

      const user = await tryAuthenticateRequest(request, env, dbHandle);
      const isOwner = Boolean(user && (user.id === video.userId || user.role === "admin"));

      if (video.visibility === "private" && !isOwner) {
        return Response.json({ error: "Forbidden." }, { status: 403 });
      }
      if (video.status !== "ready" && !isOwner) {
        return Response.json({ error: "Forbidden." }, { status: 403 });
      }

      const mimeType = getMimeFromStorageKey(video.thumbnailStorageKey);
      const cacheControl =
        video.visibility === "public" && video.status === "ready"
          ? "public, max-age=86400"
          : "private, no-store";

      return streamObjectWithRangeSupport(
        request,
        mediaAdapter!,
        video.thumbnailStorageKey,
        mimeType,
        cacheControl
      );
    }

    // 10. WebVTT captions served directly from D1
    if (
      path.startsWith("/api/media/captions/") &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      const publicId = safeDecodeUriSegment(path.slice("/api/media/captions/".length));
      if (!publicId || publicId.length > 32) {
        return Response.json({ error: "Captions not found." }, { status: 404 });
      }
      const user = await tryAuthenticateRequest(request, env, dbHandle);
      try {
        const captions = await getAuthorizedCaptionsPayload(publicId, user);
        if (!captions) {
          return Response.json({ error: "Captions not found." }, { status: 404 });
        }
        const cacheControl =
          captions.visibility === "public" && captions.status === "ready"
            ? "public, max-age=3600"
            : "private, no-store";

        return new Response(request.method === "HEAD" ? null : captions.vttText, {
          status: 200,
          headers: {
            "Content-Type": "text/vtt; charset=utf-8",
            "Cache-Control": cacheControl,
            "X-Content-Type-Options": "nosniff",
          },
        });
      } catch (err) {
        if (err instanceof TranscriptDbError) {
          return Response.json(
            { error: err.message },
            { status: err.code === "FORBIDDEN" ? 403 : 404 }
          );
        }
        throw err;
      }
    }

    // 11. Public avatars & banners ONLY (thumbnails & videos strictly blocked)
    if (path.startsWith("/api/media/asset/") && (request.method === "GET" || request.method === "HEAD")) {
      const rel = safeDecodeUriSegment(path.slice("/api/media/asset/".length));
      const parts = rel.split("/");
      if (parts.length !== 2 || (parts[0] !== "avatars" && parts[0] !== "banners")) {
        return Response.json({ error: "Asset not found." }, { status: 404 });
      }
      const storageKey = normalizeStorageKey(`${parts[0]}/${parts[1]}`);
      const mimeType = getMimeFromStorageKey(storageKey);
      return streamObjectWithRangeSupport(
        request,
        mediaAdapter!,
        storageKey,
        mimeType,
        "public, max-age=86400"
      );
    }

    return Response.json({ error: "Media route not found." }, { status: 404 });
  } catch (error) {
    if (error instanceof RateLimiterUnavailableError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof MediaValidationError) {
      return Response.json({ error: error.message }, { status: error.statusCode });
    }
    console.error("[MediaFetch] Media request failed:", error);
    return Response.json({ error: "Media operation failed." }, { status: 500 });
  }
}
