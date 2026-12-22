import fs from "node:fs/promises";
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import { CommercialCore } from "./commercial";
import { CommercialStore } from "./db";
import { IncomingAttachment } from "./types";
import { SpeechToTextManager } from "./voice";

export interface BaileysStatus {
  state: "disabled" | "stopped" | "starting" | "qr_ready" | "connected" | "disconnected" | "expired" | "failed";
  qr?: string;
  lastError?: string;
  connectedAt?: string;
  accountPhone?: string;
  profileName?: string;
  accountConfirmed?: boolean;
  lastMessageReceivedAt?: string;
  lastResponseSentAt?: string;
  lastProcessingStatus?: string;
  lastProcessingReason?: string;
}

interface PresenceLease {
  end(): Promise<void>;
}

interface PresenceState {
  socket: any;
  active: number;
}

function phoneJid(value: unknown): string | undefined {
  const clean = String(value ?? "").trim();
  const match = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(clean);
  if (!match) return undefined;
  return `${match[1]}@s.whatsapp.net`;
}

function phoneDisplay(value: unknown): string | undefined {
  const jid = phoneJid(value);
  if (!jid) return undefined;
  const digits = jid.slice(0, -"@s.whatsapp.net".length);
  if (!digits.startsWith("55")) return `+${digits}`;
  const national = digits.slice(2);
  const area = national.slice(0, 2);
  const local = national.slice(2);
  // WhatsApp may persist a Brazilian mobile identity in its legacy
  // ten-digit form. Present the current consumer-facing form without
  // changing the identity used internally for routing.
  const normalizedLocal = local.length === 8 && /^[6-9]/.test(local) ? `9${local}` : local;
  if (area.length === 2 && normalizedLocal.length === 9) {
    return `+55 (${area}) ${normalizedLocal.slice(0, 5)}-${normalizedLocal.slice(5)}`;
  }
  if (area.length === 2 && normalizedLocal.length === 8) {
    return `+55 (${area}) ${normalizedLocal.slice(0, 4)}-${normalizedLocal.slice(4)}`;
  }
  return `+${digits}`;
}

function lidJid(value: unknown): string | undefined {
  const clean = String(value ?? "").trim();
  return /^\d+@lid$/.test(clean) ? clean : undefined;
}

function messageContent(message: any): any {
  let content = message?.message;
  for (const wrapper of ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "documentWithCaptionMessage"]) {
    if (content?.[wrapper]?.message) content = content[wrapper].message;
  }
  return content;
}

function extractText(message: any): string | undefined {
  const content = messageContent(message);
  if (!content) return undefined;
  return (
    content.conversation ??
    content.extendedTextMessage?.text ??
    content.imageMessage?.caption ??
    content.videoMessage?.caption ??
    content.documentMessage?.caption ??
    content.buttonsResponseMessage?.selectedDisplayText ??
    content.listResponseMessage?.title
  );
}

function hasProcessableContent(message: any): boolean {
  const content = messageContent(message);
  if (!content) return false;
  if (extractText(message)?.trim()) return true;
  return Boolean(content.imageMessage || content.videoMessage || content.documentMessage || content.audioMessage);
}

async function extractAttachment(message: any): Promise<IncomingAttachment | undefined> {
  const content = messageContent(message);
  const image = content?.imageMessage;
  const document = content?.documentMessage;
  const audio = content?.audioMessage;
  const media = image ?? document ?? audio;
  if (!media) return undefined;
  const attachment: IncomingAttachment = {
    kind: image ? "image" : audio ? "audio" : "document",
    mimeType: media.mimetype ?? (image ? "image/jpeg" : audio ? "audio/ogg" : "application/octet-stream"),
    fileName: media.fileName,
    byteLength: Number(media.fileLength ?? 0) || undefined,
  };
  try {
    const bytes = await (downloadMediaMessage as any)(message, "buffer", {});
    attachment.data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    attachment.byteLength = attachment.data.byteLength;
  } catch (error) {
    attachment.processingError = error instanceof Error ? error.message : "media_download_failed";
  }
  return attachment;
}

