import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { BaileysAdapter } from "./baileys-adapter";
import { AIProviderManager, createAIProvider, SimulatedAIProvider } from "./ai";
import { loadConfig } from "./config";
import { CommercialStore } from "./db";
import { CommercialCore } from "./commercial";
import { PanelServer } from "./panel-server";
import { SecretStore } from "./secret-store";
import { TelegramAdapter } from "./telegram-adapter";
import { AISettings } from "./types";
import { FasterWhisperSpeechToText } from "./faster-whisper";
import { SpeechToTextManager } from "./voice";
import { ProspectingQueue } from "./prospecting-queue";
import { UpdateManager } from "./updater";

const APP_VERSION = "0.1.0-alpha";

function printResult(label: string, result: { status: string; reason?: string; reply?: string }): void {
  console.log(`\n${label} [${result.status}${result.reason ? `: ${result.reason}` : ""}]`);
  if (result.reply) console.log(`Clara: ${result.reply}`);
}

async function runDemo(): Promise<void> {
  const demoDir = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc002-demo-"));
  const databasePath = path.join(demoDir, "secretaria.sqlite3");
  const config = loadConfig({
    dataDir: demoDir,
    companyName: "Empresa Fictícia de Demonstração",
    assistantName: "Clara",
  });
  const store = new CommercialStore(databasePath);
  const core = new CommercialCore(store, config.company, new SimulatedAIProvider());

  console.log("SC-002 — demonstração textual offline");
  console.log(`Banco: ${databasePath}`);
  console.log("Nenhuma sessão WhatsApp, voz ou API externa foi utilizada.");

  printResult(
    "Ana / apresentação",
    await core.receive({
      contactId: "cliente-ana",
      externalEventId: "demo-ana-1",
      text: "Olá, sou a Ana.",
    }),
  );
  printResult(
    "Ana / necessidade",
    await core.receive({
      contactId: "cliente-ana",
      externalEventId: "demo-ana-2",
      text: "Preciso organizar melhor o atendimento comercial da minha equipe.",
    }),
  );
  printResult(
    "Ana / objeção",
    await core.receive({
      contactId: "cliente-ana",
      externalEventId: "demo-ana-3",
      text: "Tenho receio de investir antes de entender se isso cabe na minha rotina.",
    }),
  );
  printResult(
    "Ana / handoff",
    await core.receive({
      contactId: "cliente-ana",
      externalEventId: "demo-ana-4",
      text: "Gostaria de falar com uma pessoa da equipe.",
    }),
  );
  printResult(
    "Ana / evento repetido",
    await core.receive({
      contactId: "cliente-ana",
      externalEventId: "demo-ana-2",
      text: "Preciso organizar melhor o atendimento comercial da minha equipe.",
    }),
  );
  printResult(
    "Bruno / isolamento de memória",
    await core.receive({
      contactId: "cliente-bruno",
      externalEventId: "demo-bruno-1",
      text: "Oi, sou o Bruno. Quero entender as opções disponíveis.",
    }),
  );

  const beforeRestart = core.getContact("cliente-ana");
  store.close();
  const reopenedStore = new CommercialStore(databasePath);
  const reopenedCore = new CommercialCore(reopenedStore, config.company, new SimulatedAIProvider());
  const afterRestart = reopenedCore.getContact("cliente-ana");
  console.log(
    `\nMemória após reinicialização: nome=${afterRestart.memory.name ?? "não informado"}; ` +
      `necessidade=${Boolean(afterRestart.memory.need)}; handoff=${afterRestart.handoffActive}`,
  );
  console.log(`Memória preservada: ${JSON.stringify(beforeRestart.memory) === JSON.stringify(afterRestart.memory)}`);
  console.log(`Contagens: ${JSON.stringify(reopenedCore.getCounts())}`);
  reopenedStore.close();
  fs.rmSync(demoDir, { recursive: true, force: true });
}

