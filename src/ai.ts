import { AIInput, AIResult, AISettings, ContactMemory, PurchaseIntentState, Stage } from "./types";
import { SecretStore } from "./secret-store";
import { calculateAuthorizedCommercialConditions, formatBrazilianMoney } from "./commercial-calculator";
import { classifyPurchaseIntent, isTransferWarranted } from "./commercial-intent";

export type AIErrorCode =
  | "ai_url_invalid"
  | "ai_model_required"
  | "ai_api_key_rejected"
  | "ai_model_not_found"
  | "ai_service_unavailable"
  | "ai_rate_limited"
  | "ai_timeout"
  | "ai_request_invalid"
  | "ai_incompatible_response"
  | "ai_image_not_enabled"
  | "ai_credential_not_available_after_restart";

export class AIProviderError extends Error {
  public constructor(public readonly code: AIErrorCode) {
    super(code);
    this.name = "AIProviderError";
  }
}

export function describeAIError(code: string | undefined): string {
  switch (code) {
    case "ai_url_invalid": return "URL da API inválida.";
    case "ai_model_required": return "Informe o identificador do modelo.";
    case "ai_api_key_rejected": return "Chave de acesso recusada.";
    case "ai_model_not_found": return "Modelo não encontrado. Confirme o identificador e a URL da API.";
    case "ai_service_unavailable": return "Serviço indisponível no momento.";
    case "ai_rate_limited": return "Limite de utilização atingido.";
    case "ai_timeout": return "Tempo de resposta excedido.";
    case "ai_request_invalid": return "A configuração foi recusada pelo serviço.";
    case "ai_incompatible_response": return "Resposta incompatível com o serviço de inteligência artificial.";
    case "invalid_ai_response_reply":
    case "empty_ai_response": return "Resposta incompatível com o serviço de inteligência artificial.";
    case "ai_image_not_enabled": return "Ative a aceitação de imagens antes de testar essa capacidade.";
    case "ai_credential_not_available_after_restart": return "A chave de acesso não está disponível nesta instalação.";
    default: return code ? "Não foi possível confirmar a conexão." : "Ainda não testada.";
  }
}

export interface AIProvider {
  /** True only when the configured endpoint/model was explicitly enabled for image input. */
  readonly supportsImages?: boolean;
  complete(input: AIInput): Promise<AIResult>;
  /** Plain-text completion used by the authorized owner conversation. */
  completeOwner?(input: OwnerAIInput): Promise<string>;
  testConnection?(): Promise<void>;
  testImage?(): Promise<void>;
}

export interface OwnerAIInput {
  systemPrompt: string;
  currentText: string;
  history: Array<{ direction: "inbound" | "outbound"; content: string }>;
  responsibleName?: string;
}

function firstName(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value.trim().replace(/[.,!?]+$/, "");
  return cleaned ? cleaned.split(/\s+/)[0] : undefined;
}

function extractName(text: string): string | undefined {
  const match = text.match(
    /(?:meu nome é|me chamo|sou|aqui é)\s+(?:(?:o|a)\s+)?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]{1,30})/i,
  );
  return firstName(match?.[1]);
}

function detectHandoff(text: string): string | undefined {
  if (/(?:falar|conversar|atender).{0,20}(?:pessoa|humano|especialista|equipe)/i.test(text)) {
    return "pedido_de_atendimento_humano";
  }
  if (/(?:quero|preciso).{0,20}(?:de um|de uma|com um|com uma)\s+(?:humano|pessoa|consultor)/i.test(text)) {
    return "pedido_de_atendimento_humano";
  }
  return undefined;
}

function detectObjection(text: string): string | undefined {
  if (/(?:receio|medo|insegur|caro|investir|difícil|dificil|não sei se|nao sei se)/i.test(text)) {
    return text.trim();
  }
  return undefined;
}

function detectNegativeExperience(text: string): string | undefined {
  if (/(?:experi[eê]ncia|fornecedor|ag[eê]ncia|servi[cç]o).{0,30}(?:ruim|negativ|frustr|decepcion|insatisfeit|n[aã]o funcionou|deu problema)/i.test(text)
    || /j[aá]\s+tentei.{0,40}(?:n[aã]o funcionou|deu errado|me decepcion)/i.test(text)) {
    return text.trim();
  }
  return undefined;
}