/**
 * Adaptador Baileys estrutural. Não é iniciado pelo núcleo de testes.
 * Envio permanece bloqueado até autorização explícita no painel administrativo.
 */
export class BaileysAdapter {
  private socket: any;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private starting = false;
  private stopping = false;
  private running = false;
  private readonly applicationSends = new Map<string, number>();
  private readonly presenceQueues = new Map<string, Promise<void>>();
  private readonly presenceStates = new Map<string, PresenceState>();
  private status: BaileysStatus = { state: "stopped" };

  public constructor(
    private readonly options: {
      authDir: string;
      enabled: boolean;
      sendAuthorized: boolean;
      core: CommercialCore;
      store: CommercialStore;
      speechToText?: SpeechToTextManager;
    },
  ) {
    this.sendAuthorized = options.sendAuthorized;
    this.status = { state: "stopped" };
  }

  private sendAuthorized: boolean;
  private readonly lidToPhone = new Map<string, string>();
  private readonly replyJids = new Map<string, string>();

  public getStatus(): BaileysStatus {
    const activity = this.options.store.getWhatsAppActivity();
    return {
      ...this.status,
      lastMessageReceivedAt: this.status.lastMessageReceivedAt ?? activity.lastInboundAt,
      lastResponseSentAt: this.status.lastResponseSentAt ?? activity.lastOutboundAt,
    };
  }

  public isSendEnabled(): boolean {
    return this.sendAuthorized;
  }

  public setSendAuthorized(authorized: boolean): void {
    this.sendAuthorized = authorized;
  }

  public async reconnect(): Promise<void> {
    await this.stop();
    await this.start();
  }

  public async switchAccount(): Promise<void> {
    await this.stop();
    await fs.rm(this.options.authDir, { recursive: true, force: true });
    this.lidToPhone.clear();
    this.replyJids.clear();
    this.options.store.clearWhatsAppIdentityMappings();
    this.status = { state: "stopped" };
    await this.start();
  }

  private updateAccountMetadata(me: any): void {
    const accountPhone = phoneDisplay(me?.id);
    this.status = {
      ...this.status,
      ...(accountPhone ? { accountPhone, accountConfirmed: true } : { accountConfirmed: false }),
      ...(typeof me?.name === "string" && me.name.trim() ? { profileName: me.name.trim() } : {}),
    };
  }

  private disposeSocket(socket: any): void {
    try {
      socket?.ev?.removeAllListeners?.();
    } catch {
      // Baileys may already have removed its listeners while closing.
    }
    try {
      const closing = socket?.ws?.close?.();
      if (closing && typeof closing.catch === "function") void closing.catch(() => undefined);
    } catch {
      // Closing an already closed WebSocket is harmless here.
    }
  }

  private registerIdentity(lidValue: unknown, phoneValue: unknown, displayName?: unknown): void {
    const lid = lidJid(lidValue);
    const phone = phoneJid(phoneValue);
    if (!lid || !phone) return;
    this.lidToPhone.set(lid, phone);
    this.options.store.saveWhatsAppIdentityMapping(lid, phone, typeof displayName === "string" ? displayName : undefined);
  }

  private registerContactIdentities(contacts: any[]): void {
    for (const contact of contacts ?? []) {
      const directPhone = phoneJid(contact?.jid) ?? phoneJid(contact?.id);
      const directLid = lidJid(contact?.lid) ?? lidJid(contact?.id);
      if (directPhone && directLid) this.registerIdentity(directLid, directPhone, contact?.name ?? contact?.notify);
    }
  }

