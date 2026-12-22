import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  CompanyConfig,
  AgendaException,
  AgendaExceptionKind,
  AgendaResource,
  AgendaResourceKind,
  AgendaRule,
  AgendaSettings,
  AvailabilityQuery,
  AvailabilitySlot,
  CatalogAgendaSnapshot,
  CatalogItem,
  ContactMemory,
  ContactState,
  AISettings,
  KnowledgeCategory,
  KnowledgeDocument,
  KnowledgeDocumentStatus,
  KnowledgeEntry,
  KnowledgeSearchResult,
  KnowledgeSourceType,
  MessageDirection,
  Opportunity,
  OpportunityNotification,
  OwnerNotificationKind,
  HandoffState,
  ProspectingConsent,
  ProspectingQueueItem,
  ProspectingQueueItemStatus,
  ProspectingQueueSnapshot,
  ProspectingQueueState,
  ProspectingStatus,
  PurchaseIntentState,
  ProspectingTarget,
  Reservation,
  ReservationInput,
  Stage,
  TelegramSettings,
} from "./types";
import { defaultVoiceConfiguration, normalizeVoiceConfiguration } from "./voice";
import type { VoiceConfiguration } from "./voice";

const EMPTY_MEMORY: ContactMemory = {
  products: [],
  preferences: [],
  commitments: [],
  notes: [],
  argumentsPresented: [],
  conditionsDiscussed: [],
};

interface Migration {
  version: number;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS company_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        company_name TEXT NOT NULL,
        assistant_name TEXT NOT NULL,
        language TEXT NOT NULL,
        tone TEXT NOT NULL,
        allowed_contacts_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS contacts (
        contact_id TEXT PRIMARY KEY,
        display_name TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        paused INTEGER NOT NULL DEFAULT 0,
        handoff_active INTEGER NOT NULL DEFAULT 0,
        handoff_reason TEXT,
        memory_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id TEXT NOT NULL REFERENCES contacts(contact_id),
        external_event_id TEXT NOT NULL,
        direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
        kind TEXT NOT NULL DEFAULT 'text',
        content TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE(contact_id, external_event_id, direction)
      );

