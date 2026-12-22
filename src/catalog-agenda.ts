import { CommercialStore } from "./db";
import {
  AvailabilitySlot,
  CatalogItem,
  Reservation,
  ReservationRequest,
} from "./types";

export interface CatalogAgendaContext {
  catalog: CatalogItem[];
  availability: AvailabilitySlot[];
}

export interface ReservationExecution {
  action: ReservationRequest["action"];
  ok: boolean;
  reservation?: Reservation;
  slots?: AvailabilitySlot[];
  error?: string;
}

function isAgendaQuery(text: string): boolean {
  return /(?:agenda|hor[aá]rio|agend|reserv|aula|vaga|consulta|disponib|reagend|cancel)/i.test(text);
}

export function hasExplicitReservationAuthorization(text: string): boolean {
  return /(?:quero|gostaria|pode|podem|vamos|confirmo|confirma|marque|agende|reserve|reservar).{0,60}(?:agend|reserv|marc|hor[aá]rio|vaga|aula|consulta)/i.test(text)
    || /^(?:agende|reserve|marque|confirmo)\b/i.test(text.trim());
}

function formatMoney(item: CatalogItem): string {
  if (item.priceCents === undefined) return "preço não cadastrado";
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: item.currency || "BRL" }).format(item.priceCents / 100);
  } catch {
    return (item.currency || "BRL") + " " + (item.priceCents / 100);
  }
}

