import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SimulatedAIProvider } from "../src/ai";
import { CommercialCore } from "../src/commercial";
import { CommercialStore } from "../src/db";
import { ProspectingQueue } from "../src/prospecting-queue";
import { CompanyConfig } from "../src/types";

const company: CompanyConfig = {
  companyName: "Empresa Fictícia de Homologação",
  assistantName: "Clara",
  responsibleName: "Responsável Fictício",
  language: "pt-BR",
  tone: "humano, consultivo e seguro",
  contactAccessMode: "open",
  allowedContacts: [],
  sendAuthorized: false,
  profile: { segment: "", description: "", differentials: "", products: [], objectives: [], limits: "", conditions: "" },
};

function fixture(prefix: string): { root: string; store: CommercialStore; core: CommercialCore } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const store = new CommercialStore(path.join(root, "secretaria.sqlite3"));
  return { root, store, core: new CommercialCore(store, company, new SimulatedAIProvider()) };
}

function target(store: CommercialStore, index: number): number {
  return store.upsertProspectingTarget({
    contactId: `551199900${String(index).padStart(4, "0")}@s.whatsapp.net`,
    displayName: `Cliente Fictício ${index}`,
    message: `Olá, Cliente Fictício ${index}! Temos uma condição comercial autorizada para você.`,
    consent: "authorized",
  }).id;
}

function removeFixture(root: string): void {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) return;
    await flush();
  }
  assert.equal(predicate(), true, "fila não avançou no tempo de teste");
}

