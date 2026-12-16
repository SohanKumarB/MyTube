import { ENV } from "../env";
import { invokeLLM } from "../llm";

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

const DEFAULT_PROVIDER_TIMEOUT_MS = 30_000;

export interface AIGenerateTextRequest {
  prompt: string;
  systemPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  preferredProvider?: AIProviderId;
  timeoutMs?: number;
}

export type AIGenerateTextResult =
  | {
      ok: true;
      provider: AIProviderId;
      model: string;
      text: string;
    }
  | {
      ok: false;
      code: "AI_NOT_CONFIGURED" | "AI_PROVIDER_ERROR";
      provider: AIProviderId | null;
      message: string;
    };

export interface AIProvider {
  readonly id: AIProviderId;
  readonly label: string;
  readonly priority: number;
  isAvailable(): boolean;
  generateText(request: AIGenerateTextRequest): Promise<AIGenerateTextResult>;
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

    const model = process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini";
    const messages = [
      ...(request.systemPrompt ? [{ role: "system", content: request.systemPrompt }] : []),
      { role: "user", content: request.prompt },
    ];

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ENV.openaiApiKey}`,
      },
      signal: AbortSignal.timeout(request.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS),
      body: JSON.stringify({
        model,
        messages,
        max_tokens: request.maxTokens ?? 800,
        temperature: request.temperature ?? 0.3,
      }),
    });

    if (!response.ok) {
      return {
        ok: false,
        code: "AI_PROVIDER_ERROR",
        provider: this.id,
        message: `OpenAI request failed with HTTP ${response.status}.`,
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

    const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.0-flash";
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": ENV.geminiApiKey,
      },
      signal: AbortSignal.timeout(request.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS),
      body: JSON.stringify({
        ...(request.systemPrompt
          ? { systemInstruction: { parts: [{ text: request.systemPrompt }] } }
          : {}),
        contents: [{ role: "user", parts: [{ text: request.prompt }] }],
        generationConfig: {
          maxOutputTokens: request.maxTokens ?? 800,
          temperature: request.temperature ?? 0.3,
        },
      }),
    });

    if (!response.ok) {
      return {
        ok: false,
        code: "AI_PROVIDER_ERROR",
        provider: this.id,
        message: `Gemini request failed with HTTP ${response.status}.`,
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

    const result = await invokeLLM({
      messages: [
        ...(request.systemPrompt ? [{ role: "system" as const, content: request.systemPrompt }] : []),
        { role: "user" as const, content: request.prompt },
      ],
      maxTokens: request.maxTokens ?? 800,
    });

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

export function getAIProviders(): readonly AIProvider[] {
  return REGISTERED_PROVIDERS;
}

export function resolveAIProvider(preferred?: AIProviderId): AIProvider | null {
  if (preferred) {
    const match = REGISTERED_PROVIDERS.find((provider) => provider.id === preferred);
    if (match?.isAvailable()) return match;
    return null;
  }
  return REGISTERED_PROVIDERS.find((provider) => provider.isAvailable()) ?? null;
}

export function getAIStatus(): AIStatus {
  const providers: AIProviderInfo[] = REGISTERED_PROVIDERS.map((provider) => ({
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

export async function generateAIText(request: AIGenerateTextRequest): Promise<AIGenerateTextResult> {
  const provider = resolveAIProvider(request.preferredProvider);
  if (!provider) {
    return {
      ok: false,
      code: "AI_NOT_CONFIGURED",
      provider: request.preferredProvider ?? null,
      message: UNAVAILABLE_MESSAGE,
    };
  }

  try {
    return await provider.generateText(request);
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : "AI provider invocation failed.";
    return {
      ok: false,
      code: "AI_PROVIDER_ERROR",
      provider: provider.id,
      message: sanitizeProviderErrorMessage(rawMsg),
    };
  }
}