function detectNeed(text: string): string | undefined {
  if (
    /(?:preciso|quero|busco|procuro|meu objetivo|minha necessidade|ajuda com|organizar|melhorar)/i.test(
      text,
    )
  ) {
    return text.trim();
  }
  return undefined;
}

function detectPurchaseSignal(text: string): boolean {
  return /\b(?:quero\s+(?:comprar|contratar|fechar|começar|comecar)|vamos\s+fechar|pode\s+(?:fechar|enviar\s+(?:o\s+)?contrato|iniciar)|aceito\s+(?:a\s+)?proposta|como\s+(?:faço|faco)\s+para\s+contratar|onde\s+(?:pago|assino)|pode\s+emitir)\b/i.test(text);
}

function detectProduct(text: string): string | undefined {
  const match = text.match(/\b(?:produto|servi[cç]o|solu[cç][aã]o|plano)\s+(?:de|para|da|do)?\s*([^.!?\n]{3,100})/i);
  return match?.[1]?.trim().replace(/[,.]$/, "") || undefined;
}

function hasGreeting(text: string): boolean {
  return /^(?:oi|olá|ola|bom dia|boa tarde|boa noite|hello)(?:\b|[\s,!.])/i.test(text.trim());
}

function safeName(memory: ContactMemory, input: string): string | undefined {
  return firstName(memory.name) ?? extractName(input);
}

/**
 * Provedor determinístico para testes, demonstração e operação sem WhatsApp/IA.
 * Ele aplica a formação comercial, mas não pretende substituir um LLM em produção.
 */
export class SimulatedAIProvider implements AIProvider {
  public readonly supportsImages = false;
  private readonly fail: boolean;

  public constructor(options: { fail?: boolean } = {}) {
    this.fail = options.fail ?? false;
  }

  public async testConnection(): Promise<void> {
    if (this.fail) throw new AIProviderError("ai_service_unavailable");
  }

  public async completeOwner(input: OwnerAIInput): Promise<string> {
    if (this.fail) throw new AIProviderError("ai_service_unavailable");
    const responsible = firstName(input.responsibleName);
    return `Entendi${responsible ? `, ${responsible}` : ""}. Vou considerar o contexto autorizado e te responder com o que estiver confirmado.`;
  }

