import type { ZodType } from "zod";
import { ENV, readRuntimeEnv, type RuntimeEnvSource } from "../env";
import { invokeLLM, LLMHttpError } from "../llm";

export type AIProviderId = "openai" | "gemini" | "manus";

export interface AIProviderInfo {
  id: AIProviderId;
  label: string;
  configured: boolean;
  priority: number;
}

export interface AIStatus {
  configured: boolean;
  activeProvider: AIProviderId | null;
  providers: AIProviderInfo[];
  message: string;
}

export const DEFAULT_PROVIDER_TIMEOUT_MS = 30_000;
export const MAX_PROVIDER_PROMPT_CHARS = 32_000;
export const MAX_PROVIDER_OUTPUT_TOKENS = 4_096;
export const DEFAULT_PROVIDER_MAX_RETRIES = 1;
export const MAX_ALLOWED_PROVIDER_RETRIES = 2;
export const DEFAULT_PROVIDER_RETRY_DELAY_MS = 500;

export interface AIGenerateTextRequest {
  prompt: string;
  systemPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  preferredProvider?: AIProviderId;
  timeoutMs?: number;
  maxWallClockMs?: number;
  responseFormat?: "text" | "json";
  maxRetries?: number;
  retryDelayMs?: number;
  allowFallback?: boolean;
}

export type AIGenerateErrorCode =
  | "AI_NOT_CONFIGURED"
  | "AI_PROVIDER_ERROR"
  | "AI_INVALID_OUTPUT"
  | "AI_INPUT_TOO_LARGE";

export type AIGenerateTextResult =
  | {
      ok: true;
      provider: AIProviderId;
      model: string;
      text: string;
    }
  | {
      ok: false;
      code: AIGenerateErrorCode;
      provider: AIProviderId | null;
      message: string;
      retryable?: boolean;
      httpStatus?: number;
    };

export type AIGenerateStructuredResult<T> =
  | {
      ok: true;
      provider: AIProviderId;
      model: string;
      data: T;
      rawText: string;
    }
  | {
      ok: false;
      code: AIGenerateErrorCode;
      provider: AIProviderId | null;
      message: string;
      retryable?: boolean;
      httpStatus?: number;
    };

export interface AIProvider {
  readonly id: AIProviderId;
  readonly label: string;
  readonly priority: number;
  isAvailable(): boolean;
  generateText(request: AIGenerateTextRequest): Promise<AIGenerateTextResult>;
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export function isTransientHttpStatus(status: number): boolean {
  return TRANSIENT_HTTP_STATUSES.has(status);
}

export async function cancelResponseBodySafely(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Ignore stream cancellation failures so original provider errors are never masked.
  }
}

export function sanitizeProviderErrorMessage(message: string): string {
  let clean = message;
  for (const secret of [ENV.openaiApiKey, ENV.geminiApiKey, ENV.forgeApiKey]) {
    const trimmed = secret.trim();
    if (trimmed.length > 0) {
      clean = clean.split(trimmed).join("[REDACTED]");
    }
  }
  clean = clean.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  clean = clean.replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]");
  return clean;
}

const UNAVAILABLE_MESSAGE =
  "No AI provider is configured. Add OPENAI_API_KEY, GEMINI_API_KEY, or MANUS_API_KEY (with MANUS_API_URL) in .env to enable AI summarization and captions.";

function clampMaxTokens(raw?: number): number {
  const val = raw ?? 800;
  if (!Number.isFinite(val) || val < 64) return 64;
  return Math.min(MAX_PROVIDER_OUTPUT_TOKENS, Math.floor(val));
}

function clampTimeoutMs(raw?: number): number {
  const val = raw ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  if (!Number.isFinite(val) || val <= 0) return DEFAULT_PROVIDER_TIMEOUT_MS;
  return Math.max(10, Math.min(120_000, Math.floor(val)));
}

class OpenAIProvider implements AIProvider {
  readonly id = "openai" as const;
  readonly label = "OpenAI";
  readonly priority = 1;

  isAvailable(): boolean {
    return ENV.openaiApiKey.trim().length > 0;
  }

