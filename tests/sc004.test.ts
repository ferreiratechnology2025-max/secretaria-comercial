import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AIProvider, SimulatedAIProvider } from "../src/ai";
import { loadConfig } from "../src/config";
import { CommercialCore } from "../src/commercial";
import { CommercialStore } from "../src/db";
import { CompanyConfig, AIInput, AIResult } from "../src/types";

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-sc004-test-"));
  const company: CompanyConfig = loadConfig({
    dataDir: directory,
    companyName: "Empresa Fictícia SC-004",
    assistantName: "Clara",
  }).company;
  const store = new CommercialStore(path.join(directory, "secretaria.sqlite3"));
  const core = new CommercialCore(store, company, new SimulatedAIProvider());
  return { directory, store, core, company };
}

function cleanup(item: ReturnType<typeof fixture>): void {
  item.store.close();
  fs.rmSync(item.directory, { recursive: true, force: true });
}

class CaptureAI implements AIProvider {
  public lastInput?: AIInput;

  public async complete(input: AIInput): Promise<AIResult> {
    this.lastInput = input;
    return { reply: "Vou verificar as informações autorizadas e orientar o próximo passo.", stage: "qualificacao" };
  }
}

class EvidenceAI implements AIProvider {
  public async complete(): Promise<AIResult> {
    return {
      reply: "O Plano Crescimento atende ao cenário apresentado e a equipe pode revisar a contratação.",
      stage: "negociacao",
      nextAction: "revisar e assumir a negociação",
      purchaseIntent: true,
      handoff: { reason: "sinal_de_compra_confirmado", summary: "Cliente confirmou interesse no Plano Crescimento." },
      memoryUpdates: {
        // This unsupported name must not overwrite the explicit name in the message.
        name: "Marina",
        company: "Acme Serviços",
        need: "organizar o atendimento comercial",
        interest: "Plano Crescimento",
        products: ["Plano Crescimento"],
        objection: "Receio sobre o investimento",
        argumentsPresented: ["Implantação guiada e acompanhamento humano."],
        conditionsDiscussed: ["Mensalidade de R$ 1.500, conforme condição vigente."],
        commitments: ["Revisar a proposta com a equipe."],
      },
    };
  }
}

class PrematureHandoffAI implements AIProvider {
  public async complete(): Promise<AIResult> {
    return {
      reply: "Vou encaminhar sua contratação.",
      purchaseIntent: true,
      handoff: { reason: "sinal_de_compra_confirmado", summary: "O modelo sugeriu encaminhamento." },
    };
  }
}

