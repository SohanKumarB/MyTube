// Platform & application values are read at use time from process.env.
export const ENV = {
  get appId() { return process.env.MANUS_PROJECT_ID ?? ""; },
  get cookieSecret() { return process.env.MANUS_JWT_SECRET ?? process.env.JWT_SECRET ?? ""; },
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
