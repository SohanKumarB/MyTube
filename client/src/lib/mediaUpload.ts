export interface UploadedMediaResult {
  storageKey: string;
  mimeType: string;
  fileSizeBytes: number;
  url?: string;
}

interface UploadInitResponse {
  mode: "presigned-put" | "r2-multipart" | "worker-direct";
  storageKey: string;
  uploadUrl?: string;
  headers?: Record<string, string>;
  uploadId?: string;
  partSizeBytes?: number;
  totalParts?: number;
  completeUrl: string;
}

function parseEndpointTarget(endpoint: string): {
  kind: "video" | "image";
  bucket: "videos" | "thumbnails" | "avatars" | "banners";
} {
  if (endpoint.startsWith("/api/media/upload/video")) {
    return { kind: "video", bucket: "videos" };
  }
  const url = new URL(endpoint, "https://mytube.local");
  const bucketParam = url.searchParams.get("bucket");
  const bucket =
    bucketParam === "avatars" || bucketParam === "banners" ? bucketParam : "thumbnails";
  return { kind: "image", bucket };
}

function xhrPutBlob(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  withCredentials: boolean,
  onLoadedBytes?: (loaded: number) => void
): Promise<{ status: number; responseText: string; etag: string | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.withCredentials = withCredentials;
    for (const [key, val] of Object.entries(headers)) {
      xhr.setRequestHeader(key, val);
    }

    xhr.upload.onprogress = (event) => {
      if (onLoadedBytes) {
        onLoadedBytes(event.loaded);
      }
    };

    xhr.onload = () => {
      resolve({
        status: xhr.status,
        responseText: xhr.responseText || "",
        etag: xhr.getResponseHeader("ETag") || xhr.getResponseHeader("etag"),
      });
    };
    xhr.onerror = () => reject(new Error("Network error during upload."));
    xhr.onabort = () => reject(new Error("Upload was cancelled."));
    xhr.send(body);
  });
}

