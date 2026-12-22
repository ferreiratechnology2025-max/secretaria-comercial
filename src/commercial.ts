import { buildOwnerSystemPrompt, buildSystemPrompt } from "./training";
import { AIProvider } from "./ai";
import { calculateAuthorizedCommercialConditions, formatBrazilianMoney } from "./commercial-calculator";
import {
  classifyPurchaseIntent,
  hasCommercialQuestion,
  hasExplicitHumanRequest,
  hasUnresolvedCommercialContext,
  isTransferWarranted,
} from "./commercial-intent";
import { CommercialStore, prospectingDayBounds } from "./db";
import { CatalogAgendaService, hasExplicitReservationAuthorization } from "./catalog-agenda";
import { attachmentMetadata, processIncomingAttachments } from "./document-processor";
import {
  CompanyConfig,
  ConversationEvent,
  ContactState,
  ConversationAttachment,
  ContactMemory,
  OpportunityNotification,
  ProcessingResult,
  ProspectingTarget,
  Stage,
  AIResult,
} from "./types";
import { transcriptionUnavailableReply } from "./voice";

function buildFailureReply(contact: ContactState, preferredName?: string): string {
  const name = preferredName ?? contact.memory.name;
  const address = name ? `, ${name}` : "";
  return `Obrigada por aguardar${address}. Não consegui concluir a análise agora. Vou preservar sua mensagem e encaminhar o contexto para continuidade segura.`;
}

function hasPurchaseSignal(text: string): boolean {
  return !hasExplicitHumanRequest(text) && isTransferWarranted(text);
}

function buildProspectingMessage(company: CompanyConfig, message: string): string {
  const clean = message.trim();
  const companyName = company.companyName.trim();
  const assistantName = company.assistantName.trim();
  const folded = clean.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
  const identity = companyName
    ? (assistantName ? `Aqui é ${assistantName}, da ${companyName}.` : `Aqui é a equipe da ${companyName}.`)
    : "";
  const hasIdentity = companyName && folded.includes(companyName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase());
  const optOut = 'Se não quiser receber novas mensagens, responda "sair".';
  const hasOptOut = /\b(?:sair|parar|nao receber|não receber|nao quero mais|não quero mais)\b/i.test(folded);
  return [hasIdentity ? "" : identity, clean, hasOptOut ? "" : optOut].filter(Boolean).join("\n\n");
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function extractConversationEvidence(text: string): Partial<ContactMemory> {
  const clean = text.trim().slice(0, 1000);
  if (!clean) return {};
  const updates: Partial<ContactMemory> = {};
  const nameMatch = clean.match(/(?:meu nome é|meu nome e|me chamo|aqui é|aqui e|sou)\s+(?:(?:o|a)\s+)?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]{1,30})/i);
  const candidateName = nameMatch?.[1]?.trim();
  if (candidateName && !/^(?:da|de|do|das|dos|um|uma|cliente|empresa)$/i.test(candidateName)) {
    updates.name = candidateName.split(/\s+/)[0];
  }
  const companyMatch = clean.match(/(?:minha empresa é|minha empresa e|trabalho na|trabalho no|sou da empresa|represento a empresa)\s+([^.!?\n]{2,80})/i);
  if (companyMatch?.[1]) updates.company = companyMatch[1].trim().replace(/[,:;]+$/, "");
  if (/(?:preciso|quero|busco|procuro|meu objetivo|minha necessidade|ajuda com|organizar|melhorar)/i.test(clean)) {
    updates.need = clean;
  }
  const productMatch = clean.match(/\b(?:plano|produto|servi[cç]o|solu[cç][aã]o)\s+(?:de|para|da|do)?\s*([^.!?\n]{2,100})/i);
  if (productMatch?.[1]) {
    const product = productMatch[0].trim().replace(/\s+(?:e|como|que)\b.*$/i, "").replace(/[,:;]+$/, "").trim();
    if (product) {
      updates.products = [product];
      updates.interest = product;
    }
  }
  if (/(?:receio|medo|insegur|caro|difícil|dificil|não sei se|nao sei se|objeção|objecao)/i.test(clean)) {
    updates.objection = clean;
  }
  if (/(?:preço|preco|valor|desconto|pagamento|pagar|contrato|prazo|garantia|condiç|condic)/i.test(clean)) {
    updates.conditionsDiscussed = [clean];
  }
  if (/(?:vou enviar|vou retornar|retorno|posso enviar|até amanhã|ate amanha|combinado|ficou de)/i.test(clean)) {
    updates.commitments = [clean];
  }
  const purchaseIntentState = classifyPurchaseIntent(clean);
  if (purchaseIntentState !== "curiosity") updates.purchaseIntentState = purchaseIntentState;
  if (hasPurchaseSignal(clean)) updates.purchaseIntent = true;
  return updates;
}

function preferredContactName(contact: ContactState, event: ConversationEvent, text: string): string | undefined {
  return extractConversationEvidence(text).name ?? contact.memory.name ?? event.displayName;
}

function phoneJidForContact(value: string): string | undefined {
  const match = /^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/.exec(value.trim());
  return match ? `${match[1]}@s.whatsapp.net` : undefined;
}

function phoneDisplayFromJid(value: string | undefined): string | undefined {
  const jid = value ? phoneJidForContact(value) : undefined;
  if (!jid) return undefined;
  const digits = jid.slice(0, -"@s.whatsapp.net".length);
  if (!digits.startsWith("55")) return `+${digits}`;
  const national = digits.slice(2);
  const area = national.slice(0, 2);
  const local = national.slice(2);
  if (area.length === 2 && local.length === 9) return `+55 (${area}) ${local.slice(0, 5)}-${local.slice(5)}`;
  if (area.length === 2 && local.length === 8) return `+55 (${area}) ${local.slice(0, 4)}-${local.slice(4)}`;
  return `+${digits}`;
}

function documentSummary(attachments: ConversationAttachment[]): string {
  return attachments
    .map((attachment) => {
      const label = attachment.fileName ?? (attachment.kind === "image" ? "imagem" : attachment.kind === "audio" ? "áudio" : "documento");
      if (attachment.extractedText) {
        const excerpt = attachment.extractedText.replace(/\s+/g, " ").trim().slice(0, 500);
        return `${label}: ${excerpt}${attachment.extractedText.length > 500 ? "…" : ""}`;
      }
      return `${label}: interpretação não disponível (${attachment.processingError ?? "conteúdo não extraído"})`;
    })
    .join(" | ")
    .slice(0, 1400);
}

