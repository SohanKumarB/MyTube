// Platform & application values are read at use time from process.env.
export const ENV = {
  get appId() { return process.env.MANUS_PROJECT_ID ?? ""; },
  get cookieSecret() {
    const manusSecret = process.env.MANUS_JWT_SECRET?.trim();
    if (manusSecret) return manusSecret;
    return (process.env.JWT_SECRET ?? "").trim();
  },
  get databaseUrl() { return process.env.DATABASE_URL ?? "./data/mytube.db"; },
  get trustProxy() { return process.env.TRUST_PROXY ?? "false"; },
  get mediaStorageDir() { return process.env.MEDIA_STORAGE_DIR ?? "./storage/media"; },
  get maxVideoUploadMb() {
    const parsed = Number(process.env.MAX_VIDEO_UPLOAD_MB ?? "500");
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 500;
  },
  get maxImageUploadMb() {
    const parsed = Number(process.env.MAX_IMAGE_UPLOAD_MB ?? "10");
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
  },
  get oAuthServerUrl() { return process.env.MANUS_OAUTH_API_URL ?? ""; },
  // Preserve the legacy hint when supplied; otherwise roles remain application data.
  get ownerOpenId() { return process.env.OWNER_OPEN_ID ?? ""; },
  get isProduction() { return process.env.NODE_ENV === "production"; },
  get forgeApiUrl() { return process.env.MANUS_API_URL ?? ""; },
  get forgeApiKey() { return process.env.MANUS_API_KEY ?? ""; },
  get openaiApiKey() { return process.env.OPENAI_API_KEY ?? ""; },
  get geminiApiKey() { return process.env.GEMINI_API_KEY ?? ""; },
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
