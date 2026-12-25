import type { ColumnType, Generated } from 'kysely';
import type { DemoInviteKind } from '@waver/shared';

/**
 * Tipos de las tablas para Kysely. Se completa con cada migración
 * (ver 🗄️ Base de datos en la documentación).
 */
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type DefaultTimestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  name: string;
  phone: string | null;
  email_verified_at: Timestamp | null;
  totp_secret: string | null;
  totp_enabled_at: Timestamp | null;
  /** `bigint`: pg lo devuelve como texto. */
  totp_last_step: ColumnType<string | null, number | null, number | null>;
  totp_pending_secret: string | null;
  totp_pending_expires_at: Timestamp | null;
  mfa_exempt: ColumnType<boolean, boolean | undefined, boolean>;
  email_mfa_enabled_at: Timestamp | null;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface RecoveryCodesTable {
  id: Generated<string>;
  user_id: string;
  code_hash: string;
  used_at: Timestamp | null;
  created_at: DefaultTimestamp;
}

export interface LoginChallengesTable {
  id: Generated<string>;
  token_hash: string;
  user_id: string;
  attempts: ColumnType<number, number | undefined, number>;
  expires_at: Timestamp;
  created_at: DefaultTimestamp;
}

export type MfaEmailPurpose = 'login' | 'setup';

export interface MfaEmailCodesTable {
  user_id: string;
  purpose: MfaEmailPurpose;
  code_hash: string | null;
  expires_at: Timestamp | null;
  attempts: ColumnType<number, number | undefined, number>;
  sent_at: Timestamp;
  window_started_at: Timestamp;
  sends_in_window: ColumnType<number, number | undefined, number>;
}

export interface KnownLoginsTable {
  user_id: string;
  kind: 'device' | 'network';
  value_hash: string;
  last_seen_at: DefaultTimestamp;
}

export interface SessionsTable {
  id: Generated<string>;
  token_hash: string;
  user_id: string;
  expires_at: Timestamp;
  last_seen_at: DefaultTimestamp;
  ip: string | null;
  user_agent: string | null;
  created_at: DefaultTimestamp;
}

export type EmailTokenPurpose = 'verify_email' | 'reset_password' | 'signup_wait';

export interface EmailTokensTable {
  id: Generated<string>;
  user_id: string;
  purpose: EmailTokenPurpose;
  token_hash: string;
  expires_at: Timestamp;
  used_at: Timestamp | null;
  created_at: DefaultTimestamp;
}