async function runTerminal(): Promise<void> {
  const contactId = process.env.SECRETARIA_TERMINAL_CONTACT_ID ?? "terminal-demo";
  const config = loadConfig({
    whatsappEnabled: false,
  });
  const store = new CommercialStore(path.join(config.dataDir, "secretaria.sqlite3"));
  const core = new CommercialCore(store, config.company, createAIProvider(config.ai));
  const terminal = readline.createInterface({ input, output });
  let sequence = 0;

  console.log(`Secretária textual pronta para ${contactId}. Digite /help ou /exit.`);
  try {
    while (true) {
      const line = (await terminal.question("> ")).trim();
      if (line === "/exit") break;
      if (line === "/help") {
        console.log("Comandos: /pause, /resume, /global-pause, /global-resume, /status, /exit");
        continue;
      }
      if (line === "/pause") {
        core.pauseContact(contactId);
        console.log("Contato pausado.");
        continue;
      }
      if (line === "/resume") {
        core.resumeContact(contactId);
        console.log("Contato retomado.");
        continue;
      }
      if (line === "/global-pause") {
        core.pauseGlobal();
        console.log("Automação global pausada.");
        continue;
      }
      if (line === "/global-resume") {
        core.resumeGlobal();
        console.log("Automação global retomada.");
        continue;
      }
      if (line === "/status") {
        console.log(JSON.stringify({ contact: core.getContact(contactId), counts: core.getCounts() }, null, 2));
        continue;
      }
      if (!line) continue;
      const result = await core.receive({
        contactId,
        externalEventId: `terminal:${++sequence}`,
        text: line,
      });
      printResult("Atendimento", result);
    }
  } finally {
    terminal.close();
    store.close();
  }
}

async function runBackup(destinationPath: string): Promise<void> {
  const config = loadConfig();
  const databasePath = path.join(config.dataDir, "secretaria.sqlite3");
  const store = new CommercialStore(databasePath);
  try {
    await store.backupTo(path.resolve(destinationPath));
    console.log(`Backup SQLite criado: ${path.resolve(destinationPath)}`);
  } finally {
    store.close();
  }
}

async function runUpdateCommand(mode: "check" | "prepare", destinationPath?: string): Promise<void> {
  const config = loadConfig();
  const updater = new UpdateManager({ dataDir: config.dataDir, currentVersion: APP_VERSION });
  if (mode === "check") {
    console.log(JSON.stringify(await updater.check()));
    return;
  }
  if (!destinationPath) throw new Error("usage: --prepare-update <directory>");
  const result = await updater.prepareUpdate(path.resolve(destinationPath));
  console.log(`status=${result.status.state}`);
  if (result.packagePath) console.log(`package_path=${result.packagePath}`);
}

async function runUpdateAutoEnabled(): Promise<void> {
  const config = loadConfig();
  const updater = new UpdateManager({ dataDir: config.dataDir, currentVersion: APP_VERSION });
  console.log((await updater.isAutomaticEnabled()) ? "true" : "false");
}

function runDatabaseVerification(databasePath: string): void {
  CommercialStore.verifyDatabase(path.resolve(databasePath));
  console.log(`SQLite íntegro: ${path.resolve(databasePath)}`);
}