function attachmentFailureReply(attachments: ConversationAttachment[], name?: string): string {
  if (attachments.some((attachment) => attachment.kind === "audio")) return transcriptionUnavailableReply();
  const address = name ? `, ${name}` : "";
  const kind = attachments.some((attachment) => attachment.kind === "image") ? "a imagem" : "o arquivo";
  return `Recebi ${kind}${address}, mas não consegui interpretar o conteúdo agora. Pode reenviar em um formato compatível ou me explicar o que você precisa analisar?`;
}

function handoffAcknowledgement(name?: string): string {
  const address = name ? `, ${name}` : "";
  return `Perfeito${address}. Registrei seu interesse e encaminhei o contexto ao responsável, que dará continuidade ao atendimento. Se quiser acrescentar alguma informação, pode me escrever por aqui.`;
}

function pendingHandoffFallback(name: string | undefined, repeated: boolean): string {
  const address = name ? `, ${name}` : "";
  return repeated
    ? `Recebi sua nova mensagem${address} e acrescentei a informação ao seu registro. O responsável dará continuidade ao atendimento.`
    : `Recebi sua mensagem${address} e registrei o complemento. O responsável dará continuidade ao atendimento.`;
}

function conditionalClosingReply(name: string | undefined, calculation: ReturnType<typeof calculateAuthorizedCommercialConditions>): string {
  const address = name ? `${name}, ` : "";
  if (calculation.status === "calculated" && calculation.finalPriceCents !== undefined) {
    return `${address}o total autorizado é ${formatBrazilianMoney(calculation.finalPriceCents)}. Essa condição atende ao seu orçamento? Quando você confirmar, encaminho a continuidade da contratação.`;
  }
  return `${address}antes de encaminhar a contratação, preciso confirmar a condição que ainda ficou em aberto. O que falta para você decidir com segurança?`;
}

function humanCommercialQuestionReply(
  name: string | undefined,
  calculation: ReturnType<typeof calculateAuthorizedCommercialConditions>,
): string {
  const address = name ? `${name}, ` : "";
  if (calculation.status === "calculated" && calculation.finalPriceCents !== undefined) {
    return `${address}o total autorizado é ${formatBrazilianMoney(calculation.finalPriceCents)}. Registrei seu pedido de falar com o responsável; ele dará continuidade depois que você confirmar se essa condição atende ao seu orçamento.`;
  }
  return `${address}a condição exata ainda precisa ser confirmada. Registrei seu pedido de falar com o responsável, que poderá confirmar esse ponto com você.`;
}

function safePendingHandoffReply(reply: string | undefined, fallback: string): string {
  const clean = reply?.trim() ?? "";
  if (!clean || clean.length > 700) return fallback;
  if (!/(?:respons[aá]vel|equipe|continuidade|encaminh|registr|anot)/i.test(clean)) return fallback;
  if (/(?:R\$|pre[cç]o|valor|desconto|pagamento|parcel|prazo|garantia|condi[cç]|contrato)/i.test(clean)) return fallback;
  return clean;
}

function foldOwnerText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function sameLocalDay(value: string, reference = new Date()): boolean {
  const date = new Date(value);
  return date.getFullYear() === reference.getFullYear()
    && date.getMonth() === reference.getMonth()
    && date.getDate() === reference.getDate();
}

function ownerStageLabel(stage?: Stage): string {
  const labels: Record<Stage, string> = {
    potencial_cliente: "potencial cliente",
    contato_iniciado: "contato iniciado",
    qualificacao: "qualificação",
    apresentacao: "apresentação",
    negociacao: "negociação",
    contratacao: "pronto para contratação",
    pos_venda: "pós-venda",
    perdida: "perdida",
    pausada: "pausada",
    encerrada: "encerrada",
  };
  return stage ? labels[stage] : "não registrada";
}

export class CommercialCore {
  private company: CompanyConfig;
  private ai: AIProvider;
  private readonly catalogAgenda: CatalogAgendaService;

  public constructor(
    private readonly store: CommercialStore,
    company: CompanyConfig,
    ai: AIProvider,
  ) {
    this.company = company;
    this.ai = ai;
    this.catalogAgenda = new CatalogAgendaService(store);
    this.store.saveCompanyConfig(company);
  }

  public setCompanyConfig(company: CompanyConfig): void {
    this.company = company;
    this.store.saveCompanyConfig(company);
  }

  public getCompanyConfig(): CompanyConfig {
    return this.company;
  }

  public canReceiveContact(contactId: string, isGroup = false): boolean {
    if (!contactId.trim() || isGroup || contactId.endsWith("@g.us") || contactId === "status@broadcast") return false;
    return true;
  }

  public setAIProvider(ai: AIProvider): void {
    this.ai = ai;
  }

  public prepareIntermediate(contactId: string, content: string, idempotencyKey: string): number | undefined {
    if (!this.canReceiveContact(contactId)) return undefined;
    const contact = this.store.getContact(contactId);
    if (this.store.isGlobalPaused() || contact.paused || contact.handoffActive) return undefined;
    const result = this.store.enqueueOutbound({
      contactId,
      idempotencyKey,
      content: content.trim(),
      kind: "intermediate",
    });
    return result.outboxId;
  }