  public async complete(input: AIInput): Promise<AIResult> {
    if (this.fail) throw new Error("simulated_provider_failure");

    const text = input.currentText.trim();
    const name = safeName(input.contact.memory, text);
    const purchaseIntentState = classifyPurchaseIntent(text);
    if (!name && hasGreeting(text)) {
      return {
        reply: `Olá! Eu sou ${input.company.assistantName}. Como posso te chamar para entender melhor o que você precisa?`,
        stage: "contato_iniciado",
        nextAction: "descobrir nome e necessidade",
      };
    }
    if (purchaseIntentState === "conditional" || purchaseIntentState === "price_evaluation") {
      const calculation = calculateAuthorizedCommercialConditions(text, input.knowledge ?? [], input.company.profile);
      const address = name ? `${name}, ` : "";
      const calculationReply = calculation.status === "calculated" && calculation.finalPriceCents !== undefined
        ? `${address}o total calculado é ${formatBrazilianMoney(calculation.finalPriceCents)}${calculation.installmentCount ? ` em ${calculation.installmentCount} parcelas de até ${formatBrazilianMoney(calculation.installmentCents ?? 0)}` : ""}. Essa condição fica dentro do que você planejou?`
        : `${address}vou confirmar a condição exata para responder com segurança. Além do valor, o que é indispensável para você decidir?`;
      return {
        reply: calculationReply,
        stage: "negociacao",
        nextAction: "confirmar aderência da condição antes da contratação",
        purchaseIntent: false,
        purchaseIntentState,
        memoryUpdates: {
          ...(name ? { name } : {}),
          purchaseIntent: false,
          purchaseIntentState,
          ...(calculation.status === "calculated" && calculation.finalPriceCents !== undefined
            ? { conditionsDiscussed: [calculation.prompt] }
            : {}),
        },
      };
    }
    if (detectPurchaseSignal(text) && isTransferWarranted(text)) {
      const addressedName = name ? `, ${name}` : "";
      return {
        reply: `Perfeito${addressedName}. Vou deixar seu contexto organizado para a equipe confirmar as condições e concluir com você.`,
        stage: "contratacao",
        nextAction: "revisar e assumir a negociação",
        purchaseIntent: true,
        purchaseIntentState,
        handoff: {
          reason: "sinal_de_compra_confirmado",
          summary: `Contato sinalizou intenção de compra: ${text}`,
        },
        memoryUpdates: name ? { name } : undefined,
      };
    }
    const handoffReason = detectHandoff(text);
    if (handoffReason) {
      const addressedName = name ? `, ${name}` : "";
      return {
        reply: `Claro${addressedName}. Vou organizar o contexto para uma pessoa da equipe continuar com você, sem te fazer repetir tudo.`,
        stage: "qualificacao",
        nextAction: "atendimento_humano",
        handoff: {
          reason: handoffReason,
          summary: `Contato pediu continuidade com uma pessoa. Última mensagem: ${text}`,
        },
        memoryUpdates: name ? { name } : undefined,
      };
    }

    if (/(?:urgente|anda logo|você não entende|voce nao entende|que demora|já falei|ja falei)/i.test(text)) {
      const addressedName = name ? `, ${name}` : "";
      return {
        reply: `Eu te entendo${addressedName}. Vou ser objetiva e usar o que já foi informado, sem te fazer repetir o contexto.`,
        stage: input.contact.opportunity?.stage ?? "potencial_cliente",
        nextAction: "responder com o contexto confirmado",
        memoryUpdates: name ? { name } : undefined,
      };
    }

    const objection = detectObjection(text);
    const negativeExperience = detectNegativeExperience(text);
    if (negativeExperience) {
      const addressedName = name ? `${name}, ` : "";
      return {
        reply: `${addressedName}entendo. Para eu não repetir o que deu errado, o que exatamente aconteceu nessa experiência anterior e o que você gostaria que fosse diferente agora?`,
        stage: "qualificacao",
        nextAction: "entender a experiência negativa anterior",
        memoryUpdates: {
          ...(name ? { name } : {}),
          notes: [`Experiência anterior relatada: ${negativeExperience}`],
          objection: negativeExperience,
        },
      };
    }
    if (objection) {
      const addressedName = name ? `${name}, ` : "";
      const valueContext = input.knowledge
        ?.filter((item) => ["benefits_differentials", "products_services"].includes(item.category))
        .slice(0, 2)
        .map((item) => item.body.slice(0, 180))
        .join(" ");
      if (/(?:caro|preço|preco|valor|investir)/i.test(text) && valueContext) {
        return {
          reply: `${addressedName}entendo. Pelo que você contou, os pontos que podem justificar o investimento são: ${valueContext} Se fizer sentido, a equipe confirma as condições aplicáveis sem alterar o que foi autorizado.`,
          stage: "negociacao",
          nextAction: "confirmar valor percebido e condições",
          memoryUpdates: { ...(name ? { name } : {}), objection },
        };
      }
      return {
        reply: `${addressedName}quero que você avalie com segurança, sem pressão. O que ainda precisa ficar claro para você decidir?`,
        stage: "negociacao",
        nextAction: "entender_criterio_de_decisao",
        memoryUpdates: { ...(name ? { name } : {}), objection },
      };
    }

    const product = detectProduct(text);
    const need = detectNeed(text);
    if (need) {
      const addressedName = name ? `${name}, ` : "";
      return {
        reply: `${addressedName}entendi. Para eu verificar se conseguimos ajudar de verdade, qual é o principal resultado que você quer alcançar e o que hoje mais atrapalha esse resultado?`,
        stage: "qualificacao",
        nextAction: "aprofundar_necessidade",
        memoryUpdates: { ...(name ? { name } : {}), need, ...(product ? { products: [product], interest: product } : {}) },
      };
    }

    const historyHasAssistant = input.history.some((message) => message.direction === "outbound");
    if (!historyHasAssistant || hasGreeting(text)) {
      const greetingName = name ? `, ${name}` : "";
      if (!name) {
        return {
          reply: `Olá! Eu sou ${input.company.assistantName}. Como posso te chamar para entender melhor o que você precisa?`,
          stage: "contato_iniciado",
          nextAction: "descobrir nome e necessidade",
        };
      }
      return {
        reply: `Olá${greetingName}! Eu sou ${input.company.assistantName}. Vou entender seu contexto com calma para orientar o próximo passo. O que você gostaria de resolver?`,
        stage: "contato_iniciado",
        nextAction: "descobrir_necessidade",
        memoryUpdates: name ? { name } : undefined,
      };
    }

    const addressedName = name ? `${name}, ` : "";
    return {
      reply: `${addressedName}obrigada por explicar. Vou considerar esse contexto e avançar somente com informações confirmadas. Há algum prazo, preferência ou condição que seja importante para você?`,
      stage: "potencial_cliente",
      nextAction: "confirmar_contexto",
      memoryUpdates: name ? { name } : undefined,
    };
  }
}

type OpenAIMessageContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
    >;

interface OpenAIMessage {
  role: "system" | "user" | "assistant";
  content: OpenAIMessageContent;
}

export function normalizeBaseUrl(value: string): string {
  const clean = value.trim();
  if (!clean) throw new AIProviderError("ai_url_invalid");
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new AIProviderError("ai_url_invalid");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new AIProviderError("ai_url_invalid");
  }
  let pathname = parsed.pathname.replace(/\/+$/, "");
  pathname = pathname.replace(/\/chat\/completions$/i, "");
  parsed.pathname = pathname || "/";
  parsed.search = "";
  parsed.hash = "";
  const normalized = parsed.toString();
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

export function chatCompletionsUrl(baseUrl: string): string {
  return `${normalizeBaseUrl(baseUrl)}/chat/completions`;
}

function normalizeAIResult(parsed: Partial<AIResult> & { memoryUpdates?: unknown; handoff?: unknown }): AIResult {
  if (typeof parsed.reply !== "string" || !parsed.reply.trim()) throw new Error("invalid_ai_response_reply");
  const allowedStages = new Set<Stage>([
    "potencial_cliente",
    "contato_iniciado",
    "qualificacao",
    "apresentacao",
    "negociacao",
    "contratacao",
    "pos_venda",
    "perdida",
    "pausada",
    "encerrada",
  ]);
  const allowedPurchaseIntentStates = new Set<PurchaseIntentState>([
    "curiosity",
    "product_interest",
    "price_evaluation",
    "conditional",
    "confirmed",
    "contract_request",
  ]);
  const rawMemory = parsed.memoryUpdates;
  const memoryUpdates: Partial<ContactMemory> = {};
  if (rawMemory && typeof rawMemory === "object" && !Array.isArray(rawMemory)) {
    const source = rawMemory as Record<string, unknown>;
    for (const field of ["name", "company", "need", "interest", "objection", "negotiationResult"]) {
      if (typeof source[field] === "string" && source[field].trim()) {
        memoryUpdates[field as "name" | "company" | "need" | "interest" | "objection" | "negotiationResult"] =
          source[field].trim().slice(0, 1000);
      }
    }
    if (rawMemory && typeof rawMemory === "object" && !Array.isArray(rawMemory)) {
      const source = rawMemory as Record<string, unknown>;
      if (Array.isArray(source.products)) {
        memoryUpdates.products = source.products
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim().slice(0, 300))
          .filter(Boolean)
          .slice(0, 20);
      }
    }
    for (const field of ["preferences", "commitments", "notes"]) {
      if (Array.isArray(source[field])) {
        memoryUpdates[field as "preferences" | "commitments" | "notes"] = source[field]
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim().slice(0, 500))
          .filter(Boolean)
          .slice(0, 20);
      }
    }
    for (const field of ["argumentsPresented", "conditionsDiscussed"]) {
      if (Array.isArray(source[field])) {
        memoryUpdates[field as "argumentsPresented" | "conditionsDiscussed"] = source[field]
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim().slice(0, 1000))
          .filter(Boolean)
          .slice(0, 20);
      }
    }
    if (source.purchaseIntent === true) memoryUpdates.purchaseIntent = true;
    if (typeof source.purchaseIntentState === "string" && allowedPurchaseIntentStates.has(source.purchaseIntentState as PurchaseIntentState)) {
      memoryUpdates.purchaseIntentState = source.purchaseIntentState as PurchaseIntentState;
    }
  }
  const rawHandoff = parsed.handoff;
  const handoff = rawHandoff && typeof rawHandoff === "object" && !Array.isArray(rawHandoff)
    ? rawHandoff as { reason?: unknown; summary?: unknown }
    : undefined;
  const rawReservation = parsed.reservation;
  const reservationSource = rawReservation && typeof rawReservation === "object" && !Array.isArray(rawReservation)
    ? rawReservation as unknown as Record<string, unknown>
    : undefined;
  const reservationActions = new Set(["check", "book", "reschedule", "cancel"]);
  const reservation = reservationSource && typeof reservationSource.action === "string" && reservationActions.has(reservationSource.action)
    ? {
        action: reservationSource.action as "check" | "book" | "reschedule" | "cancel",
        reservationId: Number.isInteger(Number(reservationSource.reservationId)) ? Number(reservationSource.reservationId) : undefined,
        catalogItemId: Number.isInteger(Number(reservationSource.catalogItemId)) ? Number(reservationSource.catalogItemId) : undefined,
        resourceIds: Array.isArray(reservationSource.resourceIds)
          ? reservationSource.resourceIds.map(Number).filter((value) => Number.isInteger(value) && value > 0).slice(0, 10)
          : undefined,
        startAt: typeof reservationSource.startAt === "string" ? reservationSource.startAt.trim().slice(0, 80) : undefined,
        endAt: typeof reservationSource.endAt === "string" ? reservationSource.endAt.trim().slice(0, 80) : undefined,
        attendeeCount: Number.isInteger(Number(reservationSource.attendeeCount)) ? Number(reservationSource.attendeeCount) : undefined,
        notes: typeof reservationSource.notes === "string" ? reservationSource.notes.trim().slice(0, 500) : undefined,
      }
    : undefined;
  return {
    reply: parsed.reply.trim(),
    memoryUpdates: Object.keys(memoryUpdates).length ? memoryUpdates : undefined,
    stage: typeof parsed.stage === "string" && allowedStages.has(parsed.stage as Stage)
      ? parsed.stage as Stage
      : undefined,
    nextAction: typeof parsed.nextAction === "string" ? parsed.nextAction.trim().slice(0, 1000) : undefined,
    purchaseIntent: parsed.purchaseIntent === true,
    purchaseIntentState: typeof parsed.purchaseIntentState === "string" && allowedPurchaseIntentStates.has(parsed.purchaseIntentState as PurchaseIntentState)
      ? parsed.purchaseIntentState as PurchaseIntentState
      : undefined,
    handoff: handoff && typeof handoff.reason === "string" && typeof handoff.summary === "string"
      ? { reason: handoff.reason.slice(0, 300), summary: handoff.summary.slice(0, 2000) }
      : undefined,
    reservation,
  };
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("")
      .trim();
  }
  return "";
}

