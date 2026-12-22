export type Stage =
  | "potencial_cliente"
  | "contato_iniciado"
  | "qualificacao"
  | "apresentacao"
  | "negociacao"
  | "contratacao"
  | "pos_venda"
  | "perdida"
  | "pausada"
  | "encerrada";

export type MessageDirection = "inbound" | "outbound";

export type AIProviderName = "simulated" | "openai-compatible";

export type AITestStatus = "not_tested" | "passed" | "failed";

export type TelegramState = "disabled" | "stopped" | "starting" | "connected" | "disconnected" | "failed";

export type ProspectingConsent = "authorized" | "opted_out";

export type ProspectingStatus = "ready" | "queued" | "sent" | "replied" | "paused" | "failed";

export type ProspectingQueueState = "idle" | "running" | "paused" | "cancelled";

export type ProspectingQueueItemStatus = "pending" | "processing" | "completed" | "skipped" | "cancelled";

/**
 * Retained only for reading installations created before the receptive mode
 * became permanently open. New code must not introduce another access mode.
 */
export type ContactAccessMode = "open";

export type KnowledgeCategory =
  | "institutional"
  | "products_services"
  | "benefits_differentials"
  | "pricing"
  | "payments_discounts"
  | "policies_guarantees"
  | "deadlines_availability"
  | "faq"
  | "campaigns"
  | "novelties"
  | "documents";

export type KnowledgeSourceType = "manual" | "document";

export type KnowledgeDocumentStatus = "processing" | "ready" | "failed";

export interface KnowledgeEntry {
  id: number;
  category: KnowledgeCategory;
  title: string;
  body: string;
  equivalentTerms: string[];
  sourceType: KnowledgeSourceType;
  sourceName?: string;
  documentId?: number;
  version: number;
  active: boolean;
  validFrom?: string;
  validUntil?: string;
  updatedAt: string;
}

export interface KnowledgeSearchResult extends KnowledgeEntry {
  snippet?: string;
  conflict?: boolean;
}

export interface KnowledgeDocument {
  id: number;
  fileName: string;
  mimeType: string;
  category: KnowledgeCategory;
  status: KnowledgeDocumentStatus;
  error?: string;
  entryCount: number;
  updatedAt: string;
}

export interface CatalogItem {
  id: number;
  name: string;
  description: string;
  category: string;
  priceCents?: number;
  currency: string;
  commercialConditions: string;
  benefits: string[];
  availability: string;
  durationMinutes?: number;
  imageRef?: string;
  active: boolean;
  resourceIds: number[];
  updatedAt: string;
}

export type AgendaResourceKind = "individual" | "professional" | "class" | "space" | "resource";

export interface AgendaResource {
  id: number;
  name: string;
  kind: AgendaResourceKind;
  description: string;
  capacity: number;
  active: boolean;
  updatedAt: string;
}

export interface AgendaSettings {
  enabled: boolean;
  timezone: string;
  defaultDurationMinutes: number;
  intervalMinutes: number;
  defaultCapacity: number;
  updatedAt: string;
}

export interface AgendaRule {
  id: number;
  resourceId?: number;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  intervalMinutes: number;
  durationMinutes: number;
  capacity?: number;
  active: boolean;
  updatedAt: string;
}

export type AgendaExceptionKind = "holiday" | "block";

export interface AgendaException {
  id: number;
  resourceId?: number;
  exceptionDate: string;
  kind: AgendaExceptionKind;
  startTime?: string;
  endTime?: string;
  reason: string;
  active: boolean;
  updatedAt: string;
}

export type ReservationStatus = "confirmed" | "cancelled";

export interface AvailabilitySlot {
  startAt: string;
  endAt: string;
  durationMinutes: number;
  resourceIds: number[];
  capacityRemaining: number;
}