  private async receiveWhileAwaitingResponsible(
    event: ConversationEvent,
    inboundMessageId: number,
    text: string,
    attachments: ConversationAttachment[],
    contact: ContactState,
  ): Promise<ProcessingResult> {
    const history = this.store.getHistory(event.contactId);
    const hasPreviousAcknowledgement = history.some(
      (message) => message.direction === "outbound" && /(?:respons[aá]vel|continuidade|encaminh)/i.test(message.content),
    );
    const restrictedCompany: CompanyConfig = {
      ...this.company,
      profile: {
        ...this.company.profile,
        products: [],
        objectives: [],
        conditions: "",
      },
    };
    const systemPrompt = [
      buildSystemPrompt(restrictedCompany, []),
      "Modo operacional: a oportunidade já foi encaminhada e aguarda o responsável pela empresa.",
      "Acolha a nova mensagem com naturalidade e registre somente informações complementares confirmadas.",
      "Não continue a negociação e não informe ou discuta preços, descontos, pagamentos, prazos, garantias, contratos ou condições.",
      "Não prometa horário, prazo ou ação externa. Diga apenas que o responsável dará continuidade ao atendimento.",
      "Não crie nova notificação ao responsável. Responda em uma ou duas frases, sem repetir mecanicamente a resposta anterior.",
    ].join("\n");

    let result: AIResult = { reply: "" };
    try {
      result = await this.ai.complete({
        systemPrompt,
        company: this.company,
        contact,
        history,
        currentText: text,
        attachments,
        knowledge: [],
      });
    } catch (error) {
      this.store.audit(event.contactId, "handoff_pending_ai_fallback", {
        error: error instanceof Error ? error.message : "unknown_provider_error",
      });
    }

    // Preserve the facts learned from the new message, but never allow a
    // model response in this restricted mode to create another handoff or
    // trigger a fresh owner notification.
    this.applyCommercialResult(
      event.contactId,
      inboundMessageId,
      {
        ...result,
        handoff: undefined,
        reply: result.reply ?? "",
        purchaseIntent: false,
        purchaseIntentState: classifyPurchaseIntent(text),
        memoryUpdates: {
          ...(result.memoryUpdates ?? {}),
          purchaseIntent: false,
          purchaseIntentState: classifyPurchaseIntent(text),
        },
      },
      { purchaseReady: false, purchaseIntent: false, documentReceived: false, currentText: text },
    );
    const refreshedContact = this.store.getContact(event.contactId);
    const fallback = pendingHandoffFallback(refreshedContact.memory.name ?? contact.memory.name ?? event.displayName, hasPreviousAcknowledgement);
    const reply = safePendingHandoffReply(result.reply, fallback);
    const outbound = this.store.enqueueOutbound({
      contactId: event.contactId,
      idempotencyKey: `reply:${inboundMessageId}`,
      content: reply,
    });
    this.store.audit(event.contactId, "handoff_pending_response_prepared", {
      deliveryState: "pending",
      ownerNotification: false,
    });
    return {
      status: "processed",
      reply,
      inboundMessageId,
      outboundMessageId: outbound.messageId,
      outboxId: outbound.outboxId,
    };
  }

