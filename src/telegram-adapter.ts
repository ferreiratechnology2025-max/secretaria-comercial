import { SecretStore } from "./secret-store";
import { CommercialCore } from "./commercial";
import { CommercialStore } from "./db";
import { OpportunityNotification, TelegramSettings } from "./types";

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

interface TelegramMessage {
  chat?: { id?: number | string };
  text?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

/** Telegram accepts up to 4096 characters per message. Preserve every code
 * point and prefer line/word boundaries so owner summaries are never silently
 * truncated at the transport boundary. */
export function splitTelegramMessage(message: string, limit = 4000): string[] {
  const clean = message.trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let remaining = clean;
  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf("\n", limit);
    if (cut < Math.floor(limit / 2)) cut = remaining.lastIndexOf(" ", limit);
    if (cut <= 0) cut = Array.from(remaining.slice(0, limit)).length;
    const chunk = remaining.slice(0, cut).trimEnd();
    if (!chunk) break;
    chunks.push(chunk);
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function asChatId(value: string | number | undefined): string {
  return value === undefined ? "" : String(value);
}

function notificationText(notification: OpportunityNotification, responsibleName?: string): string {
  const greeting = responsibleName?.trim() ? [`Olá, ${responsibleName.trim()}.`] : [];
  const list = (values?: string[], fallback = "não registrado"): string => values?.length ? values.join("; ") : fallback;
  const client = notification.displayName?.trim() || "Cliente não identificado";
  const panelLink = notification.link && !notification.link.includes("%40lid") && !notification.link.includes("@lid")
    ? [`Link do painel: ${notification.link}`]
    : [];
  const links = [
    ...(notification.whatsappLink ? [`Abrir conversa no WhatsApp: ${notification.whatsappLink}`] : []),
    ...panelLink,
  ];
  const commercialFacts = [
    `Cliente: ${client}`,
    `Telefone: ${notification.phone ?? "não confirmado pelo WhatsApp"}`,
    ...(notification.company ? [`Empresa do cliente: ${notification.company}`] : []),
    `Etapa: ${notification.stage}`,
    `Necessidade: ${notification.need ?? "não informada"}`,
    `Interesse: ${notification.interest ?? "não informado"}`,
    `Produtos/serviços relacionados: ${list(notification.products, "não informados")}`,
    `Objeção: ${notification.objection ?? "não registrada"}`,
    `Argumentos apresentados: ${list(notification.argumentsPresented)}`,
    `Preços e condições discutidos: ${list(notification.conditionsDiscussed)}`,
    `Compromissos: ${list(notification.commitments)}`,
    `Intenção de compra: ${notification.purchaseIntent === true ? "confirmada" : "não confirmada"}`,
  ];
  if (notification.kind === "document_received") {
    return [
      ...greeting,
      "Documento ou imagem recebido para revisão",
      ...commercialFacts,
      `Resumo do material: ${notification.documentSummary ?? "não disponível"}`,
      `Relevância comercial: ${notification.commercialRelevance ?? "confirmar no histórico"}`,
      `Ação necessária: ${notification.requiredAction ?? "revisar o contexto"}`,
      ...links,
      "Você pode me perguntar pelo nome do cliente para consultar o histórico.",
    ].join("\n");
  }
  return [
    ...greeting,
    "Nova oportunidade pronta para sua revisão",
    ...commercialFacts,
    `Informação institucional: ${notification.additionalInfo ?? "não informada"}`,
    `Condições autorizadas: ${notification.conditions ?? "confirmar com a equipe"}`,
    `Resumo: ${notification.summary}`,
    `Motivo: ${notification.reason}`,
    `Próxima ação: ${notification.nextAction ?? "revisar o contexto"}`,
    ...links,
    "Você pode me perguntar pelo nome do cliente para consultar o histórico.",
  ].join("\n");
}

export class TelegramAdapter {
  private settings: TelegramSettings;
  private token: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private polling = false;
  private offset = 0;
  private outboxDispatcher: ((outboxId: number) => Promise<void>) | undefined;

  public constructor(
    private readonly options: {
      enabled: boolean;
      botToken?: string;
      chatId: string;
      pollIntervalMs: number;
      store: CommercialStore;
      core: CommercialCore;
      secretStore: SecretStore;
    },
  ) {
    this.token = options.botToken?.trim() || options.secretStore.get("telegram-bot-token");
    this.settings = options.store.getTelegramSettings() ?? {
      chatId: options.chatId,
      tokenPresent: Boolean(this.token),
      state: "stopped",
      autoStart: false,
      lastTestStatus: "not_tested",
    };
    if (options.chatId && !this.settings.chatId) this.settings.chatId = options.chatId;
    this.settings.tokenPresent = Boolean(this.token);
    // `state` describes the live polling loop, not the last persisted state.
    // A process restart never restores the timer, so a previously connected
    // value must not make the panel claim that Telegram is receiving updates.
    this.settings.state = "stopped";
    this.settings.autoStart = this.settings.autoStart === true;
    this.persist();
  }

  public setOutboxDispatcher(dispatcher: (outboxId: number) => Promise<void>): void {
    this.outboxDispatcher = dispatcher;
  }

  public getStatus(): TelegramSettings {
    return { ...this.settings };
  }

  public configure(input: { chatId: string; botToken?: string | null }): TelegramSettings {
    this.settings.chatId = input.chatId.trim();
    if (input.botToken !== undefined) {
      const submittedToken = typeof input.botToken === "string" ? input.botToken.trim() : "";
      // The token field is deliberately blank when the panel reloads. A blank
      // save must preserve the encrypted token already in the installation.
      if (submittedToken) {
        this.token = submittedToken;
        this.options.secretStore.set("telegram-bot-token", this.token);
      } else if (!this.token) {
        this.token = this.options.secretStore.get("telegram-bot-token");
      }
    }
    this.settings.tokenPresent = Boolean(this.token);
    this.settings.state = "stopped";
    this.settings.autoStart = false;
    this.settings.lastTestStatus = "not_tested";
    this.settings.lastTestError = undefined;
    this.persist();
    return this.getStatus();
  }

  public async test(): Promise<{ ok: boolean; error?: string }> {
    try {
      this.requireCredentials();
      await this.call("getMe");
      await this.call("getChat", { chat_id: this.settings.chatId });
      this.settings.lastTestStatus = "passed";
      this.settings.lastTestAt = new Date().toISOString();
      this.settings.lastTestError = undefined;
      this.persist();
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "telegram_test_failed";
      this.settings.lastTestStatus = "failed";
      this.settings.lastTestAt = new Date().toISOString();
      this.settings.lastTestError = message;
      this.persist();
      return { ok: false, error: message };
    }
  }

  public async start(options: { persistAutoStart?: boolean } = {}): Promise<void> {
    this.requireCredentials();
    if (options.persistAutoStart !== false) this.settings.autoStart = true;
    this.persist();
    if (this.timer) return;
    this.settings.state = "starting";
    this.persist();
    const result = await this.test();
    if (!result.ok) {
      this.settings.state = "failed";
      this.persist();
      throw new Error(result.error ?? "telegram_connection_failed");
    }
    this.settings.state = "connected";
    this.persist();
    this.timer = setInterval(() => { void this.poll(); }, this.options.pollIntervalMs);
    void this.poll();
  }

  public async stop(options: { clearAutoStart?: boolean } = {}): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.polling = false;
    this.settings.state = "stopped";
    if (options.clearAutoStart !== false) this.settings.autoStart = false;
    this.persist();
  }

  public async sendOwnerMessage(message: string): Promise<void> {
    this.requireCredentials();
    for (const chunk of splitTelegramMessage(message)) {
      await this.call("sendMessage", { chat_id: this.settings.chatId, text: chunk });
      this.options.store.recordOwnerMessage("outbound", chunk);
    }
  }

  public isRecoveryAvailable(): boolean {
    return Boolean(this.token && this.settings.chatId && this.settings.lastTestStatus === "passed");
  }

  public async sendSecurityRecoveryCode(code: string): Promise<void> {
    if (!this.isRecoveryAvailable()) throw new Error("telegram_recovery_unavailable");
    await this.call("sendMessage", {
      chat_id: this.settings.chatId,
      text: [
        "Recuperação segura da Secretária Comercial",
        `Seu código temporário é: ${code}`,
        "Ele expira em 5 minutos e só pode ser usado uma vez.",
        "Se você não solicitou esta recuperação, ignore esta mensagem.",
      ].join("\n"),
    });
  }

  public async flushNotifications(): Promise<void> {
    if (this.settings.state !== "connected") return;
    for (const item of this.options.store.listPendingOwnerNotifications()) {
      try {
        await this.sendOwnerMessage(notificationText(item.notification, this.options.core.getCompanyConfig().responsibleName));
        this.options.store.markOwnerNotificationSent(item.id);
      } catch (error) {
        this.options.store.markOwnerNotificationFailed(item.id, error instanceof Error ? error.message : "telegram_send_failed");
        break;
      }
    }
  }

  private async poll(): Promise<void> {
    if (this.polling || !["connected", "disconnected"].includes(this.settings.state)) return;
    this.polling = true;
    try {
      const response = await this.call<TelegramUpdate[]>("getUpdates", {
        offset: this.offset || undefined,
        timeout: 0,
        allowed_updates: ["message"],
      });
      if (this.settings.state !== "connected") {
        this.settings.state = "connected";
        this.settings.lastTestError = undefined;
        this.persist();
      }
      for (const update of response ?? []) {
        this.offset = Math.max(this.offset, update.update_id + 1);
        await this.handleMessage(update.message);
      }
      await this.flushNotifications();
    } catch (error) {
      this.settings.state = "disconnected";
      this.settings.lastTestError = error instanceof Error ? error.message : "telegram_poll_failed";
      this.persist();
    } finally {
      this.polling = false;
    }
  }

  private async handleMessage(message: TelegramMessage | undefined): Promise<void> {
    const chatId = asChatId(message?.chat?.id);
    if (!message?.text || !chatId || chatId !== this.settings.chatId) return;
    const text = message.text.trim();
    if (!text) return;
    this.options.store.recordOwnerMessage("inbound", text);
    try {
      const request = text.match(/^\/?pedir\s+(\S+)\s+([\s\S]+)$/i);
      if (request) {
        const result = this.options.core.requestAdditionalInfo(request[1], request[2]);
        if (result.outboxId && this.outboxDispatcher) await this.outboxDispatcher(result.outboxId);
        const responsible = this.options.core.getCompanyConfig().responsibleName.trim();
        await this.sendOwnerMessage(`${responsible ? `Perfeito, ${responsible}. ` : ""}Solicitação registrada para ${request[1]}. Acompanhe a resposta no histórico.`);
        return;
      }
      await this.sendOwnerMessage(await this.options.core.answerOwnerQuery(text));
    } catch (error) {
      await this.sendOwnerMessage(`Não consegui concluir a solicitação: ${error instanceof Error ? error.message : "erro operacional"}.`);
    }
  }

  private requireCredentials(): void {
    if (!this.token) throw new Error("telegram_bot_token_required");
    if (!this.settings.chatId) throw new Error("telegram_authorized_chat_id_required");
  }

  private async call<T = unknown>(method: string, body: Record<string, unknown> = {}): Promise<T> {
    this.requireCredentials();
    const response = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json()) as TelegramApiResponse<T>;
    if (!response.ok || !payload.ok) throw new Error(payload.description ?? `telegram_${method}_failed`);
    return payload.result as T;
  }

  private persist(): void {
    this.options.store.saveTelegramSettings(this.settings);
  }
}
