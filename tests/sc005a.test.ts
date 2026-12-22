import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AIProvider } from "../src/ai";
import { loadConfig } from "../src/config";
import { CatalogAgendaService } from "../src/catalog-agenda";
import { CommercialCore } from "../src/commercial";
import { CommercialStore } from "../src/db";
import { AIInput, AIResult } from "../src/types";

class CaptureAI implements AIProvider {
  public lastInput?: AIInput;

  public async complete(input: AIInput): Promise<AIResult> {
    this.lastInput = input;
    return { reply: "Vou consultar os dados autorizados e orientar o próximo passo.", stage: "qualificacao" };
  }
}

function closeFixture(store: CommercialStore, directory: string): void {
  try { store.close(); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

async function run(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc005a-test-"));
  const config = loadConfig({
    dataDir: directory,
    companyName: "Empresa Fictícia SC-005A",
    assistantName: "Clara",
  });
  const store = new CommercialStore(path.join(directory, "secretaria.sqlite3"));
  const ai = new CaptureAI();
  const core = new CommercialCore(store, config.company, ai);
  const agenda = new CatalogAgendaService(store);

  try {
    assert.equal(store.getCounts().migrations, 19, "migração do catálogo e agenda aplicada");

    // Loja de móveis: negociação consulta o catálogo estruturado e não o duplica no FTS.
    const sofa = store.saveCatalogItem({
      name: "Sofá Aurora",
      category: "móveis",
      description: "Sofá de três lugares com tecido impermeável.",
      priceCents: 459900,
      commercialConditions: "Até 10% de desconto somente com aprovação do responsável.",
      benefits: ["tecido impermeável", "entrega programada"],
      availability: "Sob encomenda, prazo confirmado pela equipe.",
      durationMinutes: undefined,
    });
    assert.equal(store.getCatalogItem(sofa.id)?.priceCents, 459900);
    assert.throws(() => store.saveCatalogItem({ name: "Sofá Aurora", category: "móveis", priceCents: 459900 }), /catalog_duplicate/);

    const furnitureResponse = await core.receive({
      contactId: "homologacao-moveis",
      externalEventId: "sc005a-moveis-1",
      displayName: "Patrícia",
      text: "Olá, sou a Patrícia. Tenho interesse no Sofá Aurora. Qual o valor e a condição?",
      isTest: true,
    });
    assert.equal(furnitureResponse.status, "processed");
    assert.ok(ai.lastInput?.catalog?.some((item) => item.id === sofa.id));
    assert.match(ai.lastInput?.systemPrompt || "", /Sofá Aurora/);
    assert.match(ai.lastInput?.systemPrompt || "", /4\.599,00/);
    assert.equal(store.searchKnowledge("Sofá Aurora").length, 0, "catálogo não é duplicado como conhecimento FTS5");
    assert.equal(store.deactivateCatalogItem(sofa.id), true);
    assert.equal(store.searchCatalog("Sofá Aurora").length, 0, "item inativo não é usado na consulta comercial");

    store.saveAgendaSettings({
      enabled: true,
      timezone: "UTC",
      defaultDurationMinutes: 60,
      intervalMinutes: 30,
      defaultCapacity: 1,
    });

    // Clínica: um profissional, conflito de capacidade, reagendamento e cancelamento.
    const doctor = store.saveAgendaResource({
      name: "Dra. Marina",
      kind: "professional",
      capacity: 1,
      description: "Atendimento clínico individual.",
    });
    const consultation = store.saveCatalogItem({
      name: "Consulta inicial",
      category: "clínica",
      description: "Consulta individual de avaliação.",
      durationMinutes: 60,
      resourceIds: [doctor.id],
    });
    store.saveAgendaRule({
      resourceId: doctor.id,
      dayOfWeek: 1,
      startTime: "09:00",
      endTime: "12:00",
      intervalMinutes: 30,
      durationMinutes: 60,
      capacity: 1,
    });
    store.saveAgendaException({
      resourceId: doctor.id,
      exceptionDate: "2030-01-14",
      kind: "holiday",
      reason: "feriado de homologação",
    });
    const clinicSlot = store.listAvailability({
      from: "2030-01-07T10:00:00.000Z",
      to: "2030-01-07T11:00:00.000Z",
      catalogItemId: consultation.id,
      limit: 5,
    });
    assert.equal(clinicSlot.length, 1);
    assert.equal(clinicSlot[0].capacityRemaining, 1);
    assert.equal(store.listAvailability({
      from: "2030-01-14T10:00:00.000Z",
      to: "2030-01-14T11:00:00.000Z",
      catalogItemId: consultation.id,
      limit: 5,
    }).length, 0, "feriado bloqueia a disponibilidade");

    const unauthorized = agenda.executeReservationRequest({
      request: { action: "book", catalogItemId: consultation.id, startAt: clinicSlot[0].startAt, endAt: clinicSlot[0].endAt },
      contactId: "clinica-cliente-a",
      customerName: "Cliente Clínica A",
      authorized: false,
    });
    assert.equal(unauthorized.ok, false);
    assert.equal(unauthorized.error, "reservation_authorization_required");
    assert.equal(store.listReservations().length, 0, "sem autorização não há gravação de reserva");

    const booked = agenda.executeReservationRequest({
      request: { action: "book", catalogItemId: consultation.id, startAt: clinicSlot[0].startAt, endAt: clinicSlot[0].endAt },
      contactId: "clinica-cliente-a",
      customerName: "Cliente Clínica A",
      authorized: true,
    });
    assert.equal(booked.ok, true);
    assert.equal(booked.reservation?.status, "confirmed");
    assert.equal(store.getReservation(booked.reservation?.id || 0)?.status, "confirmed");
    assert.equal(store.listAvailability({
      from: clinicSlot[0].startAt,
      to: clinicSlot[0].endAt,
      catalogItemId: consultation.id,
      limit: 5,
    }).length, 0, "horário ocupado deixa de ser oferecido");
    assert.throws(() => store.createReservation({
      contactId: "clinica-cliente-b",
      customerName: "Cliente Clínica B",
      catalogItemId: consultation.id,
      startAt: clinicSlot[0].startAt,
      endAt: clinicSlot[0].endAt,
    }), /agenda_capacity_exceeded/);

    const rescheduled = agenda.executeReservationRequest({
      request: { action: "reschedule", reservationId: booked.reservation?.id, startAt: "2030-01-07T11:00:00.000Z", endAt: "2030-01-07T12:00:00.000Z" },
      contactId: "clinica-cliente-a",
      customerName: "Cliente Clínica A",
      authorized: true,
    });
    assert.equal(rescheduled.ok, true);
    assert.equal(rescheduled.reservation?.startAt, "2030-01-07T11:00:00.000Z");
    const cancelled = agenda.executeReservationRequest({
      request: { action: "cancel", reservationId: rescheduled.reservation?.id, notes: "cancelamento de homologação" },
      contactId: "clinica-cliente-a",
      customerName: "Cliente Clínica A",
      authorized: true,
    });
    assert.equal(cancelled.ok, true);
    assert.equal(store.getReservation(rescheduled.reservation?.id || 0)?.status, "cancelled");

    // Estúdio de Pilates: a mesma regra atende uma turma e respeita a capacidade restante.
    const classResource = store.saveAgendaResource({
      name: "Pilates · Turma manhã",
      kind: "class",
      capacity: 10,
      description: "Turma coletiva fictícia para homologação.",
    });
    const classItem = store.saveCatalogItem({
      name: "Aula de Pilates",
      category: "Pilates",
      description: "Aula coletiva de 60 minutos.",
      durationMinutes: 60,
      resourceIds: [classResource.id],
    });
    store.saveAgendaRule({
      resourceId: classResource.id,
      dayOfWeek: 1,
      startTime: "09:00",
      endTime: "12:00",
      intervalMinutes: 60,
      durationMinutes: 60,
      capacity: 10,
    });
    const classStart = "2030-01-21T10:00:00.000Z";
    const classEnd = "2030-01-21T11:00:00.000Z";
    const classReservation = store.createReservation({
      contactId: "pilates-grupo-a",
      customerName: "Turma fictícia A",
      catalogItemId: classItem.id,
      startAt: classStart,
      endAt: classEnd,
      attendeeCount: 8,
    });
    assert.equal(classReservation.attendeeCount, 8);
    const remaining = store.listAvailability({
      from: classStart,
      to: classEnd,
      catalogItemId: classItem.id,
      attendeeCount: 3,
      limit: 5,
    });
    assert.equal(remaining.length, 0, "três participantes excedem as duas vagas restantes");
    const twoPlaces = store.createReservation({
      contactId: "pilates-grupo-b",
      customerName: "Turma fictícia B",
      catalogItemId: classItem.id,
      startAt: classStart,
      endAt: classEnd,
      attendeeCount: 2,
    });
    assert.equal(twoPlaces.attendeeCount, 2);
    assert.throws(() => store.createReservation({
      contactId: "pilates-grupo-c",
      customerName: "Turma fictícia C",
      catalogItemId: classItem.id,
      startAt: classStart,
      endAt: classEnd,
      attendeeCount: 1,
    }), /agenda_capacity_exceeded/);

    console.log("SC-005A tests: PASS");
    console.log("- catálogo estruturado consultado pelo núcleo comercial sem duplicação no FTS5");
    console.log("- agenda individual com autorização, conflito, reagendamento, cancelamento e feriado");
    console.log("- turma coletiva com capacidade limitada e gravação transacional");
  } finally {
    closeFixture(store, directory);
  }
}

run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