  public async receive(event: ConversationEvent): Promise<ProcessingResult> {
    if (event.isGroup || event.contactId.endsWith("@g.us") || event.contactId === "status@broadcast") {
      this.store.audit(event.contactId, "inbound_rejected_group");
      return { status: "rejected", reason: "groups_not_supported" };
    }
    if (event.fromMe) {
      this.store.audit(event.contactId, "inbound_rejected_from_me");
      return { status: "rejected", reason: "from_me_not_processed" };
    }
    const hasAudioAttachment = event.attachments?.some((attachment) => attachment.kind === "audio") === true;
    const text = event.text.trim() || (hasAudioAttachment ? "[áudio recebido]" : event.attachments?.length ? "Recebi um arquivo para análise." : "");
    if (!text) return { status: "rejected", reason: "empty_message" };

    const attachments = await processIncomingAttachments(event.attachments, {
      supportsImages: this.ai.supportsImages === true,
    });

    const inbound = this.store.recordInbound({
      contactId: event.contactId,
      externalEventId: event.externalEventId,
      content: text,
      kind: event.kind ?? (attachments.length ? "attachment" : "text"),
      displayName: event.displayName,
      isTest: event.isTest,
      metadata: {
        ...(event.metadata ?? {}),
        ...(attachments.length ? attachmentMetadata(attachments) : {}),
      },
    });
    if (inbound.duplicate) {
      this.store.audit(event.contactId, "inbound_duplicate", { externalEventId: event.externalEventId });
      return { status: "duplicate", reason: "event_already_processed" };
    }
    if (inbound.messageId === undefined) {
      this.store.audit(event.contactId, "inbound_duplicate", { externalEventId: event.externalEventId });
      return { status: "duplicate", reason: "event_without_message_id" };
    }
    this.store.markProspectingReplied(event.contactId);
    if (/(?:^|[\s,.!?;:])(?:sair|parar|pare|cancelar|não quero mais|nao quero mais|remover)(?=$|[\s,.!?;:])/i.test(text)) {
      this.store.optOutProspecting(event.contactId);
      this.store.audit(event.contactId, "prospecting_opt_out_requested");
    }

    const contact = this.store.getContact(event.contactId);
    if (this.store.isGlobalPaused()) {
      this.store.audit(event.contactId, "inbound_held_paused");
      return { status: "paused", reason: "automation_paused", inboundMessageId: inbound.messageId };
    }
    if (contact.handoffActive && contact.handoffState === "human_assumed") {
      this.store.audit(event.contactId, "inbound_held_handoff", { handoffState: contact.handoffState });
      return { status: "handoff", reason: "human_handoff_active", inboundMessageId: inbound.messageId };
    }
    if (contact.paused) {
      this.store.audit(event.contactId, "inbound_held_paused");
      return { status: "paused", reason: "automation_paused", inboundMessageId: inbound.messageId };
    }
    if (contact.handoffActive && contact.handoffState === "awaiting_responsible") {
      return this.receiveWhileAwaitingResponsible(event, inbound.messageId, text, attachments, contact);
    }
    if (contact.handoffActive) {
      this.store.audit(event.contactId, "inbound_held_handoff");
      return { status: "handoff", reason: "human_handoff_active", inboundMessageId: inbound.messageId };
    }

    const audioUnavailable = attachments.some((attachment) => attachment.kind === "audio" && attachment.processingError);
    if (audioUnavailable) {
      const reply = transcriptionUnavailableReply();
      const outbound = this.store.enqueueOutbound({
        contactId: event.contactId,
        idempotencyKey: `reply:${inbound.messageId}`,
        content: reply,
      });
      this.store.audit(event.contactId, "transcription_unavailable_fallback", {
        deliveryState: "pending",
      });
      return {
        status: "fallback",
        reason: "transcription_unavailable",
        reply,
        inboundMessageId: inbound.messageId,
        outboundMessageId: outbound.messageId,
        outboxId: outbound.outboxId,
      };
    }

    const updatedContact = this.store.getContact(event.contactId);
    try {
      const knowledgeQuery = [text, ...attachments.map((attachment) => attachment.extractedText ?? "")].join(" ");
      const knowledge = this.store.searchKnowledge(knowledgeQuery, 8);
      const commercialCalculation = calculateAuthorizedCommercialConditions(knowledgeQuery, knowledge, this.company.profile);
      const history = this.store.getHistory(event.contactId);
      const structuredContext = this.catalogAgenda.buildContext(text);
      let result = await this.ai.complete({
        systemPrompt: buildSystemPrompt(
          this.company,
          knowledge,
          commercialCalculation.prompt,
          this.catalogAgenda.promptContext(structuredContext),
        ),
        company: this.company,
        contact: updatedContact,
        history,
        currentText: text,
        attachments,
        knowledge,
        catalog: structuredContext.catalog,
        availability: structuredContext.availability,
      });

      if (result.reservation) {
        const reservationExecution = this.catalogAgenda.executeReservationRequest({
          request: result.reservation,
          contactId: event.contactId,
          customerName: preferredContactName(updatedContact, event, text),
          authorized: hasExplicitReservationAuthorization(text),
        });
        this.store.audit(event.contactId, "reservation_request_processed", {
          action: reservationExecution.action,
          ok: reservationExecution.ok,
          error: reservationExecution.error,
        });
        result = {
          ...result,
          reply: this.catalogAgenda.replyForExecution(
            reservationExecution,
            structuredContext,
            preferredContactName(updatedContact, event, text),
          ),
          reservation: undefined,
          handoff: reservationExecution.ok && reservationExecution.action === "book" ? undefined : result.handoff,
          purchaseIntent: reservationExecution.ok && reservationExecution.action === "book" ? false : result.purchaseIntent,
          memoryUpdates: reservationExecution.ok && reservationExecution.reservation
            ? {
                ...(result.memoryUpdates ?? {}),
                commitments: [
                  ...((result.memoryUpdates?.commitments ?? [])),
                  "Reserva registrada para " + reservationExecution.reservation.startAt,
                ],
              }
            : result.memoryUpdates,
        };
      }

      const hasAttachmentFailure = attachments.some((attachment) => Boolean(attachment.processingError));
      const rawPurchaseIntentState = classifyPurchaseIntent(text);
      const explicitHumanRequest = hasExplicitHumanRequest(text);
      const purchaseReady = !explicitHumanRequest && isTransferWarranted(text, result.purchaseIntent === true, history);
      const handoffAllowed = purchaseReady || explicitHumanRequest;
      const conditionStillOpen = hasUnresolvedCommercialContext(text, history);
      const commercialQuestion = hasCommercialQuestion(text);
      const purchaseIntentState = conditionStillOpen && rawPurchaseIntentState === "contract_request"
        ? "conditional"
        : rawPurchaseIntentState;
      const mustGuardClosing = conditionStillOpen
        && (
          (!explicitHumanRequest && (purchaseIntentState === "conditional" || purchaseIntentState === "contract_request" || result.purchaseIntent === true || Boolean(result.handoff)))
          || (explicitHumanRequest && commercialQuestion)
        );
      const controlledHandoff = handoffAllowed
        ? result.handoff ?? (purchaseReady
            ? {
                reason: "sinal_de_compra_confirmado",
                summary: `O contato sinalizou intenção de compra. Última mensagem: ${text}`,
              }
            : {
                reason: "pedido_de_atendimento_humano",
                summary: `O contato pediu continuidade humana. Última mensagem: ${text}`,
              })
        : undefined;
      if (result.handoff && !handoffAllowed) {
        this.store.audit(event.contactId, "handoff_deferred_without_concrete_signal", {
          purchaseIntentState,
          reason: "condition_or_question_still_open",
        });
      }
      const controlledResult: AIResult = {
        ...result,
        reply: mustGuardClosing
          ? explicitHumanRequest && commercialQuestion
            ? humanCommercialQuestionReply(preferredContactName(updatedContact, event, text), commercialCalculation)
            : conditionalClosingReply(preferredContactName(updatedContact, event, text), commercialCalculation)
          : result.reply,
        stage: !purchaseReady && conditionStillOpen && result.stage === "contratacao" ? "negociacao" : result.stage,
        nextAction: mustGuardClosing ? "confirmar a condição antes da contratação" : result.nextAction,
        purchaseIntent: purchaseReady,
        purchaseIntentState,
        memoryUpdates: {
          ...(result.memoryUpdates ?? {}),
          purchaseIntent: purchaseReady,
          purchaseIntentState,
        },
        handoff: controlledHandoff,
      };
      const acknowledgedName = preferredContactName(updatedContact, event, text);
      const appliedResult = purchaseReady
        ? {
            ...controlledResult,
            reply: handoffAcknowledgement(acknowledgedName),
            stage: "contratacao" as const,
            nextAction: controlledResult.nextAction ?? "revisar e assumir a negociação",
          }
        : hasAttachmentFailure
          ? { ...controlledResult, reply: attachmentFailureReply(attachments, acknowledgedName) }
          : controlledResult;
      const resultForMemory = purchaseReady ? { ...appliedResult, reply: controlledResult.reply } : appliedResult;
      this.applyCommercialResult(event.contactId, inbound.messageId, resultForMemory, {
        purchaseReady,
        purchaseIntent: purchaseReady,
        documentReceived: attachments.some((attachment) => attachment.kind !== "audio"),
        documentSummary: attachments.length ? documentSummary(attachments) : undefined,
        currentText: text,
      });
      const outbound = this.store.enqueueOutbound({
        contactId: event.contactId,
        idempotencyKey: `reply:${inbound.messageId}`,
        content: appliedResult.reply,
      });
      this.store.audit(event.contactId, "commercial_response_prepared", {
        stage: appliedResult.stage,
        handoff: Boolean(appliedResult.handoff),
        purchaseIntentState,
        commercialCalculation: commercialCalculation.status,
        deliveryState: "pending",
      });
      return {
        status: "processed",
        reply: appliedResult.reply,
        inboundMessageId: inbound.messageId,
        outboundMessageId: outbound.messageId,
        outboxId: outbound.outboxId,
      };
    } catch (error) {
      const failure = error instanceof Error ? error.message : "unknown_provider_error";
      const reply = buildFailureReply(updatedContact, preferredContactName(updatedContact, event, text));
      const outbound = this.store.enqueueOutbound({
        contactId: event.contactId,
        idempotencyKey: `fallback:${inbound.messageId}`,
        content: reply,
      });
      this.store.audit(event.contactId, "ai_failure_fallback", { error: failure });
      return {
        status: "fallback",
        reason: "ai_provider_failure",
        reply,
        inboundMessageId: inbound.messageId,
        outboundMessageId: outbound.messageId,
        outboxId: outbound.outboxId,
      };
    }
  }