function parseAIContent(content: string): AIResult {
  const trimmed = content.trim();
  if (!trimmed) throw new AIProviderError("ai_incompatible_response");
  const normalized = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (normalized.startsWith("{") || normalized.startsWith("[")) {
    try {
      const parsed = JSON.parse(normalized) as Partial<AIResult> & {
        memoryUpdates?: unknown;
        handoff?: unknown;
        content?: unknown;
        text?: unknown;
        message?: unknown;
        output_text?: unknown;
      };
      if (typeof parsed.reply === "string" && parsed.reply.trim()) return normalizeAIResult(parsed);
      const nestedMessage = parsed.message && typeof parsed.message === "object"
        ? (parsed.message as { content?: unknown }).content
        : undefined;
      const fallback = contentText(parsed.content ?? parsed.text ?? parsed.output_text ?? nestedMessage);
      if (fallback) return normalizeAIResult({ ...parsed, reply: fallback });
    } catch {
      throw new AIProviderError("ai_incompatible_response");
    }
    throw new AIProviderError("ai_incompatible_response");
  }
  return { reply: trimmed };
}

export class OpenAICompatibleProvider implements AIProvider {
  public readonly supportsImages: boolean;

  public constructor(
    private readonly options: {
      baseUrl: string;
      model: string;
      apiKey: string;
      timeoutMs: number;
      supportsImages?: boolean;
    },
  ) {
    this.supportsImages = options.supportsImages === true;
  }