async function run(): Promise<void> {
  const openDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-contact-access-open-"));
  const openConfig = loadConfig({ dataDir: openDirectory });
  const openStore = new CommercialStore(path.join(openDirectory, "secretaria.sqlite3"));
  const openCore = new CommercialCore(openStore, openConfig.company, new SimulatedAIProvider());
  try {
    const newIndividual = await openCore.receive({
      contactId: "cliente-novo",
      externalEventId: "open-new-contact-1",
      text: "Olá, quero conhecer a solução.",
    });
    assert.equal(newIndividual.status, "processed");
    assert.match(newIndividual.reply ?? "", /Como posso te chamar/i);
    assert.equal(openStore.getContact("cliente-novo").contactId, "cliente-novo");
    const group = await openCore.receive({
      contactId: "120363000000000000@g.us",
      externalEventId: "open-group-1",
      text: "Olá grupo",
      isGroup: true,
    });
    assert.equal(group.status, "rejected");
    assert.equal(group.reason, "groups_not_supported");
    openStore.upsertProspectingTarget({
      contactId: "5511999999999@s.whatsapp.net",
      message: "Olá, posso apresentar uma opção?",
      consent: "authorized",
    });
    const prepared = openCore.prepareProspecting("5511999999999@s.whatsapp.net");
    assert.equal(prepared.target.status, "queued");
  } finally {
    openStore.close();
    fs.rmSync(openDirectory, { recursive: true, force: true });
  }

  const knowledge = fixture();
  try {
    assert.equal(knowledge.store.getCounts().migrations, 19);
    const first = knowledge.store.saveKnowledgeEntry({
      category: "pricing",
      title: "Plano Essencial",
      body: "O Plano Essencial custa R$ 1.200 por mês e inclui implantação guiada.",
      equivalentTerms: ["valor", "mensalidade", "investimento"],
    });
    const found = knowledge.store.searchKnowledge("qual é o valor da mensalidade", 5);
    assert.equal(found.length, 1);
    assert.match(found[0].body, /1\.200/);
    const replacement = knowledge.store.saveKnowledgeEntry({
      id: first.id,
      category: "pricing",
      title: "Plano Essencial",
      body: "O Plano Essencial custa R$ 1.350 por mês e inclui implantação guiada.",
      equivalentTerms: ["valor", "mensalidade"],
    });
    assert.equal(replacement.version, 2);
    assert.match(knowledge.store.searchKnowledge("preço plano essencial")[0].body, /1\.350/);
    assert.equal(knowledge.store.listKnowledgeEntries(true).find((entry) => entry.id === first.id)?.active, false);
    const expired = knowledge.store.saveKnowledgeEntry({
      category: "campaigns",
      title: "Campanha encerrada",
      body: "Promoção de lançamento com condição especial.",
      validUntil: "2020-01-01",
    });
    assert.equal(knowledge.store.searchKnowledge("promoção condição especial").some((entry) => entry.id === expired.id), false);
    assert.equal(knowledge.store.deleteKnowledgeEntry(replacement.id), true);
    assert.equal(knowledge.store.searchKnowledge("preço plano essencial").length, 0);
    knowledge.store.close();
    const reopened = new CommercialStore(path.join(knowledge.directory, "secretaria.sqlite3"));
    assert.equal(reopened.searchKnowledge("implantação guiada").length, 0, "exclusão permanece após reinicialização");
    reopened.close();
  } finally {
    try { knowledge.store.close(); } catch { /* já fechado no cenário de reinicialização */ }
    fs.rmSync(knowledge.directory, { recursive: true, force: true });
  }

  const promptFixture = fixture();
  try {
    promptFixture.store.saveKnowledgeEntry({
      category: "benefits_differentials",
      title: "Diferencial confirmado",
      body: "Implantação guiada com acompanhamento humano na primeira etapa.",
      equivalentTerms: ["benefício", "benefícios", "vantagem", "vantagens"],
    });
    const capture = new CaptureAI();
    promptFixture.core.setAIProvider(capture);
    const response = await promptFixture.core.receive({
      contactId: "cliente-a",
      externalEventId: "knowledge-1",
      text: "Quais benefícios existem?",
    });
    assert.equal(response.status, "processed");
    assert.equal(capture.lastInput?.knowledge?.length, 1);
    assert.match(capture.lastInput?.systemPrompt ?? "", /Diferencial confirmado/);
  } finally {
    cleanup(promptFixture);
  }

  const commercial = fixture();
  try {
    const objection = await commercial.core.receive({
      contactId: "cliente-a",
      externalEventId: "objection-1",
      text: "Achei caro e vou pensar.",
    });
    assert.equal(objection.status, "processed");
    assert.equal(commercial.store.listPendingOwnerNotifications().length, 0);

    const purchase = await commercial.core.receive({
      contactId: "cliente-a",
      externalEventId: "purchase-1",
      text: "Quero contratar. Está tudo certo; pode enviar o contrato.",
    });
    assert.equal(purchase.status, "processed");
    assert.equal(commercial.core.getContact("cliente-a").paused, false);
    assert.equal(commercial.core.getContact("cliente-a").handoffActive, true);
    assert.equal(commercial.core.getContact("cliente-a").handoffState, "awaiting_responsible");
    const purchaseNotifications = commercial.store.listPendingOwnerNotifications();
    assert.equal(purchaseNotifications.length, 1);
    assert.equal(purchaseNotifications[0].notification.kind, "opportunity_ready");

    const held = await commercial.core.receive({
      contactId: "cliente-a",
      externalEventId: "held-1",
      text: "Tenho mais uma dúvida.",
    });
    assert.equal(held.status, "processed");
    assert.match(held.reply ?? "", /responsável|responsavel/i);
    assert.equal(commercial.store.listPendingOwnerNotifications().length, 1, "acolhimento pendente não gera novo aviso");
    commercial.core.assumeContact("cliente-a");
    assert.equal(commercial.core.getContact("cliente-a").handoffState, "human_assumed");
    assert.equal(commercial.core.getContact("cliente-a").paused, true);
    const heldByHuman = await commercial.core.receive({
      contactId: "cliente-a",
      externalEventId: "human-held-1",
      text: "Ainda preciso acrescentar um detalhe.",
    });
    assert.equal(heldByHuman.status, "handoff");
    commercial.core.returnContactToSecretary("cliente-a");
    assert.equal(commercial.core.getContact("cliente-a").handoffState, undefined);
    const resumed = await commercial.core.receive({
      contactId: "cliente-a",
      externalEventId: "returned-1",
      text: "Podemos retomar.",
    });
    assert.equal(resumed.status, "processed");
    const document = await commercial.core.receive({
      contactId: "cliente-b",
      externalEventId: "document-1",
      text: "Segue meu catálogo para você analisar.",
      attachments: [{
        kind: "document",
        mimeType: "text/plain",
        fileName: "catalogo.txt",
        data: new TextEncoder().encode("Serviço de implantação guiada para equipes comerciais."),
      }],
    });
    assert.equal(document.status, "processed");
    const documentNotifications = commercial.store.listPendingOwnerNotifications().filter((item) => item.notification.contactId === "cliente-b");
    assert.equal(documentNotifications.length, 1);
    assert.equal(documentNotifications[0].notification.kind, "document_received");
    assert.match(documentNotifications[0].notification.documentSummary ?? "", /implantação guiada/);

    const intermediateOne = commercial.core.prepareIntermediate("cliente-b", "Um minuto…", "intermediate:one");
    const intermediateTwo = commercial.core.prepareIntermediate("cliente-b", "Um minuto…", "intermediate:one");
    assert.equal(typeof intermediateOne, "number");
    assert.equal(intermediateTwo, undefined);
    assert.equal(commercial.store.listMessages("cliente-b").filter((item) => item.kind === "intermediate").length, 1);
  } finally {
    cleanup(commercial);
  }

  const conditional = fixture();
  try {
    conditional.store.saveKnowledgeEntry({
      category: "pricing",
      title: "Plano Crescimento",
      body: "O Plano Crescimento custa R$ 1.200,00 por mês. Há 10% de desconto somente à vista.",
      equivalentTerms: ["preço", "valor", "orçamento", "total"],
    });
    const conditionalReply = await conditional.core.receive({
      contactId: "cliente-condicional",
      externalEventId: "conditional-purchase-1",
      displayName: "Nex",
      text: "Quanto vou pagar no total para começar? Se estiver dentro do meu orçamento, quero contratar.",
    });
    assert.equal(conditionalReply.status, "processed");
    assert.match(conditionalReply.reply ?? "", /R\$ 1\.200,00/);
    assert.equal(conditional.core.getContact("cliente-condicional").handoffActive, false);
    assert.equal(conditional.core.getContact("cliente-condicional").memory.purchaseIntentState, "conditional");
    assert.equal(conditional.store.listPendingOwnerNotifications().length, 0);

    const prematureReply = await conditional.core.receive({
      contactId: "cliente-condicional",
      externalEventId: "conditional-purchase-2",
      displayName: "Nex",
      text: "Quero contratar.",
    });
    assert.equal(prematureReply.status, "processed");
    assert.equal(conditional.core.getContact("cliente-condicional").handoffActive, false);
    assert.equal(conditional.store.listPendingOwnerNotifications().length, 0);

    const confirmedReply = await conditional.core.receive({
      contactId: "cliente-condicional",
      externalEventId: "conditional-purchase-3",
      displayName: "Nex",
      text: "Está dentro do meu orçamento. Confirmo, pode iniciar.",
    });
    assert.equal(confirmedReply.status, "processed");
    assert.equal(conditional.core.getContact("cliente-condicional").handoffActive, true);
    assert.equal(conditional.core.getContact("cliente-condicional").memory.purchaseIntentState, "confirmed");
    assert.equal(conditional.store.listPendingOwnerNotifications().length, 1);
  } finally {
    cleanup(conditional);
  }

  const guarded = fixture();
  try {
    guarded.core.setAIProvider(new PrematureHandoffAI());
    const response = await guarded.core.receive({
      contactId: "cliente-guardado",
      externalEventId: "guarded-handoff-1",
      text: "Quero contratar, mas preciso entender o valor total antes.",
    });
    assert.equal(response.status, "processed");
    assert.equal(guarded.core.getContact("cliente-guardado").handoffActive, false);
    assert.ok(guarded.store.listAudit(20).some((entry) => entry.action === "handoff_deferred_without_concrete_signal"));
  } finally {
    cleanup(guarded);
  }

  const humanQuestion = fixture();
  try {
    humanQuestion.store.saveKnowledgeEntry({
      category: "pricing",
      title: "Plano Crescimento",
      body: "O Plano Crescimento custa R$ 1.200,00 por mês.",
      equivalentTerms: ["preço", "valor"],
    });
    humanQuestion.core.setAIProvider(new PrematureHandoffAI());
    const response = await humanQuestion.core.receive({
      contactId: "cliente-pergunta-humana",
      externalEventId: "human-commercial-question-1",
      text: "Quero falar com o responsável. Quanto custa o Plano Crescimento?",
    });
    assert.equal(response.status, "processed");
    assert.match(response.reply ?? "", /R\$ 1\.200,00/);
    assert.equal(humanQuestion.core.getContact("cliente-pergunta-humana").handoffState, "awaiting_responsible");
  } finally {
    cleanup(humanQuestion);
  }

  const experience = fixture();
  try {
    const response = await experience.core.receive({
      contactId: "cliente-experiencia",
      externalEventId: "negative-experience-1",
      text: "Tive uma experiência ruim com outra empresa e o serviço não funcionou.",
    });
    assert.equal(response.status, "processed");
    assert.match(response.reply ?? "", /o que exatamente aconteceu/i);
    assert.equal(experience.core.getContact("cliente-experiencia").handoffActive, false);
  } finally {
    cleanup(experience);
  }

  const transfer = fixture();
  try {
    transfer.core.setAIProvider(new EvidenceAI());
    const result = await transfer.core.receive({
      contactId: "5562992991555@s.whatsapp.net",
      externalEventId: "transfer-evidence-1",
      displayName: "Nex",
      text: "Meu nome é Carlos. Minha empresa precisa organizar o atendimento e tenho interesse no Plano Crescimento. O investimento está aprovado e quero contratar.",
    });
    assert.equal(result.status, "processed");
    const contact = transfer.core.getContact("5562992991555@s.whatsapp.net");
    assert.equal(contact.memory.name, "Carlos");
    assert.equal(contact.memory.company, "Acme Serviços");
    assert.match(contact.memory.need ?? "", /organizar o atendimento/);
    assert.deepEqual(contact.memory.products, ["Plano Crescimento"]);
    assert.ok(contact.memory.argumentsPresented?.length);
    assert.ok(contact.memory.conditionsDiscussed?.length);
    assert.equal(contact.memory.purchaseIntent, true);
    assert.equal(contact.handoffActive, true);
    assert.equal(contact.handoffState, "awaiting_responsible");
    assert.equal(contact.paused, false);
    const notification = transfer.store.listPendingOwnerNotifications()[0].notification;
    assert.equal(notification.phone, "+55 (62) 99299-1555");
    assert.equal(notification.displayName, "Carlos");
    assert.equal(notification.whatsappLink, "https://wa.me/5562992991555");
    assert.deepEqual(notification.products, ["Plano Crescimento"]);
    assert.ok(notification.argumentsPresented?.length);
    assert.ok(notification.conditionsDiscussed?.length);
    assert.equal(notification.link?.includes("@lid"), false);
  } finally {
    cleanup(transfer);
  }

  console.log("SC-004 core tests: PASS");
  console.log("- FTS5 local, versões, exclusão e expiração de conhecimento");
  console.log("- contexto empresarial recuperado no prompt sem cruzar contatos");
  console.log("- valor, compra, pausa e handoff comercial");
  console.log("- Telegram restrito a compra pronta ou documento/imagem");
  console.log("- aviso intermediário idempotente para processamento lento");
}

void run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
