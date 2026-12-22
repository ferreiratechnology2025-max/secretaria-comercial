import { CompanyProfile, KnowledgeSearchResult } from "./types";

export type CommercialCalculationStatus = "calculated" | "ambiguous" | "unavailable";

export interface CommercialCalculation {
  status: CommercialCalculationStatus;
  product?: string;
  basePriceCents?: number;
  discountPercent?: number;
  discountCents?: number;
  finalPriceCents?: number;
  installmentCount?: number;
  installmentCents?: number;
  sourceTitles: string[];
  prompt: string;
}

const COMMERCIAL_CATEGORIES = new Set([
  "pricing",
  "payments_discounts",
  "campaigns",
  "products_services",
  "policies_guarantees",
  "deadlines_availability",
]);

function fold(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function parseDecimal(value: string): number | undefined {
  const normalized = value.replace(",", ".");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Converts Brazilian currency notation to integer cents without floating-point money arithmetic. */
export function parseBrazilianMoney(value: string): number | undefined {
  const clean = value.replace(/[^\d,.-]/g, "").replace(/^-+/, "");
  if (!clean || !/\d/.test(clean)) return undefined;
  const commaIndex = clean.lastIndexOf(",");
  let whole: string;
  let fraction = "00";
  if (commaIndex >= 0) {
    whole = clean.slice(0, commaIndex).replace(/\D/g, "");
    fraction = clean.slice(commaIndex + 1).replace(/\D/g, "").padEnd(2, "0").slice(0, 2);
  } else {
    const dotIndex = clean.lastIndexOf(".");
    const trailingDigits = dotIndex >= 0 ? clean.length - dotIndex - 1 : 0;
    if (dotIndex >= 0 && trailingDigits === 2 && clean.indexOf(".") === dotIndex) {
      whole = clean.slice(0, dotIndex).replace(/\D/g, "");
      fraction = clean.slice(dotIndex + 1);
    } else {
      whole = clean.replace(/\D/g, "");
    }
  }
  if (!whole) whole = "0";
  const cents = Number(whole) * 100 + Number(fraction || "0");
  return Number.isSafeInteger(cents) ? cents : undefined;
}

export function formatBrazilianMoney(cents: number): string {
  const safe = Math.max(0, Math.round(cents));
  const whole = Math.floor(safe / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `R$ ${whole},${String(safe % 100).padStart(2, "0")}`;
}

function extractMoneyValues(text: string): number[] {
  const values: number[] = [];
  const pattern = /R\$\s*\d[\d.\s]*(?:,\d{1,2})?|\b\d[\d.\s]*(?:,\d{1,2})?\s*(?:reais|por\s+m[eê]s|\/\s*m[eê]s)/gi;
  for (const match of text.matchAll(pattern)) {
    const parsed = parseBrazilianMoney(match[0]);
    if (parsed !== undefined && !values.includes(parsed)) values.push(parsed);
  }
  return values;
}

interface DiscountCandidate {
  percent: number;
  context: string;
}

function extractDiscounts(text: string): DiscountCandidate[] {
  const discounts: DiscountCandidate[] = [];
  for (const match of text.matchAll(/(\d+(?:[,.]\d+)?)\s*%/g)) {
    const percent = parseDecimal(match[1]);
    if (percent === undefined || percent <= 0 || percent >= 100) continue;
    const start = Math.max(0, (match.index ?? 0) - 90);
    const end = Math.min(text.length, (match.index ?? 0) + match[0].length + 90);
    const context = text.slice(start, end);
    if (!/(?:desconto|abatimento|off|promo[cç][aã]o|[aà]\s+vista|anual)/i.test(context)) continue;
    if (!discounts.some((item) => item.percent === percent && fold(item.context) === fold(context))) {
      discounts.push({ percent, context });
    }
  }
  return discounts;
}

function selectDiscount(discounts: DiscountCandidate[], request: string): DiscountCandidate | undefined {
  const requested = fold(request);
  if (discounts.length === 1) {
    const context = fold(discounts[0].context);
    const contextualOffer = (context.includes("a vista") && !requested.includes("a vista"))
      || (context.includes("anual") && !requested.includes("anual"))
      || (context.includes("promoc") && !requested.includes("promoc"));
    return contextualOffer ? undefined : discounts[0];
  }
  const selected = discounts.filter((item) => {
    const context = fold(item.context);
    return (requested.includes("a vista") && context.includes("a vista"))
      || (requested.includes("anual") && context.includes("anual"))
      || (requested.includes("promoc") && context.includes("promoc"));
  });
  return selected.length === 1 ? selected[0] : undefined;
}

function titleTokens(title: string): string[] {
  return fold(title)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !["plano", "produto", "servico", "solucao"].includes(token));
}

function isRelevantEntry(entry: KnowledgeSearchResult, request: string): boolean {
  const requested = fold(request);
  const title = fold(entry.title);
  if (title && requested.includes(title)) return true;
  const tokens = titleTokens(entry.title);
  return tokens.length > 0 && tokens.every((token) => requested.includes(token));
}

function requestedInstallments(request: string): number | undefined {
  const match = fold(request).match(/(?:em|ate|até|parcelad[oa]\s+em)?\s*(\d{1,2})\s*(?:x|vezes|parcelas?)/i);
  const count = match ? Number(match[1]) : undefined;
  return count && count > 1 && count <= 60 ? count : undefined;
}

function authorizedInstallmentLimit(text: string): number | undefined {
  const match = fold(text).match(/(?:ate|máximo de|maximo de)\s*(\d{1,2})\s*(?:x|vezes|parcelas?)/i);
  const count = match ? Number(match[1]) : undefined;
  return count && count > 1 && count <= 60 ? count : undefined;
}

function unavailablePrompt(reason: string): string {
  return `Cálculo comercial determinístico indisponível para este turno: ${reason}. Não informe preço, desconto, parcela ou condição por suposição; continue a descoberta da necessidade e diga que a condição exata precisa ser confirmada.`;
}

export function calculateAuthorizedCommercialConditions(
  request: string,
  knowledge: KnowledgeSearchResult[],
  profile?: CompanyProfile,
): CommercialCalculation {
  const entries = knowledge.filter((entry) => COMMERCIAL_CATEGORIES.has(entry.category));
  const profileText = profile?.conditions?.trim() ?? "";
  const relevantEntries = entries.filter((entry) => isRelevantEntry(entry, request));
  const candidates = relevantEntries.length ? relevantEntries : entries.length === 1 ? entries : [];
  const sourceTitles = candidates.map((entry) => entry.title);
  const conflict = candidates.some((entry) => entry.conflict === true);
  if (conflict) {
    return {
      status: "ambiguous",
      sourceTitles,
      prompt: unavailablePrompt("há fontes empresariais conflitantes"),
    };
  }

  const sourceTexts = [
    ...candidates.map((entry) => entry.body),
    ...(profileText ? [profileText] : []),
  ];
  const moneyValues = [...new Set(sourceTexts.flatMap(extractMoneyValues))];
  if (moneyValues.length === 0) {
    return {
      status: "unavailable",
      sourceTitles,
      prompt: unavailablePrompt("nenhuma condição monetária vigente foi recuperada"),
    };
  }
  if (moneyValues.length > 1 && !/(?:total|inicial|come[cç]ar|implanta[cç][aã]o)/i.test(request)) {
    return {
      status: "ambiguous",
      sourceTitles,
      prompt: unavailablePrompt("mais de um valor autorizado foi encontrado e o pedido não define qual se aplica"),
    };
  }
  const basePriceCents = moneyValues.length === 1
    ? moneyValues[0]
    : moneyValues.reduce((total, value) => total + value, 0);
  const discounts = sourceTexts.flatMap(extractDiscounts);
  const discount = selectDiscount(discounts, request);
  if (discounts.length > 1 && !discount) {
    return {
      status: "ambiguous",
      sourceTitles,
      prompt: unavailablePrompt("há descontos alternativos e nenhum foi selecionado; não combine ofertas"),
    };
  }
  const discountCents = discount ? Math.round(basePriceCents * discount.percent / 100) : 0;
  const finalPriceCents = basePriceCents - discountCents;
  const requestedCount = requestedInstallments(request);
  const maximumAuthorized = sourceTexts.map(authorizedInstallmentLimit).find((value) => value !== undefined);
  if (requestedCount && maximumAuthorized && requestedCount > maximumAuthorized) {
    return {
      status: "ambiguous",
      sourceTitles,
      prompt: unavailablePrompt(`o pedido solicita ${requestedCount} parcelas, mas a condição recuperada autoriza no máximo ${maximumAuthorized}`),
    };
  }
  const installmentCount = requestedCount ?? undefined;
  const installmentCents = installmentCount ? Math.ceil(finalPriceCents / installmentCount) : undefined;
  const product = candidates[0]?.title;
  const calculation = [
    `Cálculo comercial determinístico autorizado para este turno${product ? ` — ${product}` : ""}:`,
    `preço-base ${formatBrazilianMoney(basePriceCents)}`,
    discount ? `desconto único autorizado de ${String(discount.percent).replace(".", ",")}% (${formatBrazilianMoney(discountCents)})` : "sem desconto aplicado",
    `total calculado ${formatBrazilianMoney(finalPriceCents)}`,
    installmentCount ? `${installmentCount} parcelas de até ${formatBrazilianMoney(installmentCents as number)}, com a última ajustada pelos centavos` : "",
    "Use esses valores literalmente, não some descontos e não invente outra condição.",
  ].filter(Boolean).join(" ");
  return {
    status: "calculated",
    product,
    basePriceCents,
    discountPercent: discount?.percent,
    discountCents: discount ? discountCents : undefined,
    finalPriceCents,
    installmentCount,
    installmentCents,
    sourceTitles,
    prompt: calculation,
  };
}