async function runService(): Promise<void> {
  const config = loadConfig();
  const store = new CommercialStore(path.join(config.dataDir, "secretaria.sqlite3"));
  const updater = new UpdateManager({ dataDir: config.dataDir, currentVersion: APP_VERSION });
  const secretStore = new SecretStore(config.dataDir);
  const voiceConfiguration = store.getVoiceConfiguration();
  const whisperModelRoot = path.resolve(
    process.env.SECRETARIA_WHISPER_MODEL_DIR ?? path.join(config.dataDir, "models", "faster-whisper"),
  );
  const whisperWorkerPath = path.resolve(
    process.env.SECRETARIA_WHISPER_WORKER ?? path.resolve(__dirname, "../../tools/faster_whisper_worker.py"),
  );
  const speechToText = new SpeechToTextManager(voiceConfiguration, {
    fasterWhisper: (settings) => new FasterWhisperSpeechToText({
      model: settings.model ?? "base",
      modelRoot: whisperModelRoot,
      workerPath: whisperWorkerPath,
      timeoutMs: settings.timeoutMs,
    }),
  });
  const company = store.getCompanyConfig() ?? config.company;
  const savedAI = store.getAISettings();
  const aiSettings: AISettings = savedAI ?? {
    provider: "openai-compatible",
    baseUrl: config.ai.baseUrl,
    model: config.ai.model,
    keyPresent: Boolean(config.ai.apiKey),
    supportsImages: config.ai.supportsImages,
    lastTestStatus: "not_tested",
    lastImageTestStatus: "not_tested",
  };
  aiSettings.provider = "openai-compatible";
  const aiManager = new AIProviderManager(aiSettings, config.ai.apiKey, secretStore, config.ai.supportsImages, config.ai.timeoutMs);
  const core = new CommercialCore(store, company, aiManager.getProvider());
  const adapter = new BaileysAdapter({
    authDir: config.whatsapp.authDir,
    enabled: config.whatsapp.enabled,
    sendAuthorized: company.sendAuthorized,
    core,
    store,
    speechToText,
  });
  const telegram = new TelegramAdapter({
    enabled: config.telegram.enabled,
    botToken: config.telegram.botToken,
    chatId: config.telegram.chatId,
    pollIntervalMs: config.telegram.pollIntervalMs,
    store,
    core,
    secretStore,
  });
  telegram.setOutboxDispatcher((outboxId) => adapter.dispatchOutbox(outboxId).then(() => undefined));
  const prospectingQueue = new ProspectingQueue({
    store,
    core,
    canDispatch: () => adapter.getStatus().state === "connected" && adapter.isSendEnabled(),
    dispatchOutbox: (outboxId) => adapter.dispatchOutbox(outboxId).then(() => undefined),
  });
  const panel = new PanelServer({
    core,
    store,
    adapter,
    telegram,
    aiManager,
    voice: speechToText,
    publicDir: path.resolve(
      process.env.SECRETARIA_PUBLIC_DIR ?? path.resolve(__dirname, "../../public"),
    ),
    host: process.env.SECRETARIA_PANEL_HOST ?? "127.0.0.1",
    port: Number(process.env.SECRETARIA_PANEL_PORT ?? 8787),
    prospectingQueue,
    updater,
  });
  const address = await panel.start();
  console.log(`Núcleo comercial pronto. Banco: ${store.getDatabasePath()}`);
  console.log(`Painel local: ${address}`);
  console.log("Primeiro acesso: abra o endereço e crie a senha administrativa da instalação.");
  console.log(`WhatsApp Baileys: ${config.whatsapp.enabled ? "habilitado para iniciar" : "desligado"}`);
  console.log("Envio automático: desligado por padrão; outbox permanece pendente até integração autorizada.");

  if (config.whatsapp.enabled) {
    await adapter.start();
    console.log(`Estado Baileys: ${JSON.stringify(adapter.getStatus())}`);
  }
  prospectingQueue.startRuntime();
  void updater.check();
  const telegramStatus = telegram.getStatus();
  if (config.telegram.enabled || (telegramStatus.autoStart && telegramStatus.tokenPresent && telegramStatus.chatId)) {
    await telegram.start({ persistAutoStart: config.telegram.enabled });
    console.log(`Canal Telegram do responsável: ${telegram.getStatus().state}`);
  }

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    prospectingQueue.stop();
    await panel.stop();
    // A process shutdown must not erase the administrator's choice to restore
    // Telegram polling on the next start.
    await telegram.stop({ clearAutoStart: false });
    await adapter.stop();
    store.close();
  };
  process.once("SIGINT", () => { void shutdown().finally(() => process.exit(0)); });
  process.once("SIGTERM", () => { void shutdown().finally(() => process.exit(0)); });
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode === "--demo") return runDemo();
  if (mode === "--cli") return runTerminal();
  if (mode === "--backup") {
    const destinationPath = process.argv[3];
    if (!destinationPath) throw new Error("usage: --backup <destination.sqlite3>");
    return runBackup(destinationPath);
  }
  if (mode === "--verify-database") {
    const databasePath = process.argv[3];
    if (!databasePath) throw new Error("usage: --verify-database <database.sqlite3>");
    runDatabaseVerification(databasePath);
    return;
  }
  if (mode === "--check-update") return runUpdateCommand("check");
  if (mode === "--prepare-update") return runUpdateCommand("prepare", process.argv[3]);
  if (mode === "--update-auto-enabled") return runUpdateAutoEnabled();
  return runService();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