function formatDate(value: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone,
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function errorLabel(error: string | undefined): string {
  switch (error) {
    case "agenda_disabled": return "a agenda ainda está desativada";
    case "agenda_not_configured":
    case "agenda_outside_hours": return "não há horário configurado para esse período";
    case "agenda_blocked": return "esse período está bloqueado ou é feriado";
    case "agenda_capacity_exceeded": return "a capacidade disponível já foi atingida";
    case "agenda_contact_conflict": return "já existe outra reserva desse contato no mesmo período";
    case "reservation_authorization_required": return "preciso da sua confirmação explícita para registrar a reserva";
    case "reservation_not_found": return "não localizei essa reserva";
    case "reservation_not_active": return "essa reserva não está ativa";
    default: return "não consegui confirmar esse horário";
  }
}

export class CatalogAgendaService {
  public constructor(private readonly store: CommercialStore) {}

  public buildContext(text: string): CatalogAgendaContext {
    const catalog = this.store.searchCatalog(text, 8);
    if (!isAgendaQuery(text)) return { catalog, availability: [] };
    const from = new Date();
    const to = new Date(from.getTime() + 14 * 24 * 60 * 60 * 1000);
    return {
      catalog,
      availability: this.store.listAvailability({
        from: from.toISOString(),
        to: to.toISOString(),
        limit: 12,
      }),
    };
  }

  public promptContext(context: CatalogAgendaContext): string {
    const catalogBlock = context.catalog.length
      ? [
          "Catálogo estruturado vigente (fonte canônica; itens inativos não aparecem):",
          ...context.catalog.map((item) => {
            const benefits = item.benefits.length ? "; benefícios: " + item.benefits.join(", ") : "";
            const conditions = item.commercialConditions ? "; condições: " + item.commercialConditions : "";
            const duration = item.durationMinutes ? "; duração: " + item.durationMinutes + " min" : "";
            const availability = item.availability ? "; disponibilidade declarada: " + item.availability : "";
            return ("- catálogo_id=" + item.id + "; " + item.name + " (" + item.category + "); " + formatMoney(item) +
              conditions + benefits + duration + availability + ". " + item.description).slice(0, 2200);
          }),
        ].join("\n")
      : "Nenhum item estruturado do catálogo correspondeu a esta mensagem; não invente produtos, preços ou condições.";
    const availabilityBlock = context.availability.length
      ? [
          "Horários disponíveis consultados agora (não são reserva):",
          ...context.availability.map((slot) =>
            "- início=" + slot.startAt + "; fim=" + slot.endAt + "; capacidade_restante=" + slot.capacityRemaining +
            "; recursos=" + (slot.resourceIds.join(",") || "agenda geral")),
        ].join("\n")
      : "Nenhum horário disponível foi encontrado ou a agenda não está configurada. Não invente vagas nem horários.";
    return [
      catalogBlock,
      availabilityBlock,
      "Use somente esses dados estruturados para falar de catálogo e agenda. Uma reserva só pode ser apresentada como confirmada depois que a operação for gravada pelo sistema.",
      "Se precisar solicitar uma operação, use reservation com action check, book, reschedule ou cancel; para book, use um horário retornado pela consulta e só solicite confirmação quando o cliente tiver autorizado.",
    ].join("\n");
  }

  public executeReservationRequest(input: {
    request: ReservationRequest;
    contactId: string;
    customerName?: string;
    authorized: boolean;
  }): ReservationExecution {
    const request = input.request;
    const action = request.action;
    if (action === "check") {
      try {
        const from = request.startAt ? new Date(request.startAt) : new Date();
        if (Number.isNaN(from.getTime())) return { action, ok: false, error: "agenda_date_invalid" };
        const to = request.endAt
          ? new Date(request.endAt)
          : new Date(from.getTime() + (request.startAt ? 24 : 14) * 24 * 60 * 60 * 1000);
        const slots = this.store.listAvailability({
          from: from.toISOString(),
          to: to.toISOString(),
          catalogItemId: request.catalogItemId,
          resourceIds: request.resourceIds,
          attendeeCount: request.attendeeCount,
          limit: 12,
        });
        return { action, ok: true, slots };
      } catch (error) {
        return { action, ok: false, error: error instanceof Error ? error.message : "agenda_unavailable" };
      }
    }
    if (!input.authorized) return { action, ok: false, error: "reservation_authorization_required" };
    try {
      if (action === "book") {
        if (!request.startAt) return { action, ok: false, error: "agenda_date_required" };
        const reservation = this.store.createReservation({
          contactId: input.contactId,
          customerName: input.customerName || "Cliente",
          catalogItemId: request.catalogItemId,
          resourceIds: request.resourceIds,
          startAt: request.startAt,
          endAt: request.endAt,
          attendeeCount: request.attendeeCount,
          notes: request.notes,
        });
        return { action, ok: true, reservation };
      }
      if (action === "reschedule") {
        if (!request.reservationId || !request.startAt) return { action, ok: false, error: "reservation_data_required" };
        const current = this.store.getReservation(request.reservationId);
        if (!current || current.contactId !== input.contactId) return { action, ok: false, error: "reservation_not_found" };
        const reservation = this.store.rescheduleReservation(request.reservationId, {
          startAt: request.startAt,
          endAt: request.endAt,
          catalogItemId: request.catalogItemId,
          resourceIds: request.resourceIds,
          attendeeCount: request.attendeeCount,
          notes: request.notes,
        });
        return { action, ok: true, reservation };
      }
      if (!request.reservationId) return { action, ok: false, error: "reservation_data_required" };
      const current = this.store.getReservation(request.reservationId);
      if (!current || current.contactId !== input.contactId) return { action, ok: false, error: "reservation_not_found" };
      if (!this.store.cancelReservation(request.reservationId, request.notes || "cancelada pelo cliente")) {
        return { action, ok: false, error: "reservation_not_active" };
      }
      return { action, ok: true, reservation: this.store.getReservation(request.reservationId) };
    } catch (error) {
      return { action, ok: false, error: error instanceof Error ? error.message : "agenda_unavailable" };
    }
  }

  public replyForExecution(execution: ReservationExecution, context: CatalogAgendaContext, customerName?: string): string {
    const settings = this.store.getAgendaSettings();
    const address = customerName ? customerName + ", " : "";
    if (execution.action === "check") {
      if (!execution.ok) return address + "não consegui consultar a agenda agora porque " + errorLabel(execution.error) + ".";
      if (!execution.slots?.length) return address + "não encontrei horário disponível nesse período. Posso verificar outra data ou faixa de horário.";
      const slots = execution.slots.slice(0, 3).map((slot) => formatDate(slot.startAt, settings.timezone)).join("; ");
      return address + "encontrei estes horários disponíveis: " + slots + ". Qual deles funciona melhor para você?";
    }
    if (!execution.ok) return address + "ainda não posso confirmar a reserva porque " + errorLabel(execution.error) + ".";
    if (execution.reservation) {
      const item = execution.reservation.catalogItemName ? " para " + execution.reservation.catalogItemName : "";
      return address + "pronto. Registrei sua reserva" + item + " para " + formatDate(execution.reservation.startAt, settings.timezone) + ".";
    }
    return address + "a solicitação foi concluída.";
  }
}