  async generateText(request: AIGenerateTextRequest): Promise<AIGenerateTextResult> {
    if (!this.isAvailable()) {
      return { ok: false, code: "AI_NOT_CONFIGURED", provider: this.id, message: UNAVAILABLE_MESSAGE };
    }

    const model = readRuntimeEnv().openaiModel || "gpt-4o-mini";
    const messages = [
      ...(request.systemPrompt ? [{ role: "system", content: request.systemPrompt }] : []),
      { role: "user", content: request.prompt },
    ];

    const bodyPayload: Record<string, unknown> = {
      model,
      messages,
      max_tokens: clampMaxTokens(request.maxTokens),
      temperature: request.temperature ?? 0.2,
    };

    if (request.responseFormat === "json") {
      bodyPayload.response_format = { type: "json_object" };
    }

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ENV.openaiApiKey}`,
      },
      signal: AbortSignal.timeout(clampTimeoutMs(request.timeoutMs)),
      body: JSON.stringify(bodyPayload),
    });

    if (!response.ok) {
      await cancelResponseBodySafely(response);
      return {
        ok: false,
        code: "AI_PROVIDER_ERROR",
        provider: this.id,
        message: `OpenAI request failed with HTTP ${response.status}.`,
        httpStatus: response.status,
        retryable: isTransientHttpStatus(response.status),
      };
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      model?: string;
    };
    const text = data.choices?.[0]?.message?.content?.trim() ?? "";
    if (!text) {
      return {
        ok: false,
        code: "AI_PROVIDER_ERROR",
        provider: this.id,
        message: "OpenAI returned an empty completion.",
        retryable: true,
      };
    }

    return { ok: true, provider: this.id, model: data.model ?? model, text };
  }
}

class GeminiProvider implements AIProvider {
  readonly id = "gemini" as const;
  readonly label = "Google Gemini";
  readonly priority = 2;

  isAvailable(): boolean {
    return ENV.geminiApiKey.trim().length > 0;
  }

  async generateText(request: AIGenerateTextRequest): Promise<AIGenerateTextResult> {
    if (!this.isAvailable()) {
      return { ok: false, code: "AI_NOT_CONFIGURED", provider: this.id, message: UNAVAILABLE_MESSAGE };
    }

    const model = readRuntimeEnv().geminiModel || "gemini-2.0-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: clampMaxTokens(request.maxTokens),
      temperature: request.temperature ?? 0.2,
    };

    if (request.responseFormat === "json") {
      generationConfig.responseMimeType = "application/json";
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": ENV.geminiApiKey,
      },
      signal: AbortSignal.timeout(clampTimeoutMs(request.timeoutMs)),
      body: JSON.stringify({
        ...(request.systemPrompt
          ? { systemInstruction: { parts: [{ text: request.systemPrompt }] } }
          : {}),
        contents: [{ role: "user", parts: [{ text: request.prompt }] }],
        generationConfig,
      }),
    });

    if (!response.ok) {
      await cancelResponseBodySafely(response);
      return {
        ok: false,
        code: "AI_PROVIDER_ERROR",
        provider: this.id,
        message: `Gemini request failed with HTTP ${response.status}.`,
        httpStatus: response.status,
        retryable: isTransientHttpStatus(response.status),
      };
    }

    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text =
      data.candidates?.[0]?.content?.parts
        ?.map((part) => part.text ?? "")
        .join("")
        .trim() ?? "";

    if (!text) {
      return {
        ok: false,
        code: "AI_PROVIDER_ERROR",
        provider: this.id,
        message: "Gemini returned an empty completion.",
        retryable: true,
      };
    }

    return { ok: true, provider: this.id, model, text };
  }
}

class ManusLegacyProvider implements AIProvider {
  readonly id = "manus" as const;
  readonly label = "Manus Forge (Legacy)";
  readonly priority = 3;

  isAvailable(): boolean {
    return ENV.forgeApiKey.trim().length > 0 && ENV.forgeApiUrl.trim().length > 0;
  }

  async generateText(request: AIGenerateTextRequest): Promise<AIGenerateTextResult> {
    if (!this.isAvailable()) {
      return { ok: false, code: "AI_NOT_CONFIGURED", provider: this.id, message: UNAVAILABLE_MESSAGE };
    }

    let result;
    try {
      result = await invokeLLM({
        messages: [
          ...(request.systemPrompt ? [{ role: "system" as const, content: request.systemPrompt }] : []),
          { role: "user" as const, content: request.prompt },
        ],
        maxTokens: clampMaxTokens(request.maxTokens),
        ...(request.responseFormat === "json"
          ? { responseFormat: { type: "json_object" as const } }
          : {}),
        signal: AbortSignal.timeout(clampTimeoutMs(request.timeoutMs)),
        maxRetries: 0,
        skipErrorBodyRead: true,
      });
    } catch (error) {
      if (error instanceof LLMHttpError) {
        return {
          ok: false,
          code: "AI_PROVIDER_ERROR",
          provider: this.id,
          message: `Manus LLM request failed with HTTP ${error.status}.`,
          httpStatus: error.status,
          retryable: isTransientHttpStatus(error.status),
        };
      }
      throw error;
    }

    const content = result.choices[0]?.message?.content;
    const text =
      typeof content === "string"
        ? content.trim()
        : Array.isArray(content)
          ? content
              .map((part) => ("text" in part ? part.text : ""))
              .join("")
              .trim()
          : "";

    if (!text) {
      return {
        ok: false,
        code: "AI_PROVIDER_ERROR",
        provider: this.id,
        message: "Manus LLM returned an empty completion.",
        retryable: true,
      };
    }

    return { ok: true, provider: this.id, model: result.model, text };
  }
}

const REGISTERED_PROVIDERS: readonly AIProvider[] = [
  new OpenAIProvider(),
  new GeminiProvider(),
  new ManusLegacyProvider(),
];

let customProvidersOverride: readonly AIProvider[] | null = null;

/**
 * Allows unit/integration tests to inject deterministic mock AI providers without making external calls.
 */
export function setAIProvidersForTesting(providers: readonly AIProvider[] | null): void {
  customProvidersOverride = providers;
}

export function getAIProviders(): readonly AIProvider[] {
  return customProvidersOverride ?? REGISTERED_PROVIDERS;
}

export function resolveAIProvider(preferred?: AIProviderId): AIProvider | null {
  const list = getAIProviders();
  if (preferred) {
    const match = list.find((provider) => provider.id === preferred);
    if (match?.isAvailable()) return match;
    return null;
  }
  return list.find((provider) => provider.isAvailable()) ?? null;
}

export function getAIStatus(envSource?: RuntimeEnvSource): AIStatus {
  if (envSource && !customProvidersOverride) {
    const runtime = readRuntimeEnv(envSource);
    const providers: AIProviderInfo[] = [
      {
        id: "openai",
        label: "OpenAI",
        configured: runtime.openaiApiKey.trim().length > 0,
        priority: 1,
      },
      {
        id: "gemini",
        label: "Google Gemini",
        configured: runtime.geminiApiKey.trim().length > 0,
        priority: 2,
      },
      {
        id: "manus",
        label: "Manus AI",
        configured:
          runtime.forgeApiUrl.trim().length > 0 && runtime.forgeApiKey.trim().length > 0,
        priority: 3,
      },
    ];
    const active = providers.find((provider) => provider.configured) ?? null;

    return {
      configured: active !== null,
      activeProvider: active?.id ?? null,
      providers,
      message: active
        ? `AI features ready using ${active.label}.`
        : UNAVAILABLE_MESSAGE,
    };
  }

  const providers: AIProviderInfo[] = getAIProviders().map((provider) => ({
    id: provider.id,
    label: provider.label,
    configured: provider.isAvailable(),
    priority: provider.priority,
  }));

  const active = resolveAIProvider();

  return {
    configured: active !== null,
    activeProvider: active?.id ?? null,
    providers,
    message: active
      ? `AI features ready using ${active.label}.`
      : UNAVAILABLE_MESSAGE,
  };
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableProviderException(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return true;
  }
  if (error instanceof TypeError) {
    return true;
  }
  const lower = error.message.toLowerCase();
  return (
    lower.includes("timed out") ||
    lower.includes("econnreset") ||
    lower.includes("etimedout") ||
    lower.includes("fetch failed")
  );
}

async function invokeProviderWithRetries(
  provider: AIProvider,
  request: AIGenerateTextRequest
): Promise<AIGenerateTextResult> {
  const maxRetries = Math.min(
    MAX_ALLOWED_PROVIDER_RETRIES,
    Math.max(0, request.maxRetries ?? DEFAULT_PROVIDER_MAX_RETRIES)
  );
  const retryDelayMs = Math.max(0, request.retryDelayMs ?? DEFAULT_PROVIDER_RETRY_DELAY_MS);
  const perAttemptTimeoutMs = clampTimeoutMs(request.timeoutMs);
  const maxWallClockMs = Math.min(
    180_000,
    Math.max(
      perAttemptTimeoutMs,
      request.maxWallClockMs ??
        perAttemptTimeoutMs * (maxRetries + 1) + retryDelayMs * maxRetries
    )
  );
  const deadline = Date.now() + maxWallClockMs;

  let lastError: AIGenerateTextResult = {
    ok: false,
    code: "AI_PROVIDER_ERROR",
    provider: provider.id,
    message: "AI provider invocation failed.",
    retryable: false,
  };

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const remainingBeforeCall = deadline - Date.now();
    if (remainingBeforeCall <= 0) {
      return lastError;
    }

    const attemptRequest: AIGenerateTextRequest = {
      ...request,
      timeoutMs: Math.min(perAttemptTimeoutMs, remainingBeforeCall),
    };

    try {
      const result = await provider.generateText(attemptRequest);
      if (result.ok) {
        return result;
      }
      lastError = result;
      if (!result.retryable || attempt >= maxRetries) {
        return result;
      }
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : "AI provider invocation failed.";
      const retryable = isRetryableProviderException(error);
      lastError = {
        ok: false,
        code: "AI_PROVIDER_ERROR",
        provider: provider.id,
        message: sanitizeProviderErrorMessage(rawMsg),
        retryable,
      };
      if (!retryable || attempt >= maxRetries) {
        return lastError;
      }
    }

    const remainingForSleep = deadline - Date.now();
    if (remainingForSleep <= 0) {
      return lastError;
    }
    if (retryDelayMs > 0) {
      await sleep(Math.min(retryDelayMs * (attempt + 1), remainingForSleep));
    }
  }

  return lastError;
}

export async function generateAIText(request: AIGenerateTextRequest): Promise<AIGenerateTextResult> {
  const totalInputLen = (request.systemPrompt?.length ?? 0) + request.prompt.length;
  if (totalInputLen > MAX_PROVIDER_PROMPT_CHARS) {
    return {
      ok: false,
      code: "AI_INPUT_TOO_LARGE",
      provider: request.preferredProvider ?? null,
      message: `Prompt input exceeds the ${MAX_PROVIDER_PROMPT_CHARS} character bound.`,
    };
  }

  const primary = resolveAIProvider(request.preferredProvider);
  if (!primary) {
    return {
      ok: false,
      code: "AI_NOT_CONFIGURED",
      provider: request.preferredProvider ?? null,
      message: UNAVAILABLE_MESSAGE,
    };
  }

  const primaryResult = await invokeProviderWithRetries(primary, request);
  if (primaryResult.ok || !request.allowFallback || request.preferredProvider) {
    return primaryResult;
  }

  // Fallback to secondary available provider ONLY when explicitly opted in via allowFallback.
  const secondary = getAIProviders().find(
    (p) => p.id !== primary.id && p.isAvailable()
  );
  if (!secondary) {
    return primaryResult;
  }

  return invokeProviderWithRetries(secondary, request);
}

export function extractJsonStringFromProviderText(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  return trimmed;
}

/**
 * Executes a provider call in structured JSON mode and validates the output against a Zod schema.
 */
export async function generateStructuredAIJson<T>(
  request: Omit<AIGenerateTextRequest, "responseFormat">,
  schema: ZodType<T>
): Promise<AIGenerateStructuredResult<T>> {
  const textResult = await generateAIText({
    ...request,
    responseFormat: "json",
  });

  if (!textResult.ok) {
    return textResult;
  }

  const jsonCandidate = extractJsonStringFromProviderText(textResult.text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    return {
      ok: false,
      code: "AI_INVALID_OUTPUT",
      provider: textResult.provider,
      message: "AI provider returned malformed JSON output.",
    };
  }

  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    return {
      ok: false,
      code: "AI_INVALID_OUTPUT",
      provider: textResult.provider,
      message: "AI provider output failed structural schema validation.",
    };
  }

  return {
    ok: true,
    provider: textResult.provider,
    model: textResult.model,
    data: validated.data,
    rawText: jsonCandidate,
  };
}