  private resolveContactId(message: any): { contactId?: string; originalContactId: string; resolution: string } {
    const originalContactId = String(message?.key?.remoteJid ?? "").trim();
    const explicitPhone = phoneJid(message?.key?.senderPn) ?? phoneJid(message?.key?.participantPn);
    if (explicitPhone && lidJid(originalContactId)) {
      this.registerIdentity(originalContactId, explicitPhone, message?.pushName);
      return { contactId: explicitPhone, originalContactId, resolution: "message_phone_mapping" };
    }
    const directPhone = phoneJid(originalContactId);
    if (directPhone) return { contactId: directPhone, originalContactId, resolution: "phone_jid" };
    const lid = lidJid(originalContactId);
    if (lid) {
      const mappedPhone = this.lidToPhone.get(lid) ?? this.options.store.getWhatsAppPhoneJid(lid);
      if (mappedPhone) {
        this.lidToPhone.set(lid, mappedPhone);
        return { contactId: mappedPhone, originalContactId, resolution: "stored_lid_mapping" };
      }
      // A LID is an internal WhatsApp identity, not a phone number. It is
      // still a valid individual conversation key when no phone mapping has
      // arrived yet, so receptive service does not discard an otherwise valid
      // message merely because WhatsApp withheld the phone number.
      return { contactId: lid, originalContactId, resolution: "lid_internal" };
    }
    return { contactId: originalContactId || undefined, originalContactId, resolution: "original_jid" };
  }