function uploadViaLegacyEndpoint(
  endpoint: string,
  body: Blob,
  contentType: string,
  onProgress?: (percent: number) => void
): Promise<UploadedMediaResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", endpoint, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", contentType || "application/octet-stream");

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };

    xhr.onload = () => {
      try {
        const parsed = JSON.parse(xhr.responseText || "{}") as UploadedMediaResult & { error?: string };
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed);
        } else {
          reject(new Error(parsed.error || `Upload failed (HTTP ${xhr.status})`));
        }
      } catch {
        reject(new Error(`Upload failed (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error("Network error during upload."));
    xhr.onabort = () => reject(new Error("Upload was cancelled."));
    xhr.send(body);
  });
}

export async function uploadBinaryWithProgress(
  endpoint: string,
  body: Blob,
  contentType: string,
  onProgress?: (percent: number) => void
): Promise<UploadedMediaResult> {
  const { kind, bucket } = parseEndpointTarget(endpoint);
  const resolvedType = contentType || "application/octet-stream";

  let initRes: Response | null = null;
  try {
    initRes = await fetch("/api/media/upload/init", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind,
        bucket,
        contentType: resolvedType,
        fileSizeBytes: body.size,
      }),
    });
  } catch {
    initRes = null;
  }

  // Fallback to legacy Express upload endpoint when /init is absent (Node dev/prod server).
  if (!initRes || initRes.status === 404 || initRes.status === 501) {
    return uploadViaLegacyEndpoint(endpoint, body, resolvedType, onProgress);
  }

  if (!initRes.ok) {
    const errBody = (await initRes.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `Upload initialization failed (HTTP ${initRes.status})`);
  }

  const init = (await initRes.json()) as UploadInitResponse;

  if (init.mode === "worker-direct" && init.uploadUrl) {
    const putResult = await xhrPutBlob(
      init.uploadUrl,
      body,
      { "Content-Type": resolvedType },
      true,
      (loaded) => {
        if (onProgress && body.size > 0) {
          onProgress(Math.min(100, Math.round((loaded / body.size) * 100)));
        }
      }
    );
    const parsed = JSON.parse(putResult.responseText || "{}") as UploadedMediaResult & {
      error?: string;
    };
    if (putResult.status >= 200 && putResult.status < 300) {
      return parsed;
    }
    throw new Error(parsed.error || `Upload failed (HTTP ${putResult.status})`);
  }

  if (init.mode === "presigned-put" && init.uploadUrl) {
    const putResult = await xhrPutBlob(
      init.uploadUrl,
      body,
      init.headers ?? { "Content-Type": resolvedType },
      false,
      (loaded) => {
        if (onProgress && body.size > 0) {
          onProgress(Math.min(98, Math.round((loaded / body.size) * 98)));
        }
      }
    );
    if (putResult.status < 200 || putResult.status >= 300) {
      throw new Error(`Direct R2 upload failed (HTTP ${putResult.status})`);
    }
  } else if (init.mode === "r2-multipart" && init.uploadId && init.partSizeBytes) {
    const partSize = init.partSizeBytes;
    const totalParts = init.totalParts ?? Math.ceil(body.size / partSize);
    const parts: Array<{ partNumber: number; etag: string }> = [];

    try {
      for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
        const start = (partNumber - 1) * partSize;
        const end = Math.min(body.size, start + partSize);
        const slice = body.slice(start, end);

        const signRes = await fetch("/api/media/upload/multipart/part", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            storageKey: init.storageKey,
            uploadId: init.uploadId,
            partNumber,
          }),
        });
        if (!signRes.ok) {
          const err = (await signRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `Failed to sign upload part ${partNumber}`);
        }
        const { uploadUrl: partUrl } = (await signRes.json()) as { uploadUrl: string };
        const partPut = await xhrPutBlob(partUrl, slice, {}, false, (loaded) => {
          if (onProgress && body.size > 0) {
            onProgress(Math.min(98, Math.round(((start + loaded) / body.size) * 98)));
          }
        });
        if (partPut.status < 200 || partPut.status >= 300 || !partPut.etag) {
          throw new Error(`Part ${partNumber} upload failed (HTTP ${partPut.status})`);
        }
        parts.push({ partNumber, etag: partPut.etag });
      }

      const completeMpRes = await fetch("/api/media/upload/multipart/complete", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageKey: init.storageKey,
          uploadId: init.uploadId,
          parts,
        }),
      });
      if (!completeMpRes.ok) {
        const err = (await completeMpRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || "Failed to assemble multipart upload.");
      }
    } catch (err) {
      await fetch("/api/media/upload/multipart/abort", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageKey: init.storageKey,
          uploadId: init.uploadId,
        }),
      }).catch(() => {});
      throw err;
    }
  } else {
    throw new Error("Unsupported upload initialization response.");
  }

  const completeRes = await fetch(init.completeUrl, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      storageKey: init.storageKey,
      declaredMime: resolvedType,
    }),
  });
  const completed = (await completeRes.json().catch(() => ({}))) as UploadedMediaResult & {
    error?: string;
  };
  if (!completeRes.ok) {
    throw new Error(completed.error || `Upload verification failed (HTTP ${completeRes.status})`);
  }
  onProgress?.(100);
  return completed;
}

export async function probeVideoMetadata(file: File): Promise<{
  durationSeconds: number;
  thumbnailBlob: Blob | null;
}> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;

    let finished = false;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      URL.revokeObjectURL(url);
    };

    const timeout = window.setTimeout(() => {
      cleanup();
      resolve({ durationSeconds: 0, thumbnailBlob: null });
    }, 5000);

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      const seekTarget = duration > 1 ? Math.min(2, duration / 3) : 0;
      video.currentTime = seekTarget;
    };

    video.onseeked = () => {
      window.clearTimeout(timeout);
      const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth || 1280;
        canvas.height = video.videoHeight || 720;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          cleanup();
          resolve({ durationSeconds: duration, thumbnailBlob: null });
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            cleanup();
            resolve({ durationSeconds: duration, thumbnailBlob: blob });
          },
          "image/jpeg",
          0.85
        );
      } catch {
        cleanup();
        resolve({ durationSeconds: duration, thumbnailBlob: null });
      }
    };

    video.onerror = () => {
      window.clearTimeout(timeout);
      cleanup();
      resolve({ durationSeconds: 0, thumbnailBlob: null });
    };

    video.src = url;
  });
}