export interface Reservation {
  id: number;
  contactId?: string;
  customerName: string;
  catalogItemId?: number;
  catalogItemName?: string;
  resourceIds: number[];
  startAt: string;
  endAt: string;
  attendeeCount: number;
  status: ReservationStatus;
  notes?: string;
  cancellationReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AvailabilityQuery {
  from: string;
  to: string;
  catalogItemId?: number;
  resourceIds?: number[];
  attendeeCount?: number;
  durationMinutes?: number;
  limit?: number;
}

export interface ReservationInput {
  contactId?: string;
  customerName: string;
  catalogItemId?: number;
  resourceIds?: number[];
  startAt: string;
  endAt?: string;
  attendeeCount?: number;
  notes?: string;
}

export type ReservationRequestAction = "check" | "book" | "reschedule" | "cancel";

export interface ReservationRequest {
  action: ReservationRequestAction;
  reservationId?: number;
  catalogItemId?: number;
  resourceIds?: number[];
  startAt?: string;
  endAt?: string;
  attendeeCount?: number;
  notes?: string;
}

export interface CatalogAgendaSnapshot {
  catalog: CatalogItem[];
  settings: AgendaSettings;
  resources: AgendaResource[];
  rules: AgendaRule[];
  exceptions: AgendaException[];
  reservations: Reservation[];
}

export type OwnerNotificationKind = "opportunity_ready" | "document_received";

export type PurchaseIntentState =
  | "curiosity"
  | "product_interest"
  | "price_evaluation"
  | "conditional"
  | "confirmed"
  | "contract_request";

export interface CompanyProfile {
  segment: string;
  description: string;
  differentials: string;
  products: string[];
  objectives: string[];
  limits: string;
  conditions: string;
}

export interface AISettings {
  provider: AIProviderName;
  baseUrl: string;
  model: string;
  keyPresent: boolean;
  supportsImages: boolean;
  lastTestStatus: AITestStatus;
  lastTestAt?: string;
  lastTestError?: string;
  lastImageTestStatus: AITestStatus;
  lastImageTestAt?: string;
  lastImageTestError?: string;
}

export interface TelegramSettings {
  chatId: string;
  tokenPresent: boolean;
  state: TelegramState;
  /** True when the administrator explicitly asked the service to restore polling after restart. */
  autoStart: boolean;
  lastTestStatus: AITestStatus;
  lastTestAt?: string;
  lastTestError?: string;
}

export interface CompanyConfig {
  companyName: string;
  assistantName: string;
  responsibleName: string;
  language: string;
  tone: string;
  /** Legacy persisted field; receptive WhatsApp traffic is always open to individuals. */
  contactAccessMode: ContactAccessMode;
  /** Legacy persisted field retained for migration compatibility; never gates reception. */
  allowedContacts: string[];
  sendAuthorized: boolean;
  profile: CompanyProfile;
  operationStartedAt?: string;
}

export type OnboardingStepId =
  | "company"
  | "knowledge"
  | "conditions"
  | "ai"
  | "whatsapp"
  | "telegram"
  | "launch";

export interface OnboardingStep {
  id: OnboardingStepId;
  title: string;
  description: string;
  completed: boolean;
  essential: boolean;
  view?: "settings" | "conversations";
  anchor?: string;
}

export interface OnboardingStatus {
  steps: OnboardingStep[];
  completedCount: number;
  total: number;
  percent: number;
  essentialReady: boolean;
  operationStartedAt?: string;
  telegramOptionalMissing: boolean;
  nextStepId?: OnboardingStepId;
}

export interface ContactMemory {
  name?: string;
  company?: string;
  need?: string;
  interest?: string;
  objection?: string;
  negotiationResult?: string;
  products: string[];
  preferences: string[];
  commitments: string[];
  notes: string[];
  /** Commercial evidence added by SC-004D; optional for old in-memory callers. */
  argumentsPresented?: string[];
  conditionsDiscussed?: string[];
  purchaseIntent?: boolean;
  purchaseIntentState?: PurchaseIntentState;
}

export interface Opportunity {
  stage: Stage;
  need?: string;
  interest?: string;
  objection?: string;
  nextAction?: string;
  evidenceMessageId?: number;
}

export type HandoffState = "awaiting_responsible" | "human_assumed";

export interface ContactState {
  contactId: string;
  displayName?: string;
  isTest?: boolean;
  paused: boolean;
  handoffActive: boolean;
  handoffReason?: string;
  handoffState?: HandoffState;
  memory: ContactMemory;
  opportunity?: Opportunity;
}

export interface ConversationAttachment {
  kind: "audio" | "document" | "image";
  mimeType: string;
  fileName?: string;
  extractedText?: string;
  dataUrl?: string;
  processingError?: string;
  byteLength?: number;
}

export interface IncomingAttachment extends ConversationAttachment {
  data?: Uint8Array;
}

export interface ConversationEvent {
  contactId: string;
  externalEventId: string;
  text: string;
  displayName?: string;
  isTest?: boolean;
  isGroup?: boolean;
  fromMe?: boolean;
  kind?: string;
  attachments?: IncomingAttachment[];
  metadata?: Record<string, unknown>;
  applicationMessageId?: string;
  applicationOutbound?: boolean;
}

export interface AIInput {
  systemPrompt: string;
  company: CompanyConfig;
  contact: ContactState;
  history: Array<{ direction: MessageDirection; content: string }>;
  currentText: string;
  attachments?: ConversationAttachment[];
  knowledge?: KnowledgeSearchResult[];
  catalog?: CatalogItem[];
  availability?: AvailabilitySlot[];
}

export interface AIResult {
  reply: string;
  memoryUpdates?: Partial<ContactMemory>;
  stage?: Stage;
  nextAction?: string;
  purchaseIntent?: boolean;
  purchaseIntentState?: PurchaseIntentState;
  handoff?: {
    reason: string;
    summary: string;
  };
  reservation?: ReservationRequest;
}

export type ProcessingStatus =
  | "processed"
  | "duplicate"
  | "ignored"
  | "rejected"
  | "paused"
  | "handoff"
  | "fallback";

export interface ProcessingResult {
  status: ProcessingStatus;
  reason?: string;
  reply?: string;
  inboundMessageId?: number;
  outboundMessageId?: number;
  outboxId?: number;
}

export interface ProspectingTarget {
  id: number;
  contactId: string;
  displayName?: string;
  message: string;
  consent: ProspectingConsent;
  status: ProspectingStatus;
  attempts: number;
  lastAttemptAt?: string;
  nextAllowedAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProspectingQueueItem {
  targetId: number;
  contactId: string;
  displayName?: string;
  message: string;
  consent: ProspectingConsent;
  targetStatus: ProspectingStatus;
  queueStatus: ProspectingQueueItemStatus;
  reason?: string;
  outboxId?: number;
  queuedAt: string;
  processedAt?: string;
  updatedAt: string;
}

export interface ProspectingQueueSnapshot {
  state: ProspectingQueueState;
  intervalMinutes: number;
  timezone: string;
  dailyLimit: number;
  approachesToday: number;
  nextResetAt: string;
  pendingCount: number;
  nextRunAt?: string;
  lastRunAt?: string;
  lastReason?: string;
  items: ProspectingQueueItem[];
}

export interface OpportunityNotification {
  kind: OwnerNotificationKind;
  contactId: string;
  displayName?: string;
  phone?: string;
  whatsappLink?: string;
  company?: string;
  stage: Stage;
  need?: string;
  interest?: string;
  objection?: string;
  products?: string[];
  argumentsPresented?: string[];
  conditionsDiscussed?: string[];
  commitments?: string[];
  purchaseIntent?: boolean;
  additionalInfo?: string;
  conditions?: string;
  summary: string;
  reason: string;
  nextAction?: string;
  link?: string;
  documentSummary?: string;
  commercialRelevance?: string;
  requiredAction?: string;
}