async function run(): Promise<void> {
  const dailyFixture = fixture("secretaria-sc007-daily-");
  try {
    for (let index = 1; index <= 31; index += 1) {
      const contactId = `551199900${String(index).padStart(4, "0")}@s.whatsapp.net`;
      dailyFixture.store.upsertProspectingTarget({
        contactId,
        message: `Abordagem fictícia ${index}`,
        consent: "authorized",
      });
      if (index <= 30) dailyFixture.core.prepareProspecting(contactId);
      else assert.throws(() => dailyFixture.core.prepareProspecting(contactId), /prospecting_daily_limit_reached/);
    }
    assert.equal(dailyFixture.store.getProspectingDailyMetrics().attemptsToday, 30);
    const firstOutbox = dailyFixture.store.listOutbox()[0];
    assert.ok(firstOutbox);
    assert.match(firstOutbox.content, /Empresa Fictícia de Homologação/);
    assert.match(firstOutbox.content, /responda "sair"/);
  } finally {
    dailyFixture.store.close();
    removeFixture(dailyFixture.root);
  }

  const queueFixture = fixture("secretaria-sc007-queue-");
  let clock = new Date("2035-01-15T12:00:00.000Z");
  let scheduled: (() => void) | undefined;
  const delays: number[] = [];
  const dispatched: number[] = [];
  let failNextDispatch = false;
  let activeDispatches = 0;
  let maxDispatches = 0;
  const queue = new ProspectingQueue({
    store: queueFixture.store,
    core: queueFixture.core,
    canDispatch: () => true,
    dispatchOutbox: async (outboxId) => {
      activeDispatches += 1;
      maxDispatches = Math.max(maxDispatches, activeDispatches);
      dispatched.push(outboxId);
      if (failNextDispatch) {
        failNextDispatch = false;
        queueFixture.core.markOutboundFailed(outboxId, "fictitious_send_failure");
        activeDispatches -= 1;
        throw new Error("fictitious_send_failure");
      }
      queueFixture.core.markOutboundSent(outboxId, `fake-message-${outboxId}`);
      activeDispatches -= 1;
    },
    now: () => new Date(clock),
    setTimer: (callback, delayMs) => {
      scheduled = callback;
      delays.push(delayMs);
      return {} as NodeJS.Timeout;
    },
    clearTimer: () => undefined,
  });
  try {
    const targetIds = [target(queueFixture.store, 1), target(queueFixture.store, 2), target(queueFixture.store, 3)];
    const selection = await queue.startQueue(targetIds, 15);
    assert.deepEqual(selection.queued, targetIds);
    await waitFor(() => dispatched.length === 1);
    assert.equal(maxDispatches, 1, "a fila nunca pode despachar duas abordagens simultaneamente");
    assert.equal(queue.getSnapshot().pendingCount, 2);
    assert.equal(delays[0], 15 * 60_000);

    for (let index = 1; index < targetIds.length; index += 1) {
      const next = queue.getSnapshot().nextRunAt;
      assert.ok(next);
      clock = new Date(next as string);
      assert.ok(scheduled);
      const callback = scheduled as () => void;
      scheduled = undefined;
      callback();
      await waitFor(() => dispatched.length === index + 1);
    }
    assert.equal(queue.getSnapshot().state, "idle");
    assert.equal(queue.getSnapshot().approachesToday, 3);

    const pausedTarget = target(queueFixture.store, 4);
    await queue.startQueue([pausedTarget], 15);
    await waitFor(() => dispatched.length === 4);
    queue.pauseQueue();
    assert.equal(queue.getSnapshot().state, "paused");
    assert.equal(queue.getSnapshot().pendingCount, 0);

    const refused = target(queueFixture.store, 5);
    assert.deepEqual(queueFixture.store.queueProspectingTargets([refused]).queued, [refused]);
    queueFixture.store.optOutProspecting("5511999000005@s.whatsapp.net");
    const refusedItem = queueFixture.store.getProspectingQueueSnapshot().items.find((item) => item.targetId === refused);
    assert.equal(refusedItem?.queueStatus, "skipped");
    assert.equal(refusedItem?.reason, "opted_out");

    const groupTarget = queueFixture.store.upsertProspectingTarget({
      contactId: "120363000000000000@g.us",
      message: "Abordagem de grupo que nunca deve ser enviada.",
      consent: "authorized",
    });
    const groupSelection = queueFixture.store.queueProspectingTargets([groupTarget.id]);
    assert.equal(groupSelection.queued.length, 0);
    assert.equal(groupSelection.ignored[0]?.reason, "group_or_broadcast");

    target(queueFixture.store, 7);
    await queueFixture.core.receive({
      contactId: "5511999000007@s.whatsapp.net",
      externalEventId: "sc007-optout-sair",
      text: "sair.",
    });
    const conversationalOptOut = queueFixture.store.getProspectingTarget("5511999000007@s.whatsapp.net");
    assert.equal(conversationalOptOut?.consent, "opted_out");
    assert.equal(conversationalOptOut?.status, "paused");

    const failedTarget = target(queueFixture.store, 6);
    failNextDispatch = true;
    await queue.startQueue([failedTarget], 15);
    await waitFor(() => queueFixture.store.getProspectingQueueSnapshot().items.some(
      (item) => item.targetId === failedTarget && item.queueStatus === "skipped",
    ));
    const failedItem = queueFixture.store.getProspectingQueueSnapshot().items.find((item) => item.targetId === failedTarget);
    assert.match(failedItem?.reason ?? "", /send_failed:fictitious_send_failure/);
  } finally {
    queue.stop();
    queueFixture.store.close();
    removeFixture(queueFixture.root);
  }

  const restartFixture = fixture("secretaria-sc007-restart-");
  let restartScheduled: (() => void) | undefined;
  let restartDispatches = 0;
  let restartClock = new Date("2035-02-01T12:00:00.000Z");
  const restartTarget = target(restartFixture.store, 1);
  let reopened: CommercialStore | undefined;
  let resumedQueue: ProspectingQueue | undefined;
  const firstQueue = new ProspectingQueue({
    store: restartFixture.store,
    core: restartFixture.core,
    canDispatch: () => false,
    dispatchOutbox: async () => undefined,
    now: () => new Date(restartClock),
    setTimer: (callback) => { restartScheduled = callback; return {} as NodeJS.Timeout; },
    clearTimer: () => undefined,
  });
  try {
    await firstQueue.startQueue([restartTarget], 15);
    await flush();
    firstQueue.stop();
    assert.equal(restartFixture.store.getProspectingQueueSnapshot().state, "running");
    assert.equal(restartFixture.store.getProspectingQueueSnapshot().pendingCount, 1);
    restartFixture.store.close();

    reopened = new CommercialStore(path.join(restartFixture.root, "secretaria.sqlite3"));
    const reopenedCore = new CommercialCore(reopened, company, new SimulatedAIProvider());
    let resumedScheduled: (() => void) | undefined;
    resumedQueue = new ProspectingQueue({
      store: reopened,
      core: reopenedCore,
      canDispatch: () => true,
      dispatchOutbox: async (outboxId) => {
        restartDispatches += 1;
        reopenedCore.markOutboundSent(outboxId, `restart-message-${outboxId}`);
      },
      now: () => new Date(restartClock),
      setTimer: (callback) => { resumedScheduled = callback; return {} as NodeJS.Timeout; },
      clearTimer: () => undefined,
    });
    resumedQueue.startRuntime();
    assert.equal(restartDispatches, 0, "a reinicialização respeita o intervalo já persistido");
    assert.ok(resumedScheduled);
    restartClock = new Date(reopened.getProspectingQueueSnapshot().nextRunAt as string);
    const resumeCallback = resumedScheduled as () => void;
    resumedScheduled = undefined;
    resumeCallback();
    await waitFor(() => restartDispatches === 1);
    assert.equal(reopened.getProspectingQueueSnapshot().state, "idle");
    resumedQueue.cancelQueue();
    resumedQueue.stop();
    reopened.close();
    reopened = undefined;
    assert.equal(restartScheduled !== undefined, true);
    assert.equal(resumedScheduled, undefined);
  } finally {
    // The reopened store owns the file after the simulated restart; this call
    // is intentionally idempotent for the pre-restart fixture.
    resumedQueue?.stop();
    try { reopened?.close(); } catch { /* already closed */ }
    try { restartFixture.store.close(); } catch { /* already closed */ }
    await flush();
    removeFixture(restartFixture.root);
  }

  console.log("SC-007 controlled prospecting tests: PASS");
  console.log("- limite transacional de 30 abordagens por dia");
  console.log("- uma abordagem por vez e intervalo configurável de 15 minutos");
  console.log("- fila persistente, retomada após reinicialização e cancelamento");
  console.log("- outbox/idempotência e falha fechada para entrega incerta");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
