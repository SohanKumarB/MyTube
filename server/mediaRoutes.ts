import type { Express, Request, Response } from "express";
import fs from "node:fs";
import { ENV } from "./_core/env";
import { expressRateLimit } from "./_core/rateLimit";
import { sdk } from "./_core/sdk";
import * as db from "./db";
import { getAuthorizedCaptionsPayload, TranscriptDbError } from "./transcriptDb";
import {
  deleteMediaFile,
  getMimeFromStorageKey,
  isAllowedMediaMime,
  MediaValidationError,
  parseByteRange,
  resolveSafeStoragePath,
  saveStreamToMediaStorage,
  type MediaBucket,
} from "./mediaStorage";

async function tryAuthenticate(req: Request) {
  try {
    return await sdk.authenticateRequest(req);
  } catch {
    return null;
  }
}

function streamFileWithRangeSupport(
  req: Request,
  res: Response,
  filePath: string,
  mimeType: string,
  fileSize: number,
  cacheControl: string
) {
  const parsedRange = parseByteRange(req.headers.range, fileSize);

  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", mimeType);
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (parsedRange.kind === "invalid") {
    res.setHeader("Content-Range", `bytes */${fileSize}`);
    res.status(416).end();
    return;
  }

  if (parsedRange.kind === "range") {
    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
    res.setHeader("Content-Length", String(chunkSize));

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath, { start, end });
    stream.on("error", () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader("Content-Length", String(fileSize));

  if (req.method === "HEAD") {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) res.status(500).end();
    else res.destroy();
  });
  stream.pipe(res);
}

