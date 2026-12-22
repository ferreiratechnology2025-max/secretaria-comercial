import path from "node:path";
import { AIProviderName, CompanyConfig } from "./types";

export interface RuntimeConfig {
  dataDir: string;
  company: CompanyConfig;
  ai: {
    provider: AIProviderName;
    baseUrl: string;
    model: string;
    apiKey?: string;
    timeoutMs: number;
    supportsImages: boolean;
  };
  whatsapp: {
    enabled: boolean;
    authDir: string;
  };
  telegram: {
    enabled: boolean;
    botToken?: string;
    chatId: string;
    pollIntervalMs: number;
  };
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "sim"].includes(value.toLowerCase());
}

export function loadConfig(overrides: Partial<{
  dataDir: string;
  aiProvider: RuntimeConfig["ai"]["provider"];
  companyName: string;
  assistantName: string;
  responsibleName: string;
  whatsappEnabled: boolean;
}> = {}): RuntimeConfig {
  const dataDir = path.resolve(
    overrides.dataDir ?? process.env.SECRETARIA_DATA_DIR ?? path.join(process.cwd(), "data"),
  );
  return {
    dataDir,
    company: {
      companyName: overrides.companyName ?? process.env.SECRETARIA_COMPANY ?? "Empresa de Demonstração",
      assistantName: overrides.assistantName ?? process.env.SECRETARIA_ASSISTANT ?? "Clara",
      responsibleName: overrides.responsibleName ?? process.env.SECRETARIA_RESPONSIBLE ?? "",
      language: "pt-BR",
      tone: "humano, cordial, seguro e consultivo",
      contactAccessMode: "open",
      allowedContacts: [],
      sendAuthorized: false,
      profile: {
        segment: "",
        description: "",
        differentials: "",
        products: [],
        objectives: [],
        limits: "",
        conditions: "",
      },
    },
    ai: {
      provider:
        overrides.aiProvider ??
        "openai-compatible",
      baseUrl: process.env.SECRETARIA_AI_BASE_URL ?? "",
      model: process.env.SECRETARIA_AI_MODEL ?? "",
      apiKey: process.env.SECRETARIA_AI_API_KEY,
      timeoutMs: Number(process.env.SECRETARIA_AI_TIMEOUT_MS ?? 30000),
      supportsImages: parseBoolean(process.env.SECRETARIA_AI_SUPPORTS_IMAGES, false),
    },
    whatsapp: {
      enabled: overrides.whatsappEnabled ?? parseBoolean(process.env.SECRETARIA_ENABLE_WHATSAPP, false),
      authDir: path.resolve(
        process.env.SECRETARIA_BAILEYS_AUTH_DIR ?? path.join(dataDir, "baileys-auth"),
      ),
    },
    telegram: {
      enabled: parseBoolean(process.env.SECRETARIA_ENABLE_TELEGRAM, false),
      botToken: process.env.SECRETARIA_TELEGRAM_BOT_TOKEN,
      chatId: process.env.SECRETARIA_TELEGRAM_CHAT_ID ?? "",
      pollIntervalMs: Math.max(2000, Number(process.env.SECRETARIA_TELEGRAM_POLL_MS ?? 5000)),
    },
  };
}