  /**
   * Baileys calls this for messages marked fromMe. A message is ignored only
   * when it correlates with this application's outbox; otherwise it is a
   * human intervention and the conversation is handed off immediately.
   */
  public observeHumanOutbound(event: ConversationEvent): ProcessingResult {
    if (event.isGroup || event.contactId.endsWith("@g.us") || event.contactId === "status@broadcast") {
      return { status: "ignored", reason: "groups_not_supported" };
    }
    const text = event.text.trim() || (event.attachments?.length ? "[mensagem com anexo]" : "[mensagem sem texto]");
    if (
      event.applicationOutbound ||
      this.store.isApplicationOutbound(event.contactId, event.applicationMessageId, text)
    ) {
      this.store.audit(event.contactId, "application_outbound_correlated", {
        externalMessageId: event.applicationMessageId,
      });
      return { status: "ignored", reason: "application_outbound_correlated" };
    }
    const recorded = this.store.recordHumanOutbound({
      contactId: event.contactId,
      externalEventId: event.externalEventId,
      content: text,
      metadata: { source: "human_from_me", externalMessageId: event.applicationMessageId },
    });
    if (recorded.duplicate) return { status: "duplicate", reason: "human_event_already_processed" };
    this.store.assumeContact(
      event.contactId,
      "intervencao_humana_detectada",
      `A equipe enviou uma mensagem manual. A Clara foi pausada para não interferir. Última mensagem: ${text}`,
    );
    this.store.audit(event.contactId, "human_outbound_handoff_created");
    return { status: "handoff", reason: "human_outbound_detected" };
  }

  public markOutboundSent(outboxId: number, externalMessageId?: string): void {
    const entry = this.store.getOutboxEntry(outboxId);
    this.store.markOutboundSent(outboxId, externalMessageId);
    if (entry?.status === "pending" && entry.content && entry.kind === "prospecting") {
      const target = this.store.getProspectingTarget(entry.contactId);
      if (target) this.store.markProspectingDelivered(entry.contactId, "sent");
    }
  }

  public markOutboundFailed(outboxId: number, error: string): void {
    const entry = this.store.getOutboxEntry(outboxId);
    this.store.markOutboundFailed(outboxId, error);
    if (entry) {
      const target = this.store.getProspectingTarget(entry.contactId);
      if (target && entry.kind === "prospecting") {
        this.store.markProspectingDelivered(entry.contactId, "failed", error);
      }
    }
  }

  public prepareProspecting(contactId: string): { target: ProspectingTarget; outboxId: number; duplicate: boolean } {
    if (!this.canReceiveContact(contactId)) throw new Error("contact_not_available_for_prospecting");
    const target = this.store.getProspectingTarget(contactId);
    if (!target || target.consent !== "authorized") throw new Error("prospecting_authorization_required");
    const contact = this.store.getContact(contactId);
    if (this.store.isGlobalPaused()) throw new Error("automation_paused");
    if (contact.paused) throw new Error("contact_paused");
    if (contact.handoffActive) throw new Error("human_handoff_active");
    if (["paused", "replied"].includes(target.status)) throw new Error("prospecting_target_not_available");
    if (target.status !== "failed" && target.nextAllowedAt && new Date(target.nextAllowedAt).getTime() > Date.now()) {
      throw new Error("prospecting_frequency_limit_active");
    }
    const day = prospectingDayBounds(new Date(), this.store.getAgendaSettings().timezone);
    const result = this.store.enqueueProspectingOutbound({
      contactId,
      idempotencyKey: `prospecting:${target.id}:${target.attempts + 1}`,
      content: buildProspectingMessage(this.company, target.message),
      dayStart: day.start,
      dayEnd: day.end,
      dailyLimit: 30,
    });
    if (result.dailyLimitReached) throw new Error("prospecting_daily_limit_reached");
    if (!result.duplicate) {
      const nextAllowedAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      this.store.markProspectingAttempt(target.id, { status: "queued", nextAllowedAt });
    }
    this.store.audit(contactId, "prospecting_message_queued", { targetId: target.id });
    return {
      target: this.store.getProspectingTarget(target.id) as ProspectingTarget,
      outboxId: result.outboxId as number,
      duplicate: result.duplicate,
    };
  }

  public prepareManualOutbound(contactId: string, content: string, kind = "owner_request"): { outboxId: number; duplicate: boolean } {
    if (!this.canReceiveContact(contactId)) throw new Error("contact_not_available");
    const clean = content.trim();
    if (!clean) throw new Error("message_required");
    const result = this.store.enqueueOutbound({
      contactId,
      idempotencyKey: `${kind}:${contactId}:${Date.now()}:${Math.random().toString(36).slice(2)}`,
      content: clean,
      kind,
    });
    this.store.addPendingItem({ contactId, content: `Informação solicitada pelo responsável: ${clean}`, kind });
    return { outboxId: result.outboxId as number, duplicate: result.duplicate };
  }