  private async request(messages: OpenAIMessage[]): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      const response = await fetch(chatCompletionsUrl(this.options.baseUrl), {
        method: "POST",
        headers: {
          "Accept": "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.options.apiKey}`,
        },
        body: JSON.stringify({
          model: this.options.model,
          temperature: 0.2,
          messages,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new AIProviderError("ai_api_key_rejected");
        if (response.status === 404) throw new AIProviderError("ai_model_not_found");
        if (response.status === 408 || response.status === 504) throw new AIProviderError("ai_timeout");
        if (response.status === 429) throw new AIProviderError("ai_rate_limited");
        if (response.status >= 500) throw new AIProviderError("ai_service_unavailable");
        throw new AIProviderError("ai_request_invalid");
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new AIProviderError("ai_incompatible_response");
      }
      const choice = payload && typeof payload === "object" && Array.isArray((payload as { choices?: unknown }).choices)
        ? (payload as { choices: Array<{ message?: { content?: unknown } }> }).choices[0]
        : undefined;
      const content = contentText(choice?.message?.content);
      if (!content) throw new AIProviderError("ai_incompatible_response");
      return content;
    } catch (error) {
      if (error instanceof AIProviderError) throw error;
      if (error instanceof Error && error.name === "AbortError") throw new AIProviderError("ai_timeout");
      throw new AIProviderError("ai_service_unavailable");
    } finally {
      clearTimeout(timer);
    }
  }

  public async testConnection(): Promise<void> {
    await this.request([
      { role: "user", content: "Responda apenas com uma confirmação curta de disponibilidade." },
    ]);
  }

  public async testImage(): Promise<void> {
    if (!this.supportsImages) throw new AIProviderError("ai_image_not_enabled");
    await this.request([
      {
        role: "user",
        content: [
          { type: "text", text: "Descreva em uma frase o conteúdo visual desta imagem." },
          {
            type: "image_url",
            image_url: {
              url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            },
          },
        ],
      },
    ]);
  }

  public async complete(input: AIInput): Promise<AIResult> {
    const safeAttachments = (input.attachments ?? []).map((attachment) =>
      !this.supportsImages && attachment.dataUrl
        ? {
            ...attachment,
            dataUrl: undefined,
            processingError: attachment.processingError ?? "image_interpretation_requires_multimodal_configuration",
          }
        : attachment,
    );
    const attachmentText = safeAttachments
      .filter((attachment) => attachment.extractedText || attachment.processingError)
      .map((attachment) => {
        const label = attachment.fileName ?? "anexo";
        return attachment.extractedText
          ? `\n[Texto extraído de ${label}]\n${attachment.extractedText}`
          : `\n[Não foi possível interpretar ${label}: ${attachment.processingError ?? "capacidade indisponível"}]`;
      })
      .join("\n");
    const currentContent: OpenAIMessageContent = safeAttachments.some((attachment) => attachment.dataUrl)
      ? [
          { type: "text", text: `${input.currentText}${attachmentText}` },
          ...safeAttachments
            .filter((attachment) => attachment.dataUrl)
            .map((attachment) => ({ type: "image_url" as const, image_url: { url: attachment.dataUrl as string } })),
        ]
      : `${input.currentText}${attachmentText}`;
    const messages: OpenAIMessage[] = [
      { role: "system", content: input.systemPrompt },
      ...input.history.map((message) => ({
        role: message.direction === "inbound" ? ("user" as const) : ("assistant" as const),
        content: message.content,
      })),
      { role: "user", content: currentContent },
    ];
    const content = await this.request(messages);
    return parseAIContent(content);
  }

  public async completeOwner(input: OwnerAIInput): Promise<string> {
    const messages: OpenAIMessage[] = [
      { role: "system", content: input.systemPrompt },
      ...input.history.map((message) => ({
        role: message.direction === "inbound" ? ("user" as const) : ("assistant" as const),
        content: message.content,
      })),
      { role: "user", content: input.currentText },
    ];
    return this.request(messages);
  }
}

export class UnavailableAIProvider implements AIProvider {
  public readonly supportsImages = false;
  public constructor(private readonly reason: AIErrorCode) {}

  public async complete(): Promise<AIResult> {
    throw new AIProviderError(this.reason);
  }

  public async testConnection(): Promise<void> {
    throw new AIProviderError(this.reason);
  }

  public async testImage(): Promise<void> {
    throw new AIProviderError(this.reason);
  }
}

export class AIProviderManager {
  private provider: AIProvider = new SimulatedAIProvider();
  private settings: AISettings;
  private apiKey: string | undefined;
  private readonly secretStore?: SecretStore;
  private readonly legacySupportsImages: boolean;
  private readonly timeoutMs: number;