      CREATE TABLE IF NOT EXISTS opportunities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id TEXT NOT NULL UNIQUE REFERENCES contacts(contact_id),
        stage TEXT NOT NULL DEFAULT 'potencial_cliente',
        need TEXT,
        interest TEXT,
        objection TEXT,
        next_action TEXT,
        evidence_message_id INTEGER REFERENCES messages(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pending_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id TEXT NOT NULL REFERENCES contacts(contact_id),
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        due_at TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS handoffs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id TEXT NOT NULL REFERENCES contacts(contact_id),
        reason TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT NOT NULL UNIQUE,
        contact_id TEXT NOT NULL REFERENCES contacts(contact_id),
        kind TEXT NOT NULL DEFAULT 'text',
        content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        external_message_id TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runtime_control (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        paused INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id TEXT,
        action TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_contact_created
        ON messages(contact_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_pending_contact_status
        ON pending_items(contact_id, status);
      CREATE INDEX IF NOT EXISTS idx_outbox_status_updated
        ON outbox(status, updated_at);
      CREATE INDEX IF NOT EXISTS idx_audit_contact_created
        ON audit_log(contact_id, created_at);
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE contacts ADD COLUMN handoff_at TEXT;
      CREATE INDEX IF NOT EXISTS idx_contacts_handoff ON contacts(handoff_active, updated_at);
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE company_config ADD COLUMN profile_json TEXT NOT NULL DEFAULT '{}';

      CREATE TABLE IF NOT EXISTS admin_credentials (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        provider TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model TEXT NOT NULL,
        key_present INTEGER NOT NULL DEFAULT 0,
        last_test_status TEXT NOT NULL DEFAULT 'not_tested',
        last_test_at TEXT,
        last_test_error TEXT,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE IF NOT EXISTS telegram_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        chat_id TEXT NOT NULL DEFAULT '',
        token_present INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'stopped',
        last_test_status TEXT NOT NULL DEFAULT 'not_tested',
        last_test_at TEXT,
        last_test_error TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS prospecting_targets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id TEXT NOT NULL UNIQUE,
        display_name TEXT,
        message TEXT NOT NULL,
        consent TEXT NOT NULL DEFAULT 'authorized'
          CHECK (consent IN ('authorized', 'opted_out')),
        status TEXT NOT NULL DEFAULT 'ready',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_attempt_at TEXT,
        next_allowed_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_prospecting_status_updated
        ON prospecting_targets(status, updated_at);

      CREATE TABLE IF NOT EXISTS owner_notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT NOT NULL UNIQUE,
        contact_id TEXT NOT NULL REFERENCES contacts(contact_id),
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_owner_notifications_status_updated
        ON owner_notifications(status, updated_at);
    `,
  },
  {
    version: 5,
    sql: `
      CREATE TABLE IF NOT EXISTS knowledge_documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        category TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'processing'
          CHECK (status IN ('processing', 'ready', 'failed')),
        error TEXT,
        entry_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS knowledge_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        equivalent_terms TEXT NOT NULL DEFAULT '',
        source_type TEXT NOT NULL DEFAULT 'manual'
          CHECK (source_type IN ('manual', 'document')),
        source_name TEXT,
        document_id INTEGER REFERENCES knowledge_documents(id),
        version INTEGER NOT NULL DEFAULT 1,
        active INTEGER NOT NULL DEFAULT 1,
        valid_from TEXT,
        valid_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_knowledge_entries_active
        ON knowledge_entries(active, category, valid_until, updated_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
        title, body, category, equivalent_terms,
        content='knowledge_entries', content_rowid='id'
      );
      CREATE TRIGGER IF NOT EXISTS knowledge_entries_ai AFTER INSERT ON knowledge_entries BEGIN
        INSERT INTO knowledge_fts(rowid, title, body, category, equivalent_terms)
        VALUES (new.id, new.title, new.body, new.category, new.equivalent_terms);
      END;
      CREATE TRIGGER IF NOT EXISTS knowledge_entries_ad AFTER DELETE ON knowledge_entries BEGIN
        INSERT INTO knowledge_fts(knowledge_fts, rowid, title, body, category, equivalent_terms)
        VALUES ('delete', old.id, old.title, old.body, old.category, old.equivalent_terms);
      END;
      CREATE TRIGGER IF NOT EXISTS knowledge_entries_au AFTER UPDATE ON knowledge_entries BEGIN
        INSERT INTO knowledge_fts(knowledge_fts, rowid, title, body, category, equivalent_terms)
        VALUES ('delete', old.id, old.title, old.body, old.category, old.equivalent_terms);
        INSERT INTO knowledge_fts(rowid, title, body, category, equivalent_terms)
        VALUES (new.id, new.title, new.body, new.category, new.equivalent_terms);
      END;
    `,
  },
  {
    version: 6,
    sql: `
      ALTER TABLE company_config
        ADD COLUMN contact_access_mode TEXT NOT NULL DEFAULT 'open'
        CHECK (contact_access_mode IN ('open', 'test_allowlist'));
    `,
  },
  {
    version: 7,
    sql: `
      ALTER TABLE company_config ADD COLUMN responsible_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE company_config ADD COLUMN operation_started_at TEXT;
    `,
  },
  {
    version: 8,
    sql: `
      ALTER TABLE ai_config ADD COLUMN supports_images INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ai_config ADD COLUMN last_image_test_status TEXT NOT NULL DEFAULT 'not_tested';
      ALTER TABLE ai_config ADD COLUMN last_image_test_at TEXT;
      ALTER TABLE ai_config ADD COLUMN last_image_test_error TEXT;
    `,
  },
  {
    version: 9,
    sql: `
      ALTER TABLE company_config ADD COLUMN whatsapp_send_authorized INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 10,
    sql: `
      ALTER TABLE contacts ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_contacts_test_updated ON contacts(is_test, updated_at);
    `,
  },
  {
    version: 11,
    sql: `
      ALTER TABLE telegram_config ADD COLUMN auto_start INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE IF NOT EXISTS owner_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_owner_messages_created
        ON owner_messages(created_at, id);
    `,
  },
  {
    version: 12,
    sql: `
      CREATE TABLE IF NOT EXISTS whatsapp_identity_map (
        lid TEXT PRIMARY KEY,
        phone_jid TEXT NOT NULL,
        display_name TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_whatsapp_identity_phone
        ON whatsapp_identity_map(phone_jid);
    `,
  },
  {
    version: 13,
    sql: `
      ALTER TABLE outbox ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'generated';
      UPDATE outbox
      SET delivery_state = CASE status
        WHEN 'failed' THEN 'failed'
        WHEN 'sent' THEN 'sent'
        ELSE 'generated'
      END;
    `,
  },
  {
    version: 14,
    sql: `
      ALTER TABLE contacts ADD COLUMN handoff_state TEXT
        CHECK (handoff_state IN ('awaiting_responsible', 'human_assumed'));
      UPDATE contacts
      SET handoff_state = CASE
        WHEN lower(coalesce(handoff_reason, '')) IN ('intervencao_humana_detectada', 'operator_assumed')
          THEN 'human_assumed'
        ELSE 'awaiting_responsible'
      END
      WHERE handoff_active = 1;
      UPDATE contacts
      SET paused = 0
      WHERE handoff_state = 'awaiting_responsible';
      CREATE INDEX IF NOT EXISTS idx_contacts_handoff_state
        ON contacts(handoff_state, updated_at);
    `,
  },
  {
    version: 15,
    sql: `
      CREATE TABLE IF NOT EXISTS admin_recovery (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        recovery_key_salt TEXT,
        recovery_key_hash TEXT,
        recovery_key_created_at TEXT,
        telegram_code_salt TEXT,
        telegram_code_hash TEXT,
        telegram_code_expires_at TEXT,
        telegram_code_attempts INTEGER NOT NULL DEFAULT 0,
        telegram_code_requested_at TEXT,
        telegram_code_recipient TEXT,
        telegram_request_window_started_at TEXT,
        telegram_request_count INTEGER NOT NULL DEFAULT 0,
        telegram_code_used_at TEXT,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 16,
    sql: `
      CREATE TABLE IF NOT EXISTS voice_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        response_mode TEXT NOT NULL CHECK (response_mode IN ('text_only', 'audio_when_inbound_audio', 'audio_preferred')),
        tts_provider TEXT NOT NULL CHECK (tts_provider IN ('disabled', 'edge-tts', 'azure-speech', 'ferreira-voice', 'external-api')),
        tts_voice TEXT,
        tts_endpoint TEXT,
        tts_timeout_ms INTEGER NOT NULL,
        stt_provider TEXT NOT NULL CHECK (stt_provider IN ('disabled', 'faster-whisper', 'external-api')),
        stt_endpoint TEXT,
        stt_model TEXT,
        stt_timeout_ms INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 17,
    sql: `
      CREATE TABLE IF NOT EXISTS catalog_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        price_cents INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
        currency TEXT NOT NULL DEFAULT 'BRL',
        commercial_conditions TEXT NOT NULL DEFAULT '',
        benefits_json TEXT NOT NULL DEFAULT '[]',
        availability TEXT NOT NULL DEFAULT '',
        duration_minutes INTEGER CHECK (duration_minutes IS NULL OR duration_minutes > 0),
        image_ref TEXT,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_catalog_items_active_name_category
        ON catalog_items(lower(name), lower(category)) WHERE active = 1;

      CREATE TABLE IF NOT EXISTS agenda_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
        default_duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (default_duration_minutes > 0),
        interval_minutes INTEGER NOT NULL DEFAULT 30 CHECK (interval_minutes > 0),
        default_capacity INTEGER NOT NULL DEFAULT 1 CHECK (default_capacity > 0),
        updated_at TEXT NOT NULL
      );
      INSERT OR IGNORE INTO agenda_settings
        (id, enabled, timezone, default_duration_minutes, interval_minutes, default_capacity, updated_at)
      VALUES (1, 0, 'America/Sao_Paulo', 60, 30, 1, CURRENT_TIMESTAMP);

      CREATE TABLE IF NOT EXISTS agenda_resources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('individual', 'professional', 'class', 'space', 'resource')),
        description TEXT NOT NULL DEFAULT '',
        capacity INTEGER NOT NULL DEFAULT 1 CHECK (capacity > 0),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_agenda_resources_active_name
        ON agenda_resources(lower(name)) WHERE active = 1;

      CREATE TABLE IF NOT EXISTS agenda_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        resource_id INTEGER REFERENCES agenda_resources(id) ON DELETE CASCADE,
        day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        interval_minutes INTEGER NOT NULL CHECK (interval_minutes > 0),
        duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
        capacity INTEGER CHECK (capacity IS NULL OR capacity > 0),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agenda_rules_lookup
        ON agenda_rules(active, resource_id, day_of_week, start_time);

      CREATE TABLE IF NOT EXISTS agenda_exceptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        resource_id INTEGER REFERENCES agenda_resources(id) ON DELETE CASCADE,
        exception_date TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('holiday', 'block')),
        start_time TEXT,
        end_time TEXT,
        reason TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agenda_exceptions_lookup
        ON agenda_exceptions(active, exception_date, resource_id);

      CREATE TABLE IF NOT EXISTS catalog_item_resources (
        catalog_item_id INTEGER NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
        resource_id INTEGER NOT NULL REFERENCES agenda_resources(id) ON DELETE RESTRICT,
        PRIMARY KEY (catalog_item_id, resource_id)
      );

      CREATE TABLE IF NOT EXISTS reservations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id TEXT,
        customer_name TEXT NOT NULL,
        catalog_item_id INTEGER REFERENCES catalog_items(id) ON DELETE SET NULL,
        start_at TEXT NOT NULL,
        end_at TEXT NOT NULL,
        attendee_count INTEGER NOT NULL DEFAULT 1 CHECK (attendee_count > 0),
        status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled')),
        notes TEXT NOT NULL DEFAULT '',
        cancellation_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reservations_period
        ON reservations(status, start_at, end_at);
      CREATE INDEX IF NOT EXISTS idx_reservations_contact
        ON reservations(contact_id, status, start_at);

      CREATE TABLE IF NOT EXISTS reservation_resources (
        reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
        resource_id INTEGER NOT NULL REFERENCES agenda_resources(id) ON DELETE RESTRICT,
        PRIMARY KEY (reservation_id, resource_id)
      );
      CREATE INDEX IF NOT EXISTS idx_reservation_resources_resource
        ON reservation_resources(resource_id, reservation_id);
    `,
  },
  {
    version: 18,
    sql: `
      CREATE TABLE voice_config_v18 (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        response_mode TEXT NOT NULL CHECK (response_mode IN ('text_only', 'audio_when_inbound_audio', 'audio_preferred')),
        tts_provider TEXT NOT NULL CHECK (tts_provider IN ('disabled', 'edge-tts', 'azure-speech', 'ferreira-voice', 'external-api')),
        tts_voice TEXT,
        tts_endpoint TEXT,
        tts_timeout_ms INTEGER NOT NULL,
        stt_provider TEXT NOT NULL CHECK (stt_provider IN ('disabled', 'faster-whisper', 'external-api')),
        stt_endpoint TEXT,
        stt_model TEXT,
        stt_timeout_ms INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO voice_config_v18
        (id, response_mode, tts_provider, tts_voice, tts_endpoint, tts_timeout_ms,
         stt_provider, stt_endpoint, stt_model, stt_timeout_ms, updated_at)
      SELECT id, response_mode, tts_provider, tts_voice, tts_endpoint, tts_timeout_ms,
             stt_provider, stt_endpoint, stt_model, stt_timeout_ms, updated_at
        FROM voice_config;
      DROP TABLE voice_config;
      ALTER TABLE voice_config_v18 RENAME TO voice_config;
    `,
  },
  {
    version: 19,
    sql: `
      CREATE TABLE IF NOT EXISTS prospecting_queue_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        state TEXT NOT NULL CHECK (state IN ('idle', 'running', 'paused', 'cancelled')),
        interval_minutes INTEGER NOT NULL DEFAULT 15 CHECK (interval_minutes BETWEEN 1 AND 1440),
        next_run_at TEXT,
        last_run_at TEXT,
        started_at TEXT,
        paused_at TEXT,
        last_reason TEXT,
        updated_at TEXT NOT NULL
      );
      INSERT OR IGNORE INTO prospecting_queue_config
        (id, state, interval_minutes, updated_at)
      VALUES (1, 'idle', 15, CURRENT_TIMESTAMP);

      CREATE TABLE IF NOT EXISTS prospecting_queue_items (
        target_id INTEGER PRIMARY KEY REFERENCES prospecting_targets(id) ON DELETE CASCADE,
        queue_status TEXT NOT NULL CHECK (queue_status IN ('pending', 'processing', 'completed', 'skipped', 'cancelled')),
        reason TEXT,
        outbox_id INTEGER REFERENCES outbox(id) ON DELETE SET NULL,
        queued_at TEXT NOT NULL,
        processed_at TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_prospecting_queue_items_status
        ON prospecting_queue_items(queue_status, queued_at, target_id);
    `,
  },
];

function now(): string {
  return new Date().toISOString();
}

function parseMemory(value: string | null | undefined): ContactMemory {
  try {
    const parsed = value ? JSON.parse(value) : {};
    const intentStates = new Set<PurchaseIntentState>([
      "curiosity",
      "product_interest",
      "price_evaluation",
      "conditional",
      "confirmed",
      "contract_request",
    ]);
    return {
      ...EMPTY_MEMORY,
      ...parsed,
      products: Array.isArray(parsed.products) ? parsed.products.map(String).filter(Boolean) : [],
      preferences: Array.isArray(parsed.preferences) ? parsed.preferences.map(String).filter(Boolean) : [],
      commitments: Array.isArray(parsed.commitments) ? parsed.commitments.map(String).filter(Boolean) : [],
      notes: Array.isArray(parsed.notes) ? parsed.notes.map(String).filter(Boolean) : [],
      argumentsPresented: Array.isArray(parsed.argumentsPresented) ? parsed.argumentsPresented.map(String).filter(Boolean) : [],
      conditionsDiscussed: Array.isArray(parsed.conditionsDiscussed) ? parsed.conditionsDiscussed.map(String).filter(Boolean) : [],
      purchaseIntent: parsed.purchaseIntent === true,
      purchaseIntentState: intentStates.has(parsed.purchaseIntentState) ? parsed.purchaseIntentState as PurchaseIntentState : undefined,
    };
  } catch {
    return { ...EMPTY_MEMORY };
  }
}

function parseCompanyProfile(value: string | null | undefined): CompanyConfig["profile"] {
  try {
    const parsed = value ? JSON.parse(value) : {};
    return {
      segment: typeof parsed.segment === "string" ? parsed.segment : "",
      description: typeof parsed.description === "string" ? parsed.description : "",
      differentials: typeof parsed.differentials === "string" ? parsed.differentials : "",
      products: Array.isArray(parsed.products) ? parsed.products.map(String).filter(Boolean) : [],
      objectives: Array.isArray(parsed.objectives) ? parsed.objectives.map(String).filter(Boolean) : [],
      limits: typeof parsed.limits === "string" ? parsed.limits : "",
      conditions: typeof parsed.conditions === "string" ? parsed.conditions : "",
    };
  } catch {
    return { segment: "", description: "", differentials: "", products: [], objectives: [], limits: "", conditions: "" };
  }
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

const AGENDA_RESOURCE_KINDS = new Set<AgendaResourceKind>([
  "individual",
  "professional",
  "class",
  "space",
  "resource",
]);
const AGENDA_EXCEPTION_KINDS = new Set<AgendaExceptionKind>(["holiday", "block"]);
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseJsonStrings(value: string | null | undefined): string[] {
  try {
    const parsed = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? uniqueStrings(parsed.map(String)) : [];
  } catch {
    return [];
  }
}

function timeToMinutes(value: string): number {
  if (!TIME_PATTERN.test(value)) throw new Error("agenda_time_invalid");
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function dateToMinutes(value: string): number {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("agenda_date_invalid");
  return date.getTime();
}

function normalizeIso(value: string, field = "agenda_date_invalid"): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(field);
  return date.toISOString();
}

function validateDateKey(value: string): string {
  if (!DATE_PATTERN.test(value)) throw new Error("agenda_date_invalid");
  const date = new Date(`${value}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error("agenda_date_invalid");
  return value;
}

function validateTimeZone(value: string): string {
  const clean = value.trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: clean }).format();
  } catch {
    throw new Error("agenda_timezone_invalid");
  }
  return clean;
}

function localDateParts(value: Date, timeZone: string): { date: string; dayOfWeek: number; minutes: number } {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(formatter.formatToParts(value).map((part) => [part.type, part.value]));
  const weekdays: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    dayOfWeek: weekdays[parts.weekday] ?? new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day))).getUTCDay(),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function timeZoneOffsetMs(value: Date, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(formatter.formatToParts(value).map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - value.getTime();
}

function zonedDateTime(dateKey: string, minutes: number, timeZone: string): Date {
  validateDateKey(dateKey);
  const wallClock = Date.UTC(
    Number(dateKey.slice(0, 4)),
    Number(dateKey.slice(5, 7)) - 1,
    Number(dateKey.slice(8, 10)),
    Math.floor(minutes / 60),
    minutes % 60,
  );
  let candidate = wallClock;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    candidate = wallClock - timeZoneOffsetMs(new Date(candidate), timeZone);
  }
  return new Date(candidate);
}

function addDateKey(dateKey: string, days: number): string {
  const date = new Date(`${validateDateKey(dateKey)}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function prospectingDayBounds(value: Date, timeZone: string): {
  localDate: string;
  start: string;
  end: string;
} {
  const localDate = localDateParts(value, validateTimeZone(timeZone)).date;
  const nextDate = addDateKey(localDate, 1);
  return {
    localDate,
    start: zonedDateTime(localDate, 0, timeZone).toISOString(),
    end: zonedDateTime(nextDate, 0, timeZone).toISOString(),
  };
}

function formatMinutes(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function normalizeIds(values: number[] | undefined): number[] {
  return [...new Set((values ?? []).map(Number).filter((value) => Number.isInteger(value) && value > 0))];
}

interface KnowledgeRow {
  id: number;
  category: KnowledgeCategory;
  title: string;
  body: string;
  equivalent_terms: string;
  source_type: KnowledgeSourceType;
  source_name: string | null;
  document_id: number | null;
  version: number;
  active: number;
  valid_from: string | null;
  valid_until: string | null;
  updated_at: string;
}

interface KnowledgeDocumentRow {
  id: number;
  file_name: string;
  mime_type: string;
  category: KnowledgeCategory;
  status: KnowledgeDocumentStatus;
  error: string | null;
  entry_count: number;
  updated_at: string;
}

interface CatalogItemRow {
  id: number;
  name: string;
  description: string;
  category: string;
  price_cents: number | null;
  currency: string;
  commercial_conditions: string;
  benefits_json: string;
  availability: string;
  duration_minutes: number | null;
  image_ref: string | null;
  active: number;
  updated_at: string;
}

interface AgendaSettingsRow {
  enabled: number;
  timezone: string;
  default_duration_minutes: number;
  interval_minutes: number;
  default_capacity: number;
  updated_at: string;
}

interface AgendaResourceRow {
  id: number;
  name: string;
  kind: AgendaResourceKind;
  description: string;
  capacity: number;
  active: number;
  updated_at: string;
}

interface AgendaRuleRow {
  id: number;
  resource_id: number | null;
  day_of_week: number;
  start_time: string;
  end_time: string;
  interval_minutes: number;
  duration_minutes: number;
  capacity: number | null;
  active: number;
  updated_at: string;
}

interface AgendaExceptionRow {
  id: number;
  resource_id: number | null;
  exception_date: string;
  kind: AgendaExceptionKind;
  start_time: string | null;
  end_time: string | null;
  reason: string;
  active: number;
  updated_at: string;
}

interface ReservationRow {
  id: number;
  contact_id: string | null;
  customer_name: string;
  catalog_item_id: number | null;
  catalog_item_name?: string | null;
  start_at: string;
  end_at: string;
  attendee_count: number;
  status: "confirmed" | "cancelled";
  notes: string;
  cancellation_reason: string | null;
  created_at: string;
  updated_at: string;
}

interface ProspectingQueueItemRow {
  target_id: number;
  contact_id: string;
  display_name: string | null;
  message: string;
  consent: ProspectingConsent;
  target_status: ProspectingStatus;
  queue_status: ProspectingQueueItemStatus;
  reason: string | null;
  outbox_id: number | null;
  queued_at: string;
  processed_at: string | null;
  updated_at: string;
}

function mapCatalogItem(row: CatalogItemRow, resourceIds: number[] = []): CatalogItem {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    priceCents: row.price_cents ?? undefined,
    currency: row.currency,
    commercialConditions: row.commercial_conditions,
    benefits: parseJsonStrings(row.benefits_json),
    availability: row.availability,
    durationMinutes: row.duration_minutes ?? undefined,
    imageRef: row.image_ref ?? undefined,
    active: row.active === 1,
    resourceIds,
    updatedAt: row.updated_at,
  };
}

function mapAgendaSettings(row: AgendaSettingsRow): AgendaSettings {
  return {
    enabled: row.enabled === 1,
    timezone: row.timezone,
    defaultDurationMinutes: row.default_duration_minutes,
    intervalMinutes: row.interval_minutes,
    defaultCapacity: row.default_capacity,
    updatedAt: row.updated_at,
  };
}

function mapAgendaResource(row: AgendaResourceRow): AgendaResource {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    description: row.description,
    capacity: row.capacity,
    active: row.active === 1,
    updatedAt: row.updated_at,
  };
}

function mapAgendaRule(row: AgendaRuleRow): AgendaRule {
  return {
    id: row.id,
    resourceId: row.resource_id ?? undefined,
    dayOfWeek: row.day_of_week,
    startTime: row.start_time,
    endTime: row.end_time,
    intervalMinutes: row.interval_minutes,
    durationMinutes: row.duration_minutes,
    capacity: row.capacity ?? undefined,
    active: row.active === 1,
    updatedAt: row.updated_at,
  };
}

function mapAgendaException(row: AgendaExceptionRow): AgendaException {
  return {
    id: row.id,
    resourceId: row.resource_id ?? undefined,
    exceptionDate: row.exception_date,
    kind: row.kind,
    startTime: row.start_time ?? undefined,
    endTime: row.end_time ?? undefined,
    reason: row.reason,
    active: row.active === 1,
    updatedAt: row.updated_at,
  };
}

function mapReservation(row: ReservationRow, resourceIds: number[]): Reservation {
  return {
    id: row.id,
    contactId: row.contact_id ?? undefined,
    customerName: row.customer_name,
    catalogItemId: row.catalog_item_id ?? undefined,
    catalogItemName: row.catalog_item_name ?? undefined,
    resourceIds,
    startAt: row.start_at,
    endAt: row.end_at,
    attendeeCount: row.attendee_count,
    status: row.status,
    notes: row.notes || undefined,
    cancellationReason: row.cancellation_reason ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapKnowledgeEntry(row: KnowledgeRow): KnowledgeEntry {
  return {
    id: row.id,
    category: row.category,
    title: row.title,
    body: row.body,
    equivalentTerms: row.equivalent_terms ? row.equivalent_terms.split(",").map((value) => value.trim()).filter(Boolean) : [],
    sourceType: row.source_type,
    sourceName: row.source_name ?? undefined,
    documentId: row.document_id ?? undefined,
    version: row.version,
    active: row.active === 1,
    validFrom: row.valid_from ?? undefined,
    validUntil: row.valid_until ?? undefined,
    updatedAt: row.updated_at,
  };
}

function mapKnowledgeDocument(row: KnowledgeDocumentRow): KnowledgeDocument {
  return {
    id: row.id,
    fileName: row.file_name,
    mimeType: row.mime_type,
    category: row.category,
    status: row.status,
    error: row.error ?? undefined,
    entryCount: row.entry_count,
    updatedAt: row.updated_at,
  };
}

export class CommercialStore {
  private readonly db: Database.Database;

  public static verifyDatabase(databasePath: string): void {
    const database = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      const result = database.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
      if (result.integrity_check !== "ok") throw new Error(`sqlite_integrity_check_failed:${result.integrity_check}`);
    } finally {
      database.close();
    }
  }

  public constructor(databasePath: string) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.db = new Database(databasePath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("busy_timeout = 5000");
    this.db.pragma("foreign_keys = ON");
    this.runMigrations();
  }

  public close(): void {
    this.db.close();
  }

  public getDatabasePath(): string {
    return this.db.name;
  }

  /**
   * Creates a consistent SQLite backup while the connection is open.
   * better-sqlite3 uses SQLite's online backup API, so WAL pages are included
   * without copying the live database files by hand.
   */
  public async backupTo(destinationPath: string): Promise<void> {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    await this.db.backup(destinationPath);
  }

  private runMigrations(): void {
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const applied = new Set<number>(
      (this.db.prepare("SELECT version FROM schema_migrations ORDER BY version").all() as Array<{ version: number }>).map(
        (row) => row.version,
      ),
    );

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      const apply = this.db.transaction(() => {
        this.db.exec(migration.sql);
        this.db
          .prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)")
          .run(migration.version, now());
      });
      apply();
    }
  }

  public saveCompanyConfig(config: CompanyConfig): void {
    this.db
      .prepare(
        `INSERT INTO company_config
          (id, company_name, assistant_name, responsible_name, language, tone, contact_access_mode, allowed_contacts_json, whatsapp_send_authorized, operation_started_at, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           company_name = excluded.company_name,
           assistant_name = excluded.assistant_name,
           responsible_name = excluded.responsible_name,
           language = excluded.language,
           tone = excluded.tone,
           contact_access_mode = excluded.contact_access_mode,
           allowed_contacts_json = excluded.allowed_contacts_json,
           whatsapp_send_authorized = excluded.whatsapp_send_authorized,
           operation_started_at = excluded.operation_started_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        config.companyName,
        config.assistantName,
        config.responsibleName,
        config.language,
        config.tone,
        "open",
        JSON.stringify(config.allowedContacts),
        config.sendAuthorized ? 1 : 0,
        config.operationStartedAt ?? null,
        now(),
      );
    this.db
      .prepare("UPDATE company_config SET profile_json = ?, updated_at = ? WHERE id = 1")
      .run(JSON.stringify(config.profile), now());
  }

  public getCompanyConfig(): CompanyConfig | undefined {
    const row = this.db.prepare("SELECT * FROM company_config WHERE id = 1").get() as
      | {
          company_name: string;
          assistant_name: string;
          responsible_name: string;
          language: string;
          tone: string;
          contact_access_mode: "open" | "test_allowlist";
          allowed_contacts_json: string;
          whatsapp_send_authorized: number;
          operation_started_at: string | null;
          profile_json: string;
        }
      | undefined;
    if (!row) return undefined;
    return {
      companyName: row.company_name,
      assistantName: row.assistant_name,
      responsibleName: row.responsible_name,
      language: row.language,
      tone: row.tone,
      // Installations created before receptive mode became permanently open
      // may still contain test_allowlist in this legacy column. Normalize it
      // at the storage boundary without touching the preserved contact list.
      contactAccessMode: "open",
      allowedContacts: JSON.parse(row.allowed_contacts_json),
      sendAuthorized: row.whatsapp_send_authorized === 1,
      profile: parseCompanyProfile(row.profile_json),
      operationStartedAt: row.operation_started_at ?? undefined,
    };
  }

  public hasAdminCredential(): boolean {
    const row = this.db.prepare("SELECT 1 AS present FROM admin_credentials WHERE id = 1").get() as
      | { present: number }
      | undefined;
    return Boolean(row?.present);
  }

  public saveAdminCredential(salt: string, passwordHash: string): void {
    this.db
      .prepare(
        `INSERT INTO admin_credentials (id, salt, password_hash, created_at, updated_at)
         VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET salt = excluded.salt,
           password_hash = excluded.password_hash, updated_at = excluded.updated_at`,
      )
      .run(salt, passwordHash, now(), now());
  }

  public replaceAdminCredential(salt: string, passwordHash: string, invalidateRecoveryKey: boolean): void {
    const timestamp = now();
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO admin_credentials (id, salt, password_hash, created_at, updated_at)
           VALUES (1, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET salt = excluded.salt,
             password_hash = excluded.password_hash, updated_at = excluded.updated_at`,
        )
        .run(salt, passwordHash, timestamp, timestamp);
      this.db
        .prepare(
          `UPDATE admin_recovery
           SET recovery_key_salt = CASE WHEN ? THEN NULL ELSE recovery_key_salt END,
               recovery_key_hash = CASE WHEN ? THEN NULL ELSE recovery_key_hash END,
               recovery_key_created_at = CASE WHEN ? THEN NULL ELSE recovery_key_created_at END,
               telegram_code_salt = NULL, telegram_code_hash = NULL, telegram_code_expires_at = NULL,
               telegram_code_attempts = 0, telegram_code_recipient = NULL, telegram_code_used_at = ?, updated_at = ?
           WHERE id = 1`,
        )
        .run(
          invalidateRecoveryKey ? 1 : 0,
          invalidateRecoveryKey ? 1 : 0,
          invalidateRecoveryKey ? 1 : 0,
          timestamp,
          timestamp,
        );
    });
    transaction();
  }

  public getAdminCredential(): { salt: string; passwordHash: string } | undefined {
    const row = this.db
      .prepare("SELECT salt, password_hash FROM admin_credentials WHERE id = 1")
      .get() as { salt: string; password_hash: string } | undefined;
    return row ? { salt: row.salt, passwordHash: row.password_hash } : undefined;
  }

  public hasAdminRecoveryKey(): boolean {
    const row = this.db
      .prepare("SELECT 1 AS present FROM admin_recovery WHERE id = 1 AND recovery_key_hash IS NOT NULL")
      .get() as { present: number } | undefined;
    return Boolean(row?.present);
  }

  public saveAdminRecoveryKey(salt: string, secretHash: string): void {
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO admin_recovery (id, recovery_key_salt, recovery_key_hash, recovery_key_created_at, updated_at)
         VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           recovery_key_salt = excluded.recovery_key_salt,
           recovery_key_hash = excluded.recovery_key_hash,
           recovery_key_created_at = excluded.recovery_key_created_at,
           updated_at = excluded.updated_at`,
      )
      .run(salt, secretHash, timestamp, timestamp);
  }

  public getAdminRecoveryKey(): { salt: string; secretHash: string } | undefined {
    const row = this.db
      .prepare("SELECT recovery_key_salt, recovery_key_hash FROM admin_recovery WHERE id = 1")
      .get() as { recovery_key_salt: string | null; recovery_key_hash: string | null } | undefined;
    return row?.recovery_key_salt && row.recovery_key_hash
      ? { salt: row.recovery_key_salt, secretHash: row.recovery_key_hash }
      : undefined;
  }

  public invalidateAdminRecoveryKey(): void {
    this.db
      .prepare(
        `UPDATE admin_recovery
         SET recovery_key_salt = NULL, recovery_key_hash = NULL, recovery_key_created_at = NULL, updated_at = ?
         WHERE id = 1`,
      )
      .run(now());
  }

  public startTelegramRecoveryChallenge(input: {
    salt: string;
    secretHash: string;
    expiresAt: string;
    recipient: string;
    cooldownMs?: number;
    windowMs?: number;
    maxRequests?: number;
  }): { allowed: boolean; retryAfterSeconds?: number } {
    const timestamp = now();
    const currentMs = Date.parse(timestamp);
    const cooldownMs = input.cooldownMs ?? 60_000;
    const windowMs = input.windowMs ?? 60 * 60_000;
    const maxRequests = input.maxRequests ?? 5;
    const transaction = this.db.transaction(() => {
      const row = this.db
        .prepare(
          `SELECT telegram_code_requested_at, telegram_request_window_started_at, telegram_request_count
           FROM admin_recovery WHERE id = 1`,
        )
        .get() as
        | {
            telegram_code_requested_at: string | null;
            telegram_request_window_started_at: string | null;
            telegram_request_count: number;
          }
        | undefined;
      const requestedMs = row?.telegram_code_requested_at ? Date.parse(row.telegram_code_requested_at) : Number.NaN;
      if (Number.isFinite(requestedMs) && currentMs - requestedMs < cooldownMs) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((cooldownMs - (currentMs - requestedMs)) / 1000)),
        };
      }
      const windowStartMs = row?.telegram_request_window_started_at
        ? Date.parse(row.telegram_request_window_started_at)
        : Number.NaN;
      const inWindow = Number.isFinite(windowStartMs) && currentMs - windowStartMs < windowMs;
      const requestCount = inWindow ? row?.telegram_request_count ?? 0 : 0;
      if (requestCount >= maxRequests) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (currentMs - windowStartMs)) / 1000)),
        };
      }
      const nextWindowStart = inWindow && row?.telegram_request_window_started_at
        ? row.telegram_request_window_started_at
        : timestamp;
      this.db
        .prepare(
          `INSERT INTO admin_recovery (
             id, telegram_code_salt, telegram_code_hash, telegram_code_expires_at,
             telegram_code_attempts, telegram_code_requested_at, telegram_code_recipient,
             telegram_request_window_started_at, telegram_request_count, telegram_code_used_at, updated_at
           ) VALUES (1, ?, ?, ?, 0, ?, ?, ?, ?, NULL, ?)
           ON CONFLICT(id) DO UPDATE SET
             telegram_code_salt = excluded.telegram_code_salt,
             telegram_code_hash = excluded.telegram_code_hash,
             telegram_code_expires_at = excluded.telegram_code_expires_at,
             telegram_code_attempts = 0,
             telegram_code_requested_at = excluded.telegram_code_requested_at,
             telegram_code_recipient = excluded.telegram_code_recipient,
             telegram_request_window_started_at = excluded.telegram_request_window_started_at,
             telegram_request_count = excluded.telegram_request_count,
             telegram_code_used_at = NULL,
             updated_at = excluded.updated_at`,
        )
        .run(
          input.salt,
          input.secretHash,
          input.expiresAt,
          timestamp,
          input.recipient,
          nextWindowStart,
          requestCount + 1,
          timestamp,
        );
      return { allowed: true };
    });
    return transaction();
  }

  public getTelegramRecoveryChallenge(): {
    salt: string;
    secretHash: string;
    expiresAt: string;
    attempts: number;
    recipient: string;
  } | undefined {
    const row = this.db
      .prepare(
        `SELECT telegram_code_salt, telegram_code_hash, telegram_code_expires_at,
                telegram_code_attempts, telegram_code_recipient
         FROM admin_recovery WHERE id = 1`,
      )
      .get() as
      | {
          telegram_code_salt: string | null;
          telegram_code_hash: string | null;
          telegram_code_expires_at: string | null;
          telegram_code_attempts: number;
          telegram_code_recipient: string | null;
        }
      | undefined;
    return row?.telegram_code_salt && row.telegram_code_hash && row.telegram_code_expires_at && row.telegram_code_recipient
      ? {
          salt: row.telegram_code_salt,
          secretHash: row.telegram_code_hash,
          expiresAt: row.telegram_code_expires_at,
          attempts: row.telegram_code_attempts,
          recipient: row.telegram_code_recipient,
        }
      : undefined;
  }

  public incrementTelegramRecoveryAttempt(maxAttempts = 5): { attempts: number; locked: boolean } {
    const transaction = this.db.transaction(() => {
      const row = this.db
        .prepare("SELECT telegram_code_attempts FROM admin_recovery WHERE id = 1")
        .get() as { telegram_code_attempts: number } | undefined;
      const attempts = (row?.telegram_code_attempts ?? 0) + 1;
      const locked = attempts >= maxAttempts;
      this.db
        .prepare(
          `UPDATE admin_recovery
           SET telegram_code_attempts = ?,
               telegram_code_salt = CASE WHEN ? THEN NULL ELSE telegram_code_salt END,
               telegram_code_hash = CASE WHEN ? THEN NULL ELSE telegram_code_hash END,
               telegram_code_expires_at = CASE WHEN ? THEN NULL ELSE telegram_code_expires_at END,
               telegram_code_recipient = CASE WHEN ? THEN NULL ELSE telegram_code_recipient END,
               updated_at = ?
           WHERE id = 1`,
        )
        .run(attempts, locked ? 1 : 0, locked ? 1 : 0, locked ? 1 : 0, locked ? 1 : 0, now());
      return { attempts, locked };
    });
    return transaction();
  }

  public consumeTelegramRecoveryChallenge(): void {
    this.db
      .prepare(
        `UPDATE admin_recovery
         SET telegram_code_salt = NULL, telegram_code_hash = NULL, telegram_code_expires_at = NULL,
             telegram_code_attempts = 0, telegram_code_recipient = NULL, telegram_code_used_at = ?, updated_at = ?
         WHERE id = 1`,
      )
      .run(now(), now());
  }

  public invalidateTelegramRecoveryChallenge(): void {
    this.db
      .prepare(
        `UPDATE admin_recovery
         SET telegram_code_salt = NULL, telegram_code_hash = NULL, telegram_code_expires_at = NULL,
             telegram_code_attempts = 0, telegram_code_recipient = NULL, telegram_code_used_at = NULL, updated_at = ?
         WHERE id = 1`,
      )
      .run(now());
  }

  public saveAISettings(settings: AISettings): void {
    this.db
      .prepare(
        `INSERT INTO ai_config
          (id, provider, base_url, model, key_present, supports_images, last_test_status, last_test_at, last_test_error,
           last_image_test_status, last_image_test_at, last_image_test_error, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           provider = excluded.provider,
           base_url = excluded.base_url,
           model = excluded.model,
           key_present = excluded.key_present,
           supports_images = excluded.supports_images,
           last_test_status = excluded.last_test_status,
           last_test_at = excluded.last_test_at,
           last_test_error = excluded.last_test_error,
           last_image_test_status = excluded.last_image_test_status,
           last_image_test_at = excluded.last_image_test_at,
           last_image_test_error = excluded.last_image_test_error,
           updated_at = excluded.updated_at`,
      )
      .run(
        settings.provider,
        settings.baseUrl,
        settings.model,
        settings.keyPresent ? 1 : 0,
        settings.supportsImages ? 1 : 0,
        settings.lastTestStatus,
        settings.lastTestAt ?? null,
        settings.lastTestError ?? null,
        settings.lastImageTestStatus,
        settings.lastImageTestAt ?? null,
        settings.lastImageTestError ?? null,
        now(),
      );
  }

  public getAISettings(): AISettings | undefined {
    const row = this.db.prepare("SELECT * FROM ai_config WHERE id = 1").get() as
      | {
          provider: AISettings["provider"];
          base_url: string;
          model: string;
          key_present: number;
          supports_images: number;
          last_test_status: AISettings["lastTestStatus"];
          last_test_at: string | null;
          last_test_error: string | null;
          last_image_test_status: AISettings["lastImageTestStatus"];
          last_image_test_at: string | null;
          last_image_test_error: string | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      provider: row.provider,
      baseUrl: row.base_url,
      model: row.model,
      keyPresent: row.key_present === 1,
      supportsImages: row.supports_images === 1,
      lastTestStatus: row.last_test_status,
      lastTestAt: row.last_test_at ?? undefined,
      lastTestError: row.last_test_error ?? undefined,
      lastImageTestStatus: row.last_image_test_status,
      lastImageTestAt: row.last_image_test_at ?? undefined,
      lastImageTestError: row.last_image_test_error ?? undefined,
    };
  }

  public saveVoiceConfiguration(configuration: VoiceConfiguration): void {
    const settings = normalizeVoiceConfiguration(configuration);
    this.db
      .prepare(
        `INSERT INTO voice_config
          (id, response_mode, tts_provider, tts_voice, tts_endpoint, tts_timeout_ms,
           stt_provider, stt_endpoint, stt_model, stt_timeout_ms, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           response_mode = excluded.response_mode,
           tts_provider = excluded.tts_provider,
           tts_voice = excluded.tts_voice,
           tts_endpoint = excluded.tts_endpoint,
           tts_timeout_ms = excluded.tts_timeout_ms,
           stt_provider = excluded.stt_provider,
           stt_endpoint = excluded.stt_endpoint,
           stt_model = excluded.stt_model,
           stt_timeout_ms = excluded.stt_timeout_ms,
           updated_at = excluded.updated_at`,
      )
      .run(
        settings.responseMode,
        settings.tts.provider,
        settings.tts.voice ?? null,
        settings.tts.endpoint ?? null,
        settings.tts.timeoutMs,
        settings.stt.provider,
        settings.stt.endpoint ?? null,
        settings.stt.model ?? null,
        settings.stt.timeoutMs,
        now(),
      );
  }

  public getVoiceConfiguration(): VoiceConfiguration {
    const row = this.db.prepare("SELECT * FROM voice_config WHERE id = 1").get() as
      | {
          response_mode: string;
          tts_provider: string;
          tts_voice: string | null;
          tts_endpoint: string | null;
          tts_timeout_ms: number;
          stt_provider: string;
          stt_endpoint: string | null;
          stt_model: string | null;
          stt_timeout_ms: number;
        }
      | undefined;
    if (!row) return defaultVoiceConfiguration();
    return normalizeVoiceConfiguration({
      responseMode: row.response_mode,
      tts: {
        provider: row.tts_provider,
        voice: row.tts_voice ?? undefined,
        endpoint: row.tts_endpoint ?? undefined,
        timeoutMs: row.tts_timeout_ms,
      },
      stt: {
        provider: row.stt_provider,
        endpoint: row.stt_endpoint ?? undefined,
        model: row.stt_model ?? undefined,
        timeoutMs: row.stt_timeout_ms,
      },
    });
  }

  public saveTelegramSettings(settings: TelegramSettings): void {
    this.db
      .prepare(
        `INSERT INTO telegram_config
          (id, chat_id, token_present, state, auto_start, last_test_status, last_test_at, last_test_error, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           chat_id = excluded.chat_id,
           token_present = excluded.token_present,
           state = excluded.state,
           auto_start = excluded.auto_start,
           last_test_status = excluded.last_test_status,
           last_test_at = excluded.last_test_at,
           last_test_error = excluded.last_test_error,
           updated_at = excluded.updated_at`,
      )
      .run(
        settings.chatId,
        settings.tokenPresent ? 1 : 0,
        settings.state,
        settings.autoStart ? 1 : 0,
        settings.lastTestStatus,
        settings.lastTestAt ?? null,
        settings.lastTestError ?? null,
        now(),
      );
  }

  public getTelegramSettings(): TelegramSettings | undefined {
    const row = this.db.prepare("SELECT * FROM telegram_config WHERE id = 1").get() as
      | {
          chat_id: string;
          token_present: number;
          state: TelegramSettings["state"];
          auto_start: number;
          last_test_status: TelegramSettings["lastTestStatus"];
          last_test_at: string | null;
          last_test_error: string | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      chatId: row.chat_id,
      tokenPresent: row.token_present === 1,
      state: row.state,
      autoStart: row.auto_start === 1,
      lastTestStatus: row.last_test_status,
      lastTestAt: row.last_test_at ?? undefined,
      lastTestError: row.last_test_error ?? undefined,
    };
  }

  public saveKnowledgeEntry(input: {
    id?: number;
    category: KnowledgeCategory;
    title: string;
    body: string;
    equivalentTerms?: string[];
    sourceType?: KnowledgeSourceType;
    sourceName?: string;
    documentId?: number;
    validFrom?: string;
    validUntil?: string;
  }): KnowledgeEntry {
    const title = input.title.trim();
    const body = input.body.trim();
    if (!title || !body) throw new Error("knowledge_title_and_body_required");
    const timestamp = now();
    const equivalentTerms = uniqueStrings(input.equivalentTerms ?? []).join(", ");
    const transaction = this.db.transaction(() => {
      const current = input.id
        ? this.db.prepare("SELECT version, category, title FROM knowledge_entries WHERE id = ? AND active = 1").get(input.id) as
            | { version: number; category: KnowledgeCategory; title: string }
            | undefined
        : undefined;
      const superseded = this.db
        .prepare(
          `SELECT id, version FROM knowledge_entries
           WHERE active = 1 AND category = ? AND title = ?${input.id ? " AND id <> ?" : ""}
           ORDER BY version DESC LIMIT 1`,
        )
        .get(...(input.id ? [input.category, title, input.id] : [input.category, title])) as
        | { id: number; version: number }
        | undefined;
      if (current) {
        this.db.prepare("UPDATE knowledge_entries SET active = 0, updated_at = ? WHERE id = ?").run(timestamp, input.id);
      }
      if (superseded) {
        this.db.prepare("UPDATE knowledge_entries SET active = 0, updated_at = ? WHERE id = ?").run(timestamp, superseded.id);
      }
      const version = Math.max(current?.version ?? 0, superseded?.version ?? 0) + 1;
      const result = this.db
        .prepare(
          `INSERT INTO knowledge_entries
            (category, title, body, equivalent_terms, source_type, source_name, document_id,
             version, active, valid_from, valid_until, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .run(
          input.category,
          title,
          body,
          equivalentTerms,
          input.sourceType ?? "manual",
          input.sourceName?.trim() || null,
          input.documentId ?? null,
          version,
          input.validFrom?.trim() || null,
          input.validUntil?.trim() || null,
          timestamp,
          timestamp,
        );
      return Number(result.lastInsertRowid);
    });
    const id = transaction();
    this.audit(undefined, "knowledge_entry_saved", {
      entryId: id,
      category: input.category,
      sourceType: input.sourceType ?? "manual",
    });
    return this.getKnowledgeEntry(id) as KnowledgeEntry;
  }

  public getKnowledgeEntry(id: number): KnowledgeEntry | undefined {
    const row = this.db.prepare("SELECT * FROM knowledge_entries WHERE id = ?").get(id) as KnowledgeRow | undefined;
    return row ? mapKnowledgeEntry(row) : undefined;
  }

  public listKnowledgeEntries(includeInactive = false): KnowledgeEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM knowledge_entries${includeInactive ? "" : " WHERE active = 1"}
         ORDER BY active DESC, updated_at DESC, id DESC LIMIT 500`,
      )
      .all() as KnowledgeRow[];
    return rows.map(mapKnowledgeEntry);
  }

  public deleteKnowledgeEntry(id: number): boolean {
    const result = this.db
      .prepare("UPDATE knowledge_entries SET active = 0, updated_at = ? WHERE id = ? AND active = 1")
      .run(now(), id);
    if (result.changes) this.audit(undefined, "knowledge_entry_deactivated", { entryId: id });
    return result.changes > 0;
  }

  public searchKnowledge(query: string, limit = 8): KnowledgeSearchResult[] {
    const tokens = [...new Set((query.normalize("NFKC").match(/[\p{L}\p{N}]{2,}/gu) ?? []).slice(0, 12))];
    if (!tokens.length) return [];
    const match = tokens.map((token) => `"${token.replaceAll('"', '""')}"*`).join(" OR ");
    const rows = this.db
      .prepare(
        `SELECT e.*, snippet(knowledge_fts, 1, '', '', '…', 22) AS snippet
         FROM knowledge_fts
         JOIN knowledge_entries e ON e.id = knowledge_fts.rowid
         WHERE knowledge_fts MATCH ?
           AND e.active = 1
           AND (e.valid_from IS NULL OR e.valid_from <= ?)
           AND (e.valid_until IS NULL OR e.valid_until >= ?)
         ORDER BY bm25(knowledge_fts), e.updated_at DESC
         LIMIT ?`,
      )
      .all(match, now(), now(), Math.max(1, Math.min(limit, 20))) as Array<KnowledgeRow & { snippet: string | null }>;
    const mapped = rows.map((row) => ({ ...mapKnowledgeEntry(row), snippet: row.snippet ?? undefined }));
    const conflicts = new Set<number>();
    for (let left = 0; left < mapped.length; left += 1) {
      for (let right = left + 1; right < mapped.length; right += 1) {
        if (mapped[left].category !== mapped[right].category || mapped[left].body === mapped[right].body) continue;
        const leftTerms = new Set(mapped[left].equivalentTerms.map((term) => term.toLocaleLowerCase("pt-BR")));
        const overlaps = mapped[right].equivalentTerms.some((term) => leftTerms.has(term.toLocaleLowerCase("pt-BR")));
        if (overlaps) {
          conflicts.add(mapped[left].id);
          conflicts.add(mapped[right].id);
        }
      }
    }
    return mapped.map((item) => ({ ...item, conflict: conflicts.has(item.id) }));
  }

  public createKnowledgeDocument(input: {
    fileName: string;
    mimeType: string;
    category: KnowledgeCategory;
  }): KnowledgeDocument {
    const timestamp = now();
    const result = this.db
      .prepare(
        `INSERT INTO knowledge_documents (file_name, mime_type, category, status, created_at, updated_at)
         VALUES (?, ?, ?, 'processing', ?, ?)`,
      )
      .run(input.fileName.trim() || "documento", input.mimeType.trim() || "application/octet-stream", input.category, timestamp, timestamp);
    return this.getKnowledgeDocument(Number(result.lastInsertRowid)) as KnowledgeDocument;
  }

  public completeKnowledgeDocument(documentId: number, entryId: number): void {
    this.db
      .prepare("UPDATE knowledge_documents SET status = 'ready', error = NULL, entry_count = 1, updated_at = ? WHERE id = ?")
      .run(now(), documentId);
    this.audit(undefined, "knowledge_document_imported", { documentId, entryId });
  }

  public failKnowledgeDocument(documentId: number, error: string): void {
    this.db
      .prepare("UPDATE knowledge_documents SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
      .run(error.slice(0, 500), now(), documentId);
    this.audit(undefined, "knowledge_document_failed", { documentId, error: error.slice(0, 200) });
  }

  public getKnowledgeDocument(id: number): KnowledgeDocument | undefined {
    const row = this.db.prepare("SELECT * FROM knowledge_documents WHERE id = ?").get(id) as KnowledgeDocumentRow | undefined;
    return row ? mapKnowledgeDocument(row) : undefined;
  }

  public listKnowledgeDocuments(): KnowledgeDocument[] {
    const rows = this.db
      .prepare("SELECT * FROM knowledge_documents ORDER BY updated_at DESC, id DESC LIMIT 100")
      .all() as KnowledgeDocumentRow[];
    return rows.map(mapKnowledgeDocument);
  }

  public getKnowledgeSummary(): { activeEntries: number; documents: number; lastUpdated?: string } {
    const row = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM knowledge_entries WHERE active = 1 AND (valid_until IS NULL OR valid_until >= ?)) AS active_entries,
           (SELECT COUNT(*) FROM knowledge_documents) AS documents,
           (SELECT MAX(updated_at) FROM knowledge_entries WHERE active = 1) AS last_updated`,
      )
      .get(now()) as { active_entries: number; documents: number; last_updated: string | null };
    return {
      activeEntries: row.active_entries,
      documents: row.documents,
      lastUpdated: row.last_updated ?? undefined,
    };
  }

  public getKnowledgeSnapshot(): {
    entries: KnowledgeEntry[];
    documents: KnowledgeDocument[];
    summary: ReturnType<CommercialStore["getKnowledgeSummary"]>;
  } {
    return {
      entries: this.listKnowledgeEntries(),
      documents: this.listKnowledgeDocuments(),
      summary: this.getKnowledgeSummary(),
    };
  }

  public saveCatalogItem(input: {
    id?: number;
    name: string;
    description?: string;
    category?: string;
    priceCents?: number;
    currency?: string;
    commercialConditions?: string;
    benefits?: string[];
    availability?: string;
    durationMinutes?: number;
    imageRef?: string;
    active?: boolean;
    resourceIds?: number[];
  }): CatalogItem {
    const name = input.name.trim().slice(0, 200);
    if (!name) throw new Error("catalog_name_required");
    const category = (input.category ?? "geral").trim().slice(0, 120) || "geral";
    const priceCents = input.priceCents === undefined || input.priceCents === null ? null : Number(input.priceCents);
    if (priceCents !== null && (!Number.isInteger(priceCents) || priceCents < 0)) throw new Error("catalog_price_invalid");
    const durationMinutes = input.durationMinutes === undefined || input.durationMinutes === null ? null : Number(input.durationMinutes);
    if (durationMinutes !== null && (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440)) {
      throw new Error("catalog_duration_invalid");
    }
    const resourceIds = normalizeIds(input.resourceIds);
    const active = input.active !== false;
    const timestamp = now();
    const transaction = this.db.transaction(() => {
      if (resourceIds.length) {
        const placeholders = resourceIds.map(() => "?").join(",");
        const resources = this.db
          .prepare("SELECT COUNT(*) AS count FROM agenda_resources WHERE active = 1 AND id IN (" + placeholders + ")")
          .get(...resourceIds) as { count: number };
        if (resources.count !== resourceIds.length) throw new Error("catalog_resource_invalid");
      }
      const duplicateSql = "SELECT id FROM catalog_items WHERE active = 1 AND lower(name) = lower(?) AND lower(category) = lower(?)"
        + (input.id ? " AND id <> ?" : "") + " LIMIT 1";
      const duplicate = this.db.prepare(duplicateSql).get(...(input.id ? [name, category, input.id] : [name, category])) as { id: number } | undefined;
      if (duplicate) throw new Error("catalog_duplicate");
      let id: number;
      if (input.id !== undefined) {
        const result = this.db
          .prepare(
            "UPDATE catalog_items SET name = ?, description = ?, category = ?, price_cents = ?, currency = ?, " +
            "commercial_conditions = ?, benefits_json = ?, availability = ?, duration_minutes = ?, image_ref = ?, " +
            "active = ?, updated_at = ? WHERE id = ?",
          )
          .run(
            name,
            (input.description ?? "").trim().slice(0, 4000),
            category,
            priceCents,
            (input.currency ?? "BRL").trim().slice(0, 8) || "BRL",
            (input.commercialConditions ?? "").trim().slice(0, 4000),
            JSON.stringify(uniqueStrings(input.benefits ?? []).slice(0, 30)),
            (input.availability ?? "").trim().slice(0, 1000),
            durationMinutes,
            input.imageRef?.trim().slice(0, 2000) || null,
            active ? 1 : 0,
            timestamp,
            input.id,
          );
        if (result.changes === 0) throw new Error("catalog_item_not_found");
        id = input.id;
      } else {
        const result = this.db
          .prepare(
            "INSERT INTO catalog_items " +
            "(name, description, category, price_cents, currency, commercial_conditions, benefits_json, " +
            "availability, duration_minutes, image_ref, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            name,
            (input.description ?? "").trim().slice(0, 4000),
            category,
            priceCents,
            (input.currency ?? "BRL").trim().slice(0, 8) || "BRL",
            (input.commercialConditions ?? "").trim().slice(0, 4000),
            JSON.stringify(uniqueStrings(input.benefits ?? []).slice(0, 30)),
            (input.availability ?? "").trim().slice(0, 1000),
            durationMinutes,
            input.imageRef?.trim().slice(0, 2000) || null,
            active ? 1 : 0,
            timestamp,
            timestamp,
          );
        id = Number(result.lastInsertRowid);
      }
      this.db.prepare("DELETE FROM catalog_item_resources WHERE catalog_item_id = ?").run(id);
      for (const resourceId of resourceIds) {
        this.db.prepare("INSERT INTO catalog_item_resources (catalog_item_id, resource_id) VALUES (?, ?)").run(id, resourceId);
      }
      return id;
    }).immediate();
    const catalogItemId = transaction;
    this.audit(undefined, "catalog_item_saved", { catalogItemId, active });
    return this.getCatalogItem(catalogItemId) as CatalogItem;
  }

  public getCatalogItem(id: number): CatalogItem | undefined {
    const row = this.db.prepare("SELECT * FROM catalog_items WHERE id = ?").get(id) as CatalogItemRow | undefined;
    if (!row) return undefined;
    const resourceIds = (this.db
      .prepare("SELECT resource_id FROM catalog_item_resources WHERE catalog_item_id = ? ORDER BY resource_id")
      .all(id) as Array<{ resource_id: number }>).map((item) => item.resource_id);
    return mapCatalogItem(row, resourceIds);
  }

  public listCatalogItems(includeInactive = true): CatalogItem[] {
    const sql = "SELECT * FROM catalog_items" + (includeInactive ? "" : " WHERE active = 1") + " ORDER BY active DESC, category, name";
    const rows = this.db.prepare(sql).all() as CatalogItemRow[];
    return rows.map((row) => this.getCatalogItem(row.id) as CatalogItem);
  }

  public searchCatalog(query: string, limit = 8): CatalogItem[] {
    const items = this.listCatalogItems(false);
    const normalized = query.normalize("NFKC").toLocaleLowerCase("pt-BR").trim();
    const boundedLimit = Math.max(1, Math.min(limit, 20));
    if (!normalized) return items.slice(0, boundedLimit);
    const tokens = [...new Set((normalized.match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((token) => !["qual", "quais", "como", "para", "uma", "com"].includes(token)))];
    const scored = items.map((item) => {
      const haystack = [item.name, item.category, item.description, ...item.benefits, item.commercialConditions, item.availability]
        .join(" ").normalize("NFKC").toLocaleLowerCase("pt-BR");
      const name = item.name.toLocaleLowerCase("pt-BR");
      const score = tokens.reduce((total, token) => total + (haystack.includes(token) ? (name.includes(token) ? 3 : 1) : 0), 0);
      return { item, score };
    }).filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score || left.item.name.localeCompare(right.item.name, "pt-BR"));
    if (scored.length) return scored.slice(0, boundedLimit).map((entry) => entry.item);
    if (/(?:produto|servi[cç]o|op[cç][aã]o|cat[aá]logo|pre[cç]o|valor|plano)/i.test(normalized)) return items.slice(0, boundedLimit);
    return [];
  }

  public deactivateCatalogItem(id: number): boolean {
    const result = this.db.prepare("UPDATE catalog_items SET active = 0, updated_at = ? WHERE id = ? AND active = 1").run(now(), id);
    if (result.changes) this.audit(undefined, "catalog_item_deactivated", { catalogItemId: id });
    return result.changes > 0;
  }

  public getAgendaSettings(): AgendaSettings {
    let row = this.db.prepare("SELECT * FROM agenda_settings WHERE id = 1").get() as AgendaSettingsRow | undefined;
    if (!row) {
      this.db
        .prepare(
          "INSERT INTO agenda_settings (id, enabled, timezone, default_duration_minutes, interval_minutes, default_capacity, updated_at) " +
          "VALUES (1, 0, 'America/Sao_Paulo', 60, 30, 1, ?)",
        )
        .run(now());
      row = this.db.prepare("SELECT * FROM agenda_settings WHERE id = 1").get() as AgendaSettingsRow;
    }
    return mapAgendaSettings(row);
  }

  public saveAgendaSettings(input: Partial<AgendaSettings>): AgendaSettings {
    const current = this.getAgendaSettings();
    const timezone = validateTimeZone(input.timezone ?? current.timezone);
    const defaultDurationMinutes = input.defaultDurationMinutes ?? current.defaultDurationMinutes;
    const intervalMinutes = input.intervalMinutes ?? current.intervalMinutes;
    const defaultCapacity = input.defaultCapacity ?? current.defaultCapacity;
    if (![defaultDurationMinutes, intervalMinutes, defaultCapacity].every((value) => Number.isInteger(value) && value > 0)) {
      throw new Error("agenda_settings_invalid");
    }
    if (defaultDurationMinutes > 1440 || intervalMinutes > 1440 || defaultCapacity > 10000) throw new Error("agenda_settings_invalid");
    this.db
      .prepare(
        "INSERT INTO agenda_settings " +
        "(id, enabled, timezone, default_duration_minutes, interval_minutes, default_capacity, updated_at) " +
        "VALUES (1, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, " +
        "timezone = excluded.timezone, default_duration_minutes = excluded.default_duration_minutes, " +
        "interval_minutes = excluded.interval_minutes, default_capacity = excluded.default_capacity, updated_at = excluded.updated_at",
      )
      .run(
        input.enabled === undefined ? (current.enabled ? 1 : 0) : input.enabled ? 1 : 0,
        timezone,
        defaultDurationMinutes,
        intervalMinutes,
        defaultCapacity,
        now(),
      );
    this.audit(undefined, "agenda_settings_saved", {
      enabled: input.enabled === undefined ? current.enabled : Boolean(input.enabled),
      timezone,
    });
    return this.getAgendaSettings();
  }

  public saveAgendaResource(input: {
    id?: number;
    name: string;
    kind: AgendaResourceKind;
    description?: string;
    capacity?: number;
    active?: boolean;
  }): AgendaResource {
    const name = input.name.trim().slice(0, 160);
    if (!name) throw new Error("agenda_resource_name_required");
    if (!AGENDA_RESOURCE_KINDS.has(input.kind)) throw new Error("agenda_resource_kind_invalid");
    const capacity = input.capacity ?? 1;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10000) throw new Error("agenda_resource_capacity_invalid");
    const duplicateSql = "SELECT id FROM agenda_resources WHERE active = 1 AND lower(name) = lower(?)"
      + (input.id ? " AND id <> ?" : "") + " LIMIT 1";
    const duplicate = this.db.prepare(duplicateSql).get(...(input.id ? [name, input.id] : [name])) as { id: number } | undefined;
    if (duplicate) throw new Error("agenda_resource_duplicate");
    const timestamp = now();
    let id: number;
    if (input.id !== undefined) {
      const result = this.db
        .prepare("UPDATE agenda_resources SET name = ?, kind = ?, description = ?, capacity = ?, active = ?, updated_at = ? WHERE id = ?")
        .run(name, input.kind, (input.description ?? "").trim().slice(0, 1000), capacity, input.active === false ? 0 : 1, timestamp, input.id);
      if (!result.changes) throw new Error("agenda_resource_not_found");
      id = input.id;
    } else {
      const result = this.db
        .prepare("INSERT INTO agenda_resources (name, kind, description, capacity, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(name, input.kind, (input.description ?? "").trim().slice(0, 1000), capacity, input.active === false ? 0 : 1, timestamp, timestamp);
      id = Number(result.lastInsertRowid);
    }
    this.audit(undefined, "agenda_resource_saved", { resourceId: id, kind: input.kind, active: input.active !== false });
    return this.getAgendaResource(id) as AgendaResource;
  }

  public getAgendaResource(id: number): AgendaResource | undefined {
    const row = this.db.prepare("SELECT * FROM agenda_resources WHERE id = ?").get(id) as AgendaResourceRow | undefined;
    return row ? mapAgendaResource(row) : undefined;
  }

  public listAgendaResources(includeInactive = true): AgendaResource[] {
    const sql = "SELECT * FROM agenda_resources" + (includeInactive ? "" : " WHERE active = 1") + " ORDER BY active DESC, name";
    return (this.db.prepare(sql).all() as AgendaResourceRow[]).map(mapAgendaResource);
  }

  public deactivateAgendaResource(id: number): boolean {
    const result = this.db.prepare("UPDATE agenda_resources SET active = 0, updated_at = ? WHERE id = ? AND active = 1").run(now(), id);
    if (result.changes) this.audit(undefined, "agenda_resource_deactivated", { resourceId: id });
    return result.changes > 0;
  }

  public saveAgendaRule(input: {
    id?: number;
    resourceId?: number;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    intervalMinutes?: number;
    durationMinutes?: number;
    capacity?: number;
    active?: boolean;
  }): AgendaRule {
    if (!Number.isInteger(input.dayOfWeek) || input.dayOfWeek < 0 || input.dayOfWeek > 6) throw new Error("agenda_day_invalid");
    const start = input.startTime.trim();
    const end = input.endTime.trim();
    const startMinutes = timeToMinutes(start);
    const endMinutes = timeToMinutes(end);
    if (endMinutes <= startMinutes) throw new Error("agenda_time_range_invalid");
    const settings = this.getAgendaSettings();
    const intervalMinutes = input.intervalMinutes ?? settings.intervalMinutes;
    const durationMinutes = input.durationMinutes ?? settings.defaultDurationMinutes;
    if (![intervalMinutes, durationMinutes].every((value) => Number.isInteger(value) && value > 0) || durationMinutes > endMinutes - startMinutes) {
      throw new Error("agenda_rule_invalid");
    }
    const capacity = input.capacity === undefined || input.capacity === null ? null : Number(input.capacity);
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1)) throw new Error("agenda_capacity_invalid");
    if (input.resourceId !== undefined && !this.getAgendaResource(input.resourceId)?.active) throw new Error("agenda_resource_invalid");
    const timestamp = now();
    let id: number;
    if (input.id !== undefined) {
      const result = this.db
        .prepare(
          "UPDATE agenda_rules SET resource_id = ?, day_of_week = ?, start_time = ?, end_time = ?, " +
          "interval_minutes = ?, duration_minutes = ?, capacity = ?, active = ?, updated_at = ? WHERE id = ?",
        )
        .run(input.resourceId ?? null, input.dayOfWeek, start, end, intervalMinutes, durationMinutes, capacity, input.active === false ? 0 : 1, timestamp, input.id);
      if (!result.changes) throw new Error("agenda_rule_not_found");
      id = input.id;
    } else {
      const result = this.db
        .prepare(
          "INSERT INTO agenda_rules " +
          "(resource_id, day_of_week, start_time, end_time, interval_minutes, duration_minutes, capacity, active, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(input.resourceId ?? null, input.dayOfWeek, start, end, intervalMinutes, durationMinutes, capacity, input.active === false ? 0 : 1, timestamp, timestamp);
      id = Number(result.lastInsertRowid);
    }
    this.audit(undefined, "agenda_rule_saved", { ruleId: id, resourceId: input.resourceId, dayOfWeek: input.dayOfWeek });
    return this.getAgendaRule(id) as AgendaRule;
  }

  public getAgendaRule(id: number): AgendaRule | undefined {
    const row = this.db.prepare("SELECT * FROM agenda_rules WHERE id = ?").get(id) as AgendaRuleRow | undefined;
    return row ? mapAgendaRule(row) : undefined;
  }

  public listAgendaRules(includeInactive = true): AgendaRule[] {
    const sql = "SELECT * FROM agenda_rules" + (includeInactive ? "" : " WHERE active = 1") + " ORDER BY day_of_week, start_time, id";
    return (this.db.prepare(sql).all() as AgendaRuleRow[]).map(mapAgendaRule);
  }

  public deactivateAgendaRule(id: number): boolean {
    const result = this.db.prepare("UPDATE agenda_rules SET active = 0, updated_at = ? WHERE id = ? AND active = 1").run(now(), id);
    if (result.changes) this.audit(undefined, "agenda_rule_deactivated", { ruleId: id });
    return result.changes > 0;
  }

  public saveAgendaException(input: {
    id?: number;
    resourceId?: number;
    exceptionDate: string;
    kind: AgendaExceptionKind;
    startTime?: string;
    endTime?: string;
    reason?: string;
    active?: boolean;
  }): AgendaException {
    const exceptionDate = validateDateKey(input.exceptionDate.trim());
    if (!AGENDA_EXCEPTION_KINDS.has(input.kind)) throw new Error("agenda_exception_kind_invalid");
    if (input.resourceId !== undefined && !this.getAgendaResource(input.resourceId)?.active) throw new Error("agenda_resource_invalid");
    const start = input.startTime?.trim() || undefined;
    const end = input.endTime?.trim() || undefined;
    if ((start && !end) || (!start && end)) throw new Error("agenda_exception_time_invalid");
    if (start && end && timeToMinutes(end) <= timeToMinutes(start)) throw new Error("agenda_time_range_invalid");
    const timestamp = now();
    let id: number;
    if (input.id !== undefined) {
      const result = this.db
        .prepare(
          "UPDATE agenda_exceptions SET resource_id = ?, exception_date = ?, kind = ?, start_time = ?, end_time = ?, " +
          "reason = ?, active = ?, updated_at = ? WHERE id = ?",
        )
        .run(
          input.resourceId ?? null,
          exceptionDate,
          input.kind,
          input.kind === "holiday" ? null : start ?? null,
          input.kind === "holiday" ? null : end ?? null,
          (input.reason ?? "").trim().slice(0, 500),
          input.active === false ? 0 : 1,
          timestamp,
          input.id,
        );
      if (!result.changes) throw new Error("agenda_exception_not_found");
      id = input.id;
    } else {
      const result = this.db
        .prepare(
          "INSERT INTO agenda_exceptions " +
          "(resource_id, exception_date, kind, start_time, end_time, reason, active, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          input.resourceId ?? null,
          exceptionDate,
          input.kind,
          input.kind === "holiday" ? null : start ?? null,
          input.kind === "holiday" ? null : end ?? null,
          (input.reason ?? "").trim().slice(0, 500),
          input.active === false ? 0 : 1,
          timestamp,
          timestamp,
        );
      id = Number(result.lastInsertRowid);
    }
    this.audit(undefined, "agenda_exception_saved", { exceptionId: id, kind: input.kind, exceptionDate });
    return this.getAgendaException(id) as AgendaException;
  }

  public getAgendaException(id: number): AgendaException | undefined {
    const row = this.db.prepare("SELECT * FROM agenda_exceptions WHERE id = ?").get(id) as AgendaExceptionRow | undefined;
    return row ? mapAgendaException(row) : undefined;
  }

  public listAgendaExceptions(includeInactive = true): AgendaException[] {
    const sql = "SELECT * FROM agenda_exceptions" + (includeInactive ? "" : " WHERE active = 1") + " ORDER BY exception_date, id";
    return (this.db.prepare(sql).all() as AgendaExceptionRow[]).map(mapAgendaException);
  }

  public deactivateAgendaException(id: number): boolean {
    const result = this.db.prepare("UPDATE agenda_exceptions SET active = 0, updated_at = ? WHERE id = ? AND active = 1").run(now(), id);
    if (result.changes) this.audit(undefined, "agenda_exception_deactivated", { exceptionId: id });
    return result.changes > 0;
  }

  public listAvailability(query: AvailabilityQuery): AvailabilitySlot[] {
    const settings = this.getAgendaSettings();
    if (!settings.enabled) return [];
    const fromIso = normalizeIso(query.from);
    const toIso = normalizeIso(query.to);
    const fromDate = new Date(fromIso);
    const toDate = new Date(toIso);
    if (toDate <= fromDate) throw new Error("agenda_range_invalid");
    const item = query.catalogItemId === undefined ? undefined : this.getCatalogItem(query.catalogItemId);
    if (query.catalogItemId !== undefined && (!item || !item.active)) throw new Error("catalog_item_not_found");
    const resourceIds = this.resolveResourceIds(item, query.resourceIds);
    const attendeeCount = query.attendeeCount ?? 1;
    if (!Number.isInteger(attendeeCount) || attendeeCount < 1) throw new Error("agenda_attendee_count_invalid");
    const requestedDuration = query.durationMinutes ?? item?.durationMinutes;
    if (requestedDuration !== undefined && (!Number.isInteger(requestedDuration) || requestedDuration < 1 || requestedDuration > 1440)) {
      throw new Error("agenda_duration_invalid");
    }
    const boundedLimit = Math.max(1, Math.min(Math.floor(query.limit ?? 100), 100));
    const fromLocal = localDateParts(fromDate, settings.timezone).date;
    const toLocal = localDateParts(toDate, settings.timezone).date;
    const slots: AvailabilitySlot[] = [];
    const seen = new Set<string>();
    for (let dateKey = fromLocal; dateKey <= toLocal; dateKey = addDateKey(dateKey, 1)) {
      const dayOfWeek = new Date(dateKey + "T12:00:00.000Z").getUTCDay();
      const candidateResourceIds: Array<number | undefined> = resourceIds.length ? resourceIds : [undefined];
      for (const resourceId of candidateResourceIds) {
        const rules = this.getAgendaRuleRows(resourceId, dayOfWeek);
        for (const rule of rules) {
          const ruleStart = timeToMinutes(rule.start_time);
          const ruleEnd = timeToMinutes(rule.end_time);
          const duration = requestedDuration ?? rule.duration_minutes ?? settings.defaultDurationMinutes;
          if (duration > ruleEnd - ruleStart) continue;
          for (let startMinutes = ruleStart; startMinutes + duration <= ruleEnd; startMinutes += rule.interval_minutes) {
            const start = zonedDateTime(dateKey, startMinutes, settings.timezone);
            const end = new Date(start.getTime() + duration * 60_000);
            if (start < fromDate || end > toDate) continue;
            const startAt = start.toISOString();
            const endAt = end.toISOString();
            const evaluation = this.evaluateReservationSlot(startAt, endAt, resourceIds, attendeeCount);
            if (!evaluation.ok) continue;
            const key = startAt + "|" + endAt + "|" + resourceIds.join(",");
            if (seen.has(key)) continue;
            seen.add(key);
            slots.push({
              startAt,
              endAt,
              durationMinutes: duration,
              resourceIds,
              capacityRemaining: evaluation.capacityRemaining,
            });
            if (slots.length >= boundedLimit) return slots;
          }
        }
      }
    }
    return slots;
  }

  public getCatalogAgendaSnapshot(): CatalogAgendaSnapshot {
    return {
      catalog: this.listCatalogItems(true),
      settings: this.getAgendaSettings(),
      resources: this.listAgendaResources(true),
      rules: this.listAgendaRules(true),
      exceptions: this.listAgendaExceptions(true),
      reservations: this.listReservations(),
    };
  }

  public listReservations(options: { from?: string; to?: string; status?: "confirmed" | "cancelled" } = {}): Reservation[] {
    const conditions = ["1 = 1"];
    const params: Array<string | number> = [];
    if (options.from) {
      conditions.push("r.end_at > ?");
      params.push(normalizeIso(options.from));
    }
    if (options.to) {
      conditions.push("r.start_at < ?");
      params.push(normalizeIso(options.to));
    }
    if (options.status) {
      conditions.push("r.status = ?");
      params.push(options.status);
    }
    const rows = this.db
      .prepare(
        "SELECT r.*, c.name AS catalog_item_name FROM reservations r " +
        "LEFT JOIN catalog_items c ON c.id = r.catalog_item_id WHERE " + conditions.join(" AND ") +
        " ORDER BY r.start_at ASC, r.id ASC LIMIT 500",
      )
      .all(...params) as ReservationRow[];
    return rows.map((row) => mapReservation(row, this.getReservationResourceIds(row.id)));
  }

  public getReservation(id: number): Reservation | undefined {
    const row = this.db
      .prepare("SELECT r.*, c.name AS catalog_item_name FROM reservations r LEFT JOIN catalog_items c ON c.id = r.catalog_item_id WHERE r.id = ?")
      .get(id) as ReservationRow | undefined;
    return row ? mapReservation(row, this.getReservationResourceIds(id)) : undefined;
  }

  public createReservation(input: ReservationInput): Reservation {
    const customerName = input.customerName.trim().slice(0, 160);
    if (!customerName) throw new Error("reservation_customer_required");
    const attendeeCount = input.attendeeCount ?? 1;
    if (!Number.isInteger(attendeeCount) || attendeeCount < 1) throw new Error("agenda_attendee_count_invalid");
    const contactId = input.contactId?.trim() || undefined;
    const timestamp = now();
    const id = this.db.transaction(() => {
      const settings = this.getAgendaSettings();
      const item = input.catalogItemId === undefined ? undefined : this.getCatalogItem(input.catalogItemId);
      if (input.catalogItemId !== undefined && !item) throw new Error("catalog_item_not_found");
      if (item && !item.active) throw new Error("catalog_item_inactive");
      const resourceIds = this.resolveResourceIds(item, input.resourceIds);
      const duration = item?.durationMinutes ?? settings.defaultDurationMinutes;
      const window = this.reservationWindow(input.startAt, input.endAt, duration);
      if (contactId) this.ensureContact(contactId, customerName);
      this.assertContactHasNoOverlap(contactId, window.startAt, window.endAt);
      const evaluation = this.evaluateReservationSlot(window.startAt, window.endAt, resourceIds, attendeeCount);
      if (!evaluation.ok) throw new Error(evaluation.reason);
      const result = this.db
        .prepare(
          "INSERT INTO reservations " +
          "(contact_id, customer_name, catalog_item_id, start_at, end_at, attendee_count, status, notes, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)",
        )
        .run(contactId ?? null, customerName, item?.id ?? null, window.startAt, window.endAt, attendeeCount, (input.notes ?? "").trim().slice(0, 2000), timestamp, timestamp);
      const reservationId = Number(result.lastInsertRowid);
      for (const resourceId of resourceIds) {
        this.db.prepare("INSERT INTO reservation_resources (reservation_id, resource_id) VALUES (?, ?)").run(reservationId, resourceId);
      }
      return reservationId;
    }).immediate();
    this.audit(input.contactId, "reservation_created", { reservationId: id, catalogItemId: input.catalogItemId, attendeeCount });
    return this.getReservation(id) as Reservation;
  }

  public rescheduleReservation(id: number, input: {
    startAt: string;
    endAt?: string;
    catalogItemId?: number;
    resourceIds?: number[];
    attendeeCount?: number;
    notes?: string;
  }): Reservation {
    const timestamp = now();
    const updatedId = this.db.transaction(() => {
      const existing = this.db.prepare("SELECT * FROM reservations WHERE id = ?").get(id) as ReservationRow | undefined;
      if (!existing) throw new Error("reservation_not_found");
      if (existing.status !== "confirmed") throw new Error("reservation_not_active");
      const settings = this.getAgendaSettings();
      const catalogItemId = input.catalogItemId ?? existing.catalog_item_id ?? undefined;
      const item = catalogItemId === undefined ? undefined : this.getCatalogItem(catalogItemId);
      if (catalogItemId !== undefined && !item) throw new Error("catalog_item_not_found");
      const resourceIds = input.resourceIds === undefined
        ? this.getReservationResourceIds(id)
        : this.resolveResourceIds(item, input.resourceIds);
      const attendeeCount = input.attendeeCount ?? existing.attendee_count;
      if (!Number.isInteger(attendeeCount) || attendeeCount < 1) throw new Error("agenda_attendee_count_invalid");
      const duration = item?.durationMinutes ?? settings.defaultDurationMinutes;
      const window = this.reservationWindow(input.startAt, input.endAt, duration);
      this.assertContactHasNoOverlap(existing.contact_id ?? undefined, window.startAt, window.endAt, id);
      const evaluation = this.evaluateReservationSlot(window.startAt, window.endAt, resourceIds, attendeeCount, id);
      if (!evaluation.ok) throw new Error(evaluation.reason);
      this.db
        .prepare(
          "UPDATE reservations SET catalog_item_id = ?, start_at = ?, end_at = ?, attendee_count = ?, notes = ?, updated_at = ? WHERE id = ?",
        )
        .run(catalogItemId ?? null, window.startAt, window.endAt, attendeeCount, input.notes === undefined ? existing.notes : input.notes.trim().slice(0, 2000), timestamp, id);
      this.db.prepare("DELETE FROM reservation_resources WHERE reservation_id = ?").run(id);
      for (const resourceId of resourceIds) {
        this.db.prepare("INSERT INTO reservation_resources (reservation_id, resource_id) VALUES (?, ?)").run(id, resourceId);
      }
      return id;
    }).immediate();
    this.audit(undefined, "reservation_rescheduled", { reservationId: updatedId });
    return this.getReservation(updatedId) as Reservation;
  }

  public cancelReservation(id: number, reason = "cancelada pelo responsável ou cliente"): boolean {
    const result = this.db
      .prepare("UPDATE reservations SET status = 'cancelled', cancellation_reason = ?, updated_at = ? WHERE id = ? AND status = 'confirmed'")
      .run(reason.trim().slice(0, 500), now(), id);
    if (result.changes) this.audit(undefined, "reservation_cancelled", { reservationId: id });
    return result.changes > 0;
  }

  private getReservationResourceIds(reservationId: number): number[] {
    return (this.db
      .prepare("SELECT resource_id FROM reservation_resources WHERE reservation_id = ? ORDER BY resource_id")
      .all(reservationId) as Array<{ resource_id: number }>).map((item) => item.resource_id);
  }

  private resolveResourceIds(item: CatalogItem | undefined, requested: number[] | undefined): number[] {
    const resourceIds = requested === undefined ? normalizeIds(item?.resourceIds) : normalizeIds(requested);
    for (const resourceId of resourceIds) {
      const resource = this.getAgendaResource(resourceId);
      if (!resource || !resource.active) throw new Error("agenda_resource_invalid");
    }
    return resourceIds;
  }

  private getAgendaRuleRows(resourceId: number | undefined, dayOfWeek: number): AgendaRuleRow[] {
    if (resourceId === undefined) {
      return this.db
        .prepare("SELECT * FROM agenda_rules WHERE active = 1 AND resource_id IS NULL AND day_of_week = ? ORDER BY start_time, id")
        .all(dayOfWeek) as AgendaRuleRow[];
    }
    return this.db
      .prepare("SELECT * FROM agenda_rules WHERE active = 1 AND day_of_week = ? AND (resource_id = ? OR resource_id IS NULL) ORDER BY start_time, id")
      .all(dayOfWeek, resourceId) as AgendaRuleRow[];
  }

  private hasAgendaException(dateKey: string, startMinutes: number, endMinutes: number, resourceId: number | undefined): boolean {
    const rows = resourceId === undefined
      ? this.db
        .prepare("SELECT * FROM agenda_exceptions WHERE active = 1 AND exception_date = ? AND resource_id IS NULL")
        .all(dateKey) as AgendaExceptionRow[]
      : this.db
        .prepare("SELECT * FROM agenda_exceptions WHERE active = 1 AND exception_date = ? AND (resource_id = ? OR resource_id IS NULL)")
        .all(dateKey, resourceId) as AgendaExceptionRow[];
    return rows.some((row) => {
      if (row.kind === "holiday" || !row.start_time || !row.end_time) return true;
      const blockStart = timeToMinutes(row.start_time);
      const blockEnd = timeToMinutes(row.end_time);
      return startMinutes < blockEnd && endMinutes > blockStart;
    });
  }

  private usedCapacity(startAt: string, endAt: string, resourceId: number | undefined, excludeReservationId?: number): number {
    if (resourceId === undefined) {
      const row = this.db
        .prepare(
          "SELECT COALESCE(SUM(r.attendee_count), 0) AS used FROM reservations r " +
          "WHERE r.status = 'confirmed' AND r.start_at < ? AND r.end_at > ? " +
          "AND NOT EXISTS (SELECT 1 FROM reservation_resources rr WHERE rr.reservation_id = r.id)" +
          (excludeReservationId ? " AND r.id <> ?" : ""),
        )
        .get(...(excludeReservationId ? [endAt, startAt, excludeReservationId] : [endAt, startAt])) as { used: number };
      return Number(row.used ?? 0);
    }
    const row = this.db
      .prepare(
        "SELECT COALESCE(SUM(r.attendee_count), 0) AS used FROM reservations r " +
        "JOIN reservation_resources rr ON rr.reservation_id = r.id " +
        "WHERE rr.resource_id = ? AND r.status = 'confirmed' AND r.start_at < ? AND r.end_at > ?" +
        (excludeReservationId ? " AND r.id <> ?" : ""),
      )
      .get(...(excludeReservationId ? [resourceId, endAt, startAt, excludeReservationId] : [resourceId, endAt, startAt])) as { used: number };
    return Number(row.used ?? 0);
  }

  private assertContactHasNoOverlap(contactId: string | undefined, startAt: string, endAt: string, excludeReservationId?: number): void {
    if (!contactId) return;
    const row = this.db
      .prepare(
        "SELECT id FROM reservations WHERE contact_id = ? AND status = 'confirmed' AND start_at < ? AND end_at > ?" +
        (excludeReservationId ? " AND id <> ?" : "") + " LIMIT 1",
      )
      .get(...(excludeReservationId ? [contactId, endAt, startAt, excludeReservationId] : [contactId, endAt, startAt])) as { id: number } | undefined;
    if (row) throw new Error("agenda_contact_conflict");
  }

  private reservationWindow(startAtInput: string, endAtInput: string | undefined, durationMinutes: number): { startAt: string; endAt: string } {
    const startAt = normalizeIso(startAtInput);
    const endAt = endAtInput
      ? normalizeIso(endAtInput)
      : new Date(new Date(startAt).getTime() + durationMinutes * 60_000).toISOString();
    if (new Date(endAt) <= new Date(startAt)) throw new Error("agenda_range_invalid");
    return { startAt, endAt };
  }

  private evaluateReservationSlot(
    startAt: string,
    endAt: string,
    resourceIds: number[],
    attendeeCount: number,
    excludeReservationId?: number,
  ): { ok: true; capacityRemaining: number } | { ok: false; reason: string; capacityRemaining: number } {
    const settings = this.getAgendaSettings();
    if (!settings.enabled) return { ok: false, reason: "agenda_disabled", capacityRemaining: 0 };
    const startDate = new Date(startAt);
    const endDate = new Date(endAt);
    const startLocal = localDateParts(startDate, settings.timezone);
    const endLocal = localDateParts(endDate, settings.timezone);
    if (startLocal.date !== endLocal.date || endLocal.minutes <= startLocal.minutes) {
      return { ok: false, reason: "agenda_cross_day_unsupported", capacityRemaining: 0 };
    }
    const targetResourceIds: Array<number | undefined> = resourceIds.length ? resourceIds : [undefined];
    let capacityRemaining = Number.MAX_SAFE_INTEGER;
    for (const resourceId of targetResourceIds) {
      const rules = this.getAgendaRuleRows(resourceId, startLocal.dayOfWeek);
      const matchingRules = rules.filter((rule) => {
        const ruleStart = timeToMinutes(rule.start_time);
        const ruleEnd = timeToMinutes(rule.end_time);
        return startLocal.minutes >= ruleStart && endLocal.minutes <= ruleEnd;
      });
      if (!matchingRules.length) return { ok: false, reason: "agenda_outside_hours", capacityRemaining: 0 };
      if (this.hasAgendaException(startLocal.date, startLocal.minutes, endLocal.minutes, resourceId)) {
        return { ok: false, reason: "agenda_blocked", capacityRemaining: 0 };
      }
      const resourceCapacity = resourceId === undefined
        ? settings.defaultCapacity
        : (this.getAgendaResource(resourceId)?.capacity ?? 0);
      const ruleCapacities = matchingRules.map((rule) => rule.capacity).filter((value): value is number => value !== null);
      const configuredCapacity = Math.min(resourceCapacity, ...(ruleCapacities.length ? ruleCapacities : [resourceCapacity]));
      const used = this.usedCapacity(startAt, endAt, resourceId, excludeReservationId);
      const remaining = configuredCapacity - used;
      capacityRemaining = Math.min(capacityRemaining, remaining);
      if (used + attendeeCount > configuredCapacity) return { ok: false, reason: "agenda_capacity_exceeded", capacityRemaining: Math.max(0, remaining) };
    }
    if (capacityRemaining === Number.MAX_SAFE_INTEGER) capacityRemaining = settings.defaultCapacity;
    return { ok: true, capacityRemaining };
  }

  public ensureContact(contactId: string, displayName?: string, isTest = false): void {
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO contacts
          (contact_id, display_name, is_test, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(contact_id) DO UPDATE SET
           display_name = COALESCE(excluded.display_name, contacts.display_name),
           is_test = CASE WHEN excluded.is_test = 1 THEN 1 ELSE contacts.is_test END,
           updated_at = excluded.updated_at`,
      )
      .run(contactId, displayName ?? null, isTest ? 1 : 0, timestamp, timestamp);
  }

  public recordInbound(input: {
    contactId: string;
    externalEventId: string;
    content: string;
    kind: string;
    displayName?: string;
    isTest?: boolean;
    metadata?: Record<string, unknown>;
  }): { duplicate: boolean; messageId?: number } {
    const transaction = this.db.transaction(() => {
      this.ensureContact(input.contactId, input.displayName, input.isTest === true);
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO messages
            (contact_id, external_event_id, direction, kind, content, metadata_json, created_at)
           VALUES (?, ?, 'inbound', ?, ?, ?, ?)`,
        )
        .run(
          input.contactId,
          input.externalEventId,
          input.kind,
          input.content,
          JSON.stringify(input.metadata ?? {}),
          now(),
        );
      if (result.changes === 0) return { duplicate: true };
      return { duplicate: false, messageId: Number(result.lastInsertRowid) };
    });
    return transaction();
  }

  public getContact(contactId: string): ContactState {
    this.ensureContact(contactId);
    const row = this.db.prepare("SELECT * FROM contacts WHERE contact_id = ?").get(contactId) as {
      contact_id: string;
      display_name: string | null;
      is_test: number;
      paused: number;
      handoff_active: number;
      handoff_reason: string | null;
      handoff_state: HandoffState | null;
      memory_json: string;
    };
    const opportunity = this.db
      .prepare("SELECT * FROM opportunities WHERE contact_id = ?")
      .get(contactId) as
      | {
          stage: Stage;
          need: string | null;
          interest: string | null;
          objection: string | null;
          next_action: string | null;
          evidence_message_id: number | null;
        }
      | undefined;
      return {
      contactId: row.contact_id,
      displayName: row.display_name ?? undefined,
      isTest: row.is_test === 1,
      paused: row.paused === 1,
      handoffActive: row.handoff_active === 1,
      handoffReason: row.handoff_reason ?? undefined,
      handoffState: row.handoff_state ?? undefined,
      memory: parseMemory(row.memory_json),
      opportunity: opportunity
        ? {
            stage: opportunity.stage,
            need: opportunity.need ?? undefined,
            interest: opportunity.interest ?? undefined,
            objection: opportunity.objection ?? undefined,
            nextAction: opportunity.next_action ?? undefined,
            evidenceMessageId: opportunity.evidence_message_id ?? undefined,
          }
        : undefined,
    };
  }

  public getHistory(contactId: string, limit = 12): Array<{ direction: MessageDirection; content: string }> {
    return (this.db
      .prepare(
        `SELECT direction, content FROM messages
         WHERE contact_id = ? ORDER BY id DESC LIMIT ?`,
      )
      .all(contactId, limit) as Array<{ direction: MessageDirection; content: string }>).reverse();
  }

  public recordOwnerMessage(direction: MessageDirection, content: string): void {
    const clean = content.trim();
    if (!clean) return;
    this.db
      .prepare("INSERT INTO owner_messages (direction, content, created_at) VALUES (?, ?, ?)")
      .run(direction, clean.slice(0, 4000), now());
  }

  public listOwnerMessages(limit = 12): Array<{ direction: MessageDirection; content: string; createdAt: string }> {
    const rows = this.db
      .prepare(
        `SELECT direction, content, created_at
         FROM owner_messages ORDER BY id DESC LIMIT ?`,
      )
      .all(Math.max(1, Math.min(50, limit))) as Array<{
      direction: MessageDirection;
      content: string;
      created_at: string;
    }>;
    return rows.reverse().map((row) => ({
      direction: row.direction,
      content: row.content,
      createdAt: row.created_at,
    }));
  }

  public saveWhatsAppIdentityMapping(lid: string, phoneJid: string, displayName?: string): void {
    if (!/^\d+@lid$/.test(lid) || !/^\d+(?::\d+)?@s\.whatsapp\.net$/.test(phoneJid)) return;
    this.db
      .prepare(
        `INSERT INTO whatsapp_identity_map (lid, phone_jid, display_name, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(lid) DO UPDATE SET
           phone_jid = excluded.phone_jid,
           display_name = COALESCE(excluded.display_name, whatsapp_identity_map.display_name),
           updated_at = excluded.updated_at`,
      )
      .run(lid, phoneJid, displayName?.trim() || null, now());
  }

  public getWhatsAppPhoneJid(lid: string): string | undefined {
    if (!/^\d+@lid$/.test(lid)) return undefined;
    const row = this.db
      .prepare("SELECT phone_jid FROM whatsapp_identity_map WHERE lid = ?")
      .get(lid) as { phone_jid: string } | undefined;
    return row?.phone_jid;
  }

  public getWhatsAppLidJid(phoneJid: string): string | undefined {
    if (!/^\d+(?::\d+)?@s\.whatsapp\.net$/.test(phoneJid)) return undefined;
    const row = this.db
      .prepare("SELECT lid FROM whatsapp_identity_map WHERE phone_jid = ? ORDER BY updated_at DESC LIMIT 1")
      .get(phoneJid) as { lid: string } | undefined;
    return row?.lid;
  }

  public clearWhatsAppIdentityMappings(): void {
    this.db.prepare("DELETE FROM whatsapp_identity_map").run();
  }

  public getWhatsAppActivity(): { lastInboundAt?: string; lastOutboundAt?: string } {
    const inbound = this.db
      .prepare(
        `SELECT MAX(created_at) AS created_at
         FROM messages
         WHERE direction = 'inbound' AND external_event_id LIKE 'baileys:%'`,
      )
      .get() as { created_at: string | null };
    const outbound = this.db
      .prepare(
        `SELECT MAX(created_at) AS created_at
         FROM messages
         WHERE direction = 'outbound'
           AND json_extract(metadata_json, '$.channel') = 'whatsapp'
           AND json_extract(metadata_json, '$.deliveryState') = 'sent'`,
      )
      .get() as { created_at: string | null };
    return {
      lastInboundAt: inbound.created_at ?? undefined,
      lastOutboundAt: outbound.created_at ?? undefined,
    };
  }

  public listContacts(): Array<{
    contactId: string;
    displayName?: string;
    paused: boolean;
    handoffActive: boolean;
    handoffState?: HandoffState;
    stage?: Stage;
    need?: string;
    messageCount: number;
    lastMessageAt?: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT c.contact_id, c.display_name, c.paused, c.handoff_active, c.handoff_state,
                o.stage, o.need,
                COUNT(m.id) AS message_count, MAX(m.created_at) AS last_message_at
         FROM contacts c
         LEFT JOIN opportunities o ON o.contact_id = c.contact_id
         LEFT JOIN messages m ON m.contact_id = c.contact_id
         WHERE c.is_test = 0
         GROUP BY c.contact_id
         ORDER BY COALESCE(last_message_at, c.updated_at) DESC`,
      )
      .all() as Array<{
      contact_id: string;
      display_name: string | null;
      paused: number;
      handoff_active: number;
      handoff_state: HandoffState | null;
      stage: Stage | null;
      need: string | null;
      message_count: number;
      last_message_at: string | null;
    }>;
    return rows.map((row) => ({
      contactId: row.contact_id,
      displayName: row.display_name ?? undefined,
      paused: row.paused === 1,
      handoffActive: row.handoff_active === 1,
      handoffState: row.handoff_state ?? undefined,
      stage: row.stage ?? undefined,
      need: row.need ?? undefined,
      messageCount: row.message_count,
      lastMessageAt: row.last_message_at ?? undefined,
    }));
  }

  public listMessages(contactId: string): Array<{
    id: number;
    direction: MessageDirection;
    kind: string;
    content: string;
    metadata: Record<string, unknown>;
    createdAt: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, direction, kind, content, metadata_json, created_at
         FROM messages WHERE contact_id = ? ORDER BY id ASC`,
      )
      .all(contactId) as Array<{
      id: number;
      direction: MessageDirection;
      kind: string;
      content: string;
      metadata_json: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      direction: row.direction,
      kind: row.kind,
      content: row.content,
      metadata: JSON.parse(row.metadata_json || "{}"),
      createdAt: row.created_at,
    }));
  }

  public listOpportunities(): Array<Opportunity & { contactId: string; updatedAt: string }> {
    const rows = this.db
      .prepare(
        "SELECT * FROM opportunities WHERE contact_id IN (SELECT contact_id FROM contacts WHERE is_test = 0) ORDER BY updated_at DESC",
      )
      .all() as Array<{
      contact_id: string;
      stage: Stage;
      need: string | null;
      interest: string | null;
      objection: string | null;
      next_action: string | null;
      evidence_message_id: number | null;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      contactId: row.contact_id,
      stage: row.stage,
      need: row.need ?? undefined,
      interest: row.interest ?? undefined,
      objection: row.objection ?? undefined,
      nextAction: row.next_action ?? undefined,
      evidenceMessageId: row.evidence_message_id ?? undefined,
      updatedAt: row.updated_at,
    }));
  }

  public listPendingItems(): Array<{
    id: number;
    contactId: string;
    kind: string;
    content: string;
    dueAt?: string;
    status: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, contact_id, kind, content, due_at, status
         FROM pending_items
         WHERE status = 'open'
           AND contact_id IN (SELECT contact_id FROM contacts WHERE is_test = 0)
         ORDER BY due_at IS NULL, due_at ASC, id ASC`,
      )
      .all() as Array<{
      id: number;
      contact_id: string;
      kind: string;
      content: string;
      due_at: string | null;
      status: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      contactId: row.contact_id,
      kind: row.kind,
      content: row.content,
      dueAt: row.due_at ?? undefined,
      status: row.status,
    }));
  }

  public listOutbox(): Array<{
    id: number;
    contactId: string;
    content: string;
    status: string;
    deliveryState: string;
    attempts: number;
    idempotencyKey: string;
    lastError?: string;
    updatedAt: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, contact_id, content, status, delivery_state, attempts, idempotency_key, last_error, updated_at
         FROM outbox
         WHERE contact_id IN (SELECT contact_id FROM contacts WHERE is_test = 0)
         ORDER BY id DESC LIMIT 100`,
      )
      .all() as Array<{
      id: number;
      contact_id: string;
      content: string;
      status: string;
      delivery_state: string;
      attempts: number;
      idempotency_key: string;
      last_error: string | null;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      contactId: row.contact_id,
      content: row.content,
      status: row.status,
      deliveryState: row.delivery_state,
      attempts: row.attempts,
      idempotencyKey: row.idempotency_key,
      lastError: row.last_error ?? undefined,
      updatedAt: row.updated_at,
    }));
  }

  public getOutboxEntry(outboxId: number): {
    id: number;
    contactId: string;
    kind: string;
    content: string;
    status: string;
    deliveryState?: string;
    lastError?: string;
  } | undefined {
    const row = this.db
      .prepare("SELECT id, contact_id, kind, content, status, delivery_state, last_error FROM outbox WHERE id = ?")
      .get(outboxId) as {
      id: number;
      contact_id: string;
      kind: string;
      content: string;
      status: string;
      delivery_state: string;
      last_error: string | null;
    } | undefined;
    return row
      ? {
          id: row.id,
          contactId: row.contact_id,
          kind: row.kind,
          content: row.content,
          status: row.status,
          deliveryState: row.delivery_state,
          lastError: row.last_error ?? undefined,
        }
      : undefined;
  }

  public isApplicationOutbound(contactId: string, externalMessageId: string | undefined, content: string): boolean {
    const recent = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const row = this.db
      .prepare(
        `SELECT id FROM outbox
         WHERE contact_id = ? AND (
           (? IS NOT NULL AND external_message_id = ?) OR
           (status IN ('pending', 'sent') AND content = ? AND created_at >= ?)
         ) LIMIT 1`,
      )
      .get(contactId, externalMessageId ?? null, externalMessageId ?? null, content, recent) as
      | { id: number }
      | undefined;
    return Boolean(row);
  }

  public recordHumanOutbound(input: {
    contactId: string;
    externalEventId: string;
    content: string;
    metadata?: Record<string, unknown>;
  }): { duplicate: boolean; messageId?: number } {
    const transaction = this.db.transaction(() => {
      this.ensureContact(input.contactId);
      const result = this.db
        .prepare(
          `INSERT OR IGNORE INTO messages
            (contact_id, external_event_id, direction, kind, content, metadata_json, created_at)
           VALUES (?, ?, 'outbound', 'human_outbound', ?, ?, ?)`,
        )
        .run(
          input.contactId,
          input.externalEventId,
          input.content,
          JSON.stringify(input.metadata ?? {}),
          now(),
        );
      if (result.changes === 0) return { duplicate: true };
      return { duplicate: false, messageId: Number(result.lastInsertRowid) };
    });
    return transaction();
  }

  public markOutboundFailed(outboxId: number, error: string): void {
    this.db
      .prepare(
        `UPDATE outbox
         SET status = 'failed', delivery_state = 'failed', attempts = attempts + 1, last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(error.slice(0, 500), now(), outboxId);
    this.db
      .prepare(
        `UPDATE messages SET metadata_json = json_set(metadata_json, '$.deliveryState', 'failed', '$.error', ?)
         WHERE external_event_id = (SELECT idempotency_key FROM outbox WHERE id = ?)`,
      )
      .run(error.slice(0, 500), outboxId);
  }

  public markOutboundAwaitingSend(outboxId: number): void {
    this.db
      .prepare("UPDATE outbox SET delivery_state = 'pending', updated_at = ? WHERE id = ? AND status = 'pending'")
      .run(now(), outboxId);
    this.db
      .prepare(
        `UPDATE messages SET metadata_json = json_set(metadata_json, '$.deliveryState', 'pending')
         WHERE external_event_id = (SELECT idempotency_key FROM outbox WHERE id = ?)`,
      )
      .run(outboxId);
  }

  public updateOutboundDelivery(
    externalMessageId: string,
    state: "sent" | "delivered" | "failed",
    whatsappStatus: string,
  ): string | undefined {
    const row = this.db
      .prepare("SELECT id, contact_id, idempotency_key FROM outbox WHERE external_message_id = ?")
      .get(externalMessageId) as { id: number; contact_id: string; idempotency_key: string } | undefined;
    if (!row) return undefined;
    const error = state === "failed" ? `whatsapp_status_${whatsappStatus}` : null;
    this.db
      .prepare(
        `UPDATE outbox
         SET status = CASE WHEN ? = 'failed' THEN 'failed' ELSE status END,
             delivery_state = ?, last_error = COALESCE(?, last_error), updated_at = ?
         WHERE id = ?`,
      )
      .run(state, state, error, now(), row.id);
    this.db
      .prepare(
        `UPDATE messages
         SET metadata_json = json_set(
           metadata_json,
           '$.deliveryState', ?,
           '$.whatsappStatus', ?,
           '$.deliveryConfirmedAt', ?
         )
         WHERE external_event_id = ?`,
      )
      .run(state, whatsappStatus, now(), row.idempotency_key);
    return row.contact_id;
  }

  public upsertProspectingTarget(input: {
    contactId: string;
    displayName?: string;
    message: string;
    consent?: ProspectingConsent;
  }): ProspectingTarget {
    this.ensureContact(input.contactId, input.displayName);
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO prospecting_targets
          (contact_id, display_name, message, consent, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ready', ?, ?)
         ON CONFLICT(contact_id) DO UPDATE SET
           display_name = COALESCE(excluded.display_name, prospecting_targets.display_name),
           message = excluded.message,
           consent = excluded.consent,
           status = CASE WHEN excluded.consent = 'opted_out' THEN 'paused' ELSE 'ready' END,
           last_error = NULL,
           updated_at = excluded.updated_at`,
      )
      .run(input.contactId, input.displayName ?? null, input.message.trim(), input.consent ?? "authorized", timestamp, timestamp);
    return this.getProspectingTarget(input.contactId) as ProspectingTarget;
  }

  public getProspectingTarget(targetIdOrContactId: number | string): ProspectingTarget | undefined {
    const row = typeof targetIdOrContactId === "number"
      ? this.db.prepare("SELECT * FROM prospecting_targets WHERE id = ?").get(targetIdOrContactId)
      : this.db.prepare("SELECT * FROM prospecting_targets WHERE contact_id = ?").get(targetIdOrContactId);
    const item = row as {
      id: number;
      contact_id: string;
      display_name: string | null;
      message: string;
      consent: ProspectingConsent;
      status: ProspectingStatus;
      attempts: number;
      last_attempt_at: string | null;
      next_allowed_at: string | null;
      last_error: string | null;
      created_at: string;
      updated_at: string;
    } | undefined;
    return item ? this.mapProspectingTarget(item) : undefined;
  }

  public listProspectingTargets(): ProspectingTarget[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM prospecting_targets WHERE contact_id IN (SELECT contact_id FROM contacts WHERE is_test = 0) ORDER BY updated_at DESC",
      )
      .all() as Array<{
      id: number;
      contact_id: string;
      display_name: string | null;
      message: string;
      consent: ProspectingConsent;
      status: ProspectingStatus;
      attempts: number;
      last_attempt_at: string | null;
      next_allowed_at: string | null;
      last_error: string | null;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => this.mapProspectingTarget(row));
  }

  public markProspectingAttempt(
    targetId: number,
    input: { status: ProspectingStatus; nextAllowedAt?: string; error?: string },
  ): void {
    this.db
      .prepare(
        `UPDATE prospecting_targets SET status = ?, attempts = attempts + 1,
          last_attempt_at = ?, next_allowed_at = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.status, now(), input.nextAllowedAt ?? null, input.error?.slice(0, 500) ?? null, now(), targetId);
  }

  public markProspectingReplied(contactId: string): void {
    const timestamp = now();
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE prospecting_targets SET status = 'replied', last_error = NULL, updated_at = ?
           WHERE contact_id = ? AND consent = 'authorized'`,
        )
        .run(timestamp, contactId);
      this.db
        .prepare(
          `UPDATE prospecting_queue_items
           SET queue_status = 'skipped', reason = 'contact_replied', processed_at = ?, updated_at = ?
           WHERE target_id IN (SELECT id FROM prospecting_targets WHERE contact_id = ?)
             AND queue_status IN ('pending', 'processing')`,
        )
        .run(timestamp, timestamp, contactId);
    });
    transaction();
  }

  public markProspectingDelivered(contactId: string, status: "sent" | "failed", error?: string): void {
    this.db
      .prepare(
        `UPDATE prospecting_targets
         SET status = ?, last_error = ?, next_allowed_at = CASE WHEN ? = 'failed' THEN NULL ELSE next_allowed_at END, updated_at = ?
         WHERE contact_id = ?`,
      )
      .run(status, error?.slice(0, 500) ?? null, status, now(), contactId);
  }

  public optOutProspecting(contactId: string): void {
    const timestamp = now();
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE prospecting_targets SET consent = 'opted_out', status = 'paused', updated_at = ? WHERE contact_id = ?`,
        )
        .run(timestamp, contactId);
      this.db
        .prepare(
          `UPDATE prospecting_queue_items
           SET queue_status = 'skipped', reason = 'opted_out', processed_at = ?, updated_at = ?
           WHERE target_id IN (SELECT id FROM prospecting_targets WHERE contact_id = ?)
             AND queue_status IN ('pending', 'processing')`,
        )
        .run(timestamp, timestamp, contactId);
    });
    transaction();
  }

  private getProspectingQueueConfig(): {
    state: ProspectingQueueState;
    interval_minutes: number;
    next_run_at: string | null;
    last_run_at: string | null;
    started_at: string | null;
    paused_at: string | null;
    last_reason: string | null;
    updated_at: string;
  } {
    let row = this.db.prepare("SELECT * FROM prospecting_queue_config WHERE id = 1").get() as {
      state: ProspectingQueueState;
      interval_minutes: number;
      next_run_at: string | null;
      last_run_at: string | null;
      started_at: string | null;
      paused_at: string | null;
      last_reason: string | null;
      updated_at: string;
    } | undefined;
    if (!row) {
      this.db
        .prepare(
          "INSERT INTO prospecting_queue_config (id, state, interval_minutes, updated_at) VALUES (1, 'idle', 15, ?)",
        )
        .run(now());
      row = this.db.prepare("SELECT * FROM prospecting_queue_config WHERE id = 1").get() as typeof row;
    }
    return row as NonNullable<typeof row>;
  }

  private validateProspectingInterval(value: number): number {
    if (!Number.isInteger(value) || value < 1 || value > 1440) throw new Error("prospecting_interval_invalid");
    return value;
  }

  public getProspectingDailyMetrics(reference = new Date()): {
    timezone: string;
    localDate: string;
    attemptsToday: number;
    dailyLimit: number;
    nextResetAt: string;
  } {
    const timezone = this.getAgendaSettings().timezone;
    const bounds = prospectingDayBounds(reference, timezone);
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM outbox WHERE kind = 'prospecting' AND created_at >= ? AND created_at < ?",
      )
      .get(bounds.start, bounds.end) as { count: number };
    return {
      timezone,
      localDate: bounds.localDate,
      attemptsToday: row.count,
      dailyLimit: 30,
      nextResetAt: bounds.end,
    };
  }

  public getProspectingQueueSnapshot(): ProspectingQueueSnapshot {
    const config = this.getProspectingQueueConfig();
    const metrics = this.getProspectingDailyMetrics();
    const items = this.listProspectingQueueItems();
    return {
      state: config.state,
      intervalMinutes: config.interval_minutes,
      timezone: metrics.timezone,
      dailyLimit: metrics.dailyLimit,
      approachesToday: metrics.attemptsToday,
      nextResetAt: metrics.nextResetAt,
      pendingCount: items.filter((item) => item.queueStatus === "pending" || item.queueStatus === "processing").length,
      nextRunAt: config.next_run_at ?? undefined,
      lastRunAt: config.last_run_at ?? undefined,
      lastReason: config.last_reason ?? undefined,
      items,
    };
  }

  public queueProspectingTargets(targetIds: number[]): {
    queued: number[];
    ignored: Array<{ targetId: number; contactId?: string; reason: string }>;
  } {
    const queued: number[] = [];
    const ignored: Array<{ targetId: number; contactId?: string; reason: string }> = [];
    const timestamp = now();
    const transaction = this.db.transaction(() => {
      for (const targetId of [...new Set(targetIds)].filter((value) => Number.isInteger(value) && value > 0).slice(0, 500)) {
        const target = this.db
          .prepare(
            `SELECT pt.id, pt.contact_id, pt.consent, c.is_test
             FROM prospecting_targets pt
             JOIN contacts c ON c.contact_id = pt.contact_id
             WHERE pt.id = ?`,
          )
          .get(targetId) as { id: number; contact_id: string; consent: ProspectingConsent; is_test: number } | undefined;
        if (!target) {
          ignored.push({ targetId, reason: "target_not_found" });
          continue;
        }
        if (target.is_test === 1) {
          ignored.push({ targetId, contactId: target.contact_id, reason: "test_contact" });
          continue;
        }
        if (target.contact_id.endsWith("@g.us") || target.contact_id === "status@broadcast" || target.contact_id.endsWith("@broadcast")) {
          ignored.push({ targetId, contactId: target.contact_id, reason: "group_or_broadcast" });
          continue;
        }
        if (target.consent !== "authorized") {
          ignored.push({ targetId, contactId: target.contact_id, reason: "consent_not_authorized" });
          continue;
        }
        const existing = this.db
          .prepare("SELECT queue_status FROM prospecting_queue_items WHERE target_id = ?")
          .get(targetId) as { queue_status: ProspectingQueueItemStatus } | undefined;
        if (existing?.queue_status === "pending" || existing?.queue_status === "processing") {
          ignored.push({
            targetId,
            contactId: target.contact_id,
            reason: existing.queue_status === "processing" ? "already_processing" : "already_queued",
          });
          continue;
        }
        this.db
          .prepare(
            `INSERT INTO prospecting_queue_items
              (target_id, queue_status, reason, outbox_id, queued_at, processed_at, updated_at)
             VALUES (?, 'pending', NULL, NULL, ?, NULL, ?)
             ON CONFLICT(target_id) DO UPDATE SET
               queue_status = 'pending', reason = NULL, outbox_id = NULL,
               queued_at = excluded.queued_at, processed_at = NULL, updated_at = excluded.updated_at`,
          )
          .run(targetId, timestamp, timestamp);
        queued.push(targetId);
      }
    });
    transaction();
    return { queued, ignored };
  }

  public startProspectingQueue(intervalMinutes?: number): void {
    const current = this.getProspectingQueueConfig();
    const interval = this.validateProspectingInterval(intervalMinutes ?? current.interval_minutes);
    const timestamp = now();
    this.db
      .prepare(
        `UPDATE prospecting_queue_config
         SET state = 'running', interval_minutes = ?, next_run_at = NULL,
             started_at = ?, paused_at = NULL, last_reason = NULL, updated_at = ?
         WHERE id = 1`,
      )
      .run(interval, timestamp, timestamp);
    this.audit(undefined, "prospecting_queue_started", { intervalMinutes: interval });
  }

  public pauseProspectingQueue(reason = "paused_by_owner"): void {
    const timestamp = now();
    this.db
      .prepare(
        `UPDATE prospecting_queue_config
         SET state = 'paused', next_run_at = NULL, paused_at = ?, last_reason = ?, updated_at = ?
         WHERE id = 1`,
      )
      .run(timestamp, reason, timestamp);
    this.audit(undefined, "prospecting_queue_paused", { reason });
  }

  public cancelProspectingQueue(reason = "cancelled_by_owner"): void {
    const timestamp = now();
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE prospecting_queue_config
           SET state = 'cancelled', next_run_at = NULL, paused_at = ?, last_reason = ?, updated_at = ?
           WHERE id = 1`,
        )
        .run(timestamp, reason, timestamp);
      this.db
        .prepare(
          `UPDATE prospecting_queue_items
           SET queue_status = 'cancelled', reason = ?, processed_at = COALESCE(processed_at, ?), updated_at = ?
           WHERE queue_status IN ('pending', 'processing')`,
        )
        .run(reason, timestamp, timestamp);
    });
    transaction();
    this.audit(undefined, "prospecting_queue_cancelled", { reason });
  }

  public setProspectingQueueWaiting(nextRunAt: string | null, reason?: string): void {
    this.db
      .prepare(
        `UPDATE prospecting_queue_config
         SET next_run_at = ?, last_reason = ?, updated_at = ?
         WHERE id = 1 AND state = 'running'`,
      )
      .run(nextRunAt, reason ?? null, now());
  }

  public finishProspectingQueue(reason = "completed"): void {
    this.db
      .prepare(
        `UPDATE prospecting_queue_config
         SET state = 'idle', next_run_at = NULL, last_run_at = ?, last_reason = ?, updated_at = ?
         WHERE id = 1`,
      )
      .run(now(), reason, now());
  }

  public markProspectingQueueItemProcessing(targetId: number, outboxId: number): void {
    this.db
      .prepare(
        `UPDATE prospecting_queue_items
         SET queue_status = 'processing', outbox_id = ?, reason = NULL, updated_at = ?
         WHERE target_id = ? AND queue_status = 'pending'`,
      )
      .run(outboxId, now(), targetId);
  }

  public resetProspectingQueueItemPending(targetId: number, outboxId?: number): void {
    this.db
      .prepare(
        `UPDATE prospecting_queue_items
         SET queue_status = 'pending', outbox_id = COALESCE(?, outbox_id), reason = NULL, updated_at = ?
         WHERE target_id = ? AND queue_status = 'processing'`,
      )
      .run(outboxId ?? null, now(), targetId);
  }

  public completeProspectingQueueItem(
    targetId: number,
    status: Exclude<ProspectingQueueItemStatus, "pending" | "processing">,
    reason?: string,
  ): void {
    this.db
      .prepare(
        `UPDATE prospecting_queue_items
         SET queue_status = ?, reason = ?, processed_at = COALESCE(processed_at, ?), updated_at = ?
         WHERE target_id = ? AND queue_status IN ('pending', 'processing')`,
      )
      .run(status, reason?.slice(0, 500) ?? null, now(), now(), targetId);
  }

  public getNextProspectingQueueItem(): ProspectingQueueItem | undefined {
    const row = this.db
      .prepare(
        `SELECT qi.target_id, qi.queue_status, qi.reason, qi.outbox_id, qi.queued_at, qi.processed_at, qi.updated_at,
                pt.contact_id, pt.display_name, pt.message, pt.consent, pt.status AS target_status
         FROM prospecting_queue_items qi
         JOIN prospecting_targets pt ON pt.id = qi.target_id
         JOIN contacts c ON c.contact_id = pt.contact_id
         WHERE c.is_test = 0 AND qi.queue_status IN ('pending', 'processing')
         ORDER BY CASE qi.queue_status WHEN 'processing' THEN 0 ELSE 1 END, qi.queued_at, qi.target_id
         LIMIT 1`,
      )
      .get() as ProspectingQueueItemRow | undefined;
    return row ? this.mapProspectingQueueItem(row) : undefined;
  }

  public listProspectingQueueItems(): ProspectingQueueItem[] {
    const rows = this.db
      .prepare(
        `SELECT qi.target_id, qi.queue_status, qi.reason, qi.outbox_id, qi.queued_at, qi.processed_at, qi.updated_at,
                pt.contact_id, pt.display_name, pt.message, pt.consent, pt.status AS target_status
         FROM prospecting_queue_items qi
         JOIN prospecting_targets pt ON pt.id = qi.target_id
         JOIN contacts c ON c.contact_id = pt.contact_id
         WHERE c.is_test = 0
         ORDER BY qi.queued_at, qi.target_id`,
      )
      .all() as ProspectingQueueItemRow[];
    return rows.map((row) => this.mapProspectingQueueItem(row));
  }

  public enqueueOwnerNotification(input: {
    contactId: string;
    idempotencyKey: string;
    kind: OwnerNotificationKind;
    notification: OpportunityNotification;
  }): { duplicate: boolean; id?: number } {
    this.ensureContact(input.contactId);
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO owner_notifications
          (idempotency_key, contact_id, kind, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(input.idempotencyKey, input.contactId, input.kind, JSON.stringify(input.notification), now(), now());
    return result.changes === 0
      ? { duplicate: true }
      : { duplicate: false, id: Number(result.lastInsertRowid) };
  }

  public listPendingOwnerNotifications(): Array<{ id: number; idempotencyKey: string; notification: OpportunityNotification; attempts: number }> {
    const rows = this.db
      .prepare(
        `SELECT id, idempotency_key, kind, payload_json, attempts FROM owner_notifications
         WHERE status = 'pending' AND kind IN ('opportunity_ready', 'document_received')
           AND contact_id IN (SELECT contact_id FROM contacts WHERE is_test = 0)
         ORDER BY id ASC LIMIT 100`,
      )
      .all() as Array<{ id: number; idempotency_key: string; kind: OwnerNotificationKind; payload_json: string; attempts: number }>;
    return rows.map((row) => {
      const notification = JSON.parse(row.payload_json) as Partial<OpportunityNotification>;
      return {
        id: row.id,
        idempotencyKey: row.idempotency_key,
        notification: { ...notification, kind: row.kind } as OpportunityNotification,
        attempts: row.attempts,
      };
    });
  }

  public markOwnerNotificationSent(id: number): void {
    this.db
      .prepare("UPDATE owner_notifications SET status = 'sent', updated_at = ? WHERE id = ?")
      .run(now(), id);
  }

  public markOwnerNotificationFailed(id: number, error: string): void {
    this.db
      .prepare(
        `UPDATE owner_notifications SET status = 'pending', attempts = attempts + 1,
          last_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(error.slice(0, 500), now(), id);
  }

  private mapProspectingQueueItem(row: ProspectingQueueItemRow): ProspectingQueueItem {
    return {
      targetId: row.target_id,
      contactId: row.contact_id,
      displayName: row.display_name ?? undefined,
      message: row.message,
      consent: row.consent,
      targetStatus: row.target_status,
      queueStatus: row.queue_status,
      reason: row.reason ?? undefined,
      outboxId: row.outbox_id ?? undefined,
      queuedAt: row.queued_at,
      processedAt: row.processed_at ?? undefined,
      updatedAt: row.updated_at,
    };
  }

  private mapProspectingTarget(row: {
    id: number;
    contact_id: string;
    display_name: string | null;
    message: string;
    consent: ProspectingConsent;
    status: ProspectingStatus;
    attempts: number;
    last_attempt_at: string | null;
    next_allowed_at: string | null;
    last_error: string | null;
    created_at: string;
    updated_at: string;
  }): ProspectingTarget {
    return {
      id: row.id,
      contactId: row.contact_id,
      displayName: row.display_name ?? undefined,
      message: row.message,
      consent: row.consent,
      status: row.status,
      attempts: row.attempts,
      lastAttemptAt: row.last_attempt_at ?? undefined,
      nextAllowedAt: row.next_allowed_at ?? undefined,
      lastError: row.last_error ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public mergeMemory(contactId: string, updates: Partial<ContactMemory>): void {
    const current = this.getContact(contactId).memory;
    const merged: ContactMemory = {
      ...current,
      ...Object.fromEntries(
        Object.entries(updates).filter(([, value]) => value !== undefined && value !== null && value !== ""),
      ),
      products: uniqueStrings([...(current.products ?? []), ...(updates.products ?? [])]),
      preferences: uniqueStrings([...(current.preferences ?? []), ...(updates.preferences ?? [])]),
      commitments: uniqueStrings([...(current.commitments ?? []), ...(updates.commitments ?? [])]),
      notes: uniqueStrings([...(current.notes ?? []), ...(updates.notes ?? [])]),
      argumentsPresented: uniqueStrings([...(current.argumentsPresented ?? []), ...(updates.argumentsPresented ?? [])]),
      conditionsDiscussed: uniqueStrings([...(current.conditionsDiscussed ?? []), ...(updates.conditionsDiscussed ?? [])]),
      purchaseIntent: current.purchaseIntent === true || updates.purchaseIntent === true,
    };
    this.db
      .prepare("UPDATE contacts SET memory_json = ?, updated_at = ? WHERE contact_id = ?")
      .run(JSON.stringify(merged), now(), contactId);
  }

  public saveOpportunity(contactId: string, opportunity: Opportunity): void {
    this.db
      .prepare(
        `INSERT INTO opportunities
          (contact_id, stage, need, interest, objection, next_action, evidence_message_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(contact_id) DO UPDATE SET
           stage = excluded.stage,
           need = COALESCE(excluded.need, opportunities.need),
           interest = COALESCE(excluded.interest, opportunities.interest),
           objection = COALESCE(excluded.objection, opportunities.objection),
           next_action = COALESCE(excluded.next_action, opportunities.next_action),
           evidence_message_id = COALESCE(excluded.evidence_message_id, opportunities.evidence_message_id),
           updated_at = excluded.updated_at`,
      )
      .run(
        contactId,
        opportunity.stage,
        opportunity.need ?? null,
        opportunity.interest ?? null,
        opportunity.objection ?? null,
        opportunity.nextAction ?? null,
        opportunity.evidenceMessageId ?? null,
        now(),
        now(),
      );
  }

  public setPaused(contactId: string, paused: boolean): void {
    this.ensureContact(contactId);
    this.db
      .prepare("UPDATE contacts SET paused = ?, updated_at = ? WHERE contact_id = ?")
      .run(paused ? 1 : 0, now(), contactId);
    this.audit(contactId, paused ? "contact_paused" : "contact_resumed");
  }

  public setGlobalPaused(paused: boolean): void {
    this.db
      .prepare(
        `INSERT INTO runtime_control (id, paused, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET paused = excluded.paused, updated_at = excluded.updated_at`,
      )
      .run(paused ? 1 : 0, now());
    this.audit(undefined, paused ? "global_paused" : "global_resumed");
  }

  public isGlobalPaused(): boolean {
    const row = this.db.prepare("SELECT paused FROM runtime_control WHERE id = 1").get() as
      | { paused: number }
      | undefined;
    return row?.paused === 1;
  }

  public createHandoff(
    contactId: string,
    reason: string,
    summary: string,
    state: HandoffState = "awaiting_responsible",
  ): void {
    const timestamp = now();
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO handoffs (contact_id, reason, summary, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(contactId, reason, summary, timestamp);
      this.db
        .prepare(
          `UPDATE contacts
           SET handoff_active = 1, handoff_state = ?, handoff_reason = ?,
               paused = CASE WHEN ? = 'human_assumed' THEN 1 ELSE 0 END,
               handoff_at = ?, updated_at = ?
           WHERE contact_id = ?`,
        )
        .run(state, reason, state, timestamp, timestamp, contactId);
      this.audit(contactId, "handoff_created", { reason });
    });
    transaction();
  }

  public assumeContact(
    contactId: string,
    reason = "operator_assumed",
    summary = "Atendimento assumido manualmente pelo operador.",
  ): void {
    this.ensureContact(contactId);
    const contact = this.getContact(contactId);
    if (contact.handoffActive) {
      this.db
        .prepare(
          `UPDATE contacts
           SET handoff_state = 'human_assumed', paused = 1, updated_at = ?
           WHERE contact_id = ?`,
        )
        .run(now(), contactId);
      this.audit(contactId, "handoff_human_assumed", { reason });
      return;
    }
    this.createHandoff(contactId, reason, summary, "human_assumed");
  }

  public resolveHandoff(contactId: string): void {
    const timestamp = now();
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE handoffs SET status = 'resolved', resolved_at = ?
           WHERE contact_id = ? AND status = 'open'`,
        )
        .run(timestamp, contactId);
      this.db
        .prepare(
          `UPDATE contacts SET handoff_active = 0, handoff_reason = NULL, updated_at = ?
           WHERE contact_id = ?`,
        )
        .run(timestamp, contactId);
      this.db
        .prepare("UPDATE contacts SET handoff_state = NULL WHERE contact_id = ?")
        .run(contactId);
      this.audit(contactId, "handoff_returned_to_secretary");
    });
    transaction();
  }

  public enqueueOutbound(input: {
    contactId: string;
    idempotencyKey: string;
    content: string;
    kind?: string;
  }): { duplicate: boolean; outboxId?: number; messageId?: number } {
    const transaction = this.db.transaction(() => {
      const timestamp = now();
      const outbox = this.db
        .prepare(
          `INSERT OR IGNORE INTO outbox
            (idempotency_key, contact_id, kind, content, delivery_state, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'generated', ?, ?)`,
        )
        .run(
          input.idempotencyKey,
          input.contactId,
          input.kind ?? "text",
          input.content,
          timestamp,
          timestamp,
        );
      if (outbox.changes === 0) return { duplicate: true };
      const message = this.db
        .prepare(
          `INSERT INTO messages
            (contact_id, external_event_id, direction, kind, content, metadata_json, created_at)
           VALUES (?, ?, 'outbound', ?, ?, ?, ?)`,
        )
        .run(
          input.contactId,
          input.idempotencyKey,
          input.kind ?? "text",
          input.content,
          JSON.stringify({ deliveryState: "generated" }),
          timestamp,
        );
      return {
        duplicate: false,
        outboxId: Number(outbox.lastInsertRowid),
        messageId: Number(message.lastInsertRowid),
      };
    });
    return transaction();
  }

  public enqueueProspectingOutbound(input: {
    contactId: string;
    idempotencyKey: string;
    content: string;
    dayStart: string;
    dayEnd: string;
    dailyLimit?: number;
  }): { duplicate: boolean; dailyLimitReached?: boolean; attemptsToday: number; outboxId?: number; messageId?: number } {
    const transaction = this.db.transaction(() => {
      this.ensureContact(input.contactId);
      const existing = this.db
        .prepare("SELECT id FROM outbox WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as { id: number } | undefined;
      const dailyLimit = input.dailyLimit ?? 30;
      if (existing) {
        const message = this.db
          .prepare("SELECT id FROM messages WHERE external_event_id = ? AND direction = 'outbound'")
          .get(input.idempotencyKey) as { id: number } | undefined;
        const attemptsToday = this.db
          .prepare(
            "SELECT COUNT(*) AS count FROM outbox WHERE kind = 'prospecting' AND created_at >= ? AND created_at < ?",
          )
          .get(input.dayStart, input.dayEnd) as { count: number };
        return {
          duplicate: true,
          attemptsToday: attemptsToday.count,
          outboxId: existing.id,
          messageId: message?.id,
        };
      }
      const attempts = this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM outbox WHERE kind = 'prospecting' AND created_at >= ? AND created_at < ?",
        )
        .get(input.dayStart, input.dayEnd) as { count: number };
      if (attempts.count >= dailyLimit) {
        return { duplicate: false, dailyLimitReached: true, attemptsToday: attempts.count };
      }
      const timestamp = now();
      const outbox = this.db
        .prepare(
          `INSERT INTO outbox
            (idempotency_key, contact_id, kind, content, delivery_state, created_at, updated_at)
           VALUES (?, ?, 'prospecting', ?, 'generated', ?, ?)`,
        )
        .run(input.idempotencyKey, input.contactId, input.content, timestamp, timestamp);
      const message = this.db
        .prepare(
          `INSERT INTO messages
            (contact_id, external_event_id, direction, kind, content, metadata_json, created_at)
           VALUES (?, ?, 'outbound', 'prospecting', ?, ?, ?)`,
        )
        .run(
          input.contactId,
          input.idempotencyKey,
          input.content,
          JSON.stringify({ deliveryState: "generated" }),
          timestamp,
        );
      return {
        duplicate: false,
        attemptsToday: attempts.count + 1,
        outboxId: Number(outbox.lastInsertRowid),
        messageId: Number(message.lastInsertRowid),
      };
    });
    return transaction();
  }

  public markOutboundSent(outboxId: number, externalMessageId?: string, channel = "whatsapp"): void {
    this.db
      .prepare(
        `UPDATE outbox SET status = 'sent', delivery_state = 'sent', external_message_id = ?, updated_at = ? WHERE id = ?`,
      )
      .run(externalMessageId ?? null, now(), outboxId);
    this.db
      .prepare(
        `UPDATE messages SET metadata_json = json_set(metadata_json, '$.deliveryState', 'sent', '$.externalMessageId', ?, '$.channel', ?)
         WHERE external_event_id = (SELECT idempotency_key FROM outbox WHERE id = ?)`,
      )
      .run(externalMessageId ?? null, channel, outboxId);
  }

  public addPendingItem(input: { contactId: string; content: string; kind?: string; dueAt?: string }): number {
    this.ensureContact(input.contactId);
    const timestamp = now();
    const result = this.db
      .prepare(
        `INSERT INTO pending_items (contact_id, kind, content, due_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(
        input.contactId,
        input.kind ?? "owner_request",
        input.content.trim(),
        input.dueAt ?? null,
        timestamp,
        timestamp,
      );
    return Number(result.lastInsertRowid);
  }

  public audit(contactId: string | undefined, action: string, details: Record<string, unknown> = {}): void {
    this.db
      .prepare(
        "INSERT INTO audit_log (contact_id, action, details_json, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(contactId ?? null, action, JSON.stringify(details), now());
  }

  public listAudit(limit = 100): Array<{
    contactId?: string;
    action: string;
    details: Record<string, unknown>;
    createdAt: string;
  }> {
    const boundedLimit = Math.max(1, Math.min(Math.floor(limit), 500));
    const rows = this.db
      .prepare(
        `SELECT contact_id, action, details_json, created_at
         FROM audit_log ORDER BY id DESC LIMIT ?`,
      )
      .all(boundedLimit) as Array<{ contact_id: string | null; action: string; details_json: string; created_at: string }>;
    return rows.map((row) => ({
      contactId: row.contact_id ?? undefined,
      action: row.action,
      details: JSON.parse(row.details_json) as Record<string, unknown>,
      createdAt: row.created_at,
    }));
  }

  public getCounts(): { contacts: number; messages: number; pendingOutbox: number; migrations: number } {
    return {
      contacts: (this.db
        .prepare("SELECT COUNT(*) AS count FROM contacts WHERE is_test = 0")
        .get() as { count: number }).count,
      messages: (this.db
        .prepare("SELECT COUNT(*) AS count FROM messages WHERE contact_id IN (SELECT contact_id FROM contacts WHERE is_test = 0)")
        .get() as { count: number }).count,
      pendingOutbox: (this.db
        .prepare("SELECT COUNT(*) AS count FROM outbox WHERE status = 'pending' AND contact_id IN (SELECT contact_id FROM contacts WHERE is_test = 0)")
        .get() as { count: number }).count,
      migrations: (this.db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count,
    };
  }
}