  public async start(): Promise<void> {
    if (this.starting || this.socket) return;
    this.stopping = false;
    this.running = true;
    this.starting = true;
    this.status = { ...this.status, state: "starting", qr: undefined, lastError: undefined };
    let socket: any;
    try {
      await fs.mkdir(this.options.authDir, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(this.options.authDir);
      this.updateAccountMetadata(state.creds.me);
      const { version } = await fetchLatestBaileysVersion();
      if (this.stopping) return;
      socket = makeWASocket({
        version,
        auth: state,
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        // A failed decryption cannot reach the commercial core. Baileys 6.7.x
        // schedules its retry outside the guarded message promise; when the
        // linked phone rejects that peer operation with `bad-request`, the
        // rejection would otherwise terminate this Node process. Dropping the
        // non-processable event keeps the live session and subsequent messages
        // available without touching the persisted session.
        maxMsgRetryCount: 0,
      });
      this.socket = socket;
      socket.ev.on("creds.update", (update: any) => {
        if (this.socket !== socket || this.stopping) return;
        void saveCreds();
        this.updateAccountMetadata({ ...state.creds.me, ...(update?.me ?? {}) });
      });
      socket.ev.on("connection.update", (update: any) => this.handleConnection(update, socket));
      socket.ev.on("chats.phoneNumberShare", (event: any) => {
        if (this.socket !== socket || this.stopping) return;
        this.registerIdentity(event?.lid, event?.jid);
      });
      socket.ev.on("contacts.upsert", (contacts: any[]) => {
        if (this.socket !== socket || this.stopping) return;
        this.registerContactIdentities(contacts);
      });
      socket.ev.on("contacts.update", (contacts: any[]) => {
        if (this.socket !== socket || this.stopping) return;
        this.registerContactIdentities(contacts);
      });
      socket.ev.on("messages.upsert", (upsert: any) => {
        if (this.socket !== socket || this.stopping) return;
        void this.handleMessages(upsert, socket).catch((error) => {
          this.status = {
            ...this.status,
            lastError: error instanceof Error ? error.message : "baileys_message_processing_failed",
          };
        });
      });
      socket.ev.on("messages.update", (updates: any[]) => {
        if (this.socket !== socket || this.stopping) return;
        for (const update of updates ?? []) this.handleMessageUpdate(update);
      });
    } catch (error) {
      if (this.socket === socket) {
        this.socket = undefined;
        this.running = false;
        this.status = {
          ...this.status,
          state: "failed",
          lastError: error instanceof Error ? error.message : "baileys_start_failed",
        };
      }
      this.disposeSocket(socket);
      throw error;
    } finally {
      this.starting = false;
    }
  }

  public async stop(): Promise<void> {
    this.stopping = true;
    this.running = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    this.presenceStates.clear();
    this.presenceQueues.clear();
    this.disposeSocket(socket);
    this.status = { ...this.status, state: "stopped", qr: undefined };
  }

  public async sendText(contactId: string, text: string, idempotencyKey: string): Promise<string> {
    if (!this.sendAuthorized) throw new Error("whatsapp_send_disabled");
    const socket = this.socket;
    if (!socket || this.status.state !== "connected") throw new Error("whatsapp_not_connected");
    const directPhone = phoneJid(contactId);
    const directLid = lidJid(contactId);
    const transportJid = directLid
      ?? this.replyJids.get(contactId)
      ?? this.options.store.getWhatsAppLidJid(contactId)
      ?? directPhone
      ?? contactId;
    this.options.store.audit(contactId, "whatsapp_send_attempted", { transportJid });
    // A phone JID can be syntactically valid while the number is not a
    // WhatsApp account. Ask Baileys once before sending so the outbox and the
    // panel can report the real destination problem instead of a generic
    // `bad-request`. LIDs and other internal identifiers are not interpreted
    // as phone numbers and keep the existing send path.
    try {
      if (/^\d+@s\.whatsapp\.net$/.test(transportJid) && typeof socket.onWhatsApp === "function") {
        let recipients: any;
        try {
          recipients = await socket.onWhatsApp(transportJid);
        } catch (error) {
          const message = error instanceof Error ? error.message.toLowerCase() : "";
          if (message === "bad-request" || message === "bad request") {
            throw new Error("whatsapp_recipient_unverified");
          }
          throw error;
        }
        if (Array.isArray(recipients) && !recipients.some((recipient: any) => recipient?.exists)) {
          throw new Error("whatsapp_recipient_unverified");
        }
      }
      if (this.socket !== socket || this.status.state !== "connected") {
        throw new Error("whatsapp_not_connected");
      }
      const correlationKey = contactId + "|" + text;
      this.applicationSends.set(correlationKey, Date.now() + 10_000);
      const sent = await socket.sendMessage(transportJid, { text });
      const externalMessageId = sent?.key?.id;
      if (typeof externalMessageId !== "string" || !externalMessageId.trim()) {
        throw new Error("whatsapp_send_unconfirmed");
      }
      setTimeout(() => this.applicationSends.delete(correlationKey), 10_000);
      this.options.store.audit(contactId, "whatsapp_send_confirmed", { transportJid, externalMessageId });
      return externalMessageId;
    } catch (error) {
      this.options.store.audit(contactId, "whatsapp_send_failed", {
        transportJid,
        error: error instanceof Error ? error.message : "whatsapp_send_failed",
      });
      throw error;
    }
  }

  public async dispatchOutbox(outboxId: number): Promise<string> {
    const entry = this.options.store.getOutboxEntry(outboxId);
    if (!entry) throw new Error("outbox_entry_not_found");
    this.options.store.markOutboundAwaitingSend(outboxId);
    try {
      const externalMessageId = await this.sendText(entry.contactId, entry.content, `outbox:${outboxId}`);
      this.options.core.markOutboundSent(outboxId, externalMessageId);
      this.status = {
        ...this.status,
        lastResponseSentAt: new Date().toISOString(),
        lastProcessingStatus: "sent",
        lastProcessingReason: undefined,
      };
      return externalMessageId;
    } catch (error) {
      const message = error instanceof Error ? error.message : "whatsapp_send_failed";
      this.options.core.markOutboundFailed(outboxId, message);
      this.status = {
        ...this.status,
        lastProcessingStatus: "send_failed",
        lastProcessingReason: message,
        lastError: message,
      };
      throw error;
    }
  }

  private scheduleIntermediate(
    contactId: string,
    displayName: string | undefined,
    kind: string,
    idempotencyKey: string,
  ): NodeJS.Timeout | undefined {
    if (!this.sendAuthorized) return undefined;
    const parsed = Number(process.env.SECRETARIA_PROGRESS_NOTICE_THRESHOLD_MS ?? 5000);
    const threshold = Number.isFinite(parsed) ? Math.max(100, Math.min(parsed, 300_000)) : 5000;
    return setTimeout(() => {
      const persistedName = this.options.core.getContact(contactId).memory.name;
      const name = (displayName || persistedName || "").trim();
      const address = name ? `, ${name}` : "";
      const messages: Record<string, string[]> = {
        document: [`Recebi o documento${address}. Vou conferir o conteúdo.`],
        image: [`Recebi a imagem${address}. Vou verificar o material.`],
        audio: [`Recebi seu áudio${address}. Vou conferir a mensagem.`],
      };
      const text = (messages[kind] ?? [`Só um instante${address}. Vou verificar isso.`])[0];
      const outboxId = this.options.core.prepareIntermediate(contactId, text, `intermediate:${idempotencyKey}`);
      if (outboxId) void this.dispatchOutbox(outboxId).catch(() => undefined);
    }, threshold);
  }

  private handleMessageUpdate(update: any): void {
    const externalMessageId = String(update?.key?.id ?? "").trim();
    const numericStatus = Number(update?.update?.status);
    if (!externalMessageId || !Number.isFinite(numericStatus)) return;
    const statusNames: Record<number, string> = {
      0: "error",
      1: "pending",
      2: "server_ack",
      3: "delivery_ack",
      4: "read",
      5: "played",
    };
    const whatsappStatus = statusNames[numericStatus];
    if (!whatsappStatus) return;
    const state = numericStatus === 0 ? "failed" : numericStatus >= 3 ? "delivered" : "sent";
    const contactId = this.options.store.updateOutboundDelivery(externalMessageId, state, whatsappStatus);
    if (!contactId) return;
    this.options.store.audit(contactId, "whatsapp_delivery_update", {
      externalMessageId,
      whatsappStatus,
      deliveryState: state,
    });
  }

  private handleConnection(update: any, socket: any): void {
    if (this.socket !== socket) {
      this.disposeSocket(socket);
      return;
    }
    const { connection, lastDisconnect, qr } = update;
    if (this.stopping) return;
    if (qr) this.status = { ...this.status, state: "qr_ready", qr };
    if (connection === "open") {
      this.status = {
        ...this.status,
        state: "connected",
        connectedAt: new Date().toISOString(),
        qr: undefined,
        lastError: undefined,
      };
      return;
    }
    if (connection !== "close") return;

    const code = lastDisconnect?.error?.output?.statusCode;
    const loggedOut = code === DisconnectReason.loggedOut;
    this.socket = undefined;
    this.presenceStates.clear();
    this.presenceQueues.clear();
    this.disposeSocket(socket);
    this.status = {
      ...this.status,
      state: loggedOut ? "expired" : "disconnected",
      lastError: code ? `disconnect_${code}` : "connection_closed",
    };
    if (!loggedOut && this.running && !this.reconnectTimer) {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = undefined;
        if (this.stopping || this.socket || this.starting || !this.running) return;
        void this.start().catch(() => undefined);
      }, 5000);
    }
  }

  private async settlePresence(value: unknown): Promise<void> {
    if (!value || typeof (value as { then?: unknown }).then !== "function") return;
    await Promise.race([
      Promise.resolve(value).then(() => undefined, () => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
  }

  private queuePresence(socket: any, jid: string, presence: "composing" | "paused"): Promise<void> {
    if (!jid) return Promise.resolve();
    const previous = this.presenceQueues.get(jid) ?? Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(async () => {
        if (
          this.socket !== socket
          || this.status.state !== "connected"
          || typeof socket?.sendPresenceUpdate !== "function"
        ) return;
        try {
          await this.settlePresence(socket.sendPresenceUpdate(presence, jid));
        } catch {
          // Presence is advisory; a provider failure must never interrupt the
          // commercial core, the outbox or delivery confirmation.
        }
      });
    let tracked: Promise<void>;
    tracked = operation.finally(() => {
      if (this.presenceQueues.get(jid) === tracked) this.presenceQueues.delete(jid);
    });
    this.presenceQueues.set(jid, tracked);
    return tracked;
  }

  private beginTyping(socket: any, jid: string): PresenceLease | undefined {
    if (!jid || this.socket !== socket || this.status.state !== "connected" || typeof socket?.sendPresenceUpdate !== "function") {
      return undefined;
    }
    let state = this.presenceStates.get(jid);
    if (!state || state.socket !== socket) {
      state = { socket, active: 0 };
      this.presenceStates.set(jid, state);
    }
    state.active += 1;
    if (state.active === 1) void this.queuePresence(socket, jid, "composing");
    let ended = false;
    return {
      end: async () => {
        if (ended) return;
        ended = true;
        const current = this.presenceStates.get(jid);
        if (!current || current.socket !== socket) return;
        current.active -= 1;
        if (current.active > 0) return;
        this.presenceStates.delete(jid);
        await this.queuePresence(socket, jid, "paused");
      },
    };
  }

  private async handleMessages(upsert: any, sourceSocket?: any): Promise<void> {
    if (!upsert || !["notify", "append"].includes(upsert.type)) {
      if (upsert?.type) this.options.store.audit(undefined, "whatsapp_event_ignored", { upsertType: upsert.type });
      return;
    }
    const socket = sourceSocket ?? this.socket;
    for (const message of upsert.messages ?? []) {
      const receivedAt = new Date().toISOString();
      this.status = { ...this.status, lastMessageReceivedAt: receivedAt };
      const originalContactId = String(message.key?.remoteJid ?? "").trim();
      this.options.store.audit(originalContactId || undefined, "whatsapp_event_received_at_adapter", {
        upsertType: upsert.type,
        fromMe: message.key?.fromMe === true,
        senderPn: phoneJid(message.key?.senderPn) ?? phoneJid(message.key?.participantPn),
        senderLid: lidJid(message.key?.senderLid) ?? lidJid(message.key?.participantLid),
        hasProcessableContent: hasProcessableContent(message),
      });
      if (!originalContactId) {
        this.options.store.audit(undefined, "whatsapp_message_rejected", { reason: "missing_remote_jid" });
        continue;
      }
      const isGroup = originalContactId.endsWith("@g.us") || originalContactId === "status@broadcast";
      const resolved = this.resolveContactId(message);
      const contactId = resolved.contactId;
      const transportJid = lidJid(originalContactId) ?? phoneJid(originalContactId);
      if (contactId && transportJid) this.replyJids.set(contactId, transportJid);
      if (isGroup) {
        this.options.store.audit(originalContactId, "whatsapp_message_rejected", { reason: "groups_not_supported" });
        this.status = { ...this.status, lastProcessingStatus: "rejected", lastProcessingReason: "groups_not_supported" };
        continue;
      }
      if (!contactId) {
        this.options.store.audit(originalContactId, "whatsapp_message_rejected", {
          reason: "contact_identity_unconfirmed",
          resolution: resolved.resolution,
        });
        this.status = { ...this.status, lastProcessingStatus: "rejected", lastProcessingReason: "contact_identity_unconfirmed" };
        continue;
      }
      const text = extractText(message) ?? "";
      if (message.key?.fromMe) {
        // Baileys can emit protocol, history-sync and stub events as fromMe
        // without a customer-visible message. They must not trigger a human
        // handoff; only text or supported media represents an outbound action.
        if (!hasProcessableContent(message)) continue;
        const correlationKey = contactId + "|" + text;
        const applicationOutbound =
          (this.applicationSends.get(correlationKey) ?? 0) > Date.now() ||
          this.options.store.isApplicationOutbound(contactId, message.key?.id, text);
        this.options.core.observeHumanOutbound({
          contactId,
          externalEventId: `baileys:from-me:${message.key?.id ?? `${Date.now()}:${contactId}`}`,
          applicationMessageId: message.key?.id,
          text: text || "[mensagem com anexo]",
          displayName: message.pushName,
          isGroup,
          fromMe: true,
          applicationOutbound,
          kind: "human_outbound",
        });
        continue;
      }
      const contactBeforeProcessing = this.options.core.getContact(contactId);
      const presenceJid = transportJid ?? contactId;
      const handoffAllowsAutomaticResponse = !contactBeforeProcessing.handoffActive
        || contactBeforeProcessing.handoffState === "awaiting_responsible";
      const shouldShowTyping = this.sendAuthorized
        && !this.options.store.isGlobalPaused()
        && !contactBeforeProcessing.paused
        && handoffAllowsAutomaticResponse;
      const presence = shouldShowTyping ? this.beginTyping(socket, presenceJid) : undefined;
      let intermediate: NodeJS.Timeout | undefined;
      try {
        const attachment = await extractAttachment(message);
        let messageText = text;
        if (attachment?.kind === "audio") {
          if (!messageText.trim() && attachment.data?.byteLength) {
            try {
              const transcript = await this.options.speechToText?.transcribe({
                audio: attachment.data,
                mimeType: attachment.mimeType,
                language: this.options.core.getCompanyConfig().language || "pt-BR",
              });
              if (transcript?.text.trim()) {
                messageText = transcript.text.trim();
                this.options.store.audit(contactId, "audio_transcribed", {
                  language: transcript.language,
                  durationMs: transcript.durationMs,
                });
              } else {
                attachment.processingError = "stt_empty_transcription";
              }
            } catch (error) {
              const candidate = error instanceof Error ? error.message : "";
              attachment.processingError = /^stt_[a-z_]+$/.test(candidate) ? candidate : "stt_transcription_failed";
              this.options.store.audit(contactId, "audio_transcription_failed", {
                reason: attachment.processingError,
              });
            }
          } else if (!messageText.trim()) {
            attachment.processingError = attachment.processingError ?? "stt_audio_unavailable";
          }
          // Audio bytes are transient and must never reach SQLite or the AI provider.
          attachment.data = undefined;
        }
        if (!messageText && !attachment) {
          this.options.store.audit(contactId, "whatsapp_message_ignored", { reason: "empty_message" });
          this.status = { ...this.status, lastProcessingStatus: "ignored", lastProcessingReason: "empty_message" };
          continue;
        }
        const externalEventId = `baileys:${message.key?.id ?? `${Date.now()}:${contactId}`}`;
        const inputKind = attachment ? attachment.kind : "text";
        intermediate = this.scheduleIntermediate(contactId, message.pushName, inputKind, externalEventId);
        this.options.store.audit(contactId, "whatsapp_message_received", {
          resolution: resolved.resolution,
          kind: inputKind,
          upsertType: upsert.type,
        });
        let result;
        try {
          result = await this.options.core.receive({
            contactId,
            externalEventId,
            text: messageText,
            displayName: message.pushName,
            isGroup,
            fromMe: false,
            kind: inputKind,
            attachments: attachment ? [attachment] : undefined,
            metadata: { channel: "whatsapp", identityResolution: resolved.resolution },
          });
        } finally {
          if (intermediate) clearTimeout(intermediate);
        }
        this.options.store.audit(contactId, "whatsapp_message_processed", {
          status: result.status,
          reason: result.reason,
          outboxId: result.outboxId,
        });
        this.status = {
          ...this.status,
          lastProcessingStatus: result.status,
          lastProcessingReason: result.reason,
        };
        if (result.outboxId && this.sendAuthorized && result.status !== "paused" && result.status !== "handoff") {
          await this.dispatchOutbox(result.outboxId).catch(() => undefined);
        }
      } finally {
        if (intermediate) clearTimeout(intermediate);
        if (presence) await presence.end();
      }
    }
  }
}
