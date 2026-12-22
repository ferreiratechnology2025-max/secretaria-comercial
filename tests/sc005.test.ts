import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SimulatedAIProvider } from "../src/ai";
import { CommercialCore } from "../src/commercial";
import { CommercialStore } from "../src/db";
import {
  containsTextOnlyCommercialData,
  defaultVoiceConfiguration,
  SpeechToTextManager,
  SpeechToTextPort,
  planVoiceResponse,
  normalizeVoiceConfiguration,
  transcriptionUnavailableReply,
  VoiceConfiguration,
} from "../src/voice";
import { splitTelegramMessage } from "../src/telegram-adapter";

const baseConfiguration: VoiceConfiguration = {
  responseMode: "audio_when_inbound_audio",
  tts: { provider: "edge-tts", voice: "pt-BR-FranciscaNeural", timeoutMs: 15_000 },
  stt: { provider: "faster-whisper", model: "base", timeoutMs: 30_000 },
};

class FakeSpeechToText implements SpeechToTextPort {
  public async transcribe(input: { audio: Uint8Array; mimeType: string; language: string }): Promise<{ text: string; language: string }> {
    assert.equal(input.mimeType, "audio/ogg");
    assert.equal(input.language, "pt-BR");
    return { text: "Olá, Patrícia.", language: "pt" };
  }
}

async function run(): Promise<void> {
  assert.equal(normalizeVoiceConfiguration({ tts: { provider: "azure-speech" } }).tts.provider, "azure-speech");
  assert.equal(normalizeVoiceConfiguration({ tts: { provider: "ferreira-voice" } }).tts.provider, "disabled");
  assert.equal(containsTextOnlyCommercialData("O total é R$ 1.200,00. Envio https://exemplo.invalid por texto."), true);
  assert.deepEqual(
    planVoiceResponse(baseConfiguration, {
      inboundKind: "audio",
      text: "Entendi sua necessidade.",
      ttsAvailable: true,
    }),
    { sendText: false, attemptAudio: true, textIsRequired: false, reason: "audio_for_audio_inbound" },
  );
  assert.deepEqual(
    planVoiceResponse(baseConfiguration, {
      inboundKind: "audio",
      text: "O total é R$ 1.200,00 e envio o link https://exemplo.invalid por texto.",
      ttsAvailable: true,
    }),
    { sendText: true, attemptAudio: true, textIsRequired: true, reason: "commercial_text_required" },
  );
  assert.deepEqual(
    planVoiceResponse(baseConfiguration, {
      inboundKind: "audio",
      text: "Entendi sua necessidade.",
      ttsAvailable: false,
    }),
    { sendText: true, attemptAudio: false, textIsRequired: true, reason: "tts_unavailable" },
  );
  assert.match(transcriptionUnavailableReply(), /enviar essa informação por escrito/i);

  const disabledManager = new SpeechToTextManager(defaultVoiceConfiguration());
  assert.equal(disabledManager.getStatus().enabled, false);
  await assert.rejects(
    disabledManager.transcribe({ audio: new Uint8Array([1]), mimeType: "audio/ogg", language: "pt-BR" }),
    /stt_unavailable/,
  );
  const enabledManager = new SpeechToTextManager(defaultVoiceConfiguration(), {
    fasterWhisper: () => new FakeSpeechToText(),
  });
  enabledManager.configure({
    ...defaultVoiceConfiguration(),
    stt: { provider: "faster-whisper", model: "base", timeoutMs: 30_000 },
  });
  assert.equal(enabledManager.getStatus().enabled, true);
  assert.equal(enabledManager.getStatus().available, true);
  assert.deepEqual(
    await enabledManager.transcribe({ audio: new Uint8Array([1]), mimeType: "audio/ogg", language: "pt-BR" }),
    { text: "Olá, Patrícia.", language: "pt" },
  );
  await enabledManager.close();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc005-audio-"));
  const store = new CommercialStore(path.join(root, "secretaria.sqlite3"));
  const company = {
    companyName: "Empresa Fictícia",
    assistantName: "Clara",
    responsibleName: "",
    language: "pt-BR",
    tone: "humano e consultivo",
    contactAccessMode: "open" as const,
    allowedContacts: [],
    sendAuthorized: false,
    profile: { segment: "", description: "", differentials: "", products: [], objectives: [], limits: "", conditions: "" },
  };
  const core = new CommercialCore(store, company, new SimulatedAIProvider());
  const audioFallback = await core.receive({
    contactId: "audio-cliente",
    externalEventId: "audio-1",
    text: "",
    kind: "audio",
    attachments: [{ kind: "audio", mimeType: "audio/ogg", byteLength: 4, processingError: "stt_unavailable" }],
  });
  assert.equal(audioFallback.status, "fallback");
  assert.equal(audioFallback.reason, "transcription_unavailable");
  assert.match(audioFallback.reply ?? "", /enviar essa informação por escrito/i);
  assert.equal(store.listMessages("audio-cliente").length, 2);
  store.close();
  fs.rmSync(root, { recursive: true, force: true });

  const long = `Cabeçalho\n${"informação comercial completa ".repeat(420)}`;
  const chunks = splitTelegramMessage(long);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 4_000));
  assert.equal(chunks.join("\n").replace(/\n+/g, " ").replace(/\s+/g, " ").trim(), long.replace(/\n+/g, " ").replace(/\s+/g, " ").trim());

  console.log("SC-005 contract tests: PASS");
  console.log("- voz e transcrição configuráveis independentemente");
  console.log("- áudio condicionado ao inbound com fallback textual");
  console.log("- preços e links preservados por texto");
  console.log("- resumo Telegram dividido sem truncamento");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

