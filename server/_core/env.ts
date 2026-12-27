import { AsyncLocalStorage } from "node:async_hooks";

export type RuntimeEnvSource = Record<string, unknown>;

const scopedRuntimeEnvStorage = new AsyncLocalStorage<RuntimeEnvSource>();

export function runWithRuntimeEnv<T>(envSource: RuntimeEnvSource, fn: () => T): T {
  return scopedRuntimeEnvStorage.run(envSource, fn);
}

function getProcessEnv(): Record<string, string | undefined> {
  return typeof process !== "undefined" && process.env ? process.env : {};
}

function readStringEnv(source: RuntimeEnvSource, key: string): string {
  const val = source[key];
  return typeof val === "string" ? val : "";
}

function mergeEnvSources(source?: RuntimeEnvSource): RuntimeEnvSource {
  const proc = getProcessEnv();
  const scoped = scopedRuntimeEnvStorage.getStore();
  if (!scoped && !source) return proc;
  return {
    ...proc,
    ...(scoped ?? {}),
    ...(source ?? {}),
  };
}

export function readRuntimeEnv(source?: RuntimeEnvSource) {
  const s = mergeEnvSources(source);
  const manusSecret = readStringEnv(s, "MANUS_JWT_SECRET").trim();
  const maxVideoRaw = Number(readStringEnv(s, "MAX_VIDEO_UPLOAD_MB") || "500");
  const maxImageRaw = Number(readStringEnv(s, "MAX_IMAGE_UPLOAD_MB") || "10");

  const nodeEnv = readStringEnv(s, "NODE_ENV").trim().toLowerCase();
  const isProduction = nodeEnv === "production";

  return {
    appId: readStringEnv(s, "MANUS_PROJECT_ID"),
    cookieSecret: manusSecret || readStringEnv(s, "JWT_SECRET").trim(),
    databaseUrl: readStringEnv(s, "DATABASE_URL") || "./data/mytube.db",
    trustProxy: readStringEnv(s, "TRUST_PROXY") || "false",
    mediaStorageDir: readStringEnv(s, "MEDIA_STORAGE_DIR") || "./storage/media",
    maxVideoUploadMb: Number.isFinite(maxVideoRaw) && maxVideoRaw > 0 ? maxVideoRaw : 500,
    maxImageUploadMb: Number.isFinite(maxImageRaw) && maxImageRaw > 0 ? maxImageRaw : 10,
    oAuthServerUrl: readStringEnv(s, "MANUS_OAUTH_API_URL"),
    ownerOpenId: readStringEnv(s, "OWNER_OPEN_ID"),
    appOrigin: readStringEnv(s, "APP_ORIGIN").trim(),
    allowedOrigins: readStringEnv(s, "ALLOWED_ORIGINS").trim(),
    nodeEnv,
    isProduction,
    forgeApiUrl: readStringEnv(s, "MANUS_API_URL"),
    forgeApiKey: readStringEnv(s, "MANUS_API_KEY"),
    openaiApiKey: readStringEnv(s, "OPENAI_API_KEY"),
    openaiModel: readStringEnv(s, "OPENAI_MODEL").trim() || "gpt-4o-mini",
    geminiApiKey: readStringEnv(s, "GEMINI_API_KEY"),
    geminiModel: readStringEnv(s, "GEMINI_MODEL").trim() || "gemini-2.0-flash",
    r2AccountId: readStringEnv(s, "R2_ACCOUNT_ID").trim(),
    r2AccessKeyId: readStringEnv(s, "R2_ACCESS_KEY_ID").trim(),
    r2SecretAccessKey: readStringEnv(s, "R2_SECRET_ACCESS_KEY").trim(),
    r2BucketName: readStringEnv(s, "R2_BUCKET_NAME").trim() || "mytube-media",
    r2S3Endpoint: readStringEnv(s, "R2_S3_ENDPOINT").trim(),
  };
}

// Platform & application values are read at use time from request-scoped Worker env or process.env.
export const ENV = {
  get appId() { return readRuntimeEnv().appId; },
  get cookieSecret() { return readRuntimeEnv().cookieSecret; },
  get databaseUrl() { return readRuntimeEnv().databaseUrl; },
  get trustProxy() { return readRuntimeEnv().trustProxy; },
  get mediaStorageDir() { return readRuntimeEnv().mediaStorageDir; },
  get maxVideoUploadMb() { return readRuntimeEnv().maxVideoUploadMb; },
  get maxImageUploadMb() { return readRuntimeEnv().maxImageUploadMb; },
  get oAuthServerUrl() { return readRuntimeEnv().oAuthServerUrl; },
  // Preserve the legacy hint when supplied; otherwise roles remain application data.
  get ownerOpenId() { return readRuntimeEnv().ownerOpenId; },
  get isProduction() { return readRuntimeEnv().isProduction; },
  get forgeApiUrl() { return readRuntimeEnv().forgeApiUrl; },
  get forgeApiKey() { return readRuntimeEnv().forgeApiKey; },
  get openaiApiKey() { return readRuntimeEnv().openaiApiKey; },
  get geminiApiKey() { return readRuntimeEnv().geminiApiKey; },
};

const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;
const MIN_PRODUCTION_JWT_SECRET_UNIQUE_CHARS = 8;

const WEAK_JWT_SECRET_VALUES = new Set([
  "change-me-to-a-long-random-secret",
  "changeme",
  "change-me",
  "replace-with-a-real-secret",
  "your-secret-key",
  "jwt_secret",
  "secret",
  "default-secret",
  "mytube-secret",
  "dev-secret",
  "development-secret",
  "test-secret",
  "12345678901234567890123456789012",
  "00000000000000000000000000000000",
]);

const WEAK_JWT_SECRET_SUBSTRINGS = [
  "change-me",
  "changeme",
  "replace-me",
  "your-secret",
  "example-secret",
  "placeholder",
];

export type JwtSecretRejectionReason = "missing" | "too_short" | "placeholder" | "low_entropy";

export function validateProductionJwtSecret(secret: string): {
  valid: boolean;
  reason?: JwtSecretRejectionReason;
} {
  const trimmed = secret.trim();
  if (!trimmed) {
    return { valid: false, reason: "missing" };
  }
  if (trimmed.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
    return { valid: false, reason: "too_short" };
  }
  const lower = trimmed.toLowerCase();
  if (
    WEAK_JWT_SECRET_VALUES.has(lower) ||
    WEAK_JWT_SECRET_SUBSTRINGS.some((fragment) => lower.includes(fragment))
  ) {
    return { valid: false, reason: "placeholder" };
  }
  if (new Set(trimmed).size < MIN_PRODUCTION_JWT_SECRET_UNIQUE_CHARS) {
    return { valid: false, reason: "low_entropy" };
  }
  return { valid: true };
}

/**
 * Enforces a strong signing secret in production without logging or exposing the secret value.
 */
export function assertProductionJwtSecret(
  secret: string = ENV.cookieSecret,
  isProduction: boolean = ENV.isProduction
): void {
  if (!isProduction) return;
  const result = validateProductionJwtSecret(secret);
  if (!result.valid) {
    throw new Error(
      "Production startup blocked: JWT_SECRET (or MANUS_JWT_SECRET) is missing, uses a placeholder value, or is too weak. Configure a random secret of at least 32 characters before starting in production."
    );
  }
}