  public constructor(
    settings: AISettings,
    apiKey?: string,
    secretStore?: SecretStore,
    supportsImages = false,
    timeoutMs = 30000,
  ) {
    this.secretStore = secretStore;
    this.legacySupportsImages = supportsImages;
    this.timeoutMs = Math.max(1000, Math.min(120000, Number.isFinite(timeoutMs) ? timeoutMs : 30000));
    this.settings = {
      ...settings,
      supportsImages: settings.supportsImages ?? supportsImages,
      lastImageTestStatus: settings.lastImageTestStatus ?? "not_tested",
    };
    this.apiKey = apiKey?.trim() || secretStore?.get("ai-provider-key");
    this.configure(this.settings, apiKey);
  }

  public configure(settings: AISettings, apiKey?: string | null): void {
    this.settings = {
      ...settings,
      supportsImages: settings.supportsImages ?? this.legacySupportsImages,
      lastImageTestStatus: settings.lastImageTestStatus ?? "not_tested",
    };
    if (settings.provider === "simulated") {
      this.apiKey = undefined;
      this.provider = new SimulatedAIProvider();
      this.settings.keyPresent = false;
      return;
    }
    if (apiKey !== undefined) {
      const submittedKey = typeof apiKey === "string" ? apiKey.trim() : "";
      // The panel intentionally leaves the secret field blank after loading.
      // An empty update therefore means "keep the stored credential", never
      // "erase it". Credential removal is not part of normal configuration.
      if (submittedKey) {
        this.apiKey = submittedKey;
        this.secretStore?.set("ai-provider-key", this.apiKey);
      } else if (!this.apiKey) {
        this.apiKey = this.secretStore?.get("ai-provider-key");
      }
    } else if (!this.apiKey) {
      this.apiKey = this.secretStore?.get("ai-provider-key");
    }
    this.settings.keyPresent = Boolean(this.apiKey);
    this.provider = this.apiKey
      ? new OpenAICompatibleProvider({
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: this.apiKey,
          timeoutMs: this.timeoutMs,
          supportsImages: this.settings.supportsImages,
        })
      : new UnavailableAIProvider("ai_credential_not_available_after_restart");
  }

  public getProvider(): AIProvider {
    return this.provider;
  }

  public getSettings(): AISettings {
    return { ...this.settings };
  }

  public getImageSupport(): boolean {
    return this.provider.supportsImages === true;
  }

  public async test(): Promise<{ ok: boolean; error?: string }> {
    try {
      if (!this.provider.testConnection) throw new AIProviderError("ai_service_unavailable");
      await this.provider.testConnection();
      this.settings.lastTestStatus = "passed";
      this.settings.lastTestAt = new Date().toISOString();
      this.settings.lastTestError = undefined;
      return { ok: true };
    } catch (error) {
      const message = error instanceof AIProviderError ? error.code : "ai_service_unavailable";
      this.settings.lastTestStatus = "failed";
      this.settings.lastTestAt = new Date().toISOString();
      this.settings.lastTestError = message;
      return { ok: false, error: message };
    }
  }

  public async testImage(): Promise<{ ok: boolean; error?: string }> {
    try {
      if (!this.settings.supportsImages) throw new AIProviderError("ai_image_not_enabled");
      if (!this.provider.testImage) throw new AIProviderError("ai_service_unavailable");
      await this.provider.testImage();
      this.settings.lastImageTestStatus = "passed";
      this.settings.lastImageTestAt = new Date().toISOString();
      this.settings.lastImageTestError = undefined;
      return { ok: true };
    } catch (error) {
      const message = error instanceof AIProviderError ? error.code : "ai_service_unavailable";
      this.settings.lastImageTestStatus = "failed";
      this.settings.lastImageTestAt = new Date().toISOString();
      this.settings.lastImageTestError = message;
      return { ok: false, error: message };
    }
  }
}

export function createAIProvider(config: {
  provider: "simulated" | "openai-compatible";
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
}): AIProvider {
  if (config.provider === "openai-compatible") {
    if (!config.apiKey) throw new Error("SECRETARIA_AI_API_KEY is required for openai-compatible provider");
    return new OpenAICompatibleProvider({
      baseUrl: config.baseUrl,
      model: config.model,
      apiKey: config.apiKey,
      timeoutMs: config.timeoutMs,
    });
  }
  return new SimulatedAIProvider();
}
