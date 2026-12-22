import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SimulatedAIProvider } from "../src/ai";
import { loadConfig } from "../src/config";
import { CommercialCore } from "../src/commercial";
import { CommercialStore } from "../src/db";

function fixture(): {
  directory: string;
  config: ReturnType<typeof loadConfig>;
  store: CommercialStore;
  core: CommercialCore;
} {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc002-test-"));
  const config = loadConfig({
    dataDir: directory,
    companyName: "Empresa Fictícia de Teste",
    assistantName: "Clara",
  });
  const store = new CommercialStore(path.join(directory, "test.sqlite3"));
  const core = new CommercialCore(store, config.company, new SimulatedAIProvider());
  return { directory, config, store, core };
}

function cleanup(directory: string): void {
  try {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    console.warn(`Aviso: não foi possível remover temporário ${directory}: ${String(error)}`);
  }
}

function safeClose(store: CommercialStore): void {
  try {
    store.close();
  } catch {
    // O teste pode já ter fechado a conexão antes de entrar no finally.
  }
}

async function run(): Promise<void> {
  const first = fixture();
  try {
  assert.equal(first.store.getCounts().migrations, 19, "migrações SQLite aplicadas");
    const greeting = await first.core.receive({
      contactId: "cliente-a",
      externalEventId: "a-1",
      text: "Olá, sou a Ana.",
    });
    assert.equal(greeting.status, "processed");
    assert.match(greeting.reply ?? "", /Ana/);

    const need = await first.core.receive({
      contactId: "cliente-a",
      externalEventId: "a-2",
      text: "Preciso organizar meu atendimento comercial.",
    });
    assert.equal(need.status, "processed");
    assert.equal(first.core.getContact("cliente-a").opportunity?.stage, "qualificacao");
    assert.match(first.core.getContact("cliente-a").memory.need ?? "", /organizar/);

    const duplicate = await first.core.receive({
      contactId: "cliente-a",
      externalEventId: "a-2",
      text: "Preciso organizar meu atendimento comercial.",
    });
    assert.equal(duplicate.status, "duplicate");

    const other = await first.core.receive({
      contactId: "cliente-b",
      externalEventId: "b-1",
      text: "Oi, sou o Bruno.",
    });
    assert.equal(other.status, "processed");
    assert.equal(first.core.getContact("cliente-b").memory.name, "Bruno");
    assert.equal(first.core.getContact("cliente-b").memory.need, undefined);
    assert.equal(first.core.getContact("cliente-a").memory.name, "Ana");

    first.core.pauseContact("cliente-b");
    const paused = await first.core.receive({
      contactId: "cliente-b",
      externalEventId: "b-2",
      text: "Ainda quero conversar.",
    });
    assert.equal(paused.status, "paused");
    assert.equal(paused.reply, undefined);
    first.core.resumeContact("cliente-b");

    const handoff = await first.core.receive({
      contactId: "cliente-a",
      externalEventId: "a-3",
      text: "Quero falar com uma pessoa da equipe.",
    });
    assert.equal(handoff.status, "processed");
    assert.equal(first.core.getContact("cliente-a").handoffActive, true);
    assert.equal(first.core.getContact("cliente-a").handoffState, "awaiting_responsible");
    assert.equal(first.core.getContact("cliente-a").paused, false);
    const heldAfterHandoff = await first.core.receive({
      contactId: "cliente-a",
      externalEventId: "a-4",
      text: "Tenho mais uma informação.",
    });
    assert.equal(heldAfterHandoff.status, "processed");
    assert.match(heldAfterHandoff.reply ?? "", /responsável|responsavel/i);

    first.core.assumeContact("cliente-a");
    assert.equal(first.core.getContact("cliente-a").handoffState, "human_assumed");
    assert.equal(first.core.getContact("cliente-a").paused, true);
    const heldByHuman = await first.core.receive({
      contactId: "cliente-a",
      externalEventId: "a-5",
      text: "Tenho outra informação importante.",
    });
    assert.equal(heldByHuman.status, "handoff");
    first.core.returnContactToSecretary("cliente-a");
    assert.equal(first.core.getContact("cliente-a").handoffState, undefined);
    const resumed = await first.core.receive({
      contactId: "cliente-a",
      externalEventId: "a-6",
      text: "Agora podemos continuar.",
    });
    assert.equal(resumed.status, "processed");

    first.core.pauseGlobal();
    const globalPaused = await first.core.receive({
      contactId: "cliente-b",
      externalEventId: "b-3",
      text: "Preciso de ajuda.",
    });
    assert.equal(globalPaused.status, "paused");
    first.core.resumeGlobal();

    const countsBeforeRestart = first.core.getCounts();
    first.store.close();
    const reopenedStore = new CommercialStore(path.join(first.directory, "test.sqlite3"));
    const reopenedCore = new CommercialCore(reopenedStore, first.config.company, new SimulatedAIProvider());
    assert.equal(reopenedCore.getContact("cliente-a").memory.name, "Ana");
    assert.equal(reopenedCore.getContact("cliente-a").handoffActive, false);
    assert.equal(reopenedCore.getCounts().messages, countsBeforeRestart.messages);
    reopenedStore.close();
  } finally {
    safeClose(first.store);
    cleanup(first.directory);
  }

  const handoffPersistence = fixture();
  let handoffStore = handoffPersistence.store;
  try {
    const pending = await handoffPersistence.core.receive({
      contactId: "cliente-persistente",
      externalEventId: "handoff-persistence-1",
      text: "Quero contratar.",
    });
    assert.equal(pending.status, "processed");
    assert.equal(handoffPersistence.core.getContact("cliente-persistente").handoffState, "awaiting_responsible");
    assert.equal(handoffPersistence.core.getContact("cliente-persistente").paused, false);

    handoffStore.close();
    handoffStore = new CommercialStore(path.join(handoffPersistence.directory, "test.sqlite3"));
    const reopenedPendingCore = new CommercialCore(
      handoffStore,
      handoffPersistence.config.company,
      new SimulatedAIProvider(),
    );
    assert.equal(reopenedPendingCore.getContact("cliente-persistente").handoffState, "awaiting_responsible");
    assert.equal(reopenedPendingCore.getContact("cliente-persistente").paused, false);

    reopenedPendingCore.assumeContact("cliente-persistente");
    handoffStore.close();
    handoffStore = new CommercialStore(path.join(handoffPersistence.directory, "test.sqlite3"));
    const reopenedHumanCore = new CommercialCore(
      handoffStore,
      handoffPersistence.config.company,
      new SimulatedAIProvider(),
    );
    assert.equal(reopenedHumanCore.getContact("cliente-persistente").handoffState, "human_assumed");
    assert.equal(reopenedHumanCore.getContact("cliente-persistente").paused, true);

    reopenedHumanCore.returnContactToSecretary("cliente-persistente");
    assert.equal(reopenedHumanCore.getContact("cliente-persistente").handoffActive, false);
    assert.equal(reopenedHumanCore.getContact("cliente-persistente").handoffState, undefined);
    assert.equal(reopenedHumanCore.getContact("cliente-persistente").paused, false);
  } finally {
    safeClose(handoffStore);
    cleanup(handoffPersistence.directory);
  }

  const failure = fixture();
  try {
    const failingCore = new CommercialCore(
      failure.store,
      failure.config.company,
      new SimulatedAIProvider({ fail: true }),
    );
    const fallback = await failingCore.receive({
      contactId: "cliente-a",
      externalEventId: "failure-1",
      text: "Olá, preciso de orientação.",
    });
    assert.equal(fallback.status, "fallback");
    assert.match(fallback.reply ?? "", /preservar sua mensagem/);
    assert.equal(failure.store.getCounts().pendingOutbox, 1);
  } finally {
    safeClose(failure.store);
    cleanup(failure.directory);
  }

  const rejected = fixture();
  try {
    const unknownIndividual = await rejected.core.receive({
      contactId: "contato-real-desconhecido",
      externalEventId: "unknown-1",
      text: "Olá",
    });
    assert.equal(unknownIndividual.status, "processed");
    assert.equal(rejected.core.getContact("contato-real-desconhecido").contactId, "contato-real-desconhecido");
    const group = await rejected.core.receive({
      contactId: "cliente-a",
      externalEventId: "group-1",
      text: "Olá grupo",
      isGroup: true,
    });
    assert.equal(group.status, "rejected");
    const fromMe = await rejected.core.receive({
      contactId: "cliente-a",
      externalEventId: "from-me-1",
      text: "Mensagem própria",
      fromMe: true,
    });
    assert.equal(fromMe.status, "rejected");
  } finally {
    safeClose(rejected.store);
    cleanup(rejected.directory);
  }

  console.log("SC-002 core tests: PASS");
  console.log("- migrações e inicialização limpa");
  console.log("- conversa comercial simulada e memória persistente");
  console.log("- isolamento entre clientes");
  console.log("- deduplicação de entrada");
  console.log("- pausa individual/global e handoff");
  console.log("- fallback controlado de provedor");
  console.log("- atendimento receptivo aberto, grupos e fromMe protegidos");
}

void run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
