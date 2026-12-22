import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AIProviderManager } from "../src/ai";
import { hashRecoverySecret, verifyPassword } from "../src/auth";
import { BaileysAdapter } from "../src/baileys-adapter";
import { CommercialCore } from "../src/commercial";
import { CommercialStore } from "../src/db";
import { PanelServer } from "../src/panel-server";
import { ProspectingQueue } from "../src/prospecting-queue";
import { SecretStore } from "../src/secret-store";
import { TelegramAdapter } from "../src/telegram-adapter";
import { CompanyConfig } from "../src/types";
import { SpeechToTextManager } from "../src/voice";
import { UpdateManager } from "../src/updater";

interface ResponseData {
  status: number;
  body: any;
  cookie?: string;
}

async function request(baseUrl: string, route: string, options: { method?: string; body?: unknown; cookie?: string; csrf?: string } = {}): Promise<ResponseData> {
  const headers: Record<string, string> = { Connection: "close" };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.csrf) headers["X-Secretaria-CSRF"] = options.csrf;
  const response = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : {},
    cookie: response.headers.get("set-cookie")?.split(";", 1)[0],
  };
}

async function main(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc003-panel-"));
  const databasePath = path.join(root, "secretaria.sqlite3");
  const publicDir = path.resolve(__dirname, "../../public");
  const company: CompanyConfig = {
    companyName: "Empresa de Teste",
    assistantName: "Clara",
    responsibleName: "",
    language: "pt-BR",
    tone: "humano, cordial, seguro e consultivo",
    contactAccessMode: "open",
    allowedContacts: [],
    sendAuthorized: false,
    profile: { segment: "", description: "", differentials: "", products: [], objectives: [], limits: "", conditions: "" },
  };
  const store = new CommercialStore(databasePath);
  const secretStore = new SecretStore(root);
  secretStore.set("ai-provider-key", "fictitious-ai-secret");
  const aiManager = new AIProviderManager({
    provider: "simulated",
    baseUrl: "http://127.0.0.1:8000/v1",
    model: "secretaria-model",
    keyPresent: false,
    supportsImages: false,
    lastTestStatus: "not_tested",
    lastImageTestStatus: "not_tested",
  });
  const core = new CommercialCore(store, company, aiManager.getProvider());
  const adapter = new BaileysAdapter({ authDir: path.join(root, "baileys-auth"), enabled: true, sendAuthorized: false, core, store });
  const telegram = new TelegramAdapter({ enabled: false, chatId: "", pollIntervalMs: 5000, store, core, secretStore });
  const voice = new SpeechToTextManager(store.getVoiceConfiguration());
  const prospectingQueue = new ProspectingQueue({
    store,
    core,
    canDispatch: () => false,
    dispatchOutbox: async () => undefined,
  });
  const updater = new UpdateManager({ dataDir: root, currentVersion: "0.1.4-alpha", apiBaseUrl: "http://127.0.0.1:1" });
  const panel = new PanelServer({ core, store, adapter, telegram, aiManager, voice, prospectingQueue, updater, publicDir, host: "127.0.0.1", port: 0 });

  try {
    const baseUrl = await panel.start();
    const initial = await request(baseUrl, "/api/auth/status");
    assert.equal(initial.status, 200);
    assert.equal(initial.body.setupRequired, true);

    const setup = await request(baseUrl, "/api/auth/setup", {
      method: "POST",
      body: {
        password: "senha-panel-123",
        companyName: "Oficina Horizonte",
        assistantName: "Clara",
        responsibleName: "Marina",
      },
    });
    assert.equal(setup.status, 200);
    assert.ok(setup.body.csrf);
    assert.ok(setup.cookie);
    assert.match(setup.body.recoveryKey, /^SC-[A-Za-z0-9_-]+$/);

    const cookie = setup.cookie as string;
    const csrf = setup.body.csrf as string;
    const page = await fetch(`${baseUrl}/`, { headers: { Connection: "close" } });
    assert.equal(page.status, 200);
    const pageText = await page.text();
    assert.match(pageText, /Secretária Comercial/);
    assert.match(pageText, /value="azure-speech"/);
    assert.match(pageText, /Edge TTS é experimental/);
    assert.doesNotMatch(pageText, /value="ferreira-voice"/);
    assert.match(pageText, /prospecting-queue-start/);
    assert.match(await (await fetch(`${baseUrl}/`, { headers: { Connection: "close" } })).text(), /Vamos gerar negócios\./);

    const config = await request(baseUrl, "/api/config", { cookie });
    assert.equal(config.status, 200);
    assert.equal(config.body.company.companyName, "Oficina Horizonte");
    assert.equal(config.body.company.responsibleName, "Marina");
    assert.deepEqual(config.body.company.profile.products, []);
    assert.equal(config.body.company.profile.segment, "");
    assert.equal(config.body.security.recoveryKeyConfigured, true);
    assert.equal(Object.prototype.hasOwnProperty.call(config.body.company, "contactAccessMode"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(config.body.company, "allowedContacts"), false);
    assert.equal(config.body.onboarding.essentialReady, false);
    assert.equal(config.body.onboarding.completedCount, 0);
    assert.equal(config.body.voice.responseMode, "text_only");
    assert.equal(config.body.voice.stt.provider, "disabled");
    assert.equal(config.body.update.currentVersion, "0.1.4-alpha");
    assert.equal(config.body.update.channel, "alpha");
    assert.equal(config.body.update.automaticEnabled, false);
    const updateChannel = await request(baseUrl, "/api/update/channel", {
      method: "POST",
      cookie,
      csrf,
      body: { channel: "stable" },
    });
    assert.equal(updateChannel.status, 200);
    assert.equal(updateChannel.body.update.channel, "stable");
    const updatePreference = await request(baseUrl, "/api/update/automatic", {
      method: "POST",
      cookie,
      csrf,
      body: { enabled: true },
    });
    assert.equal(updatePreference.status, 200);
    assert.equal(updatePreference.body.update.automaticEnabled, true);
    assert.equal(updatePreference.body.update.channel, "stable");
    const updateCheck = await request(baseUrl, "/api/update/check", { method: "POST", cookie, csrf, body: {} });
    assert.equal(updateCheck.status, 200);
    assert.equal(updateCheck.body.update.state, "failed");
    const voiceEnabled = await request(baseUrl, "/api/config/voice", {
      method: "POST",
      cookie,
      csrf,
      body: {
        responseMode: "audio_when_inbound_audio",
        sttProvider: "faster-whisper",
        sttModel: "base",
        sttTimeoutMs: 30_000,
        ttsProvider: "disabled",
        ttsVoice: "pt-BR-ThalitaNeural",
      },
    });
    assert.equal(voiceEnabled.status, 200);
    assert.equal(voiceEnabled.body.voice.stt.provider, "faster-whisper");
    assert.equal(voiceEnabled.body.voice.stt.model, "base");
    assert.equal(store.getVoiceConfiguration().stt.provider, "faster-whisper");
    const azureVoice = await request(baseUrl, "/api/config/voice", {
      method: "POST",
      cookie,
      csrf,
      body: {
        responseMode: "text_only",
        sttProvider: "disabled",
        ttsProvider: "azure-speech",
        ttsVoice: "pt-BR-ThalitaNeural",
        ttsEndpoint: "https://brazilsouth.tts.speech.microsoft.com/cognitiveservices/v1",
      },
    });
    assert.equal(azureVoice.status, 200);
    assert.equal(azureVoice.body.voice.tts.provider, "azure-speech");
    const legacyVoice = await request(baseUrl, "/api/config/voice", {
      method: "POST",
      cookie,
      csrf,
      body: { ttsProvider: "ferreira-voice" },
    });
    assert.equal(legacyVoice.status, 200);
    assert.equal(legacyVoice.body.voice.tts.provider, "disabled");
    assert.equal(store.getVoiceConfiguration().tts.provider, "disabled");
    const voiceDisabled = await request(baseUrl, "/api/config/voice", {
      method: "POST",
      cookie,
      csrf,
      body: { responseMode: "text_only", sttProvider: "disabled", ttsProvider: "disabled" },
    });
    assert.equal(voiceDisabled.status, 200);
    assert.equal(voiceDisabled.body.voice.responseMode, "text_only");
    assert.equal(voiceDisabled.body.voice.stt.provider, "disabled");
    assert.equal(store.getVoiceConfiguration().stt.provider, "disabled");
    const initialSummary = await request(baseUrl, "/api/summary", { cookie });
    assert.equal(initialSummary.body.automatic.state, "blocked");
    assert.equal(initialSummary.body.automatic.sendAuthorized, false);
    assert.equal(Object.prototype.hasOwnProperty.call(config.body.ai, "apiKey"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(config.body.ai, "provider"), false);

    assert.match(pageText, /autocomplete="current-password"/);
    assert.match(pageText, /id="auth-password-toggle"/);
    assert.match(pageText, /id="auth-feedback"/);

    const blockedStart = await request(baseUrl, "/api/onboarding/start", { method: "POST", cookie, csrf, body: {} });
    assert.equal(blockedStart.status, 409);
    assert.equal(blockedStart.body.error, "essential_setup_incomplete");

    const knowledge = await request(baseUrl, "/api/knowledge", {
      method: "POST",
      cookie,
      csrf,
      body: {
        category: "pricing",
        title: "Preço de teste",
        body: "O preço vigente é confirmado pela equipe antes da contratação.",
        equivalentTerms: "valor, investimento",
      },
    });
    assert.equal(knowledge.status, 200);
    assert.equal(knowledge.body.entry.category, "pricing");
    assert.equal(knowledge.body.knowledge.summary.activeEntries, 1);
    const importedText = Buffer.from("Diferencial: acompanhamento humano na implantação.").toString("base64");
    const imported = await request(baseUrl, "/api/knowledge/import", {
      method: "POST",
      cookie,
      csrf,
      body: {
        fileName: "diferencial.txt",
        mimeType: "text/plain",
        category: "benefits_differentials",
        dataBase64: importedText,
      },
    });
    assert.equal(imported.status, 200);
    assert.equal(imported.body.document.status, "ready");
    assert.match(imported.body.entry.body, /acompanhamento humano/);
    const knowledgeConfig = await request(baseUrl, "/api/config", { cookie });
    assert.equal(knowledgeConfig.body.knowledge.entries.length, 2);

    const saved = await request(baseUrl, "/api/config/company", {
      method: "POST",
      cookie,
      csrf,
      body: {
        companyName: "Oficina Horizonte",
        assistantName: "Clara",
        responsibleName: "Marina",
        profile: {
          segment: "serviços B2B",
          description: "Atendimento comercial de teste",
          differentials: "Acompanhamento humano na implantação",
          products: ["diagnóstico"],
          objectives: ["qualificar"],
          limits: "não prometer prazo",
          conditions: "confirmar proposta com a equipe",
        },
        allowedContacts: "cliente-panel",
        testMode: false,
      },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.company.responsibleName, "Marina");
    assert.equal(saved.body.company.profile.differentials, "Acompanhamento humano na implantação");
    assert.equal(saved.body.company.profile.products[0], "diagnóstico");
    assert.equal(Object.prototype.hasOwnProperty.call(saved.body.company, "contactAccessMode"), false);

    const simulated = await request(baseUrl, "/api/simulator/message", {
      method: "POST",
      cookie,
      csrf,
      body: { contactId: "cliente-panel", displayName: "Cliente Painel", text: "Olá, preciso de ajuda." },
    });
    assert.equal(simulated.status, 200);
    assert.equal(simulated.body.result.status, "processed");
    assert.match(simulated.body.contactId, /^simulator:/);

    const newIndividual = await request(baseUrl, "/api/simulator/message", {
      method: "POST",
      cookie,
      csrf,
      body: { contactId: "cliente-novo", displayName: "Novo Cliente", text: "Olá, quero conhecer o serviço." },
    });
    assert.equal(newIndividual.status, 200);
    assert.equal(newIndividual.body.result.status, "processed");

    const legacySettings = await request(baseUrl, "/api/config/company", {
      method: "POST",
      cookie,
      csrf,
      body: { testMode: true, allowedContacts: "cliente-panel" },
    });
    assert.equal(legacySettings.status, 200);
    assert.equal(Object.prototype.hasOwnProperty.call(legacySettings.body.company, "contactAccessMode"), false);
    assert.equal(store.getCompanyConfig()?.contactAccessMode, "open");
    assert.equal(store.getCompanyConfig()?.allowedContacts.length, 0);

    const contacts = await request(baseUrl, "/api/contacts", { cookie });
    assert.equal(contacts.body.contacts.length, 0);
    const detail = await request(baseUrl, `/api/contacts/${encodeURIComponent(simulated.body.contactId)}`, { cookie });
    assert.equal(detail.body.messages.length, 2);
    assert.equal(detail.body.contact.memory.need, "Olá, preciso de ajuda.");
    assert.equal(detail.body.contact.label, "Cliente Painel");

    store.ensureContact("5511999999999@s.whatsapp.net");
    store.ensureContact("12345678901234@lid");
    const presentedContacts = await request(baseUrl, "/api/contacts", { cookie });
    assert.equal(presentedContacts.body.contacts.find((item: any) => item.contactId === "5511999999999@s.whatsapp.net").label, "+5511999999999");
    assert.equal(presentedContacts.body.contacts.find((item: any) => item.contactId === "12345678901234@lid").label, "Cliente não identificado");

    const beforeEmptyFromMe = store.getCounts().contacts;
    await (adapter as any).handleMessages({
      type: "notify",
      messages: [{ key: { remoteJid: "historico@s.whatsapp.net", fromMe: true, id: "history-stub" }, message: { protocolMessage: { type: 0 } } }],
    });
    assert.equal(store.getCounts().contacts, beforeEmptyFromMe);
    await (adapter as any).handleMessages({
      type: "notify",
      messages: [{ key: { remoteJid: "humano@s.whatsapp.net", fromMe: true, id: "human-1" }, message: { conversation: "Falei com o cliente." } }],
    });
    const humanContact = store.getContact("humano@s.whatsapp.net");
    assert.equal(humanContact.paused, true);
    assert.equal(humanContact.handoffActive, true);
    assert.equal(humanContact.handoffState, "human_assumed");

    const prospectingTarget = await request(baseUrl, "/api/prospecting/target", {
      method: "POST",
      cookie,
      csrf,
      body: {
        contactId: "cliente-panel",
        displayName: "Cliente Painel",
        message: "Olá, posso entender um objetivo da sua empresa?",
        consent: "authorized",
      },
    });
    assert.equal(prospectingTarget.status, 200);
    const phoneTarget = await request(baseUrl, "/api/prospecting/target", {
      method: "POST",
      cookie,
      csrf,
      body: {
        contactId: "+55 (11) 99999-9999",
        message: "Olá, posso enviar uma apresentação?",
        consent: "authorized",
      },
    });
    assert.equal(phoneTarget.status, 200);
    assert.equal(phoneTarget.body.target.contactId, "5511999999999@s.whatsapp.net");
    const localPhoneTarget = await request(baseUrl, "/api/prospecting/target", {
      method: "POST",
      cookie,
      csrf,
      body: {
        contactId: "62992991555",
        message: "Olá, gostaria de conhecer as opções.",
        consent: "authorized",
      },
    });
    assert.equal(localPhoneTarget.status, 200);
    assert.equal(localPhoneTarget.body.target.contactId, "5562992991555@s.whatsapp.net");
    const prospectingList = await request(baseUrl, "/api/prospecting", { cookie });
    assert.equal(prospectingList.status, 200);
    assert.equal(prospectingList.body.queue.dailyLimit, 30);
    const queueStart = await request(baseUrl, "/api/prospecting/queue/start", {
      method: "POST",
      cookie,
      csrf,
      body: { targetIds: [localPhoneTarget.body.target.id], intervalMinutes: 15 },
    });
    assert.equal(queueStart.status, 200);
    assert.deepEqual(queueStart.body.selection.queued, [localPhoneTarget.body.target.id]);
    assert.equal(queueStart.body.queue.state, "running");
    assert.equal(queueStart.body.queue.pendingCount, 1);
    const queuePause = await request(baseUrl, "/api/prospecting/queue/pause", { method: "POST", cookie, csrf, body: {} });
    assert.equal(queuePause.status, 200);
    assert.equal(queuePause.body.queue.state, "paused");
    assert.equal(queuePause.body.queue.pendingCount, 1);
    const queueCancel = await request(baseUrl, "/api/prospecting/queue/cancel", { method: "POST", cookie, csrf, body: {} });
    assert.equal(queueCancel.status, 200);
    assert.equal(queueCancel.body.queue.state, "cancelled");
    assert.equal(queueCancel.body.queue.pendingCount, 0);
    assert.equal(queueCancel.body.queue.items.find((item: any) => item.targetId === localPhoneTarget.body.target.id).reason, "cancelled_by_owner");
    const prospectingStart = await request(baseUrl, "/api/prospecting/start", {
      method: "POST",
      cookie,
      csrf,
      body: { contactId: "cliente-panel" },
    });
    assert.equal(prospectingStart.status, 200);
    assert.equal(prospectingStart.body.outbox.status, "pending");
    const telegramConfig = await request(baseUrl, "/api/config/telegram", {
      method: "POST",
      cookie,
      csrf,
      body: { chatId: "123456", botToken: "123456:fictitious-token" },
    });
    assert.equal(telegramConfig.status, 200);
    assert.equal(telegramConfig.body.telegram.tokenPresent, true);
    assert.equal(Object.prototype.hasOwnProperty.call(telegramConfig.body.telegram, "botToken"), false);
    const capabilities = await request(baseUrl, "/api/documents/capabilities", { cookie });
    assert.deepEqual(capabilities.body.localExtraction.slice(0, 3), ["PDF", "DOCX", "XLSX"]);

    const paused = await request(baseUrl, "/api/contacts/cliente-panel/pause", { method: "POST", cookie, csrf, body: {} });
    assert.equal(paused.body.contact.paused, true);
    const whatsapp = await request(baseUrl, "/api/whatsapp/status", { cookie });
    assert.equal(whatsapp.body.whatsapp.state, "stopped");
    assert.equal(whatsapp.body.whatsapp.sendAuthorized, false);
    assert.equal(whatsapp.body.whatsapp.accountConfirmed, false);
    assert.equal(whatsapp.body.whatsapp.mode, "normal");
    assert.equal(whatsapp.body.automatic.state, "blocked");
    await (adapter as any).handleMessages({
      type: "notify",
      messages: [{
        key: {
          remoteJid: "73693485121641@lid",
          senderPn: "5562992991555@s.whatsapp.net",
          fromMe: false,
          id: "lid-receptive-1",
        },
        pushName: "Cliente homologação",
        message: { conversation: "Olá Clara, quero conhecer o serviço." },
      }],
    });
    const lidPhoneContact = store.getContact("5562992991555@s.whatsapp.net");
    assert.equal(lidPhoneContact.contactId, "5562992991555@s.whatsapp.net");
    assert.ok(store.listMessages("5562992991555@s.whatsapp.net").some((message) => message.metadata.identityResolution === "message_phone_mapping"));
    assert.equal(store.getWhatsAppPhoneJid("73693485121641@lid"), "5562992991555@s.whatsapp.net");
    assert.equal(store.getWhatsAppLidJid("5562992991555@s.whatsapp.net"), "73693485121641@lid");
    const activityAfterInbound = store.getWhatsAppActivity();
    assert.ok(activityAfterInbound.lastInboundAt);
    const lidAudit = store.listAudit(20).find((entry) => entry.action === "whatsapp_message_processed" && entry.contactId === "5562992991555@s.whatsapp.net");
    assert.ok(lidAudit);
    const sendCalls: Array<{ jid: string; payload: unknown }> = [];
    (adapter as any).socket = {
      onWhatsApp: async () => [{ exists: true }],
      sendMessage: async (jid: string, payload: unknown) => {
        sendCalls.push({ jid, payload });
        return { key: { id: "wamid-lid-route-test" } };
      },
    };
    (adapter as any).status = { state: "connected" };
    adapter.setSendAuthorized(true);
    await adapter.sendText("5562992991555@s.whatsapp.net", "Resposta de teste", "route-test");
    assert.equal(sendCalls[0].jid, "73693485121641@lid");
    assert.deepEqual(sendCalls[0].payload, { text: "Resposta de teste" });
    const presenceCalls: Array<{ presence: string; jid: string }> = [];
    (adapter as any).socket.sendPresenceUpdate = async (presence: string, jid: string) => {
      presenceCalls.push({ presence, jid });
    };
    await (adapter as any).handleMessages({
      type: "notify",
      messages: [{
        key: { remoteJid: "presence@s.whatsapp.net", fromMe: false, id: "presence-1" },
        message: { conversation: "Olá, quero conhecer o serviço." },
      }],
    });
    assert.deepEqual(presenceCalls, [
      { presence: "composing", jid: "presence@s.whatsapp.net" },
      { presence: "paused", jid: "presence@s.whatsapp.net" },
    ]);
    const delayedPresenceCalls: Array<{ presence: string; jid: string }> = [];
    let releaseComposing!: () => void;
    const composingRelease = new Promise<void>((resolve) => { releaseComposing = resolve; });
    (adapter as any).socket.sendPresenceUpdate = async (presence: string, jid: string) => {
      delayedPresenceCalls.push({ presence, jid });
      if (presence === "composing") await composingRelease;
    };
    const delayedHandling = (adapter as any).handleMessages({
      type: "notify",
      messages: [{
        key: { remoteJid: "presence-delayed@s.whatsapp.net", fromMe: false, id: "presence-delayed-1" },
        message: { conversation: "Preciso de uma orientação." },
      }],
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(delayedPresenceCalls, [{ presence: "composing", jid: "presence-delayed@s.whatsapp.net" }]);
    releaseComposing();
    await delayedHandling;
    assert.deepEqual(delayedPresenceCalls, [
      { presence: "composing", jid: "presence-delayed@s.whatsapp.net" },
      { presence: "paused", jid: "presence-delayed@s.whatsapp.net" },
    ]);
    (adapter as any).socket.sendPresenceUpdate = async (presence: string, jid: string) => {
      presenceCalls.push({ presence, jid });
    };
    await core.receive({
      contactId: "presence-pending@s.whatsapp.net",
      externalEventId: "presence-pending-seed",
      text: "Quero contratar.",
    });
    await (adapter as any).handleMessages({
      type: "notify",
      messages: [{
        key: { remoteJid: "presence-pending@s.whatsapp.net", fromMe: false, id: "presence-pending-1" },
        message: { conversation: "Tenho mais uma informação." },
      }],
    });
    assert.deepEqual(presenceCalls.slice(-2), [
      { presence: "composing", jid: "presence-pending@s.whatsapp.net" },
      { presence: "paused", jid: "presence-pending@s.whatsapp.net" },
    ]);
    (adapter as any).socket.sendPresenceUpdate = async () => {
      throw new Error("presence transport unavailable");
    };
    await (adapter as any).handleMessages({
      type: "notify",
      messages: [{
        key: { remoteJid: "presence-failure@s.whatsapp.net", fromMe: false, id: "presence-failure-1" },
        message: { conversation: "Olá, quero conhecer o serviço." },
      }],
    });
    const presenceFailureAudit = store.listAudit(30).find(
      (entry) => entry.action === "whatsapp_message_processed" && entry.contactId === "presence-failure@s.whatsapp.net",
    );
    assert.ok(presenceFailureAudit, "falha de presença não pode interromper o processamento comercial");
    assert.equal(store.listOutbox().some((entry) => entry.contactId === "presence-failure@s.whatsapp.net"), true);
    (adapter as any).socket = undefined;
    (adapter as any).status = { state: "stopped" };
    await (adapter as any).handleMessages({
      type: "notify",
      messages: [{
        key: { remoteJid: "99999999999999@lid", fromMe: false, id: "lid-unmapped-1" },
        pushName: "Contato sem telefone confirmado",
        message: { conversation: "Olá, também quero informações." },
      }],
    });
    assert.equal(store.getContact("99999999999999@lid").contactId, "99999999999999@lid");
    const authorized = await request(baseUrl, "/api/whatsapp/send-authorization", {
      method: "POST",
      cookie,
      csrf,
      body: { authorized: true },
    });
    assert.equal(authorized.status, 200);
    assert.equal(authorized.body.whatsapp.sendAuthorized, true);
    const revoked = await request(baseUrl, "/api/whatsapp/send-authorization", {
      method: "POST",
      cookie,
      csrf,
      body: { authorized: false },
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.whatsapp.sendAuthorized, false);
    assert.equal(revoked.body.automatic.state, "blocked");

    const loggedOut = await request(baseUrl, "/api/auth/logout", { method: "POST", cookie, csrf, body: {} });
    assert.equal(loggedOut.status, 200);
    const afterLogout = await request(baseUrl, "/api/auth/status", { cookie });
    assert.equal(afterLogout.body.authenticated, false);
    const blockedAfterLogout = await request(baseUrl, "/api/config", { cookie });
    assert.equal(blockedAfterLogout.status, 401);

    const wrongLogin = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { password: "senha-incorreta-123" },
    });
    assert.equal(wrongLogin.status, 401);
    assert.equal(wrongLogin.body.error, "invalid_credentials");

    const relogin = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { password: "senha-panel-123" },
    });
    assert.equal(relogin.status, 200);
    assert.ok(relogin.cookie);
    const afterRelogin = await request(baseUrl, "/api/auth/status", { cookie: relogin.cookie });
    assert.equal(afterRelogin.body.authenticated, true);
    assert.ok(afterRelogin.body.csrf);
    const missingCsrf = await request(baseUrl, "/api/config/company", {
      method: "POST",
      cookie: relogin.cookie,
      body: {},
    });
    assert.equal(missingCsrf.status, 403);

    telegram.configure({ chatId: "123456", botToken: "123456:fictitious-token" });
    (telegram as any).settings.lastTestStatus = "passed";
    const sentRecoveryCodes: string[] = [];
    (telegram as any).sendSecurityRecoveryCode = async (code: string) => {
      sentRecoveryCodes.push(code);
    };
    const telegramRecovery = await request(baseUrl, "/api/auth/recovery/telegram/request", { method: "POST", body: {} });
    assert.equal(telegramRecovery.status, 200);
    assert.match(sentRecoveryCodes[0], /^\d{6}$/);
    const rateLimitedRecovery = await request(baseUrl, "/api/auth/recovery/telegram/request", { method: "POST", body: {} });
    assert.equal(rateLimitedRecovery.status, 429);
    const wrongRecoveryCode = sentRecoveryCodes[0] === "000000" ? "999999" : "000000";
    const invalidRecoveryCode = await request(baseUrl, "/api/auth/recovery/reset", {
      method: "POST",
      body: {
        method: "telegram",
        code: wrongRecoveryCode,
        password: "senha-telegram-456",
        passwordConfirmation: "senha-telegram-456",
      },
    });
    assert.equal(invalidRecoveryCode.status, 401);
    const telegramReset = await request(baseUrl, "/api/auth/recovery/reset", {
      method: "POST",
      body: {
        method: "telegram",
        code: sentRecoveryCodes[0],
        password: "senha-telegram-456",
        passwordConfirmation: "senha-telegram-456",
      },
    });
    assert.equal(telegramReset.status, 200);
    assert.ok(telegramReset.cookie);
    assert.equal((await request(baseUrl, "/api/config", { cookie: relogin.cookie })).status, 401, "reset invalida sessões anteriores");

    const expiredSecret = hashRecoverySecret("123456");
    store.startTelegramRecoveryChallenge({
      salt: expiredSecret.salt,
      secretHash: expiredSecret.secretHash,
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
      recipient: "123456",
      cooldownMs: 0,
      windowMs: 0,
      maxRequests: 10,
    });
    const expiredCode = await request(baseUrl, "/api/auth/recovery/reset", {
      method: "POST",
      body: { method: "telegram", code: "123456", password: "senha-expirada-123", passwordConfirmation: "senha-expirada-123" },
    });
    assert.equal(expiredCode.status, 401);
    assert.equal(expiredCode.body.error, "recovery_code_invalid_or_expired");

    const attemptSecret = hashRecoverySecret("654321");
    store.startTelegramRecoveryChallenge({
      salt: attemptSecret.salt,
      secretHash: attemptSecret.secretHash,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      recipient: "123456",
      cooldownMs: 0,
      windowMs: 0,
      maxRequests: 10,
    });
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const invalidAttempt = await request(baseUrl, "/api/auth/recovery/reset", {
        method: "POST",
        body: { method: "telegram", code: "111111", password: "senha-tentativa-123", passwordConfirmation: "senha-tentativa-123" },
      });
      assert.equal(invalidAttempt.status, 401);
      if (attempt === 5) assert.equal(invalidAttempt.body.error, "recovery_code_locked");
    }

    const afterTelegramLogin = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { password: "senha-telegram-456" },
    });
    assert.equal(afterTelegramLogin.status, 200);
    const recoveryKeyStatus = await request(baseUrl, "/api/auth/recovery-key", { cookie: afterTelegramLogin.cookie });
    assert.equal(recoveryKeyStatus.body.configured, true, "recuperação Telegram preserva a chave offline");
    const offlineReset = await request(baseUrl, "/api/auth/recovery/reset", {
      method: "POST",
      body: {
        method: "offline_key",
        recoveryKey: setup.body.recoveryKey,
        password: "senha-offline-789",
        passwordConfirmation: "senha-offline-789",
      },
    });
    assert.equal(offlineReset.status, 200);
    assert.equal((await request(baseUrl, "/api/config", { cookie: afterTelegramLogin.cookie })).status, 401, "chave offline também invalida sessões anteriores");
    const reusedRecoveryKey = await request(baseUrl, "/api/auth/recovery/reset", {
      method: "POST",
      body: {
        method: "offline_key",
        recoveryKey: setup.body.recoveryKey,
        password: "senha-reutilizada-789",
        passwordConfirmation: "senha-reutilizada-789",
      },
    });
    assert.equal(reusedRecoveryKey.status, 401);
    assert.equal(new SecretStore(root).get("ai-provider-key"), "fictitious-ai-secret", "a redefinição não altera o SecretStore");
    assert.equal(new SecretStore(root).get("telegram-bot-token"), "123456:fictitious-token", "o token do Telegram permanece preservado");
    const reopenedStore = new CommercialStore(databasePath);
    const persistedCredential = reopenedStore.getAdminCredential();
    assert.ok(persistedCredential);
    assert.equal(verifyPassword("senha-offline-789", persistedCredential.salt, persistedCredential.passwordHash), true, "a nova senha persiste após reinicialização");
    assert.equal(reopenedStore.hasAdminRecoveryKey(), false, "a chave offline usada permanece invalidada após reinicialização");
    reopenedStore.close();
    const finalLogin = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { password: "senha-offline-789" },
    });
    assert.equal(finalLogin.status, 200);

    const panelCookie = finalLogin.cookie as string;
    const panelCsrf = finalLogin.body.csrf as string;
    const catalogItem = await request(baseUrl, "/api/catalog", {
      method: "POST",
      cookie: panelCookie,
      csrf: panelCsrf,
      body: {
        name: "Avaliação de homologação",
        category: "serviços",
        description: "Item fictício cadastrado pelo painel.",
        priceCents: 12500,
        commercialConditions: "Condição fictícia autorizada.",
        benefits: ["orientação inicial"],
        active: true,
      },
    });
    assert.equal(catalogItem.status, 200);
    assert.equal(catalogItem.body.item.priceCents, 12500);
    const agendaSettings = await request(baseUrl, "/api/agenda/settings", {
      method: "POST",
      cookie: panelCookie,
      csrf: panelCsrf,
      body: { enabled: true, timezone: "UTC", defaultDurationMinutes: 60, intervalMinutes: 30, defaultCapacity: 1 },
    });
    assert.equal(agendaSettings.status, 200);
    const panelResource = await request(baseUrl, "/api/agenda/resources", {
      method: "POST",
      cookie: panelCookie,
      csrf: panelCsrf,
      body: { name: "Profissional de homologação", kind: "professional", capacity: 1 },
    });
    assert.equal(panelResource.status, 200);
    const panelRule = await request(baseUrl, "/api/agenda/rules", {
      method: "POST",
      cookie: panelCookie,
      csrf: panelCsrf,
      body: {
        resourceId: panelResource.body.resource.id,
        dayOfWeek: 1,
        startTime: "09:00",
        endTime: "12:00",
        intervalMinutes: 30,
        durationMinutes: 60,
        capacity: 1,
      },
    });
    assert.equal(panelRule.status, 200);
    const panelCatalogUpdate = await request(baseUrl, "/api/catalog", {
      method: "POST",
      cookie: panelCookie,
      csrf: panelCsrf,
      body: { ...catalogItem.body.item, resourceIds: [panelResource.body.resource.id] },
    });
    assert.equal(panelCatalogUpdate.status, 200);
    const panelReservation = await request(baseUrl, "/api/agenda/reservations", {
      method: "POST",
      cookie: panelCookie,
      csrf: panelCsrf,
      body: {
        customerName: "Cliente de homologação",
        contactId: "panel-reservation-contact",
        catalogItemId: catalogItem.body.item.id,
        startAt: "2030-01-07T10:00:00.000Z",
        endAt: "2030-01-07T11:00:00.000Z",
      },
    });
    assert.equal(panelReservation.status, 200);
    assert.equal(panelReservation.body.reservation.status, "confirmed");
    const panelConflict = await request(baseUrl, "/api/agenda/reservations", {
      method: "POST",
      cookie: panelCookie,
      csrf: panelCsrf,
      body: {
        customerName: "Segundo cliente de homologação",
        contactId: "panel-reservation-contact-2",
        catalogItemId: catalogItem.body.item.id,
        startAt: "2030-01-07T10:00:00.000Z",
        endAt: "2030-01-07T11:00:00.000Z",
      },
    });
    assert.equal(panelConflict.status, 409);
    assert.equal(panelConflict.body.error, "agenda_capacity_exceeded");
    const agendaSnapshot = await request(baseUrl, "/api/agenda", { cookie: panelCookie });
    assert.equal(agendaSnapshot.status, 200);
    assert.ok(agendaSnapshot.body.agenda.reservations.some((item: any) => item.id === panelReservation.body.reservation.id));
    const panelCancellation = await request(baseUrl, `/api/agenda/reservations/${panelReservation.body.reservation.id}/cancel`, {
      method: "POST",
      cookie: panelCookie,
      csrf: panelCsrf,
      body: { reason: "cancelamento de homologação" },
    });
    assert.equal(panelCancellation.status, 200);
    assert.equal(panelCancellation.body.reservation.status, "cancelled");

    console.log("SC-003 panel tests: PASS");
    console.log("- autenticação inicial e cookie de sessão");
    console.log("- recuperação Telegram e chave offline com invalidação de sessões");
    console.log("- configuração comercial persistida sem expor chave");
    console.log("- simulador, histórico, memória e pausa via API do painel");
    console.log("- catálogo, agenda, reserva efetivamente gravada, conflito e cancelamento via API");
    console.log("- status Baileys local sem conexão real");
  } finally {
    prospectingQueue.stop();
    await panel.stop();
    adapter.stop();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
