import { readRuntimeEnv, type RuntimeEnvSource } from "./env";

export interface R2S3Config {
  endpointUrl: string;
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

export function resolveR2S3Config(envSource?: RuntimeEnvSource): R2S3Config | null {
  const env = readRuntimeEnv(envSource);
  if (!env.r2AccessKeyId || !env.r2SecretAccessKey || !env.r2BucketName) {
    return null;
  }
  const endpointUrl = env.r2S3Endpoint
    ? env.r2S3Endpoint.replace(/\/+$/, "")
    : env.r2AccountId
      ? `https://${env.r2AccountId}.r2.cloudflarestorage.com`
      : "";
  if (!endpointUrl) return null;

  return {
    endpointUrl,
    bucketName: env.r2BucketName,
    accessKeyId: env.r2AccessKeyId,
    secretAccessKey: env.r2SecretAccessKey,
    region: "auto",
  };
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const rawBytes =
    typeof data === "string"
      ? new TextEncoder().encode(data)
      : new Uint8Array(data);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", rawBytes);
  return bytesToHex(new Uint8Array(digest));
}

async function hmacSha256Raw(
  keyBytes: Uint8Array | string,
  message: string
): Promise<Uint8Array> {
  const rawKey =
    typeof keyBytes === "string"
      ? new TextEncoder().encode(keyBytes)
      : new Uint8Array(keyBytes);
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    rawKey,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(message)
  );
  return new Uint8Array(sig);
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function formatAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

async function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string
): Promise<Uint8Array> {
  const kDate = await hmacSha256Raw(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256Raw(kDate, region);
  const kService = await hmacSha256Raw(kRegion, service);
  return hmacSha256Raw(kService, "aws4_request");
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isValidMultipartUploadId(uploadId: unknown): uploadId is string {
  return (
    typeof uploadId === "string" &&
    /^[A-Za-z0-9._~+/=-]{1,1024}$/.test(uploadId)
  );
}

export function isValidMultipartEtag(etag: unknown): etag is string {
  if (typeof etag !== "string") return false;
  const trimmed = etag.trim();
  return /^"?[A-Za-z0-9._:-]{1,256}"?$/.test(trimmed);
}

export function buildCanonicalQueryString(params: Array<[string, string]>): string {
  return params
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? compareCodePoint(aVal, bVal) : compareCodePoint(aKey, bKey)
    )
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

function buildCanonicalUri(bucketName: string, storageKey: string): string {
  const segments = [bucketName, ...storageKey.replace(/^\/+/, "").split("/")];
  return `/${segments.map((s) => encodeRfc3986(s)).join("/")}`;
}

export async function presignR2Url(input: {
  config: R2S3Config;
  method: "PUT" | "GET";
  storageKey: string;
  queryParams?: Record<string, string>;
  contentType?: string;
  contentLength?: number;
  expiresSeconds?: number;
  now?: Date;
}): Promise<string> {
  const now = input.now ?? new Date();
  const { amzDate, dateStamp } = formatAmzDate(now);
  const expires = Math.min(3600, Math.max(60, input.expiresSeconds ?? 900));
  const endpoint = new URL(input.config.endpointUrl);
  const host = endpoint.host;
  const credentialScope = `${dateStamp}/${input.config.region}/s3/aws4_request`;
  const canonicalUri = buildCanonicalUri(input.config.bucketName, input.storageKey);

  const signedHeadersMap: Array<[string, string]> = [["host", host]];
  if (input.contentType) {
    signedHeadersMap.push(["content-type", input.contentType]);
  }
  if (
    typeof input.contentLength === "number" &&
    Number.isInteger(input.contentLength) &&
    input.contentLength > 0
  ) {
    signedHeadersMap.push(["content-length", String(input.contentLength)]);
  }
  signedHeadersMap.sort(([a], [b]) => compareCodePoint(a, b));
  const signedHeaders = signedHeadersMap.map(([k]) => k).join(";");
  const canonicalHeaders = signedHeadersMap.map(([k, v]) => `${k}:${v}\n`).join("");

  const queryEntries: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${input.config.accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", signedHeaders],
  ];

  if (input.queryParams) {
    for (const [k, v] of Object.entries(input.queryParams)) {
      queryEntries.push([k, v]);
    }
  }

  const canonicalQuery = buildCanonicalQueryString(queryEntries);
  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = await deriveSigningKey(
    input.config.secretAccessKey,
    dateStamp,
    input.config.region,
    "s3"
  );
  const signature = bytesToHex(await hmacSha256Raw(signingKey, stringToSign));

  return `${endpoint.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

async function signedS3Request(input: {
  config: R2S3Config;
  method: "POST" | "DELETE";
  storageKey: string;
  queryParams: Record<string, string>;
  body?: string;
  contentType?: string;
}): Promise<Response> {
  const now = new Date();
  const { amzDate, dateStamp } = formatAmzDate(now);
  const endpoint = new URL(input.config.endpointUrl);
  const host = endpoint.host;
  const canonicalUri = buildCanonicalUri(input.config.bucketName, input.storageKey);
  const queryEntries = Object.entries(input.queryParams);
  const canonicalQuery = buildCanonicalQueryString(queryEntries);
  const bodyBytes = new TextEncoder().encode(input.body ?? "");
  const payloadHash = await sha256Hex(bodyBytes);

  const headerPairs: Array<[string, string]> = [
    ["host", host],
    ["x-amz-content-sha256", payloadHash],
    ["x-amz-date", amzDate],
  ];
  if (input.contentType) {
    headerPairs.push(["content-type", input.contentType]);
  }
  headerPairs.sort(([a], [b]) => compareCodePoint(a, b));
  const signedHeaders = headerPairs.map(([k]) => k).join(";");
  const canonicalHeaders = headerPairs.map(([k, v]) => `${k}:${v}\n`).join("");

  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${input.config.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = await deriveSigningKey(
    input.config.secretAccessKey,
    dateStamp,
    input.config.region,
    "s3"
  );
  const signature = bytesToHex(await hmacSha256Raw(signingKey, stringToSign));

  const headers: Record<string, string> = {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${input.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  if (input.contentType) {
    headers["Content-Type"] = input.contentType;
  }

  return fetch(`${endpoint.origin}${canonicalUri}?${canonicalQuery}`, {
    method: input.method,
    headers,
    ...(input.body !== undefined ? { body: input.body } : {}),
  });
}

export async function initiateR2MultipartUpload(input: {
  config: R2S3Config;
  storageKey: string;
  contentType: string;
}): Promise<string> {
  const res = await signedS3Request({
    config: input.config,
    method: "POST",
    storageKey: input.storageKey,
    queryParams: { uploads: "" },
    contentType: input.contentType,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Failed to initiate R2 multipart upload (${res.status}): ${text.slice(0, 200)}`);
  }
  const match = /<UploadId>([^<]+)<\/UploadId>/.exec(text);
  if (!match?.[1]) {
    throw new Error("R2 initiate multipart response missing UploadId.");
  }
  return match[1];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function completeR2MultipartUpload(input: {
  config: R2S3Config;
  storageKey: string;
  uploadId: string;
  parts: Array<{ partNumber: number; etag: string }>;
}): Promise<void> {
  if (!isValidMultipartUploadId(input.uploadId)) {
    throw new Error("Invalid multipart uploadId.");
  }
  if (!Array.isArray(input.parts) || input.parts.length === 0 || input.parts.length > 10_000) {
    throw new Error("Invalid multipart parts list.");
  }

  const seenParts = new Set<number>();
  const validatedParts: Array<{ partNumber: number; etag: string }> = [];
  for (const part of input.parts) {
    if (!Number.isInteger(part?.partNumber) || part.partNumber < 1 || part.partNumber > 10_000) {
      throw new Error("Invalid multipart part number.");
    }
    if (seenParts.has(part.partNumber)) {
      throw new Error("Duplicate multipart part number.");
    }
    if (!isValidMultipartEtag(part?.etag)) {
      throw new Error("Invalid multipart part ETag.");
    }
    seenParts.add(part.partNumber);
    validatedParts.push({
      partNumber: part.partNumber,
      etag: part.etag.trim(),
    });
  }

  const sorted = validatedParts.sort((a, b) => a.partNumber - b.partNumber);
  const body =
    "<CompleteMultipartUpload>" +
    sorted
      .map(
        (p) =>
          `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`
      )
      .join("") +
    "</CompleteMultipartUpload>";

  const res = await signedS3Request({
    config: input.config,
    method: "POST",
    storageKey: input.storageKey,
    queryParams: { uploadId: input.uploadId },
    body,
    contentType: "application/xml",
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Failed to complete R2 multipart upload (${res.status}): ${errText.slice(0, 200)}`);
  }
}

export async function abortR2MultipartUpload(input: {
  config: R2S3Config;
  storageKey: string;
  uploadId: string;
}): Promise<void> {
  if (!isValidMultipartUploadId(input.uploadId)) {
    throw new Error("Invalid multipart uploadId.");
  }
  await signedS3Request({
    config: input.config,
    method: "DELETE",
    storageKey: input.storageKey,
    queryParams: { uploadId: input.uploadId },
  }).catch(() => {});
}
