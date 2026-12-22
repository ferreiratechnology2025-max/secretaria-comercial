import fs from "node:fs/promises";
import http, { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import QRCode from "qrcode";
import { AIProviderManager, describeAIError, normalizeBaseUrl } from "./ai";
import {
  createRecoveryCode,
  createRecoveryKey,
  createToken,
  hashPassword,
  hashRecoverySecret,
  verifyPassword,
  verifyRecoverySecret,
} from "./auth";
import { BaileysAdapter } from "./baileys-adapter";
import { CommercialCore } from "./commercial";
import { CommercialStore } from "./db";
import { extractLocalDocument, MAX_ATTACHMENT_BYTES } from "./document-processor";
import { TelegramAdapter } from "./telegram-adapter";
import { ProspectingQueue } from "./prospecting-queue";
import { UpdateManager } from "./updater";
import {
  AISettings,
  AgendaExceptionKind,
  AgendaResourceKind,
  CompanyConfig,
  CompanyProfile,
  KnowledgeCategory,
  OnboardingStatus,
  OnboardingStep,
} from "./types";
import {
  defaultVoiceConfiguration,
  normalizeVoiceConfiguration,
  SpeechToTextManager,
  VoiceConfiguration,
} from "./voice";

interface PanelSession {
  csrf: string;
  createdAt: number;
}

interface PanelServerOptions {
  core: CommercialCore;
  store: CommercialStore;
  adapter: BaileysAdapter;
  telegram: TelegramAdapter;
  aiManager: AIProviderManager;
  publicDir: string;
  host: string;
  port: number;
  voice?: SpeechToTextManager;
  prospectingQueue?: ProspectingQueue;
  updater: UpdateManager;
}

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_DOCUMENT_REQUEST_BYTES = 14 * 1024 * 1024;
const TELEGRAM_RECOVERY_TTL_MS = 5 * 60 * 1000;
const TELEGRAM_RECOVERY_MAX_ATTEMPTS = 5;
const KNOWLEDGE_CATEGORIES: KnowledgeCategory[] = [
  "institutional",
  "products_services",
  "benefits_differentials",
  "pricing",
  "payments_discounts",
  "policies_guarantees",
  "deadlines_availability",
  "faq",
  "campaigns",
  "novelties",
  "documents",
];

function json(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function text(res: ServerResponse, status: number, body: string, contentType: string): void {
  res.writeHead(status, { "Content-Type": contentType, "Cache-Control": "no-store" });
  res.end(body);
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const value = req.headers.cookie ?? "";
  return Object.fromEntries(
    value
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, item]) => key && item)
      .map(([key, item]) => [key, decodeURIComponent(item)]),
  );
}

function sessionCookie(token: string, maxAge = 60 * 60 * 8): string {
  return `secretaria_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

function parseList(value: unknown, fallback: string[]): string[] {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  if (typeof value === "string") {
    return value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
  }
  return fallback;
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function optionalInteger(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function numberList(value: unknown): number[] {
  return parseList(value, [])
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item > 0);
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

function domainErrorStatus(error: unknown): number {
  const message = error instanceof Error ? error.message : "request_invalid";
  if (/(?:not_found|inactive)/i.test(message)) return 404;
  if (/(?:duplicate|conflict|capacity_exceeded|outside_hours|blocked|disabled|queue_already_running|daily_limit|targets_required)/i.test(message)) return 409;
  return 400;
}

function passwordValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function canonicalContactId(value: string): string {
  const clean = value.trim();
  if (!clean || clean.includes("@")) return clean;
  const digits = clean.replace(/\D/g, "");
  // The commercial panel is Brazilian Portuguese and accepts the local
  // 10/11-digit form for a phone typed by the administrator. Baileys needs
  // the international JID, so add Brazil's country code only for that
  // unambiguous local form. Existing international numbers and non-phone
  // identifiers keep their previous behavior; LIDs are left untouched above.
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}@s.whatsapp.net`;
  }
  return digits.length >= 8 ? `${digits}@s.whatsapp.net` : clean;
}

function confirmedPhoneFromContactId(contactId: string): string | undefined {
  const match = /^(\d{8,15})@s\.whatsapp\.net$/.exec(contactId.trim());
  return match ? `+${match[1]}` : undefined;
}

function cleanContactName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.trim();
  return clean ? clean : undefined;
}

function simulatorContactId(value: string): string {
  const clean = value.trim().replace(/\s+/g, " ").slice(0, 120);
  return `simulator:${clean || randomUUID()}`;
}

function baseProfile(profile: CompanyProfile | undefined): CompanyProfile {
  return {
    segment: profile?.segment ?? "",
    description: profile?.description ?? "",
    differentials: profile?.differentials ?? "",
    products: profile?.products ?? [],
    objectives: profile?.objectives ?? [],
    limits: profile?.limits ?? "",
    conditions: profile?.conditions ?? "",
  };
}

async function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  let total = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new Error("request_body_too_large");
    chunks.push(buffer);
  }
  if (total === 0) return {};
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("json_object_required");
  return parsed as Record<string, unknown>;
}

function knowledgeCategory(value: unknown): KnowledgeCategory {
  const candidate = String(value ?? "").trim() as KnowledgeCategory;
  if (!KNOWLEDGE_CATEGORIES.includes(candidate)) throw new Error("knowledge_category_invalid");
  return candidate;
}

function safeFilePath(publicDir: string, pathname: string): string | undefined {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (relative.includes("..") || relative.includes("\\")) return undefined;
  return path.join(publicDir, relative);
}

export class PanelServer {
  private readonly sessions = new Map<string, PanelSession>();
  private server: http.Server | undefined;

  public constructor(private readonly options: PanelServerOptions) {}

