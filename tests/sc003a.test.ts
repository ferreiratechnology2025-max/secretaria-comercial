import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AIProviderManager, SimulatedAIProvider } from "../src/ai";
import { loadConfig } from "../src/config";
import { CommercialCore } from "../src/commercial";
import { CommercialStore } from "../src/db";
import { processIncomingAttachments } from "../src/document-processor";
import { SecretStore } from "../src/secret-store";
import { TelegramAdapter } from "../src/telegram-adapter";

function makeFixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc003a-test-"));
  const config = loadConfig({
    dataDir: directory,
    companyName: "Empresa Fictícia SC-003A",
    assistantName: "Clara",
      responsibleName: "Romel",
  });
  const store = new CommercialStore(path.join(directory, "secretaria.sqlite3"));
  const core = new CommercialCore(store, config.company, new SimulatedAIProvider());
  return { directory, store, core };
}

function closeFixture(fixture: ReturnType<typeof makeFixture>): void {
  fixture.store.close();
  fs.rmSync(fixture.directory, { recursive: true, force: true });
}

async function run(): Promise<void> {
  const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc003a-secrets-"));
  try {
    const first = new SecretStore(secretDir);
    first.set("ai-provider-key", "fictitious-secret-value");
    const credentialStore = new CommercialStore(path.join(secretDir, "secretaria.sqlite3"));
    const credentialCompany = loadConfig({ dataDir: secretDir, responsibleName: "Romel" }).company;
    const credentialCore = new CommercialCore(credentialStore, credentialCompany, new SimulatedAIProvider());
    const encrypted = fs.readFileSync(path.join(secretDir, "secrets", "ai-provider-key.enc"), "utf8");
    assert.equal(encrypted.includes("fictitious-secret-value"), false);
    assert.equal(new SecretStore(secretDir).get("ai-provider-key"), "fictitious-secret-value");
    const settings = {
      provider: "openai-compatible" as const,
      baseUrl: "http://127.0.0.1:9/v1",
      model: "fictitious-model",
      keyPresent: true,
      supportsImages: false,
      lastTestStatus: "not_tested" as const,
      lastImageTestStatus: "not_tested" as const,
    };
    const manager = new AIProviderManager(settings, "fictitious-secret-value", first);
    const firstTelegram = new TelegramAdapter({
      enabled: false,
      chatId: "",
      pollIntervalMs: 5000,
      store: credentialStore,
      core: credentialCore,
      secretStore: first,
    });
    firstTelegram.configure({ chatId: "owner-chat", botToken: "123456:fictitious-token" });
    credentialStore.saveTelegramSettings({ ...firstTelegram.getStatus(), state: "connected", autoStart: true });
    credentialStore.saveAISettings(manager.getSettings());
    credentialStore.close();

    const reopenedStore = new CommercialStore(path.join(secretDir, "secretaria.sqlite3"));
    const reopenedCore = new CommercialCore(reopenedStore, credentialCompany, new SimulatedAIProvider());
    const restartedSecretStore = new SecretStore(secretDir);
    const restartedManager = new AIProviderManager(settings, undefined, restartedSecretStore);
    const restartedTelegram = new TelegramAdapter({
      enabled: false,
      chatId: "",
      pollIntervalMs: 5000,
      store: reopenedStore,
      core: reopenedCore,
      secretStore: restartedSecretStore,
    });
    assert.equal(restartedTelegram.getStatus().state, "stopped", "reinicialização não deve simular polling ativo");
    assert.equal(restartedTelegram.getStatus().autoStart, true, "a escolha explícita de restaurar o Telegram deve persistir");
    assert.equal(manager.getSettings().keyPresent, true);
    assert.equal(restartedManager.getSettings().keyPresent, true);
    assert.equal(reopenedStore.getAISettings()?.keyPresent, true);
    restartedManager.configure({ ...settings, model: "updated-fictitious-model" }, "");
    assert.equal(restartedManager.getSettings().keyPresent, true, "campo de chave vazio preserva a credencial da IA");
    assert.equal(new SecretStore(secretDir).get("ai-provider-key"), "fictitious-secret-value");
    restartedTelegram.configure({ chatId: "owner-chat", botToken: "" });
    assert.equal(restartedTelegram.getStatus().tokenPresent, true, "campo de token vazio preserva a credencial do Telegram");
    assert.equal(new SecretStore(secretDir).get("telegram-bot-token"), "123456:fictitious-token");
    reopenedStore.close();

    fs.unlinkSync(path.join(secretDir, "secrets", ".master.key"));
    assert.throws(() => new SecretStore(secretDir), /secret_store_master_key_missing/);
  } finally {
    fs.rmSync(secretDir, { recursive: true, force: true });
  }

  const extracted = await processIncomingAttachments([
    {
      kind: "document",
      mimeType: "text/plain",
      fileName: "necessidade.txt",
      data: new TextEncoder().encode("A empresa precisa organizar o atendimento."),
    },
  ], { supportsImages: false });
  assert.match(extracted[0].extractedText ?? "", /organizar o atendimento/);
  const imageFallback = await processIncomingAttachments([
    {
      kind: "image",
      mimeType: "image/png",
      fileName: "catalogo.png",
      data: Uint8Array.from([1, 2, 3]),
    },
  ], { supportsImages: false });
  assert.equal(imageFallback[0].dataUrl, undefined);
  assert.equal(imageFallback[0].processingError, "image_interpretation_requires_multimodal_configuration");

  const fixture = makeFixture();
  try {
    assert.equal(fixture.store.getCounts().migrations, 19);
    const attachmentResult = await fixture.core.receive({
      contactId: "cliente-a",
      externalEventId: "attachment-1",
      text: "",
      attachments: extracted.map((item) => ({ ...item, data: undefined })),
    });
    assert.equal(attachmentResult.status, "processed");
    const savedMessage = fixture.store.listMessages("cliente-a")[0];
    assert.equal(JSON.stringify(savedMessage.metadata).includes("organizar o atendimento"), false);
    const attachmentMetadata = savedMessage.metadata.attachments as Array<{ fileName?: string }>;
    assert.equal(attachmentMetadata[0].fileName, "necessidade.txt");

    const response = await fixture.core.receive({
      contactId: "cliente-a",
      externalEventId: "message-1",
      text: "Olá, sou a Ana.",
    });
    assert.equal(response.status, "processed");
    const correlated = fixture.core.observeHumanOutbound({
      contactId: "cliente-a",
      externalEventId: "own-application-1",
      text: response.reply ?? "",
      applicationOutbound: true,
      fromMe: true,
    });
    assert.equal(correlated.reason, "application_outbound_correlated");
    const human = fixture.core.observeHumanOutbound({
      contactId: "cliente-a",
      externalEventId: "own-human-1",
      text: "Vou assumir seu atendimento.",
      fromMe: true,
    });
    assert.equal(human.status, "handoff");
    assert.equal(fixture.core.getContact("cliente-a").handoffActive, true);
    assert.equal(fixture.core.getContact("cliente-a").handoffState, "human_assumed");
    assert.equal(fixture.core.getContact("cliente-a").paused, true);
  } finally {
    closeFixture(fixture);
  }

  const commercial = makeFixture();
  try {
    const target = commercial.store.upsertProspectingTarget({
      contactId: "cliente-b",
      displayName: "Bruno",
      message: "Olá, Bruno. Posso entender um objetivo comercial da sua empresa?",
      consent: "authorized",
    });
    const prepared = commercial.core.prepareProspecting("cliente-b");
    assert.equal(prepared.target.status, "queued");
    assert.equal(commercial.store.getOutboxEntry(prepared.outboxId)?.status, "pending");
    assert.throws(() => commercial.core.prepareProspecting("cliente-b"), /frequency_limit/);
    commercial.core.markOutboundFailed(prepared.outboxId, "whatsapp_recipient_not_found");
    const retryAfterFailure = commercial.core.prepareProspecting("cliente-b");
    assert.equal(retryAfterFailure.target.status, "queued");
    commercial.store.optOutProspecting("cliente-b");
    assert.throws(() => commercial.core.prepareProspecting("cliente-b"), /authorization_required|not_available/);
    assert.equal(target.consent, "authorized");

    const negotiation = await commercial.core.receive({
      contactId: "cliente-a",
      externalEventId: "objection-1",
      displayName: "Ana",
      text: "Tenho receio de investir antes de entender se isso cabe na minha rotina.",
    });
    assert.equal(negotiation.status, "processed");
    const notifications = commercial.store.listPendingOwnerNotifications();
    assert.equal(notifications.length, 0, "objeção comum não gera aviso espontâneo ao responsável");
    assert.match(await commercial.core.answerOwnerQuery("/contexto cliente-a"), /Contato: cliente-a/);
    assert.match(await commercial.core.answerOwnerQuery("/start"), /Olá, Romel!/);
    assert.equal(await commercial.core.answerOwnerQuery("olá clara"), "Olá, Romel! Como posso te ajudar?");

    const purchase = await commercial.core.receive({
      contactId: "cliente-a",
      externalEventId: "owner-query-purchase-1",
      text: "Quero contratar.",
    });
    assert.equal(purchase.status, "processed");
    const deferredAnswer = await commercial.core.answerOwnerQuery("Quais clientes estão prontos para comprar?");
    assert.match(deferredAnswer, /não há clientes|nao ha clientes/i);

    const confirmedPurchase = await commercial.core.receive({
      contactId: "cliente-a",
      externalEventId: "owner-query-purchase-2",
      text: "Está dentro do meu orçamento. Confirmo, pode iniciar.",
    });
    assert.equal(confirmedPurchase.status, "processed");
    const readyAnswer = await commercial.core.answerOwnerQuery("Quais clientes estão prontos para comprar?");
    assert.match(readyAnswer, /Ana/);
    assert.doesNotMatch(readyAnswer, /cliente-a/);
    assert.match(await commercial.core.answerOwnerQuery("O que a Ana está procurando?"), /Ana/);
    assert.match(await commercial.core.answerOwnerQuery("Resuma a negociação com a Ana."), /Resumo de Ana/);
    assert.match(await commercial.core.answerOwnerQuery("Quais são as pendências desse cliente?"), /Diga o nome/);

    const secretStore = new SecretStore(commercial.directory);
    const telegram = new TelegramAdapter({
      enabled: false,
      chatId: "",
      pollIntervalMs: 5000,
      store: commercial.store,
      core: commercial.core,
      secretStore,
    });
    telegram.configure({ chatId: "123456", botToken: "123456:fictitious-token" });
    assert.equal(telegram.getStatus().tokenPresent, true);
    assert.equal(new SecretStore(commercial.directory).get("telegram-bot-token"), "123456:fictitious-token");
  } finally {
    closeFixture(commercial);
  }

  console.log("SC-003A core tests: PASS");
  console.log("- segredos criptografados e persistentes entre reinicializações");
  console.log("- extração local/fallback de documentos e ausência de texto bruto persistido");
  console.log("- correlação de outbox e handoff por intervenção humana");
  console.log("- prospecção autorizada, frequência, opt-out e notificações de oportunidade");
  console.log("- canal Telegram configurado sem expor token");
}

void run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