export interface BusinessesTable {
  id: Generated<string>;
  slug: string;
  name: string;
  description: string | null;
  address: string | null;
  phone: string | null;
  timezone: Generated<string>;
  currency: Generated<string>;
  booking_info_text: string | null;
  info_text: string | null;
  photo_file_id: string | null;
  archived_at: Timestamp | null;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export type FileKind = 'business_photo' | 'receipt';
export type FileStatus = 'pending' | 'uploaded' | 'ready';

export interface FilesTable {
  id: Generated<string>;
  business_id: string;
  uploaded_by: string | null;
  kind: FileKind;
  storage_key: string;
  content_type: string;
  size_bytes: number;
  status: Generated<FileStatus>;
  created_at: DefaultTimestamp;
}

export type PaymentMode = 'none' | 'deposit' | 'full';
export type DepositKind = 'amount' | 'percent';

export interface BusinessSettingsTable {
  business_id: string;
  min_notice_minutes: Generated<number>;
  max_advance_days: Generated<number>;
  slot_interval_minutes: Generated<number>;
  cancel_min_hours: Generated<number>;
  max_active_bookings_per_customer: Generated<number>;
  payment_mode: Generated<PaymentMode>;
  deposit_kind: DepositKind | null;
  /** bigint: pg lo devuelve como texto. */
  deposit_value: ColumnType<string | null, number | null, number | null>;
  deposit_policy_text: string | null;
  payment_window_minutes: Generated<number>;
  transfer_alias: string | null;
  transfer_cbu: string | null;
  transfer_holder: string | null;
  updated_at: DefaultTimestamp;
}

export interface BusinessSlugHistoryTable {
  old_slug: string;
  business_id: string;
  changed_at: DefaultTimestamp;
}

export type MemberRole = 'admin' | 'staff';

export interface BusinessMembersTable {
  business_id: string;
  user_id: string;
  role: MemberRole;
  resource_id: string | null;
  archived_at: Timestamp | null;
  created_at: DefaultTimestamp;
}

export interface InvitationsTable {
  id: Generated<string>;
  business_id: string;
  email: string;
  role: MemberRole;
  resource_id: string | null;
  token_hash: string | null;
  invited_by: string | null;
  expires_at: Timestamp;
  accepted_at: Timestamp | null;
  created_at: DefaultTimestamp;
}

export interface ServicesTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  description: string | null;
  duration_minutes: number;
  buffer_before_minutes: Generated<number>;
  buffer_after_minutes: Generated<number>;
  /** bigint: pg lo devuelve como texto. */
  price_cents: ColumnType<string, number | undefined, number>;
  position: Generated<number>;
  archived_at: Timestamp | null;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface ResourcesTable {
  id: Generated<string>;
  business_id: string;
  name: string;
  position: Generated<number>;
  archived_at: Timestamp | null;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface ResourceServicesTable {
  business_id: string;
  resource_id: string;
  service_id: string;
}

export interface AvailabilityRulesTable {
  id: Generated<string>;
  business_id: string;
  resource_id: string;
  weekday: number;
  /** `time`: pg lo devuelve como `HH:MM:SS`. */
  start_time: string;
  end_time: string;
}

export interface TimeOffTable {
  id: Generated<string>;
  business_id: string;
  resource_id: string | null;
  starts_at: Timestamp;
  ends_at: Timestamp;
  reason: string | null;
  created_at: DefaultTimestamp;
}

export type CustomFieldType = 'text' | 'number' | 'select' | 'date';

export interface CustomFieldsTable {
  id: Generated<string>;
  business_id: string;
  label: string;
  type: CustomFieldType;
  options: ColumnType<string[] | null, string | null, string | null>;
  required: Generated<boolean>;
  position: Generated<number>;
  archived_at: Timestamp | null;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export interface BusinessCustomersTable {
  id: Generated<string>;
  business_id: string;
  user_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  blocked_at: Timestamp | null;
  no_show_count: Generated<number>;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export type BookingStatus =
  'pending_payment' | 'confirmed' | 'completed' | 'no_show' | 'cancelled' | 'expired';
export type BookingSource = 'online' | 'staff';
export type CancelledBy = 'customer' | 'business';

export interface BookingsTable {
  id: Generated<string>;
  business_id: string;
  business_customer_id: string;
  customer_user_id: string | null;
  service_id: string;
  resource_id: string;
  starts_at: Timestamp;
  ends_at: Timestamp;
  /** `tstzrange`: se escribe con `tstzrange(...)` y no se lee desde la API. */
  blocked_range: ColumnType<string, string, string>;
  status: BookingStatus;
  source: BookingSource;
  service_name: string;
  duration_minutes: number;
  /** bigint: pg lo devuelve como texto. */
  price_cents: ColumnType<string, number, number>;
  amount_due_cents: ColumnType<string, number | undefined, number>;
  payment_due_at: Timestamp | null;
  custom_answers: ColumnType<Record<string, string | number>, string | undefined, string>;
  internal_notes: string | null;
  access_token_hash: string | null;
  idempotency_key: string | null;
  cancelled_by: CancelledBy | null;
  cancelled_late: Generated<boolean>;
  cancel_reason: string | null;
  version: Generated<number>;
  created_at: DefaultTimestamp;
  updated_at: DefaultTimestamp;
}

export type ReceiptStatus = 'pending_review' | 'approved' | 'rejected';

export interface PaymentReceiptsTable {
  id: Generated<string>;
  business_id: string;
  booking_id: string;
  file_id: string;
  status: Generated<ReceiptStatus>;
  reviewed_by: string | null;
  reviewed_at: Timestamp | null;
  reject_reason: string | null;
  created_at: DefaultTimestamp;
}

export interface AuditLogTable {
  id: Generated<string>;
  business_id: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  data: ColumnType<Record<string, unknown>, string | undefined, never>;
  created_at: DefaultTimestamp;
}

export type NotificationKind = 'reminder_24h';

export interface NotificationsSentTable {
  id: Generated<string>;
  business_id: string;
  booking_id: string;
  kind: NotificationKind;
  /** Fecha del turno para la que salió: si se reprograma, vuelve a corresponder. */
  starts_at: Timestamp;
  sent_at: DefaultTimestamp;
}

export type ProductEventName =
  | 'business_created'
  | 'service_created'
  | 'availability_set'
  | 'booking_created'
  | 'booking_cancelled';

export interface ProductEventsTable {
  id: Generated<string>;
  business_id: string;
  name: ProductEventName;
  data: ColumnType<Record<string, unknown>, string | undefined, never>;
  created_at: DefaultTimestamp;
}

export interface PlatformAuditLogTable {
  id: Generated<string>;
  actor_user_id: string | null;
  action: string;
  data: ColumnType<Record<string, unknown>, string | undefined, never>;
  created_at: DefaultTimestamp;
}

export interface PlatformEventsTable {
  id: Generated<string>;
  kind: string;
  user_id: string | null;
  data: ColumnType<Record<string, unknown>, string | undefined, never>;
  created_at: DefaultTimestamp;
}

export interface RateLimitsTable {
  key: string;
  count: number;
  expires_at: Timestamp;
}

export interface DemoInvitesTable {
  id: Generated<string>;
  code_hash: string;
  kind: DemoInviteKind;
  label: string;
  expires_at: Timestamp;
  max_uses: number;
  used: Generated<number>;
  revoked_at: Timestamp | null;
  /** Rol en el negocio de ejemplo que recibe la cuenta (solo `signup`); null = cuenta libre. */
  role: ColumnType<MemberRole | null, MemberRole | null | undefined, MemberRole | null>;
  created_at: DefaultTimestamp;
}

export interface BotSessionsTable {
  id: string;
  invite_id: string | null;
  /** jsonb: datos del cliente que guardó el bot (`BotCustomer`). */
  customer: ColumnType<unknown, string | null | undefined, string | null>;
  created_at: DefaultTimestamp;
}

export interface BotProposalsTable {
  session_id: string;
  /** Número del turno en la conversación (lo que ve el modelo). */
  n: number;
  service_id: string;
  resource_id: string;
  starts_at: Date;
  /** El turno reservado con «Sí, reservar». */
  booking_id: string | null;
  /** Cambio propuesto con `cambiar_turno`, hasta el botón «Sí, cambiar». */
  change_starts_at: Date | null;
  change_resource_id: string | null;
  /** Lo último que hizo el chat con el turno (resaltado en «Lo que ve el negocio»). */
  action: 'booked' | 'cancelled' | 'rescheduled' | null;
  acted_at: Date | null;
  created_at: DefaultTimestamp;
}

export interface BotMessagesTable {
  id: Generated<string>;
  session_id: string;
  direction: 'in' | 'out';
  body: string;
  /** jsonb: botones de la respuesta (`[{ id, title }]`). */
  buttons: ColumnType<unknown, string | null | undefined, string | null>;
  /** jsonb: pasos de la respuesta del bot (`TraceStep[]`). */
  trace: ColumnType<unknown, string | null | undefined, string | null>;
  created_at: DefaultTimestamp;
}

export interface LlmUsageTable {
  id: Generated<string>;
  session_id: string | null;
  message_id: string | null;
  model: string;
  rounds: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  /** `numeric`: pg lo devuelve como texto. */
  cost_usd: ColumnType<string, string, string>;
  ms: number;
  created_at: DefaultTimestamp;
}

export interface Database {
  rate_limits: RateLimitsTable;
  demo_invites: DemoInvitesTable;
  bot_sessions: BotSessionsTable;
  bot_messages: BotMessagesTable;
  bot_proposals: BotProposalsTable;
  llm_usage: LlmUsageTable;
  users: UsersTable;
  sessions: SessionsTable;
  email_tokens: EmailTokensTable;
  recovery_codes: RecoveryCodesTable;
  login_challenges: LoginChallengesTable;
  mfa_email_codes: MfaEmailCodesTable;
  known_logins: KnownLoginsTable;
  businesses: BusinessesTable;
  files: FilesTable;
  business_settings: BusinessSettingsTable;
  business_slug_history: BusinessSlugHistoryTable;
  business_members: BusinessMembersTable;
  invitations: InvitationsTable;
  services: ServicesTable;
  resources: ResourcesTable;
  resource_services: ResourceServicesTable;
  availability_rules: AvailabilityRulesTable;
  time_off: TimeOffTable;
  custom_fields: CustomFieldsTable;
  business_customers: BusinessCustomersTable;
  bookings: BookingsTable;
  payment_receipts: PaymentReceiptsTable;
  audit_log: AuditLogTable;
  platform_audit_log: PlatformAuditLogTable;
  platform_events: PlatformEventsTable;
  notifications_sent: NotificationsSentTable;
  product_events: ProductEventsTable;
}