  public async start(): Promise<string> {
    if (this.server) return this.url();
    this.server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server?.once("error", reject);
      this.server?.listen(this.options.port, this.options.host, () => resolve());
    });
    return this.url();
  }

  public async stop(): Promise<void> {
    if (!this.server) return;
    const server = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    this.sessions.clear();
  }

  public url(): string {
    const address = this.server?.address();
    const port = address && typeof address === "object" ? address.port : this.options.port;
    return `http://${this.options.host}:${port}`;
  }

  private getSession(req: IncomingMessage): PanelSession | undefined {
    const token = parseCookies(req).secretaria_session;
    return token ? this.sessions.get(token) : undefined;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      if (url.pathname.startsWith("/api/")) {
        await this.handleApi(req, res, url);
      } else {
        await this.handleStatic(res, url.pathname);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "internal_error";
      if (!res.headersSent) json(res, message === "request_body_too_large" ? 413 : 500, { error: message });
      else res.end();
    }
  }

  private async handleStatic(res: ServerResponse, pathname: string): Promise<void> {
    const filePath = safeFilePath(this.options.publicDir, pathname);
    if (!filePath) return text(res, 403, "Forbidden", "text/plain; charset=utf-8");
    try {
      const content = await fs.readFile(filePath);
      const extension = path.extname(filePath).toLowerCase();
      const contentType =
        extension === ".html"
          ? "text/html; charset=utf-8"
          : extension === ".js"
            ? "text/javascript; charset=utf-8"
            : extension === ".css"
              ? "text/css; charset=utf-8"
              : "application/octet-stream";
      res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-cache" });
      res.end(content);
    } catch {
      text(res, 404, "Not found", "text/plain; charset=utf-8");
    }
  }

  private async handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? "GET";
    const pathname = url.pathname;

    if (pathname === "/api/auth/status" && method === "GET") {
      const session = this.getSession(req);
      return json(res, 200, {
        setupRequired: !this.options.store.hasAdminCredential(),
        authenticated: Boolean(session),
        csrf: session?.csrf,
      });
    }

    if (pathname === "/api/auth/setup" && method === "POST") {
      if (this.options.store.hasAdminCredential()) return json(res, 409, { error: "setup_already_completed" });
      const body = await readBody(req);
      const password = passwordValue(body.password);
      if (password.length < 8) return json(res, 400, { error: "password_minimum_8_characters" });
      const credential = hashPassword(password);
      const recoveryKey = createRecoveryKey();
      const recoverySecret = hashRecoverySecret(recoveryKey);
      this.options.store.saveAdminCredential(credential.salt, credential.passwordHash);
      this.options.store.saveAdminRecoveryKey(recoverySecret.salt, recoverySecret.secretHash);
      const company = this.mergeCompany(this.options.core.getCompanyConfig(), body);
      this.options.core.setCompanyConfig(company);
      this.options.store.audit(undefined, "admin_recovery_key_generated", { source: "initial_setup" });
      return this.loginResponse(res, { recoveryKey });
    }

    if (pathname === "/api/auth/login" && method === "POST") {
      const body = await readBody(req);
      const password = passwordValue(body.password);
      const credential = this.options.store.getAdminCredential();
      if (!credential || !verifyPassword(password, credential.salt, credential.passwordHash)) {
        return json(res, 401, { error: "invalid_credentials" });
      }
      return this.loginResponse(res);
    }

    if (pathname === "/api/auth/recovery/telegram/request" && method === "POST") {
      return this.requestTelegramRecovery(res);
    }

    if (pathname === "/api/auth/recovery/reset" && method === "POST") {
      const body = await readBody(req);
      return this.resetAdminPassword(res, body);
    }

    const session = this.getSession(req);
    if (!session) return json(res, 401, { error: "authentication_required" });
    if (method !== "GET" && method !== "HEAD") {
      if (req.headers["x-secretaria-csrf"] !== session.csrf) {
        return json(res, 403, { error: "csrf_token_required" });
      }
    }

    if (pathname === "/api/auth/logout" && method === "POST") {
      const token = parseCookies(req).secretaria_session;
      if (token) this.sessions.delete(token);
      return json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie("", 0) });
    }

    if (pathname === "/api/auth/recovery-key" && method === "GET") {
      return json(res, 200, { configured: this.options.store.hasAdminRecoveryKey() });
    }

    if (pathname === "/api/auth/recovery-key" && method === "POST") {
      const recoveryKey = createRecoveryKey();
      const recoverySecret = hashRecoverySecret(recoveryKey);
      this.options.store.saveAdminRecoveryKey(recoverySecret.salt, recoverySecret.secretHash);
      this.options.store.audit(undefined, "admin_recovery_key_generated", { source: "security_settings" });
      return json(res, 200, { recoveryKey, oneTime: true });
    }

    if (pathname === "/api/summary" && method === "GET") {
      return json(res, 200, {
        counts: this.options.core.getCounts(),
        company: this.options.core.getCompanyConfig().companyName,
        onboarding: this.getOnboardingStatus(),
        ai: this.publicAISettings(),
        voice: this.publicVoiceSettings(),
        whatsapp: await this.publicWhatsAppStatus(),
        telegram: this.options.telegram.getStatus(),
        security: { recoveryKeyConfigured: this.options.store.hasAdminRecoveryKey() },
        automatic: this.publicAutomaticStatus(),
        prospecting: this.options.store.listProspectingTargets(),
        prospectingQueue: this.options.prospectingQueue?.getSnapshot() ?? this.options.store.getProspectingQueueSnapshot(),
        knowledge: this.options.store.getKnowledgeSummary(),
        globalPaused: this.options.store.isGlobalPaused(),
        update: await this.options.updater.getStatus(),
      });
    }

    if (pathname === "/api/onboarding" && method === "GET") {
      return json(res, 200, { onboarding: this.getOnboardingStatus() });
    }

    if (pathname === "/api/onboarding/start" && method === "POST") {
      const onboarding = this.getOnboardingStatus();
      if (!onboarding.essentialReady) return json(res, 409, { error: "essential_setup_incomplete", onboarding });
      const company = this.options.core.getCompanyConfig();
      this.options.core.setCompanyConfig({ ...company, operationStartedAt: new Date().toISOString() });
      return json(res, 200, { onboarding: this.getOnboardingStatus() });
    }

    if (pathname === "/api/config" && method === "GET") {
      return json(res, 200, {
        company: this.publicCompany(this.options.core.getCompanyConfig()),
        onboarding: this.getOnboardingStatus(),
        ai: this.publicAISettings(),
        voice: this.publicVoiceSettings(),
        whatsapp: await this.publicWhatsAppStatus(),
        telegram: this.options.telegram.getStatus(),
        security: { recoveryKeyConfigured: this.options.store.hasAdminRecoveryKey() },
        automatic: this.publicAutomaticStatus(),
        knowledge: this.options.store.getKnowledgeSnapshot(),
        update: await this.options.updater.getStatus(),
      });
    }

    if (pathname === "/api/update" && method === "GET") {
      return json(res, 200, { update: await this.options.updater.getStatus() });
    }
    if (pathname === "/api/update/check" && method === "POST") {
      return json(res, 200, { update: await this.options.updater.check() });
    }
    if (pathname === "/api/update/automatic" && method === "POST") {
      const body = await readBody(req);
      const enabled = booleanValue(body.enabled, false);
      return json(res, 200, { update: await this.options.updater.setAutomaticEnabled(enabled) });
    }
    if (pathname === "/api/update/channel" && method === "POST") {
      const body = await readBody(req);
      if (body.channel !== "stable" && body.channel !== "alpha") return json(res, 400, { error: "canal de atualização inválido" });
      return json(res, 200, { update: await this.options.updater.setChannel(body.channel) });
    }

    if (pathname === "/api/config/company" && method === "POST") {
      const body = await readBody(req);
      const company = this.mergeCompany(this.options.core.getCompanyConfig(), body);
      this.options.core.setCompanyConfig(company);
      return json(res, 200, { company: this.publicCompany(company) });
    }

    if (pathname === "/api/knowledge" && method === "GET") {
      return json(res, 200, this.options.store.getKnowledgeSnapshot());
    }
    if (pathname === "/api/knowledge" && method === "POST") {
      const body = await readBody(req);
      const category = knowledgeCategory(body.category);
      const title = stringValue(body.title, "");
      const content = stringValue(body.body, "");
      if (!title || !content) return json(res, 400, { error: "knowledge_title_and_body_required" });
      const rawId = body.id === undefined || body.id === null || body.id === "" ? undefined : Number(body.id);
      if (rawId !== undefined && (!Number.isInteger(rawId) || rawId < 1)) return json(res, 400, { error: "knowledge_id_invalid" });
      const entry = this.options.store.saveKnowledgeEntry({
        id: rawId,
        category,
        title,
        body: content,
        equivalentTerms: parseList(body.equivalentTerms, []),
        validFrom: stringValue(body.validFrom, "") || undefined,
        validUntil: stringValue(body.validUntil, "") || undefined,
      });
      return json(res, 200, { entry, knowledge: this.options.store.getKnowledgeSnapshot() });
    }
    if (pathname === "/api/knowledge/import" && method === "POST") {
      const body = await readBody(req, MAX_DOCUMENT_REQUEST_BYTES);
      const category = knowledgeCategory(body.category);
      const fileName = path.basename(stringValue(body.fileName, "documento")) || "documento";
      const mimeType = stringValue(body.mimeType, "application/octet-stream");
      const encoded = stringValue(body.dataBase64, "");
      if (!encoded || !/^[A-Za-z0-9+/=\s]+$/.test(encoded)) return json(res, 400, { error: "document_data_invalid" });
      const bytes = Buffer.from(encoded, "base64");
      if (!bytes.length) return json(res, 400, { error: "document_data_empty" });
      if (bytes.length > MAX_ATTACHMENT_BYTES) return json(res, 413, { error: "attachment_too_large" });
      const document = this.options.store.createKnowledgeDocument({ fileName, mimeType, category });
      try {
        const extracted = await extractLocalDocument(new Uint8Array(bytes), fileName, mimeType);
        if (!extracted.trim()) throw new Error("document_has_no_extractable_text");
        const entry = this.options.store.saveKnowledgeEntry({
          category,
          title: fileName,
          body: extracted,
          sourceType: "document",
          sourceName: fileName,
          documentId: document.id,
        });
        this.options.store.completeKnowledgeDocument(document.id, entry.id);
        return json(res, 200, { document: this.options.store.getKnowledgeDocument(document.id), entry });
      } catch (error) {
        const message = error instanceof Error ? error.message : "document_import_failed";
        this.options.store.failKnowledgeDocument(document.id, message);
        return json(res, 422, { error: message, document: this.options.store.getKnowledgeDocument(document.id) });
      }
    }
    const knowledgeEntryMatch = pathname.match(/^\/api\/knowledge\/(\d+)$/);
    if (knowledgeEntryMatch && method === "DELETE") {
      const id = Number(knowledgeEntryMatch[1]);
      if (!this.options.store.deleteKnowledgeEntry(id)) return json(res, 404, { error: "knowledge_entry_not_found" });
      return json(res, 200, { ok: true, knowledge: this.options.store.getKnowledgeSnapshot() });
    }

    if (pathname === "/api/catalog" && method === "GET") {
      return json(res, 200, {
        catalog: this.options.store.listCatalogItems(true),
        resources: this.options.store.listAgendaResources(false),
      });
    }
    if (pathname === "/api/catalog" && method === "POST") {
      const body = await readBody(req);
      const priceCents = optionalInteger(body.priceCents);
      const durationMinutes = optionalInteger(body.durationMinutes);
      if (body.priceCents !== undefined && body.priceCents !== null && body.priceCents !== "" && priceCents === undefined) {
        return json(res, 400, { error: "catalog_price_invalid" });
      }
      if (body.durationMinutes !== undefined && body.durationMinutes !== null && body.durationMinutes !== "" && durationMinutes === undefined) {
        return json(res, 400, { error: "catalog_duration_invalid" });
      }
      try {
        const item = this.options.store.saveCatalogItem({
          id: optionalInteger(body.id),
          name: stringValue(body.name, ""),
          description: stringValue(body.description, ""),
          category: stringValue(body.category, "geral"),
          priceCents,
          currency: stringValue(body.currency, "BRL"),
          commercialConditions: stringValue(body.commercialConditions, ""),
          benefits: parseList(body.benefits, []),
          availability: stringValue(body.availability, ""),
          durationMinutes,
          imageRef: stringValue(body.imageRef, "") || undefined,
          active: booleanValue(body.active, true),
          resourceIds: body.resourceIds === undefined ? undefined : numberList(body.resourceIds),
        });
        return json(res, 200, { item, catalog: this.options.store.listCatalogItems(true) });
      } catch (error) {
        const message = error instanceof Error ? error.message : "catalog_save_failed";
        return json(res, domainErrorStatus(error), { error: message });
      }
    }
    const catalogMatch = pathname.match(/^\/api\/catalog\/(\d+)$/);
    if (catalogMatch && method === "DELETE") {
      const id = Number(catalogMatch[1]);
      if (!this.options.store.deactivateCatalogItem(id)) return json(res, 404, { error: "catalog_item_not_found" });
      return json(res, 200, { ok: true, catalog: this.options.store.listCatalogItems(true) });
    }

    if (pathname === "/api/agenda" && method === "GET") {
      return json(res, 200, { agenda: this.options.store.getCatalogAgendaSnapshot() });
    }
    if (pathname === "/api/agenda/settings" && method === "POST") {
      const body = await readBody(req);
      try {
        const settings = this.options.store.saveAgendaSettings({
          enabled: body.enabled === undefined ? undefined : booleanValue(body.enabled, false),
          timezone: stringValue(body.timezone, this.options.store.getAgendaSettings().timezone),
          defaultDurationMinutes: optionalInteger(body.defaultDurationMinutes),
          intervalMinutes: optionalInteger(body.intervalMinutes),
          defaultCapacity: optionalInteger(body.defaultCapacity),
        });
        return json(res, 200, { settings });
      } catch (error) {
        return json(res, domainErrorStatus(error), { error: error instanceof Error ? error.message : "agenda_settings_invalid" });
      }
    }
    if (pathname === "/api/agenda/resources" && method === "POST") {
      const body = await readBody(req);
      try {
        const resource = this.options.store.saveAgendaResource({
          id: optionalInteger(body.id),
          name: stringValue(body.name, ""),
          kind: stringValue(body.kind, "resource") as AgendaResourceKind,
          description: stringValue(body.description, ""),
          capacity: optionalInteger(body.capacity) ?? 1,
          active: booleanValue(body.active, true),
        });
        return json(res, 200, { resource, resources: this.options.store.listAgendaResources(true) });
      } catch (error) {
        return json(res, domainErrorStatus(error), { error: error instanceof Error ? error.message : "agenda_resource_invalid" });
      }
    }
    const agendaResourceMatch = pathname.match(/^\/api\/agenda\/resources\/(\d+)$/);
    if (agendaResourceMatch && method === "DELETE") {
      const id = Number(agendaResourceMatch[1]);
      if (!this.options.store.deactivateAgendaResource(id)) return json(res, 404, { error: "agenda_resource_not_found" });
      return json(res, 200, { ok: true, resources: this.options.store.listAgendaResources(true) });
    }
    if (pathname === "/api/agenda/rules" && method === "POST") {
      const body = await readBody(req);
      const dayOfWeek = optionalInteger(body.dayOfWeek);
      if (dayOfWeek === undefined) return json(res, 400, { error: "agenda_day_invalid" });
      try {
        const rule = this.options.store.saveAgendaRule({
          id: optionalInteger(body.id),
          resourceId: optionalInteger(body.resourceId),
          dayOfWeek,
          startTime: stringValue(body.startTime, ""),
          endTime: stringValue(body.endTime, ""),
          intervalMinutes: optionalInteger(body.intervalMinutes),
          durationMinutes: optionalInteger(body.durationMinutes),
          capacity: optionalInteger(body.capacity),
          active: booleanValue(body.active, true),
        });
        return json(res, 200, { rule, rules: this.options.store.listAgendaRules(true) });
      } catch (error) {
        return json(res, domainErrorStatus(error), { error: error instanceof Error ? error.message : "agenda_rule_invalid" });
      }
    }
    const agendaRuleMatch = pathname.match(/^\/api\/agenda\/rules\/(\d+)$/);
    if (agendaRuleMatch && method === "DELETE") {
      const id = Number(agendaRuleMatch[1]);
      if (!this.options.store.deactivateAgendaRule(id)) return json(res, 404, { error: "agenda_rule_not_found" });
      return json(res, 200, { ok: true, rules: this.options.store.listAgendaRules(true) });
    }
    if (pathname === "/api/agenda/exceptions" && method === "POST") {
      const body = await readBody(req);
      try {
        const exception = this.options.store.saveAgendaException({
          id: optionalInteger(body.id),
          resourceId: optionalInteger(body.resourceId),
          exceptionDate: stringValue(body.exceptionDate, ""),
          kind: stringValue(body.kind, "block") as AgendaExceptionKind,
          startTime: stringValue(body.startTime, "") || undefined,
          endTime: stringValue(body.endTime, "") || undefined,
          reason: stringValue(body.reason, ""),
          active: booleanValue(body.active, true),
        });
        return json(res, 200, { exception, exceptions: this.options.store.listAgendaExceptions(true) });
      } catch (error) {
        return json(res, domainErrorStatus(error), { error: error instanceof Error ? error.message : "agenda_exception_invalid" });
      }
    }
    const agendaExceptionMatch = pathname.match(/^\/api\/agenda\/exceptions\/(\d+)$/);
    if (agendaExceptionMatch && method === "DELETE") {
      const id = Number(agendaExceptionMatch[1]);
      if (!this.options.store.deactivateAgendaException(id)) return json(res, 404, { error: "agenda_exception_not_found" });
      return json(res, 200, { ok: true, exceptions: this.options.store.listAgendaExceptions(true) });
    }
    if (pathname === "/api/agenda/availability" && method === "GET") {
      const from = url.searchParams.get("from") ?? new Date().toISOString();
      const to = url.searchParams.get("to") ?? new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
      const resourceParam = url.searchParams.get("resourceIds");
      try {
        const availability = this.options.store.listAvailability({
          from,
          to,
          catalogItemId: optionalInteger(url.searchParams.get("catalogItemId")),
          resourceIds: resourceParam ? numberList(resourceParam) : undefined,
          attendeeCount: optionalInteger(url.searchParams.get("attendeeCount")),
          durationMinutes: optionalInteger(url.searchParams.get("durationMinutes")),
          limit: optionalInteger(url.searchParams.get("limit")) ?? 100,
        });
        return json(res, 200, { availability });
      } catch (error) {
        return json(res, domainErrorStatus(error), { error: error instanceof Error ? error.message : "agenda_unavailable" });
      }
    }
    if (pathname === "/api/agenda/reservations" && method === "POST") {
      const body = await readBody(req);
      try {
        const reservation = this.options.store.createReservation({
          contactId: stringValue(body.contactId, "") || undefined,
          customerName: stringValue(body.customerName, ""),
          catalogItemId: optionalInteger(body.catalogItemId),
          resourceIds: body.resourceIds === undefined ? undefined : numberList(body.resourceIds),
          startAt: stringValue(body.startAt, ""),
          endAt: stringValue(body.endAt, "") || undefined,
          attendeeCount: optionalInteger(body.attendeeCount),
          notes: stringValue(body.notes, ""),
        });
        return json(res, 200, { reservation, agenda: this.options.store.getCatalogAgendaSnapshot() });
      } catch (error) {
        return json(res, domainErrorStatus(error), { error: error instanceof Error ? error.message : "reservation_failed" });
      }
    }
    const reservationActionMatch = pathname.match(/^\/api\/agenda\/reservations\/(\d+)\/(reschedule|cancel)$/);
    if (reservationActionMatch && method === "POST") {
      const id = Number(reservationActionMatch[1]);
      const action = reservationActionMatch[2];
      const body = await readBody(req);
      try {
        if (action === "cancel") {
          if (!this.options.store.cancelReservation(id, stringValue(body.reason, "cancelada pelo responsável"))) {
            return json(res, 404, { error: "reservation_not_active" });
          }
        } else {
          this.options.store.rescheduleReservation(id, {
            startAt: stringValue(body.startAt, ""),
            endAt: stringValue(body.endAt, "") || undefined,
            catalogItemId: optionalInteger(body.catalogItemId),
            resourceIds: body.resourceIds === undefined ? undefined : numberList(body.resourceIds),
            attendeeCount: optionalInteger(body.attendeeCount),
            notes: body.notes === undefined ? undefined : stringValue(body.notes, ""),
          });
        }
        return json(res, 200, { reservation: this.options.store.getReservation(id), agenda: this.options.store.getCatalogAgendaSnapshot() });
      } catch (error) {
        return json(res, domainErrorStatus(error), { error: error instanceof Error ? error.message : "reservation_action_failed" });
      }
    }

    if (pathname === "/api/config/ai" && method === "POST") {
      const body = await readBody(req);
      const current = this.options.aiManager.getSettings();
      let baseUrl: string;
      try {
        baseUrl = normalizeBaseUrl(stringValue(body.baseUrl, current.baseUrl));
      } catch {
        return json(res, 400, { error: "ai_url_invalid" });
      }
      const model = stringValue(body.model, current.model);
      if (!model) return json(res, 400, { error: "ai_model_required" });
      const hasKeyField = Object.prototype.hasOwnProperty.call(body, "apiKey");
      const apiKey = hasKeyField
        ? (typeof body.apiKey === "string" && body.apiKey.trim() ? body.apiKey.trim() : undefined)
        : undefined;
      const settings: AISettings = {
        provider: "openai-compatible",
        baseUrl,
        model,
        keyPresent: apiKey === undefined ? current.keyPresent : Boolean(apiKey),
        supportsImages: typeof body.supportsImages === "boolean" ? body.supportsImages : current.supportsImages,
        lastTestStatus: "not_tested",
        lastImageTestStatus: "not_tested",
      };
      this.options.aiManager.configure(settings, apiKey);
      this.options.core.setAIProvider(this.options.aiManager.getProvider());
      this.options.store.saveAISettings(this.options.aiManager.getSettings());
      return json(res, 200, { ai: this.publicAISettings() });
    }

    if (pathname === "/api/config/ai/test" && method === "POST") {
      const result = await this.options.aiManager.test();
      this.options.store.saveAISettings(this.options.aiManager.getSettings());
      return json(res, result.ok ? 200 : 502, {
        result: result.ok ? result : { ...result, error: describeAIError(result.error) },
        ai: this.publicAISettings(),
      });
    }
    if (pathname === "/api/config/ai/image-test" && method === "POST") {
      const result = await this.options.aiManager.testImage();
      this.options.store.saveAISettings(this.options.aiManager.getSettings());
      return json(res, result.ok ? 200 : 502, {
        result: result.ok ? result : { ...result, error: describeAIError(result.error) },
        ai: this.publicAISettings(),
      });
    }

    if (pathname === "/api/config/voice" && method === "POST") {
      const body = await readBody(req);
      const current = this.options.voice?.getConfiguration() ?? this.options.store.getVoiceConfiguration();
      const settings: VoiceConfiguration = normalizeVoiceConfiguration({
        responseMode: body.responseMode ?? current.responseMode,
        tts: {
          ...current.tts,
          provider: body.ttsProvider ?? current.tts.provider,
          voice: body.ttsVoice ?? current.tts.voice,
          endpoint: body.ttsEndpoint ?? current.tts.endpoint,
          timeoutMs: body.ttsTimeoutMs ?? current.tts.timeoutMs,
        },
        stt: {
          ...current.stt,
          provider: body.sttProvider ?? current.stt.provider,
          endpoint: body.sttEndpoint ?? current.stt.endpoint,
          model: body.sttModel ?? current.stt.model,
          timeoutMs: body.sttTimeoutMs ?? current.stt.timeoutMs,
        },
      });
      this.options.voice?.configure(settings);
      this.options.store.saveVoiceConfiguration(settings);
      this.options.store.audit(undefined, "voice_configuration_updated", {
        responseMode: settings.responseMode,
        ttsProvider: settings.tts.provider,
        sttProvider: settings.stt.provider,
        sttModel: settings.stt.model,
      });
      return json(res, 200, { voice: this.publicVoiceSettings() });
    }

    if (pathname === "/api/config/telegram" && method === "POST") {
      const body = await readBody(req);
      const configured = this.options.telegram.configure({
        chatId: stringValue(body.chatId, this.options.telegram.getStatus().chatId),
        botToken: Object.prototype.hasOwnProperty.call(body, "botToken")
          ? (typeof body.botToken === "string" && body.botToken.trim() ? body.botToken.trim() : null)
          : undefined,
      });
      return json(res, 200, { telegram: configured });
    }
    if (pathname === "/api/telegram/status" && method === "GET") {
      return json(res, 200, { telegram: this.options.telegram.getStatus() });
    }
    if (pathname === "/api/telegram/test" && method === "POST") {
      const result = await this.options.telegram.test();
      return json(res, result.ok ? 200 : 502, { result, telegram: this.options.telegram.getStatus() });
    }
    if (pathname === "/api/telegram/start" && method === "POST") {
      await this.options.telegram.start();
      return json(res, 200, { telegram: this.options.telegram.getStatus() });
    }
    if (pathname === "/api/telegram/stop" && method === "POST") {
      await this.options.telegram.stop();
      return json(res, 200, { telegram: this.options.telegram.getStatus() });
    }

    if (pathname === "/api/contacts" && method === "GET") return json(res, 200, { contacts: this.publicContactList() });
    if (pathname === "/api/opportunities" && method === "GET") {
      return json(res, 200, { opportunities: this.options.store.listOpportunities() });
    }
    if (pathname === "/api/pending" && method === "GET") return json(res, 200, { pending: this.options.store.listPendingItems() });
    if (pathname === "/api/outbox" && method === "GET") return json(res, 200, { outbox: this.options.store.listOutbox() });
    if (pathname === "/api/prospecting" && method === "GET") {
      return json(res, 200, {
        targets: this.options.store.listProspectingTargets(),
        queue: this.options.prospectingQueue?.getSnapshot() ?? this.options.store.getProspectingQueueSnapshot(),
      });
    }
    if (pathname === "/api/prospecting/queue" && method === "GET") {
      return json(res, 200, {
        queue: this.options.prospectingQueue?.getSnapshot() ?? this.options.store.getProspectingQueueSnapshot(),
      });
    }
    if (pathname === "/api/prospecting/queue/start" && method === "POST") {
      if (!this.options.prospectingQueue) return json(res, 503, { error: "prospecting_queue_unavailable" });
      const body = await readBody(req);
      const intervalMinutes = body.intervalMinutes === undefined ? undefined : optionalInteger(body.intervalMinutes);
      if (body.intervalMinutes !== undefined && intervalMinutes === undefined) {
        return json(res, 400, { error: "prospecting_interval_invalid" });
      }
      try {
        const selection = await this.options.prospectingQueue.startQueue(
          numberList(body.targetIds),
          intervalMinutes,
        );
        return json(res, 200, {
          selection,
          queue: this.options.prospectingQueue.getSnapshot(),
        });
      } catch (error) {
        return json(res, domainErrorStatus(error), { error: error instanceof Error ? error.message : "prospecting_queue_start_failed" });
      }
    }
    if (pathname === "/api/prospecting/queue/pause" && method === "POST") {
      if (!this.options.prospectingQueue) return json(res, 503, { error: "prospecting_queue_unavailable" });
      this.options.prospectingQueue.pauseQueue();
      return json(res, 200, { queue: this.options.prospectingQueue.getSnapshot() });
    }
    if (pathname === "/api/prospecting/queue/cancel" && method === "POST") {
      if (!this.options.prospectingQueue) return json(res, 503, { error: "prospecting_queue_unavailable" });
      this.options.prospectingQueue.cancelQueue();
      return json(res, 200, { queue: this.options.prospectingQueue.getSnapshot() });
    }
    if (pathname === "/api/owner-notifications" && method === "GET") {
      return json(res, 200, { notifications: this.options.store.listPendingOwnerNotifications() });
    }
    if (pathname === "/api/documents/capabilities" && method === "GET") {
      return json(res, 200, {
        localExtraction: ["PDF", "DOCX", "XLSX", "TXT", "CSV", "JSON", "MD"],
        imageInterpretation: this.options.aiManager.getImageSupport(),
        note: "Arquivos são processados em memória; somente fatos comerciais e contexto são persistidos.",
      });
    }

    if (pathname === "/api/prospecting/target" && method === "POST") {
      const body = await readBody(req);
      const contactId = canonicalContactId(stringValue(body.contactId, ""));
      const message = stringValue(body.message, "");
      if (!contactId || !message) return json(res, 400, { error: "contact_and_message_required" });
      if (body.consent !== "authorized") return json(res, 400, { error: "explicit_authorization_required" });
      if (!this.options.core.canReceiveContact(contactId)) {
        return json(res, 400, { error: "contact_not_available_for_prospecting" });
      }
      const target = this.options.store.upsertProspectingTarget({
        contactId,
        displayName: stringValue(body.displayName, "") || undefined,
        message,
        consent: "authorized",
      });
      return json(res, 200, { target });
    }
    if (pathname === "/api/prospecting/start" && method === "POST") {
      const body = await readBody(req);
      const contactId = canonicalContactId(stringValue(body.contactId, ""));
      if (!contactId) return json(res, 400, { error: "contact_required" });
      const prepared = this.options.core.prepareProspecting(contactId);
      if (this.options.adapter.getStatus().state === "connected" && this.options.adapter.isSendEnabled()) {
        await this.options.adapter.dispatchOutbox(prepared.outboxId);
      }
      return json(res, 200, { result: prepared, outbox: this.options.store.getOutboxEntry(prepared.outboxId) });
    }
    const optOut = pathname.match(/^\/api\/prospecting\/([^/]+)\/opt-out$/);
    if (optOut && method === "POST") {
      const contactId = decodeURIComponent(optOut[1]);
      this.options.store.optOutProspecting(contactId);
      return json(res, 200, { target: this.options.store.getProspectingTarget(contactId) });
    }

    if (pathname === "/api/control/pause" && method === "POST") {
      const body = await readBody(req);
      this.options.core[body.paused ? "pauseGlobal" : "resumeGlobal"]();
      return json(res, 200, { paused: this.options.store.isGlobalPaused() });
    }

    if (pathname === "/api/simulator/message" && method === "POST") {
      const body = await readBody(req);
      const contactInput = stringValue(body.contactId, "");
      const message = stringValue(body.text, "");
      if (!contactInput || !message) return json(res, 400, { error: "contact_and_text_required" });
      const contactId = simulatorContactId(contactInput);
      const result = await this.options.core.receive({
        contactId,
        externalEventId: `panel:${randomUUID()}`,
        text: message,
        displayName: stringValue(body.displayName, "") || undefined,
        isTest: true,
      });
      return json(res, 200, { result, contactId });
    }

    if (pathname === "/api/whatsapp/status" && method === "GET") {
      return json(res, 200, { whatsapp: await this.publicWhatsAppStatus(), automatic: this.publicAutomaticStatus() });
    }
    if (pathname === "/api/whatsapp/send-authorization" && method === "POST") {
      const body = await readBody(req);
      if (typeof body.authorized !== "boolean") return json(res, 400, { error: "send_authorization_required" });
      const authorized = body.authorized;
      const company = { ...this.options.core.getCompanyConfig(), sendAuthorized: authorized };
      this.options.core.setCompanyConfig(company);
      this.options.adapter.setSendAuthorized(authorized);
      this.options.store.audit(undefined, authorized ? "whatsapp_send_authorized" : "whatsapp_send_revoked");
      return json(res, 200, { whatsapp: await this.publicWhatsAppStatus(), automatic: this.publicAutomaticStatus() });
    }
    if (pathname === "/api/whatsapp/start" && method === "POST") {
      await this.options.adapter.start();
      return json(res, 200, { whatsapp: await this.publicWhatsAppStatus(), automatic: this.publicAutomaticStatus() });
    }
    if (pathname === "/api/whatsapp/stop" && method === "POST") {
      await this.options.adapter.stop();
      return json(res, 200, { whatsapp: await this.publicWhatsAppStatus(), automatic: this.publicAutomaticStatus() });
    }
    if (pathname === "/api/whatsapp/reconnect" && method === "POST") {
      await this.options.adapter.reconnect();
      return json(res, 200, { whatsapp: await this.publicWhatsAppStatus(), automatic: this.publicAutomaticStatus() });
    }
    if (pathname === "/api/whatsapp/switch" && method === "POST") {
      const body = await readBody(req);
      if (body.confirmed !== true) return json(res, 400, { error: "whatsapp_switch_confirmation_required" });
      await this.options.adapter.switchAccount();
      this.options.store.audit(undefined, "whatsapp_account_switched");
      return json(res, 200, { whatsapp: await this.publicWhatsAppStatus(), automatic: this.publicAutomaticStatus() });
    }

    const contactMemoryMatch = pathname.match(/^\/api\/contacts\/([^/]+)\/memory$/);
    if (contactMemoryMatch && method === "POST") {
      const contactId = decodeURIComponent(contactMemoryMatch[1]);
      const body = await readBody(req);
      const updates: Record<string, unknown> = {};
      for (const field of ["name", "company", "need", "interest", "objection", "negotiationResult"]) {
        const value = stringValue(body[field], "");
        if (value) updates[field] = value;
      }
      for (const field of ["products", "preferences", "commitments", "notes"]) {
        const values = parseList(body[field], []);
        if (values.length) updates[field] = values;
      }
      if (!Object.keys(updates).length) return json(res, 400, { error: "memory_update_required" });
      const contact = this.options.core.updateContactMemory(contactId, updates);
      return json(res, 200, { contact: this.publicContact(contact, contact.memory.name) });
    }

    const contactMatch = pathname.match(/^\/api\/contacts\/([^/]+)(?:\/(pause|resume|assume|return))?$/);
    if (contactMatch) {
      const contactId = decodeURIComponent(contactMatch[1]);
      const action = contactMatch[2];
      if (method === "GET" && !action) {
        const contact = this.options.core.getContact(contactId);
        return json(res, 200, {
          contact: this.publicContact(contact, contact.memory.name),
          messages: this.options.store.listMessages(contactId),
        });
      }
      if (method === "POST" && action) {
        if (action === "pause") this.options.core.pauseContact(contactId);
        if (action === "resume") this.options.core.resumeContact(contactId);
        if (action === "assume") this.options.core.assumeContact(contactId);
        if (action === "return") this.options.core.returnContactToSecretary(contactId);
        const contact = this.options.core.getContact(contactId);
        return json(res, 200, { contact: this.publicContact(contact, contact.memory.name) });
      }
    }

    return json(res, 404, { error: "route_not_found" });
  }

  private loginResponse(res: ServerResponse, extra: Record<string, unknown> = {}): void {
    const token = createToken();
    const session: PanelSession = { csrf: createToken(18), createdAt: Date.now() };
    this.sessions.set(token, session);
    json(res, 200, { ok: true, csrf: session.csrf, ...extra }, { "Set-Cookie": sessionCookie(token) });
  }

  private async requestTelegramRecovery(res: ServerResponse): Promise<void> {
    if (!this.options.store.hasAdminCredential()) {
      json(res, 409, { error: "setup_required" });
      return;
    }
    const telegram = this.options.telegram.getStatus();
    if (!this.options.telegram.isRecoveryAvailable() || !telegram.chatId || !telegram.tokenPresent || telegram.lastTestStatus !== "passed") {
      json(res, 409, { error: "telegram_recovery_unavailable" });
      return;
    }
    const code = createRecoveryCode();
    const secret = hashRecoverySecret(code);
    const rate = this.options.store.startTelegramRecoveryChallenge({
      salt: secret.salt,
      secretHash: secret.secretHash,
      expiresAt: new Date(Date.now() + TELEGRAM_RECOVERY_TTL_MS).toISOString(),
      recipient: telegram.chatId,
    });
    if (!rate.allowed) {
      this.options.store.audit(undefined, "admin_recovery_request_limited", { channel: "telegram" });
      json(res, 429, { error: "recovery_rate_limited", retryAfterSeconds: rate.retryAfterSeconds });
      return;
    }
    try {
      await this.options.telegram.sendSecurityRecoveryCode(code);
      this.options.store.audit(undefined, "admin_recovery_code_sent", { channel: "telegram" });
      json(res, 200, { ok: true, expiresInSeconds: TELEGRAM_RECOVERY_TTL_MS / 1000 });
    } catch {
      this.options.store.invalidateTelegramRecoveryChallenge();
      this.options.store.audit(undefined, "admin_recovery_code_failed", { channel: "telegram" });
      json(res, 502, { error: "telegram_recovery_send_failed" });
    }
  }

  private async resetAdminPassword(res: ServerResponse, body: Record<string, unknown>): Promise<void> {
    const password = passwordValue(body.password);
    const confirmation = passwordValue(body.passwordConfirmation);
    if (password.length < 8) {
      json(res, 400, { error: "password_minimum_8_characters" });
      return;
    }
    if (password !== confirmation) {
      json(res, 400, { error: "password_confirmation_mismatch" });
      return;
    }
    const method = stringValue(body.method, "");
    if (method !== "telegram" && method !== "offline_key") {
      json(res, 400, { error: "recovery_method_invalid" });
      return;
    }

    let invalidateRecoveryKey = false;
    if (method === "telegram") {
      const challenge = this.options.store.getTelegramRecoveryChallenge();
      const currentRecipient = this.options.telegram.getStatus().chatId;
      if (challenge && challenge.recipient !== currentRecipient) {
        this.options.store.invalidateTelegramRecoveryChallenge();
        this.options.store.audit(undefined, "admin_recovery_failed", { method, reason: "recipient_changed" });
        json(res, 409, { error: "recovery_recipient_changed" });
        return;
      }
      if (!challenge || Date.parse(challenge.expiresAt) <= Date.now()) {
        this.options.store.invalidateTelegramRecoveryChallenge();
        this.options.store.audit(undefined, "admin_recovery_failed", { method, reason: "invalid_or_expired_code" });
        json(res, 401, { error: "recovery_code_invalid_or_expired" });
        return;
      }
      const code = passwordValue(body.code).trim();
      if (!/^\d{6}$/.test(code) || !verifyRecoverySecret(code, challenge.salt, challenge.secretHash)) {
        const attempt = this.options.store.incrementTelegramRecoveryAttempt(TELEGRAM_RECOVERY_MAX_ATTEMPTS);
        this.options.store.audit(undefined, "admin_recovery_failed", { method, reason: "invalid_code", attempts: attempt.attempts });
        json(res, 401, { error: attempt.locked ? "recovery_code_locked" : "recovery_code_invalid" });
        return;
      }
    } else {
      const recoveryKey = passwordValue(body.recoveryKey).trim();
      const stored = this.options.store.getAdminRecoveryKey();
      if (!stored || !recoveryKey || !verifyRecoverySecret(recoveryKey, stored.salt, stored.secretHash)) {
        this.options.store.audit(undefined, "admin_recovery_failed", { method, reason: "invalid_recovery_key" });
        json(res, 401, { error: "recovery_key_invalid" });
        return;
      }
      invalidateRecoveryKey = true;
    }

    const credential = hashPassword(password);
    this.options.store.replaceAdminCredential(credential.salt, credential.passwordHash, invalidateRecoveryKey);
    this.sessions.clear();
    this.options.store.audit(undefined, "admin_password_recovered", { method });
    this.loginResponse(res, { passwordRecovered: true, recoveryKeyInvalidated: method === "offline_key" });
  }

  private mergeCompany(current: CompanyConfig, body: Record<string, unknown>): CompanyConfig {
    const incomingProfile = (body.profile && typeof body.profile === "object" ? body.profile : {}) as Record<string, unknown>;
    const profile = baseProfile(current.profile);
    return {
      ...current,
      companyName: stringValue(body.companyName, current.companyName),
      assistantName: stringValue(body.assistantName, current.assistantName),
      responsibleName: stringValue(body.responsibleName, current.responsibleName),
      // Receptive service is permanently open to individual contacts. These
      // legacy fields remain persisted only so old databases are not damaged;
      // they are no longer configurable or consulted for inbound handling.
      contactAccessMode: "open",
      allowedContacts: current.allowedContacts,
      profile: {
        segment: stringValue(incomingProfile.segment ?? body.segment, profile.segment),
        description: stringValue(incomingProfile.description ?? body.description, profile.description),
        differentials: stringValue(incomingProfile.differentials ?? body.differentials, profile.differentials),
        products: parseList(incomingProfile.products ?? body.products, profile.products),
        objectives: parseList(incomingProfile.objectives ?? body.objectives, profile.objectives),
        limits: stringValue(incomingProfile.limits ?? body.limits, profile.limits),
        conditions: stringValue(incomingProfile.conditions ?? body.conditions, profile.conditions),
      },
    };
  }

  private getOnboardingStatus(): OnboardingStatus {
    const company = this.options.core.getCompanyConfig();
    const profile = company.profile;
    const knowledgeEntries = this.options.store.listKnowledgeEntries();
    const hasKnowledgeCategory = (categories: KnowledgeCategory[]): boolean =>
      knowledgeEntries.some((entry) => categories.includes(entry.category));
    const ai = this.options.aiManager.getSettings();
    const whatsapp = this.options.adapter.getStatus();
    const telegram = this.options.telegram.getStatus();
    const steps: OnboardingStep[] = [
      {
        id: "company",
        title: "Apresente sua empresa",
        description: "Segmento, descrição, diferenciais e informações institucionais.",
        completed: Boolean(profile.segment.trim() && profile.description.trim() && profile.differentials.trim()),
        essential: true,
        view: "settings",
        anchor: "company-form",
      },
      {
        id: "knowledge",
        title: "Apresente seus produtos e serviços",
        description: "Cadastre os fatos comerciais ou importe um documento empresarial.",
        completed: hasKnowledgeCategory(["products_services"]),
        essential: true,
        view: "settings",
        anchor: "knowledge-form",
      },
      {
        id: "conditions",
        title: "Defina suas condições comerciais",
        description: "Objetivos, limites, preços, pagamentos, políticas e garantias autorizadas.",
        completed: Boolean(
          profile.objectives.length &&
          profile.limits.trim() &&
          profile.conditions.trim() &&
          hasKnowledgeCategory(["pricing", "payments_discounts", "policies_guarantees"]),
        ),
        essential: true,
        view: "settings",
        anchor: "company-form",
      },
      {
        id: "ai",
        title: "Configure a inteligência artificial",
        description: "Informe URL, chave e modelo; a etapa só conclui após um teste bem-sucedido.",
        completed: Boolean(
          ai.keyPresent &&
          ai.lastTestStatus === "passed" &&
          (!ai.supportsImages || ai.lastImageTestStatus === "passed"),
        ),
        essential: true,
        view: "settings",
        anchor: "ai-form",
      },
      {
        id: "whatsapp",
        title: "Conecte o WhatsApp",
        description: "Leia o QR Code e aguarde a confirmação real da sessão.",
        completed: whatsapp.state === "connected",
        essential: true,
        view: "settings",
        anchor: "whatsapp-start",
      },
      {
        id: "telegram",
        title: "Conecte o Telegram",
        description: "Bot, chat ID, teste e conexão para receber as duas notificações comerciais autorizadas.",
        completed: Boolean(
          telegram.tokenPresent &&
          telegram.chatId &&
          telegram.lastTestStatus === "passed" &&
          telegram.state === "connected",
        ),
        essential: false,
        view: "settings",
        anchor: "telegram-form",
      },
      {
        id: "launch",
        title: "Comece a trabalhar",
        description: company.operationStartedAt
          ? "Operação iniciada. Você pode revisar qualquer etapa a qualquer momento."
          : "Revise o resumo e inicie a operação quando os requisitos essenciais estiverem prontos.",
        completed: Boolean(company.operationStartedAt),
        essential: false,
        view: "conversations",
      },
    ];
    const essentialReady = steps.filter((step) => step.essential).every((step) => step.completed);
    const completedCount = steps.filter((step) => step.completed).length;
    const nextStep = steps.find((step) => !step.completed);
    return {
      steps,
      completedCount,
      total: steps.length,
      percent: Math.round((completedCount / steps.length) * 100),
      essentialReady,
      operationStartedAt: company.operationStartedAt,
      telegramOptionalMissing: !steps.find((step) => step.id === "telegram")?.completed,
      nextStepId: nextStep?.id,
    };
  }

  private publicContact<T extends { contactId: string; displayName?: string }>(contact: T, registeredName?: string): T & { label: string; phone?: string } {
    const phone = confirmedPhoneFromContactId(contact.contactId);
    const label = cleanContactName(registeredName) ?? cleanContactName(contact.displayName) ?? phone ?? "Cliente não identificado";
    return {
      ...contact,
      label,
      ...(phone ? { phone } : {}),
    };
  }

  private publicCompany(company: CompanyConfig): Omit<CompanyConfig, "contactAccessMode" | "allowedContacts"> {
    const { contactAccessMode: _legacyAccessMode, allowedContacts: _legacyContacts, ...visible } = company;
    return visible;
  }

  private publicContactList(): Array<Record<string, unknown>> {
    return this.options.store.listContacts().map((contact) => {
      const registeredName = this.options.store.getContact(contact.contactId).memory.name;
      return this.publicContact(contact, registeredName);
    });
  }

  private publicAutomaticStatus(): Record<string, unknown> {
    const whatsapp = this.options.adapter.getStatus();
    const sendAuthorized = this.options.adapter.isSendEnabled();
    const aiReady = this.options.aiManager.getSettings().lastTestStatus === "passed";
    const globalPaused = this.options.store.isGlobalPaused();

    if (globalPaused) {
      return {
        state: "paused",
        label: "Atendimento automático pausado",
        detail: "A pausa global está ativa.",
        sendAuthorized,
        whatsappConnected: whatsapp.state === "connected",
        aiReady,
      };
    }
    if (!sendAuthorized) {
      return {
        state: "blocked",
        label: "Atendimento automático bloqueado",
        detail: "Autorize o envio no painel para liberar respostas automáticas.",
        sendAuthorized: false,
        whatsappConnected: whatsapp.state === "connected",
        aiReady,
      };
    }
    if (whatsapp.state !== "connected") {
      return {
        state: "waiting",
        label: "Atendimento automático aguardando WhatsApp",
        detail: "O envio está autorizado, mas o WhatsApp ainda não está conectado.",
        sendAuthorized: true,
        whatsappConnected: false,
        aiReady,
      };
    }
    if (!aiReady) {
      return {
        state: "waiting",
        label: "Atendimento automático aguardando IA",
        detail: "O envio está autorizado, mas a inteligência artificial ainda precisa ser testada.",
        sendAuthorized: true,
        whatsappConnected: true,
        aiReady: false,
      };
    }
    return {
      state: "active",
      label: "Atendimento automático autorizado",
      detail: "Envio autorizado e canais essenciais confirmados.",
      sendAuthorized: true,
      whatsappConnected: true,
      aiReady: true,
    };
  }

  private async publicWhatsAppStatus(): Promise<Record<string, unknown>> {
    const status = this.options.adapter.getStatus();
    const company = this.options.core.getCompanyConfig();
    const automatic = this.publicAutomaticStatus();
    const result: Record<string, unknown> = {
      state: status.state,
      lastError: status.lastError,
      connectedAt: status.connectedAt,
      hasQr: Boolean(status.qr),
      sendAuthorized: this.options.adapter.isSendEnabled(),
      accountPhone: status.accountPhone,
      profileName: status.profileName,
      accountConfirmed: status.accountConfirmed === true,
      lastMessageReceivedAt: status.lastMessageReceivedAt,
      lastResponseSentAt: status.lastResponseSentAt,
      lastProcessingStatus: status.lastProcessingStatus,
      lastProcessingReason: status.lastProcessingReason,
      mode: "normal",
      automaticState: automatic.state,
      automaticLabel: automatic.label,
      automaticBlockReason: automatic.state === "active" ? undefined : automatic.detail,
    };
    if (status.qr) {
      result.qrDataUrl = await QRCode.toDataURL(status.qr, { width: 260, margin: 1 });
    }
    return result;
  }

  private publicAISettings(): Record<string, unknown> {
    const settings = this.options.aiManager.getSettings();
    return {
      baseUrl: settings.baseUrl,
      model: settings.model,
      keyPresent: settings.keyPresent,
      supportsImages: settings.supportsImages,
      lastTestStatus: settings.lastTestStatus,
      lastTestAt: settings.lastTestAt,
      lastTestError: settings.lastTestError ? describeAIError(settings.lastTestError) : undefined,
      lastImageTestStatus: settings.lastImageTestStatus,
      lastImageTestAt: settings.lastImageTestAt,
      lastImageTestError: settings.lastImageTestError ? describeAIError(settings.lastImageTestError) : undefined,
      imageInterpretation: this.options.aiManager.getImageSupport(),
    };
  }

  private publicVoiceSettings(): Record<string, unknown> {
    const configuration = this.options.voice?.getConfiguration() ?? this.options.store.getVoiceConfiguration() ?? defaultVoiceConfiguration();
    const status = this.options.voice?.getStatus() ?? {
      provider: configuration.stt.provider,
      enabled: configuration.stt.provider !== "disabled",
      available: false,
      model: configuration.stt.model,
    };
    return {
      responseMode: configuration.responseMode,
      tts: { ...configuration.tts },
      stt: { ...configuration.stt, available: status.available },
      sttStatus: status,
    };
  }
}
