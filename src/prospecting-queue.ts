import { CommercialCore } from "./commercial";
import { CommercialStore } from "./db";

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error || "unknown_error")).slice(0, 500);
}

export interface ProspectingQueueOptions {
  store: CommercialStore;
  core: CommercialCore;
  canDispatch: () => boolean;
  dispatchOutbox: (outboxId: number) => Promise<void>;
  now?: () => Date;
  setTimer?: (callback: () => void, delayMs: number) => NodeJS.Timeout;
  clearTimer?: (timer: NodeJS.Timeout) => void;
  unavailableRetryMs?: number;
}

/**
 * Runs only after an explicit owner action. The queue owns orchestration;
 * authorization, idempotency, contact state and delivery remain in the
 * existing target/core/outbox paths.
 */
export class ProspectingQueue {
  private readonly now: () => Date;
  private readonly setTimer: (callback: () => void, delayMs: number) => NodeJS.Timeout;
  private readonly clearTimer: (timer: NodeJS.Timeout) => void;
  private readonly unavailableRetryMs: number;
  private timer: NodeJS.Timeout | undefined;
  private active = false;
  private pumpRequested = false;
  private runtimeStarted = false;

  public constructor(private readonly options: ProspectingQueueOptions) {
    this.now = options.now ?? (() => new Date());
    this.setTimer = options.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
    this.unavailableRetryMs = Math.max(1_000, options.unavailableRetryMs ?? 30_000);
  }

  public getSnapshot() {
    return this.options.store.getProspectingQueueSnapshot();
  }

  public startRuntime(): void {
    this.runtimeStarted = true;
    this.clearScheduledTimer();
    const uncertain = this.recoverProcessingItems();
    if (uncertain) {
      this.options.store.pauseProspectingQueue("delivery_uncertain_requires_review");
      return;
    }
    if (this.getSnapshot().state === "running") void this.pump();
  }

  public stop(): void {
    this.runtimeStarted = false;
    this.clearScheduledTimer();
  }

  public async startQueue(targetIds: number[], intervalMinutes?: number): Promise<{
    queued: number[];
    ignored: Array<{ targetId: number; contactId?: string; reason: string }>;
  }> {
    const current = this.getSnapshot();
    if (current.state === "running") throw new Error("prospecting_queue_already_running");
    const selection = targetIds.length ? this.options.store.queueProspectingTargets(targetIds) : { queued: [], ignored: [] };
    const hasPending = this.options.store.getProspectingQueueSnapshot().pendingCount > 0;
    if (!selection.queued.length && !hasPending) throw new Error("prospecting_targets_required");
    this.options.store.startProspectingQueue(intervalMinutes);
    this.runtimeStarted = true;
    this.clearScheduledTimer();
    void this.pump();
    return selection;
  }

  public pauseQueue(): void {
    this.options.store.pauseProspectingQueue("paused_by_owner");
    this.clearScheduledTimer();
  }

  public cancelQueue(): void {
    this.options.store.cancelProspectingQueue("cancelled_by_owner");
    this.clearScheduledTimer();
  }

  private recoverProcessingItems(): boolean {
    let uncertain = false;
    for (const item of this.options.store.listProspectingQueueItems().filter((entry) => entry.queueStatus === "processing")) {
      if (!item.outboxId) {
        this.options.store.resetProspectingQueueItemPending(item.targetId);
        continue;
      }
      const outbox = this.options.store.getOutboxEntry(item.outboxId);
      if (!outbox) {
        this.options.store.completeProspectingQueueItem(item.targetId, "skipped", "outbox_missing");
      } else if (outbox.status === "sent") {
        this.options.store.completeProspectingQueueItem(item.targetId, "completed", "delivery_confirmed");
      } else if (outbox.status === "failed") {
        this.options.store.completeProspectingQueueItem(
          item.targetId,
          "skipped",
          `send_failed:${outbox.lastError ?? "delivery_failed"}`,
        );
      } else if (outbox.deliveryState === "generated") {
        this.options.store.resetProspectingQueueItemPending(item.targetId, item.outboxId);
      } else {
        // A process may have stopped after the provider accepted the message
        // but before SQLite received its confirmation. Retrying would risk a
        // duplicate external send, so fail closed and ask for owner review.
        uncertain = true;
      }
    }
    return uncertain;
  }

  private clearScheduledTimer(): void {
    if (!this.timer) return;
    this.clearTimer(this.timer);
    this.timer = undefined;
  }

