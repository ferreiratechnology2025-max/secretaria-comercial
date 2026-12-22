/**
 * Voz é uma capacidade opcional do núcleo. Este arquivo contém somente o
 * contrato e a política determinística; nenhum provedor é importado aqui.
 * Persistência, registro da conversa e handoff continuam pertencendo ao
 * CommercialCore.
 */

export type VoiceResponseMode = "text_only" | "audio_when_inbound_audio" | "audio_preferred";

export type TextToSpeechProvider = "disabled" | "edge-tts" | "azure-speech" | "external-api";

export type SpeechToTextProvider = "disabled" | "faster-whisper" | "external-api";

const RESPONSE_MODES: VoiceResponseMode[] = ["text_only", "audio_when_inbound_audio", "audio_preferred"];
const TTS_PROVIDERS: TextToSpeechProvider[] = ["disabled", "edge-tts", "azure-speech", "external-api"];
const STT_PROVIDERS: SpeechToTextProvider[] = ["disabled", "faster-whisper", "external-api"];

export function defaultVoiceConfiguration(): VoiceConfiguration {
  return {
    responseMode: "text_only",
    tts: {
      provider: "disabled",
      // Experimental owner preference; the provider remains disabled until
      // commercial terms and availability are confirmed.
      voice: "pt-BR-ThalitaNeural",
      timeoutMs: 15_000,
    },
    stt: {
      provider: "disabled",
      model: "base",
      timeoutMs: 30_000,
    },
  };
}

export interface VoiceConfiguration {
  responseMode: VoiceResponseMode;
  tts: {
    provider: TextToSpeechProvider;
    voice?: string;
    endpoint?: string;
    timeoutMs: number;
  };
  stt: {
    provider: SpeechToTextProvider;
    endpoint?: string;
    model?: string;
    timeoutMs: number;
  };
}

export interface SpeechToTextInput {
  audio: Uint8Array;
  mimeType: string;
  language: string;
  prompt?: string;
}

export interface SpeechTranscript {
  text: string;
  language?: string;
  confidence?: number;
  durationMs?: number;
}

export interface SpeechToTextPort {
  transcribe(input: SpeechToTextInput): Promise<SpeechTranscript>;
}

export interface TextToSpeechInput {
  text: string;
  language: string;
  voice: string;
}

export interface SynthesizedAudio {
  audio: Uint8Array;
  mimeType: string;
  voice: string;
  durationMs?: number;
}

export interface TextToSpeechPort {
  synthesize(input: TextToSpeechInput): Promise<SynthesizedAudio>;
}

export type SpeechToTextProviderFactory = (configuration: VoiceConfiguration["stt"]) => SpeechToTextPort;

export interface SpeechToTextManagerOptions {
  fasterWhisper?: SpeechToTextProviderFactory;
  externalApi?: SpeechToTextProviderFactory;
}

function timeoutValue(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(1_000, Math.min(Math.round(parsed), 300_000)) : fallback;
}

/** Normalize persisted/panel input without allowing an unknown provider to reach a runtime adapter. */
export function normalizeVoiceConfiguration(value: unknown): VoiceConfiguration {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const base = defaultVoiceConfiguration();
  const rawTts = raw.tts && typeof raw.tts === "object" ? raw.tts as Record<string, unknown> : {};
  const rawStt = raw.stt && typeof raw.stt === "object" ? raw.stt as Record<string, unknown> : {};
  const responseMode = RESPONSE_MODES.includes(raw.responseMode as VoiceResponseMode)
    ? raw.responseMode as VoiceResponseMode
    : base.responseMode;
  // Existing installations may still contain the historical Ferreira Voice
  // value. It is deliberately not a public provider anymore; normalize it to
  // the safe textual default without touching the persisted history.
  const legacyFerreiraVoice = rawTts.provider === "ferreira-voice";
  const ttsProvider = !legacyFerreiraVoice && TTS_PROVIDERS.includes(rawTts.provider as TextToSpeechProvider)
    ? rawTts.provider as TextToSpeechProvider
    : base.tts.provider;
  const sttProvider = STT_PROVIDERS.includes(rawStt.provider as SpeechToTextProvider)
    ? rawStt.provider as SpeechToTextProvider
    : base.stt.provider;
  const clean = (candidate: unknown, fallback: string | undefined): string | undefined => {
    if (typeof candidate !== "string") return fallback;
    const trimmed = candidate.trim();
    return trimmed || undefined;
  };
  return {
    responseMode,
    tts: {
      provider: ttsProvider,
      voice: clean(rawTts.voice, base.tts.voice),
      endpoint: clean(rawTts.endpoint, base.tts.endpoint),
      timeoutMs: timeoutValue(rawTts.timeoutMs, base.tts.timeoutMs),
    },
    stt: {
      provider: sttProvider,
      endpoint: clean(rawStt.endpoint, base.stt.endpoint),
      model: clean(rawStt.model, base.stt.model),
      timeoutMs: timeoutValue(rawStt.timeoutMs, base.stt.timeoutMs),
    },
  };
}