export function registerMediaRoutes(app: Express): void {
  const uploadLimiter = expressRateLimit({
    keyPrefix: "media-upload",
    maxRequests: 30,
    windowMs: 15 * 60 * 1000,
  });

  app.post("/api/media/upload/video", uploadLimiter, async (req: Request, res: Response) => {
    const user = await tryAuthenticate(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required to upload videos." });
      return;
    }

    const maxVideoBytes = ENV.maxVideoUploadMb * 1024 * 1024;
    const declaredLength = Number(req.headers["content-length"] ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > maxVideoBytes) {
      req.resume();
      res.status(413).json({
        error: `File exceeds maximum allowed size (${ENV.maxVideoUploadMb} MB).`,
      });
      return;
    }

    try {
      const saved = await saveStreamToMediaStorage(req, {
        kind: "video",
        bucket: "videos",
        declaredMime: req.headers["content-type"],
        maxBytes: maxVideoBytes,
      });

      try {
        await db.recordPendingUpload({
          storageKey: saved.storageKey,
          userId: user.id,
          kind: "video",
          bucket: "videos",
          mimeType: saved.mimeType,
          fileSizeBytes: saved.fileSizeBytes,
        });
      } catch (dbErr) {
        await deleteMediaFile(saved.storageKey);
        throw dbErr;
      }

      res.status(201).json({
        storageKey: saved.storageKey,
        mimeType: saved.mimeType,
        fileSizeBytes: saved.fileSizeBytes,
      });
    } catch (error) {
      if (error instanceof MediaValidationError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error("[MediaUpload] Video upload failed:", error);
      res.status(500).json({ error: "Video upload failed." });
    }
  });

  app.post("/api/media/upload/image", uploadLimiter, async (req: Request, res: Response) => {
    const user = await tryAuthenticate(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required to upload images." });
      return;
    }

    const rawBucket = typeof req.query.bucket === "string" ? req.query.bucket : "thumbnails";
    const allowedBuckets: MediaBucket[] = ["thumbnails", "avatars", "banners"];
    if (!allowedBuckets.includes(rawBucket as MediaBucket)) {
      res.status(400).json({ error: "Invalid image bucket." });
      return;
    }

    const bucket = rawBucket as "thumbnails" | "avatars" | "banners";
    const maxImageBytes = ENV.maxImageUploadMb * 1024 * 1024;
    const declaredLength = Number(req.headers["content-length"] ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > maxImageBytes) {
      req.resume();
      res.status(413).json({
        error: `File exceeds maximum allowed size (${ENV.maxImageUploadMb} MB).`,
      });
      return;
    }

    try {
      const saved = await saveStreamToMediaStorage(req, {
        kind: "image",
        bucket,
        declaredMime: req.headers["content-type"],
        maxBytes: maxImageBytes,
      });

      try {
        await db.recordPendingUpload({
          storageKey: saved.storageKey,
          userId: user.id,
          kind: "image",
          bucket,
          mimeType: saved.mimeType,
          fileSizeBytes: saved.fileSizeBytes,
        });
      } catch (dbErr) {
        await deleteMediaFile(saved.storageKey);
        throw dbErr;
      }

      // Thumbnails are only served via authorized /api/media/thumbnail/:publicId,
      // never via the public /api/media/asset route.
      if (bucket === "thumbnails") {
        res.status(201).json({
          storageKey: saved.storageKey,
          mimeType: saved.mimeType,
          fileSizeBytes: saved.fileSizeBytes,
        });
      } else {
        res.status(201).json({
          storageKey: saved.storageKey,
          mimeType: saved.mimeType,
          fileSizeBytes: saved.fileSizeBytes,
          url: `/api/media/asset/${saved.storageKey}`,
        });
      }
    } catch (error) {
      if (error instanceof MediaValidationError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error("[MediaUpload] Image upload failed:", error);
      res.status(500).json({ error: "Image upload failed." });
    }
  });

  app.get("/api/media/video/:publicId", async (req: Request, res: Response) => {
    try {
      const publicId = req.params.publicId ?? "";
      const video = await db.getVideoRecordByPublicId(publicId);
      if (!video || !video.videoStorageKey) {
        res.status(404).json({ error: "Video not found." });
        return;
      }

      if (video.status === "blocked") {
        res.status(403).json({ error: "This video is unavailable." });
        return;
      }

      const user = await tryAuthenticate(req);
      const isOwner = Boolean(user && (user.id === video.userId || user.role === "admin"));

      if (video.visibility === "private" && !isOwner) {
        res.status(403).json({ error: "This video is private." });
        return;
      }

      if (video.status !== "ready" && !isOwner) {
        res.status(403).json({ error: "This video is unavailable." });
        return;
      }

      const filePath = resolveSafeStoragePath(video.videoStorageKey);
      const stat = await fs.promises.stat(filePath);
      const derivedMime = getMimeFromStorageKey(video.videoStorageKey);
      const mimeType = isAllowedMediaMime(video.mimeType) ? video.mimeType : derivedMime;
      // Only publicly visible, ready videos may be cached publicly.
      const cacheControl =
        video.visibility === "public" && video.status === "ready"
          ? "public, max-age=3600"
          : "private, no-store";
      streamFileWithRangeSupport(req, res, filePath, mimeType, stat.size, cacheControl);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT" || error instanceof MediaValidationError) {
        res.status(404).json({ error: "Video media file not found." });
        return;
      }
      console.error("[MediaStream] Video stream error:", error);
      if (!res.headersSent) res.status(500).json({ error: "Unable to stream video." });
    }
  });

  app.get("/api/media/thumbnail/:publicId", async (req: Request, res: Response) => {
    try {
      const publicId = req.params.publicId ?? "";
      const video = await db.getVideoRecordByPublicId(publicId);
      if (!video || !video.thumbnailStorageKey) {
        res.status(404).json({ error: "Thumbnail not found." });
        return;
      }

      if (video.status === "blocked") {
        res.status(403).json({ error: "Forbidden." });
        return;
      }

      const user = await tryAuthenticate(req);
      const isOwner = Boolean(user && (user.id === video.userId || user.role === "admin"));

      if (video.visibility === "private" && !isOwner) {
        res.status(403).json({ error: "Forbidden." });
        return;
      }

      if (video.status !== "ready" && !isOwner) {
        res.status(403).json({ error: "Forbidden." });
        return;
      }

      const filePath = resolveSafeStoragePath(video.thumbnailStorageKey);
      const stat = await fs.promises.stat(filePath);
      const mimeType = getMimeFromStorageKey(video.thumbnailStorageKey);
      // Unlisted, private, and non-ready thumbnails must never be cached publicly.
      const cacheControl =
        video.visibility === "public" && video.status === "ready"
          ? "public, max-age=86400"
          : "private, no-store";
      streamFileWithRangeSupport(req, res, filePath, mimeType, stat.size, cacheControl);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT" || error instanceof MediaValidationError) {
        res.status(404).json({ error: "Thumbnail file not found." });
        return;
      }
      console.error("[MediaStream] Thumbnail stream error:", error);
      if (!res.headersSent) res.status(500).json({ error: "Unable to serve thumbnail." });
    }
  });

  // Public asset route strictly serves avatars and banners (never thumbnails or videos).
  app.get("/api/media/captions/:publicId", async (req: Request, res: Response) => {
    try {
      const publicId = req.params.publicId ?? "";
      if (!publicId || publicId.length > 32) {
        res.status(404).json({ error: "Captions not found." });
        return;
      }

      const user = await tryAuthenticate(req);
      const captions = await getAuthorizedCaptionsPayload(publicId, user);
      if (!captions) {
        res.status(404).json({ error: "Captions not found." });
        return;
      }

      // Unlisted, private, and non-ready videos must never be cached publicly.
      const cacheControl =
        captions.visibility === "public" && captions.status === "ready"
          ? "public, max-age=3600"
          : "private, no-store";

      res.setHeader("Content-Type", "text/vtt; charset=utf-8");
      res.setHeader("Cache-Control", cacheControl);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.status(200).send(captions.vttText);
    } catch (error) {
      if (error instanceof TranscriptDbError) {
        const status = error.code === "FORBIDDEN" ? 403 : 404;
        res.status(status).json({ error: error.message });
        return;
      }
      console.error("[MediaCaptions] Caption stream error:", error);
      if (!res.headersSent) res.status(500).json({ error: "Unable to serve captions." });
    }
  });

  app.get("/api/media/asset/:bucket/:filename", async (req: Request, res: Response) => {
    const bucket = req.params.bucket ?? "";
    const filename = req.params.filename ?? "";
    if (bucket !== "avatars" && bucket !== "banners") {
      res.status(404).json({ error: "Asset not found." });
      return;
    }

    try {
      const storageKey = `${bucket}/${filename}`;
      const filePath = resolveSafeStoragePath(storageKey);
      const stat = await fs.promises.stat(filePath);
      const mimeType = getMimeFromStorageKey(storageKey);
      streamFileWithRangeSupport(req, res, filePath, mimeType, stat.size, "public, max-age=86400");
    } catch {
      res.status(404).json({ error: "Asset not found." });
    }
  });
}