  private scheduleAt(value: string): void {
    this.clearScheduledTimer();
    const target = Date.parse(value);
    if (!Number.isFinite(target)) return;
    const delay = Math.max(50, Math.min(target - this.now().getTime(), 2_147_000_000));
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      void this.pump();
    }, delay);
  }

  private scheduleAfter(delayMs: number): void {
    this.scheduleAt(new Date(this.now().getTime() + delayMs).toISOString());
  }

  private async pump(): Promise<void> {
    if (!this.runtimeStarted) return;
    if (this.active) {
      this.pumpRequested = true;
      return;
    }
    this.active = true;
    try {
      await this.processPendingItems();
    } finally {
      this.active = false;
      if (this.runtimeStarted && this.pumpRequested) {
        this.pumpRequested = false;
        void this.pump();
      }
    }
  }

  private async processPendingItems(): Promise<void> {
    while (this.runtimeStarted) {
      const snapshot = this.getSnapshot();
      if (snapshot.state !== "running") return;
      if (snapshot.nextRunAt && Date.parse(snapshot.nextRunAt) > this.now().getTime()) {
        this.scheduleAt(snapshot.nextRunAt);
        return;
      }
      const item = this.options.store.getNextProspectingQueueItem();
      if (!item) {
        this.options.store.finishProspectingQueue("completed");
        return;
      }
      if (this.options.store.isGlobalPaused()) {
        this.options.store.pauseProspectingQueue("global_pause");
        return;
      }

      const target = this.options.store.getProspectingTarget(item.contactId);
      if (!target) {
        this.options.store.completeProspectingQueueItem(item.targetId, "skipped", "target_not_found");
        continue;
      }
      if (target.consent !== "authorized") {
        this.options.store.completeProspectingQueueItem(item.targetId, "skipped", "consent_not_authorized");
        continue;
      }
      if (["paused", "replied"].includes(target.status)) {
        this.options.store.completeProspectingQueueItem(item.targetId, "skipped", `target_${target.status}`);
        continue;
      }
      const contact = this.options.core.getContact(target.contactId);
      if (contact.paused) {
        this.options.store.completeProspectingQueueItem(item.targetId, "skipped", "contact_paused");
        continue;
      }
      if (contact.handoffActive) {
        this.options.store.completeProspectingQueueItem(item.targetId, "skipped", "human_handoff_active");
        continue;
      }
      if (!this.options.canDispatch()) {
        this.options.store.setProspectingQueueWaiting(
          new Date(this.now().getTime() + this.unavailableRetryMs).toISOString(),
          "whatsapp_not_ready",
        );
        this.scheduleAfter(this.unavailableRetryMs);
        return;
      }

      let outboxId = item.outboxId;
      if (outboxId) {
        const outbox = this.options.store.getOutboxEntry(outboxId);
        if (!outbox) {
          this.options.store.completeProspectingQueueItem(item.targetId, "skipped", "outbox_missing");
          continue;
        }
        if (outbox.status === "sent") {
          this.options.store.completeProspectingQueueItem(item.targetId, "completed", "delivery_confirmed");
          continue;
        }
        if (outbox.status === "failed") {
          this.options.store.completeProspectingQueueItem(item.targetId, "skipped", `send_failed:${outbox.lastError ?? "delivery_failed"}`);
          continue;
        }
        if (outbox.deliveryState !== "generated") {
          this.options.store.pauseProspectingQueue("delivery_uncertain_requires_review");
          return;
        }
      } else {
        try {
          const prepared = this.options.core.prepareProspecting(target.contactId);
          outboxId = prepared.outboxId;
        } catch (error) {
          const reason = errorMessage(error);
          if (reason === "prospecting_daily_limit_reached") {
            const metrics = this.options.store.getProspectingDailyMetrics(this.now());
            this.options.store.setProspectingQueueWaiting(metrics.nextResetAt, "daily_limit_reached");
            this.scheduleAt(metrics.nextResetAt);
            return;
          }
          this.options.store.completeProspectingQueueItem(item.targetId, "skipped", `prepare_failed:${reason}`);
          continue;
        }
      }
      if (!outboxId) {
        this.options.store.completeProspectingQueueItem(item.targetId, "skipped", "outbox_missing");
        continue;
      }
      this.options.store.markProspectingQueueItemProcessing(item.targetId, outboxId);
      if (this.getSnapshot().state !== "running") {
        this.options.store.resetProspectingQueueItemPending(item.targetId, outboxId);
        return;
      }
      try {
        await this.options.dispatchOutbox(outboxId);
        this.options.store.completeProspectingQueueItem(item.targetId, "completed", "delivery_confirmed");
      } catch (error) {
        this.options.store.completeProspectingQueueItem(item.targetId, "skipped", `send_failed:${errorMessage(error)}`);
      }
      const after = this.getSnapshot();
      if (after.state !== "running") return;
      if (!this.options.store.getNextProspectingQueueItem()) {
        this.options.store.finishProspectingQueue("completed");
        return;
      }
      const nextRunAt = new Date(this.now().getTime() + after.intervalMinutes * 60_000).toISOString();
      this.options.store.setProspectingQueueWaiting(nextRunAt, "interval_wait");
      this.scheduleAt(nextRunAt);
      return;
    }
  }
}