function copyVoiceConfiguration(configuration: VoiceConfiguration): VoiceConfiguration {
  return normalizeVoiceConfiguration(configuration);
}

/**
 * Runtime selector for STT. The provider instance is created only when the
 * panel enables it, and the provider itself may load a model on first audio.
 */
export class SpeechToTextManager {
  private configuration: VoiceConfiguration;
  private provider: SpeechToTextPort | undefined;

  public constructor(
    configuration: VoiceConfiguration = defaultVoiceConfiguration(),
    private readonly factories: SpeechToTextManagerOptions = {},
  ) {
    this.configuration = copyVoiceConfiguration(configuration);
    this.rebuildProvider();
  }

  public configure(configuration: VoiceConfiguration): void {
    this.closeProvider();
    this.configuration = copyVoiceConfiguration(configuration);
    this.rebuildProvider();
  }

  public getConfiguration(): VoiceConfiguration {
    return copyVoiceConfiguration(this.configuration);
  }

  public getStatus(): { provider: SpeechToTextProvider; enabled: boolean; available: boolean; model?: string } {
    return {
      provider: this.configuration.stt.provider,
      enabled: this.configuration.stt.provider !== "disabled",
      available: Boolean(this.provider),
      model: this.configuration.stt.model,
    };
  }

  public async transcribe(input: SpeechToTextInput): Promise<SpeechTranscript> {
    if (!this.provider || this.configuration.stt.provider === "disabled") {
      throw new Error("stt_unavailable");
    }
    return this.provider.transcribe(input);
  }

  public async close(): Promise<void> {
    const provider = this.provider as (SpeechToTextPort & { close?: () => Promise<void> | void }) | undefined;
    this.provider = undefined;
    if (provider?.close) await provider.close();
  }

  private rebuildProvider(): void {
    const factory = this.configuration.stt.provider === "faster-whisper"
      ? this.factories.fasterWhisper
      : this.configuration.stt.provider === "external-api"
        ? this.factories.externalApi
        : undefined;
    this.provider = factory ? factory(this.configuration.stt) : undefined;
  }

  private closeProvider(): void {
    const provider = this.provider as (SpeechToTextPort & { close?: () => Promise<void> | void }) | undefined;
    this.provider = undefined;
    if (provider?.close) void provider.close();
  }
}

export interface VoiceResponseContext {
  inboundKind: "text" | "audio" | "document" | "image";
  text: string;
  ttsAvailable: boolean;
}

export interface VoiceResponsePlan {
  sendText: boolean;
  attemptAudio: boolean;
  textIsRequired: boolean;
  reason: "text_only" | "audio_preferred" | "audio_for_audio_inbound" | "commercial_text_required" | "tts_unavailable";
}

/** Prices, payment conditions and links must remain readable even when audio is enabled. */
export function containsTextOnlyCommercialData(text: string): boolean {
  return /(?:R\$|\b\d[\d.]*,\d{2}\b|\b\d+%|https?:\/\/|www\.|wa\.me\/)/i.test(text);
}

export function planVoiceResponse(
  configuration: VoiceConfiguration,
  context: VoiceResponseContext,
): VoiceResponsePlan {
  const commercialText = containsTextOnlyCommercialData(context.text);
  if (configuration.responseMode === "text_only") {
    return { sendText: true, attemptAudio: false, textIsRequired: true, reason: "text_only" };
  }
  if (!context.ttsAvailable || configuration.tts.provider === "disabled") {
    return { sendText: true, attemptAudio: false, textIsRequired: true, reason: "tts_unavailable" };
  }
  if (commercialText) {
    return { sendText: true, attemptAudio: true, textIsRequired: true, reason: "commercial_text_required" };
  }
  if (configuration.responseMode === "audio_preferred") {
    return { sendText: false, attemptAudio: true, textIsRequired: false, reason: "audio_preferred" };
  }
  if (context.inboundKind === "audio") {
    return { sendText: false, attemptAudio: true, textIsRequired: false, reason: "audio_for_audio_inbound" };
  }
  return { sendText: true, attemptAudio: false, textIsRequired: true, reason: "audio_for_audio_inbound" };
}

export function transcriptionUnavailableReply(): string {
  return "Não consegui transcrever seu áudio agora. Pode me enviar essa informação por escrito, por favor?";
}