  public async answerOwnerQuery(query: string): Promise<string> {
    const clean = query.trim();
    const folded = foldOwnerText(clean);
    if (/^\/?start(?:\s|$)/i.test(folded)) return this.ownerWelcome(true);
    const assistantName = foldOwnerText(this.company.assistantName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const greetingPattern = new RegExp(`^(?:oi|ola|bom dia|boa tarde|boa noite|hello)(?:\\s+${assistantName})?[!.\\s]*$`, "i");
    if (greetingPattern.test(folded)) {
      return this.ownerWelcome(false);
    }
    const match = clean.match(/^\/?(?:contexto|resumo)\s+(.+)$/i);
    const contactId = match?.[1]?.trim();
    if (contactId) return this.formatOwnerContext(contactId);
    if (/^\/?(?:ajuda|help)$/i.test(clean)) {
      return "Pode falar comigo normalmente. Posso consultar clientes, oportunidades, documentos recebidos e pendências. Atalhos opcionais: /contexto <contato>, /pedir <contato> <informação>, /oportunidades e /pendências.";
    }
    if (/(documento|imagem|arquivo).*(receb|cheg|hoje|ultima)|(?:o que|qual).*(recebemos|chegou).*(documento|imagem|arquivo)/i.test(folded)) {
      return this.ownerRecentDocuments();
    }
    const needMatch = folded.match(/^o que (?:o|a)\s+(.+?)\s+esta procurando[?.!]*$/i);
    if (needMatch?.[1]) return this.ownerContactAnswer(needMatch[1], "need");
    const summaryMatch = folded.match(/(?:resuma|resumo).*negociacao.*\b(?:com|do|da)\s+(.+?)[?.!]*$/i);
    if (summaryMatch?.[1]) return this.ownerContactAnswer(summaryMatch[1], "summary");
    if (/pendencias?/i.test(folded)) {
      if (!/pendencias?.*\bdesse cliente\b/i.test(folded)) {
        const pendingMatch = folded.match(/pendencias?.*\b(?:do|da)\s+(?:cliente\s+)?(.+?)[?.!]*$/i);
        if (pendingMatch?.[1]) return this.ownerContactAnswer(pendingMatch[1], "pending");
      }
      return "Claro. Diga o nome do cliente e eu consulto as pendências abertas desse atendimento.";
    }
    if (/^\/?oportunidades$/i.test(clean)) {
      const opportunities = this.store.listOpportunities();
      return opportunities.length
        ? opportunities.map((item) => `${item.contactId}: ${item.stage}${item.need ? ` — ${item.need}` : ""}`).join("\n")
        : "Não há oportunidades registradas ainda.";
    }
    if (/clientes?.*(prontos?|preparados?).*(comprar|contratar)|quem.*(pronto|preparado).*\b(comprar|contratar)/i.test(folded)) {
      return this.ownerReadyOpportunities();
    }
    if (/^\/?pendências$/i.test(clean) || /^\/?pendencias$/i.test(clean)) {
      const pending = this.store.listPendingItems();
      return pending.length ? pending.map((item) => `${item.contactId}: ${item.content}`).join("\n") : "Não há pendências abertas.";
    }
    return this.askOwnerAI(clean);
  }

  public requestAdditionalInfo(contactId: string, request: string): { outboxId: number; duplicate: boolean } {
    return this.prepareManualOutbound(contactId, request, "owner_request");
  }

  public pauseContact(contactId: string): void {
    this.store.setPaused(contactId, true);
  }

  public resumeContact(contactId: string): void {
    this.store.setPaused(contactId, false);
  }

  public pauseGlobal(): void {
    this.store.setGlobalPaused(true);
  }

  public resumeGlobal(): void {
    this.store.setGlobalPaused(false);
  }

  public getContact(contactId: string): ContactState {
    return this.store.getContact(contactId);
  }

  public updateContactMemory(contactId: string, updates: Partial<ContactMemory>): ContactState {
    this.store.mergeMemory(contactId, updates);
    this.store.audit(contactId, "contact_memory_updated_by_owner", { fields: Object.keys(updates) });
    return this.store.getContact(contactId);
  }

  public assumeContact(contactId: string): void {
    this.store.assumeContact(contactId);
  }

  public returnContactToSecretary(contactId: string): void {
    this.store.resolveHandoff(contactId);
    this.store.setPaused(contactId, false);
  }

  public getCounts(): ReturnType<CommercialStore["getCounts"]> {
    return this.store.getCounts();
  }

  private ownerWelcome(start = false): string {
    const responsible = this.company.responsibleName.trim();
    if (!start) return `${responsible ? `Olá, ${responsible}!` : "Olá!"} Como posso te ajudar?`;
    return `${responsible ? `Olá, ${responsible}!` : "Olá!"} Estou pronta para trabalhar. Por aqui, vou informar quando um cliente estiver pronto para comprar ou quando receber documentos e imagens. Você também pode me perguntar sobre clientes e oportunidades comerciais.`;
  }

  private async askOwnerAI(query: string): Promise<string> {
    if (!this.ai.completeOwner) {
      return "Entendi. Vou verificar isso no contexto autorizado e te responder com o que estiver confirmado.";
    }
    try {
      const response = await this.ai.completeOwner({
        systemPrompt: buildOwnerSystemPrompt(this.company, this.ownerAIContext()),
        currentText: query,
        history: this.store.listOwnerMessages(8).map((message) => ({
          direction: message.direction,
          content: message.content,
        })),
        responsibleName: this.company.responsibleName,
      });
      const clean = response.trim();
      return clean ? clean.slice(0, 4000) : "Não encontrei informação suficiente para responder com segurança.";
    } catch {
      return "Não consegui consultar essa informação agora. Posso tentar novamente em instantes.";
    }
  }

  private ownerAIContext(): string {
    const contacts = this.ownerContacts();
    const clients = contacts.length
      ? contacts.map((contact) => {
          return `- ${this.ownerContactLabel(contact)}: ${this.ownerContactFacts(contact).join("; ")}.`;
        }).join("\n")
      : "Nenhum cliente cadastrado.";
    const pendingItems = this.store.listPendingItems();
    const pending = pendingItems.length
      ? pendingItems.map((item) => `- ${this.ownerContactLabel(this.store.getContact(item.contactId))}: ${item.content}`).join("\n")
      : "Nenhuma pendência aberta.";
    const ownerHistory = this.store.listOwnerMessages(8);
    return [
      `Responsável autorizado: ${this.company.responsibleName.trim() || "não informado"}.`,
      `Empresa: ${this.company.companyName}.`,
      "Clientes e estados:",
      clients,
      "Pendências:",
      pending,
      "Materiais recebidos hoje:",
      this.ownerRecentDocuments(),
      ownerHistory.length
        ? `Histórico recente desta conversa interna:\n${ownerHistory.map((item) => `${item.direction === "inbound" ? "responsável" : "Clara"}: ${item.content}`).join("\n")}`
        : "Ainda não há histórico desta conversa interna.",
    ].join("\n");
  }

  private ownerContacts(): ContactState[] {
    return this.store.listContacts().map((item) => this.store.getContact(item.contactId));
  }

  private ownerContactLabel(contact: ContactState): string {
    if (contact.memory.name?.trim()) return contact.memory.name.trim();
    if (contact.displayName?.trim()) return contact.displayName.trim();
    return phoneDisplayFromJid(contact.contactId) ?? "Cliente não identificado";
  }

  private confirmedPhone(contactId: string): string | undefined {
    return phoneDisplayFromJid(phoneJidForContact(contactId) ?? this.store.getWhatsAppPhoneJid(contactId));
  }

  private ownerContactFacts(contact: ContactState): string[] {
    const memory = contact.memory;
    const list = (values?: string[]): string => values?.length ? values.join("; ") : "não registrado";
    return [
      `estado ${contact.handoffState === "awaiting_responsible" ? "aguardando responsável" : contact.handoffState === "human_assumed" ? "em atendimento humano" : contact.paused ? "pausado" : "ativo"}`,
      `empresa ${memory.company ?? "não confirmada"}`,
      `necessidade ${memory.need ?? "não registrada"}`,
      `interesse ${memory.interest ?? "não registrado"}`,
      `produtos ${list(memory.products)}`,
      `objeções ${memory.objection ?? "não registradas"}`,
      `argumentos apresentados ${list(memory.argumentsPresented)}`,
      `preços e condições discutidos ${list(memory.conditionsDiscussed)}`,
      `compromissos ${list(memory.commitments)}`,
      `intenção de compra ${memory.purchaseIntentState ?? (memory.purchaseIntent === true ? "confirmada" : "não classificada")}`,
      `etapa ${ownerStageLabel(contact.opportunity?.stage)}`,
      ...(contact.opportunity?.nextAction ? [`próxima ação ${contact.opportunity.nextAction}`] : []),
    ];
  }

  private findOwnerContacts(hint: string): ContactState[] {
    const normalizedHint = foldOwnerText(hint)
      .replace(/^[?!.\s]+|[?!.\s]+$/g, "")
      .replace(/^(?:o|a|cliente)\s+/, "");
    if (!normalizedHint) return [];
    return this.ownerContacts().filter((contact) => [
      contact.memory.name,
      contact.displayName,
      contact.memory.company,
    ].filter(Boolean).some((value) => foldOwnerText(value as string).includes(normalizedHint)));
  }

  private ownerContactAnswer(hint: string, kind: "need" | "summary" | "pending"): string {
    const matches = this.findOwnerContacts(hint);
    if (!matches.length) return `Não localizei um cliente chamado ${hint.trim()}. Diga o nome como aparece no cadastro para eu consultar o atendimento.`;
    if (matches.length > 1) {
      return `Encontrei mais de um cliente para “${hint.trim()}”: ${matches.map((contact) => this.ownerContactLabel(contact)).join(", ")}. Qual deles você quer consultar?`;
    }
    const contact = matches[0];
    const label = this.ownerContactLabel(contact);
    if (kind === "need") {
      return contact.memory.need || contact.memory.interest
        ? `${label} está procurando ${contact.memory.need ?? contact.memory.interest}. A oportunidade está em ${ownerStageLabel(contact.opportunity?.stage)}.`
        : `Ainda não há uma necessidade registrada para ${label}. Posso resumir o histórico da negociação se você quiser.`;
    }
    if (kind === "pending") {
      const pending = this.store.listPendingItems().filter((item) => item.contactId === contact.contactId);
      return pending.length
        ? `Pendências de ${label}:\n${pending.map((item) => `- ${item.content}`).join("\n")}`
        : `Não há pendências abertas registradas para ${label}.`;
    }
    return this.formatOwnerNaturalContext(contact);
  }

  private ownerReadyOpportunities(): string {
    const opportunities = this.store.listOpportunities().filter((item) => item.stage === "contratacao");
    if (!opportunities.length) return "No momento, não há clientes registrados como prontos para comprar.";
    return [
      "Clientes prontos para comprar:",
      ...opportunities.map((item) => {
        const contact = this.store.getContact(item.contactId);
        const label = this.ownerContactLabel(contact);
        const detail = item.need ?? item.interest;
        return `- ${label}${detail ? `: ${detail}` : ""}. A negociação está pronta para revisão humana.`;
      }),
    ].join("\n");
  }

  private ownerRecentDocuments(): string {
    const received: string[] = [];
    for (const item of this.store.listContacts()) {
      const contact = this.store.getContact(item.contactId);
      const label = this.ownerContactLabel(contact);
      for (const message of this.store.listMessages(item.contactId)) {
        if (message.direction !== "inbound" || !sameLocalDay(message.createdAt)) continue;
        const attachments = Array.isArray(message.metadata.attachments) ? message.metadata.attachments as Array<Record<string, unknown>> : [];
        if (!attachments.length) continue;
        const names = attachments.map((attachment) => {
          if (typeof attachment.fileName === "string" && attachment.fileName.trim()) return attachment.fileName.trim();
          return attachment.kind === "image" ? "imagem" : attachment.kind === "audio" ? "áudio" : "documento";
        });
        received.push(`- ${label}: ${names.join(", ")}`);
      }
    }
    return received.length
      ? ["Materiais recebidos hoje:", ...received].join("\n")
      : "Ainda não recebi documentos ou imagens hoje.";
  }

  private formatOwnerNaturalContext(contact: ContactState): string {
    const history = this.store.getHistory(contact.contactId, 6);
    const pending = this.store.listPendingItems().filter((item) => item.contactId === contact.contactId);
    return [
      `Resumo de ${this.ownerContactLabel(contact)}:`,
      ...this.ownerContactFacts(contact).map((fact) => `${fact}.`),
      `Pendências: ${pending.length ? pending.map((item) => item.content).join("; ") : "nenhuma aberta"}.`,
      history.length ? `Últimas mensagens:\n${history.map((item) => `${item.direction === "inbound" ? "cliente" : "Clara/equipe"}: ${item.content}`).join("\n")}` : "Ainda não há histórico.",
    ].join("\n");
  }

  private applyCommercialResult(
    contactId: string,
    evidenceMessageId: number | undefined,
    result: {
      reply?: string;
      memoryUpdates?: Parameters<CommercialStore["mergeMemory"]>[1];
      stage?: Stage;
      nextAction?: string;
      purchaseIntent?: boolean;
      purchaseIntentState?: ContactMemory["purchaseIntentState"];
      handoff?: { reason: string; summary: string };
    },
    options: { purchaseReady: boolean; purchaseIntent?: boolean; documentReceived: boolean; documentSummary?: string; currentText: string },
  ): void {
    const extracted = extractConversationEvidence(options.currentText);
    const assistantArguments = result.reply && (
      ["apresentacao", "negociacao"].includes(result.stage ?? "")
      || /(?:plano|produto|servi[cç]o|solu[cç][aã]o|benef[ií]cio|implant|valor|preço|preco|contrat)/i.test(result.reply)
    )
      ? [result.reply]
      : [];
    const assistantConditions = result.reply && /(?:preço|preco|valor|desconto|pagamento|pagar|contrato|prazo|garantia|condiç|condic)/i.test(result.reply)
      ? [result.reply]
      : [];
    const existingMemory = this.store.getContact(contactId).memory;
    const modelMemory: Partial<ContactMemory> = { ...(result.memoryUpdates ?? {}) };
    // A model must not replace a confirmed name with an unsupported guess.
    // Explicit evidence in the current message wins; otherwise only the
    // already persisted name may be repeated.
    if (extracted.name) modelMemory.name = extracted.name;
    else if (modelMemory.name && existingMemory.name !== modelMemory.name) delete modelMemory.name;
    const memoryUpdates: Partial<ContactMemory> = {
      ...extracted,
      ...modelMemory,
      products: uniqueStrings([...(extracted.products ?? []), ...(modelMemory.products ?? [])]),
      preferences: uniqueStrings([...(extracted.preferences ?? []), ...(modelMemory.preferences ?? [])]),
      commitments: uniqueStrings([...(extracted.commitments ?? []), ...(modelMemory.commitments ?? [])]),
      notes: uniqueStrings([...(extracted.notes ?? []), ...(modelMemory.notes ?? [])]),
      argumentsPresented: uniqueStrings([...(extracted.argumentsPresented ?? []), ...(modelMemory.argumentsPresented ?? []), ...assistantArguments]),
      conditionsDiscussed: uniqueStrings([...(extracted.conditionsDiscussed ?? []), ...(modelMemory.conditionsDiscussed ?? []), ...assistantConditions]),
      purchaseIntent: options.purchaseReady || options.purchaseIntent === true || modelMemory.purchaseIntent === true,
      purchaseIntentState: modelMemory.purchaseIntentState ?? extracted.purchaseIntentState,
    };
    if (Object.keys(memoryUpdates).length) this.store.mergeMemory(contactId, memoryUpdates);

    const previous = this.store.getContact(contactId).opportunity;
    if (result.stage || result.nextAction || Object.keys(memoryUpdates).length) {
      this.store.saveOpportunity(contactId, {
        stage: result.stage ?? previous?.stage ?? "potencial_cliente",
        need: memoryUpdates.need ?? previous?.need,
        interest: memoryUpdates.interest ?? previous?.interest,
        objection: memoryUpdates.objection ?? previous?.objection,
        nextAction: result.nextAction ?? previous?.nextAction,
        evidenceMessageId,
      });
    }

    if (result.handoff) this.store.createHandoff(contactId, result.handoff.reason, result.handoff.summary, "awaiting_responsible");

    const contact = this.store.getContact(contactId);
    const opportunity = contact.opportunity;
    const displayName = contact.memory.name ?? contact.displayName;
    const confirmedPhoneJid = phoneJidForContact(contactId) ?? this.store.getWhatsAppPhoneJid(contactId);
    const phone = phoneDisplayFromJid(confirmedPhoneJid);
    const phoneDigits = phone?.replace(/\D/g, "");
    const whatsappLink = phoneDigits ? `https://wa.me/${phoneDigits}` : undefined;
    const panelLink = confirmedPhoneJid
      ? (process.env.SECRETARIA_PANEL_PUBLIC_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "") +
        "/?contact=" + encodeURIComponent(confirmedPhoneJid)
      : undefined;
    if (options.purchaseReady && opportunity) {
      const notification: OpportunityNotification = {
        kind: "opportunity_ready",
        contactId,
        displayName,
        phone,
        whatsappLink,
        company: contact.memory.company,
        stage: opportunity.stage,
        need: opportunity.need,
        interest: opportunity.interest,
        objection: opportunity.objection,
        products: contact.memory.products.length ? contact.memory.products : undefined,
        argumentsPresented: contact.memory.argumentsPresented,
        conditionsDiscussed: contact.memory.conditionsDiscussed,
        commitments: contact.memory.commitments,
        purchaseIntent: contact.memory.purchaseIntent === true,
        additionalInfo: this.company.profile.description || undefined,
        conditions: this.company.profile.conditions || undefined,
        summary: result.handoff?.summary ?? `O contato sinalizou intenção de compra para ${opportunity.interest ?? "a solução apresentada"}.`,
        reason: result.handoff?.reason ?? "sinal_de_compra_confirmado",
        nextAction: opportunity.nextAction,
        documentSummary: options.documentSummary,
        commercialRelevance: "Contato pronto para revisão humana e continuidade da negociação.",
        requiredAction: "Assumir a negociação e confirmar condições antes de fechar.",
        link: panelLink,
      };
      this.store.enqueueOwnerNotification({
        contactId,
        idempotencyKey: `opportunity-ready:${contactId}:${evidenceMessageId ?? Date.now()}:${opportunity.stage}`,
        kind: "opportunity_ready",
        notification,
      });
      return;
    }

    if (options.documentReceived) {
      const notification: OpportunityNotification = {
        kind: "document_received",
        contactId,
        displayName,
        phone,
        whatsappLink,
        company: contact.memory.company,
        stage: opportunity?.stage ?? "potencial_cliente",
        need: contact.memory.need ?? opportunity?.need,
        interest: contact.memory.interest ?? opportunity?.interest,
        objection: contact.memory.objection ?? opportunity?.objection,
        products: contact.memory.products.length ? contact.memory.products : undefined,
        argumentsPresented: contact.memory.argumentsPresented,
        conditionsDiscussed: contact.memory.conditionsDiscussed,
        commitments: contact.memory.commitments,
        purchaseIntent: contact.memory.purchaseIntent === true,
        summary: "O contato enviou documento ou imagem para análise comercial.",
        reason: "documento_ou_imagem_recebido",
        documentSummary: options.documentSummary ?? "Não foi possível gerar um resumo local.",
        commercialRelevance: opportunity?.need
          ? `O material pode ajudar a avaliar a necessidade registrada: ${opportunity.need}.`
          : "A relevância comercial ainda precisa ser confirmada no contexto da conversa.",
        requiredAction: "Revisar o material e orientar a próxima ação, se necessário.",
        link: panelLink,
      };
      this.store.enqueueOwnerNotification({
        contactId,
        idempotencyKey: `document-received:${contactId}:${evidenceMessageId ?? Date.now()}`,
        kind: "document_received",
        notification,
      });
    }
  }

  private formatOwnerContext(contactId: string): string {
    const requested = contactId.trim();
    const exact = this.ownerContacts().find((item) => item.contactId === requested);
    const matches = exact ? [exact] : this.findOwnerContacts(requested);
    if (!matches.length) return `Não localizei um cliente chamado ${requested}. Diga o nome como aparece no cadastro para eu consultar o atendimento.`;
    if (matches.length > 1) return `Encontrei mais de um cliente para “${requested}”: ${matches.map((contact) => this.ownerContactLabel(contact)).join(", ")}. Qual deles você quer consultar?`;
    const contact = matches[0];
    const history = this.store.getHistory(contact.contactId, 6);
    const phone = this.confirmedPhone(contact.contactId);
    const reference = phone
      ? `Telefone: ${phone}`
      : contact.contactId.includes("@")
        ? "Telefone: não confirmado pelo WhatsApp"
        : `Contato: ${contact.contactId}`;
    return [
      this.ownerContactLabel(contact),
      reference,
      ...this.ownerContactFacts(contact).map((fact) => `${fact}.`),
      history.length ? `Últimas mensagens:\n${history.map((item) => `${item.direction === "inbound" ? "cliente" : "Clara/equipe"}: ${item.content}`).join("\n")}` : "Ainda não há histórico.",
    ].join("\n");
  }
}
