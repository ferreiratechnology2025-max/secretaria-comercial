import { PurchaseIntentState } from "./types";

function fold(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function hasExplicitHumanRequest(text: string): boolean {
  return /(?:falar|conversar|atender|assumir).{0,24}(?:pessoa|humano|especialista|equipe|respons[aá]vel)/i.test(text)
    || /(?:quero|preciso|gostaria).{0,24}(?:de um|de uma|com um|com uma)\s+(?:humano|pessoa|consultor|especialista)/i.test(text);
}

function hasPurchaseWords(text: string): boolean {
  return /\b(?:contrat(?:ar|o|ação|acao)|compr(?:ar|o)|fechar|assinar|aderir|emitir|iniciar|avançar|avancar|prosseguir|seguir)\b/i.test(text);
}

export function hasUnresolvedCommercialQuestion(text: string): boolean {
  const clean = fold(text);
  if (!hasPurchaseWords(clean)) return false;
  const conditional = /\b(?:se|caso|desde que|contanto que|dependendo|se couber|mas|porem|porém|antes de|preciso saber|tenho duvida|tenho dúvida|receio|medo|nao sei|não sei)\b/.test(clean);
  return conditional || hasCommercialQuestion(clean);
}

/**
 * Identifies a commercial question even when the contact did not mention a
 * purchase verb, for example: "Quero falar com o responsável. Quanto custa?"
 */
export function hasCommercialQuestion(text: string): boolean {
  const clean = fold(text);
  const commercialTerm = /(?:quanto|preco|valor|desconto|pagamento|parcel|condic|prazo|garantia|orcamento|total)/.test(clean);
  if (!commercialTerm) return false;
  return /\?/.test(text)
    || /\b(?:quanto(?: custa| vou pagar)?|qual(?: e| é)?\s+(?:o\s+)?(?:preco|valor|desconto|pagamento|prazo|garantia|orcamento|total)|quero saber|preciso saber|pode informar|tem desconto|aceita parcel)/.test(clean);
}

export function hasUnresolvedCommercialContext(
  text: string,
  history: Array<{ direction: "inbound" | "outbound"; content: string }> = [],
): boolean {
  if (hasUnresolvedCommercialQuestion(text)) return true;
  if (hasCommercialQuestion(text)) return true;
  const prior = history.slice(0, -1);
  const lastOutbound = [...prior].reverse().find((message) => message.direction === "outbound");
  if (!lastOutbound) return false;
  return /(?:preco|preço|valor|orcamento|orçamento|desconto|pagamento|parcel|condic|prazo|garantia|fica dentro|confirme|ainda precisa|decidir)/i.test(lastOutbound.content)
    && !/(?:confirmo|fechado|esta dentro|está dentro|tudo certo|aceito|pode iniciar|pode prosseguir|vamos fechar|pode emitir)/i.test(fold(text));
}

export function classifyPurchaseIntent(text: string): PurchaseIntentState {
  const clean = fold(text);
  const purchase = hasPurchaseWords(clean);
  if (purchase && hasUnresolvedCommercialQuestion(clean)) return "conditional";
  if (purchase && /\b(?:confirmo|fechado|vamos fechar|aceito|pode emitir|pode iniciar|pode enviar (?:o )?contrato|vou contratar|vou fechar|podemos assinar|pode prosseguir|vamos prosseguir)\b/.test(clean)) {
    return "confirmed";
  }
  if (purchase && /\b(?:quero contratar|quero comprar|quero fechar|gostaria de contratar|como faco para contratar|como faço para contratar|pode contratar)\b/.test(clean)) {
    return "contract_request";
  }
  if (/(?:preco|preço|valor|quanto custa|quanto vou pagar|orcamento|orçamento|desconto|pagamento|parcel|condic|prazo|garantia)/.test(clean)) {
    return "price_evaluation";
  }
  if (/(?:tenho interesse|interessado|gostaria de conhecer|quero conhecer|me explica|quais opcoes|quais opções|como funciona)/.test(clean)) {
    return "product_interest";
  }
  return "curiosity";
}

export function isTransferWarranted(
  text: string,
  modelPurchaseIntent = false,
  history: Array<{ direction: "inbound" | "outbound"; content: string }> = [],
): boolean {
  if (hasExplicitHumanRequest(text)) return true;
  if (hasUnresolvedCommercialContext(text, history)) return false;
  const state = classifyPurchaseIntent(text);
  if (state === "confirmed") return true;
  if (state === "contract_request" && !hasUnresolvedCommercialQuestion(text)) return true;
  // A model signal can confirm an already explicit commercial request, but it
  // cannot turn curiosity, price evaluation or a conditional statement into a
  // transfer by itself.
  return modelPurchaseIntent && state === "contract_request";
}

