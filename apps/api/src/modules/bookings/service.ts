import type {
  AgendaBooking,
  Availability,
  Booking,
  BookingStatus,
  CreatedBooking,
  Customer,
  agendaQuerySchema,
  availabilityQuerySchema,
  businessAvailabilityQuerySchema,
  createBookingInputSchema,
  customersQuerySchema,
  BookingCustomer,
  RescheduleInput,
  staffBookingInputSchema,
} from '@waver/shared';
import { sql, type Kysely } from 'kysely';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { BookingStatus as DbStatus, Database } from '../../db/schema.ts';
import { leaveTenantRole, withTenant } from '../../db/tenant.ts';
import { AppError } from '../../http/errors.ts';
import { recordAudit } from '../audit/log.ts';
import { hashToken, newToken } from '../accounts/tokens.ts';
import {
  addLocalDays,
  blockedRange,
  computeSlots,
  formatInZone,
  insideBookingWindow,
  localDate,
  nearestSlots,
  zonedToUtc,
  type BookingRules,
  type ComputedSlot,
  type ServiceTiming,
} from '../availability/slots.ts';
import { authorize, type Member } from '../businesses/policies.ts';
import type { MailSender } from '../notifications/mail.ts';
import type { JobQueue } from '../notifications/queue.ts';
import { bookingMail, type BookingMailKind } from './emails.ts';
import { bookingIcs } from './ics.ts';
import {
  bookingDetails,
  findBusinessWithSettings,
  findService,
  loadCalendars,
  resourcesForService,
  type BookingRow,
  type BusinessWithSettings,
  type ServiceRow,
} from './repository.ts';
import { activeStatuses, nextStatus } from './transitions.ts';
import { trackEvent } from '../metrics/events.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const jobs = { notify: 'bookings.notify' } as const;
const notifyJobSchema = z.object({
  bookingId: z.uuid(),
  kind: z.enum([
    'confirmed',
    'pending_payment',
    'cancelled',
    'rescheduled',
    'payment_rejected',
    'expired',
    'reminder',
  ]),
});

export interface BookingsDeps {
  db: Kysely<Database>;
  queue: JobQueue;
  mailSender: MailSender;
  logger: Logger;
  appUrl: string;
  /** Secreto para el HMAC del enlace del mail (`SESSION_SECRET`). */
  tokenSecret: string;
  /**
   * Vence los turnos sin pago cuyo plazo pasó (`payments.expireOverdue`). Se llama antes de mostrar
   * horarios o reservar: el cron corre una vez por hora (D59) y un turno vencido no puede seguir
   * ocupando el horario hasta entonces.
   */
  expireOverdue?: () => Promise<number>;
  now?: () => Date;
}

const notFound = () => new AppError(404, 'NOT_FOUND', 'No encontrado');
const unavailable = () =>
  new AppError(422, 'VALIDATION_ERROR', 'Ese horario no está disponible', [
    { path: ['startsAt'], message: 'Elegí uno de los horarios libres' },
  ]);

const toApiStatus = (status: DbStatus) => status.toUpperCase() as BookingStatus;
const fromApiStatus = (status: BookingStatus) => status.toLowerCase() as DbStatus;

function rulesOf(business: BusinessWithSettings): BookingRules {
  return {
    timezone: business.timezone,
    minNoticeMinutes: business.min_notice_minutes,
    maxAdvanceDays: business.max_advance_days,
    slotIntervalMinutes: business.slot_interval_minutes,
  };
}

function timingOf(service: ServiceRow): ServiceTiming {
  return {
    durationMinutes: service.duration_minutes,
    bufferBeforeMinutes: service.buffer_before_minutes,
    bufferAfterMinutes: service.buffer_after_minutes,
  };
}

function toBooking(row: BookingRow): Booking {
  const tz = row.business_timezone;
  return {
    id: row.id,
    status: toApiStatus(row.status),
    source: row.source.toUpperCase() as 'ONLINE' | 'STAFF',
    startsAt: formatInZone(row.starts_at.getTime(), tz),
    endsAt: formatInZone(row.ends_at.getTime(), tz),
    serviceId: row.service_id,
    serviceName: row.service_name,
    durationMinutes: row.duration_minutes,
    priceCents: Number(row.price_cents),
    amountDueCents: Number(row.amount_due_cents),
    paymentDueAt: row.payment_due_at ? formatInZone(row.payment_due_at.getTime(), tz) : null,
    receipt: row.receipt_status
      ? {
          status: row.receipt_status.toUpperCase() as 'PENDING_REVIEW',
          rejectReason: row.receipt_reject_reason,
        }
      : null,
    resourceId: row.resource_id,
    resourceName: row.resource_name,
    customAnswers: row.custom_answers,
    cancelledBy: row.cancelled_by ? (row.cancelled_by.toUpperCase() as 'CUSTOMER') : null,
    cancelledLate: row.cancelled_late,
    version: row.version,
    business: {
      name: row.business_name,
      slug: row.business_slug,
      timezone: tz,
      address: row.business_address,
    },
    cancelDeadline: formatInZone(row.starts_at.getTime() - row.cancel_min_hours * HOUR, tz),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toAgendaBooking(row: BookingRow): AgendaBooking {
  return {
    ...toBooking(row),
    customer: {
      id: row.business_customer_id,
      name: row.customer_name,
      email: row.customer_email,
      phone: row.customer_phone,
      noShowCount: row.customer_no_show_count,
    },
    internalNotes: row.internal_notes,
  };
}

function toSlot(slot: ComputedSlot, tz: string) {
  return {
    startsAt: formatInZone(slot.startsAt, tz),
    endsAt: formatInZone(slot.endsAt, tz),
    resourceIds: slot.resourceIds,
  };
}

/** Monto a pagar según el modo de cobro del negocio (seña fija, porcentaje o total). */
function amountDue(business: BusinessWithSettings, priceCents: number): number {
  if (business.payment_mode === 'none') return 0;
  if (business.payment_mode === 'full') return priceCents;
  const value = Number(business.deposit_value ?? 0);
  const deposit =
    business.deposit_kind === 'percent' ? Math.round((priceCents * value) / 100) : value;
  return Math.min(deposit, priceCents);
}

const isPgError = (err: unknown, code: string): err is { code: string; constraint?: string } =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code;

export type BookingsService = ReturnType<typeof createBookingsService>;

/** Disponibilidad, reservas, agenda, mis turnos, fichas de clientes y avisos por mail. */
export function createBookingsService({
  db,
  queue,
  mailSender,
  logger,
  appUrl,
  tokenSecret,
  expireOverdue,
  now = () => new Date(),
}: BookingsDeps) {
  const hash = (token: string) => hashToken(token, tokenSecret);
  /** Si falla, se sigue: lo vence el cron de la hora siguiente. */
  const settleOverdue = async () => {
    try {
      await expireOverdue?.();
    } catch (err) {
      logger.warn({ err }, 'no se pudieron vencer los turnos sin pago');
    }
  };
  const tenant = <T>(member: Member, fn: (trx: Kysely<Database>) => Promise<T>) =>
    withTenant(db, member, fn);

  /** Horarios libres del servicio entre dos fechas locales (con los turnos tomados). */
  async function freeSlots(
    trx: Kysely<Database>,
    business: BusinessWithSettings,
    service: ServiceRow,
    {
      from,
      to,
      resourceId,
      exceptBookingId,
      ignoreWindow = false,
    }: {
      from: string;
      to: string;
      resourceId?: string | undefined;
      exceptBookingId?: string | undefined;
      ignoreWindow?: boolean;
    },
  ) {
    const resources = await resourcesForService(trx, business.id, service.id, resourceId);
    const tz = business.timezone;
    const calendars = await loadCalendars(trx, {
      businessId: business.id,
      resourceIds: resources.map((r) => r.id),
      from: new Date(zonedToUtc(from, 0, tz) - DAY),
      to: new Date(zonedToUtc(addLocalDays(to, 1), 0, tz) + DAY),
      withBookings: true,
      ...(exceptBookingId !== undefined && { exceptBookingId }),
    });
    return computeSlots({
      rules: rulesOf(business),
      service: timingOf(service),
      resources: calendars,
      from,
      to,
      now: now().getTime(),
      ignoreWindow,
    });
  }

  /**
   * Comprueba que el horario se pueda reservar (sin mirar los otros turnos: eso lo decide la
   * restricción de exclusión de la base). `checkWindow`: antelación y ventana del negocio.
   */
  async function assertBookable(
    trx: Kysely<Database>,
    business: BusinessWithSettings,
    service: ServiceRow,
    resourceId: string,
    startsAt: number,
    { checkWindow, exceptBookingId }: { checkWindow: boolean; exceptBookingId?: string },
  ) {
    const [resource] = await resourcesForService(trx, business.id, service.id, resourceId);
    if (!resource) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Ese recurso no hace este servicio', [
        { path: ['resourceId'], message: 'Elegí otro recurso' },
      ]);
    }
    if (checkWindow && !insideBookingWindow(startsAt, rulesOf(business), now().getTime())) {
      throw new AppError(
        422,
        'OUTSIDE_BOOKING_WINDOW',
        'Ese horario está fuera de la anticipación permitida por el negocio',
      );
    }
    const date = localDate(startsAt, business.timezone);
    const calendars = await loadCalendars(trx, {
      businessId: business.id,
      resourceIds: [resourceId],
      from: new Date(startsAt - DAY),
      to: new Date(startsAt + 2 * DAY),
      withBookings: false,
      ...(exceptBookingId !== undefined && { exceptBookingId }),
    });
    const slots = computeSlots({
      rules: rulesOf(business),
      service: timingOf(service),
      resources: calendars,
      from: date,
      to: date,
      now: now().getTime(),
      ignoreWindow: true,
    });
    if (!slots.some((slot) => slot.startsAt === startsAt)) throw unavailable();
    return resource;
  }

  /** 409 con los horarios libres más cercanos (se calculan fuera de la transacción fallida). */
  async function slotTaken(business: BusinessWithSettings, service: ServiceRow, startsAt: number) {
    const date = localDate(startsAt, business.timezone);
    const slots = await freeSlots(db, business, service, {
      from: addLocalDays(date, -1),
      to: addLocalDays(date, 2),
    });
    return new AppError(409, 'SLOT_TAKEN', 'Ese horario ya se tomó', {
      alternatives: nearestSlots(slots, startsAt).map((s) => toSlot(s, business.timezone)),
    });
  }

  /** Valida las respuestas contra los campos activos: obligatorios, tipo y opciones. */
  async function checkAnswers(
    trx: Kysely<Database>,
    businessId: string,
    answers: Record<string, string | number>,
  ) {
    const fields = await trx
      .selectFrom('custom_fields')
      .select(['id', 'label', 'type', 'options', 'required'])
      .where('business_id', '=', businessId)
      .where('archived_at', 'is', null)
      .execute();
    const clean: Record<string, string | number> = {};
    const issues: { path: string[]; message: string }[] = [];
    for (const field of fields) {
      const raw = answers[field.id];
      const empty = raw === undefined || raw === '';
      if (empty) {
        if (field.required)
          issues.push({ path: ['customAnswers', field.id], message: `Completá «${field.label}»` });
        continue;
      }
      const value = String(raw);
      const valid =
        field.type === 'number'
          ? Number.isFinite(Number(value))
          : field.type === 'select'
            ? (field.options ?? []).includes(value)
            : field.type === 'date'
              ? /^\d{4}-\d{2}-\d{2}$/.test(value)
              : true;
      if (!valid)
        issues.push({ path: ['customAnswers', field.id], message: `Revisá «${field.label}»` });
      else clean[field.id] = field.type === 'number' ? Number(value) : value;
    }
    if (issues.length > 0) throw new AppError(422, 'VALIDATION_ERROR', 'Datos inválidos', issues);
    return clean;
  }

  /**
   * Ficha del cliente en el negocio por su mail (D18): la que ya tenía o una nueva. Completa el
   * teléfono si faltaba; el nombre lo deja como lo cargó el negocio.
   */
  async function customerFor(trx: Kysely<Database>, businessId: string, customer: BookingCustomer) {
    const existing = await trx
      .selectFrom('business_customers')
      .select(['id', 'blocked_at', 'phone'])
      .where('business_id', '=', businessId)
      .where('email', '=', customer.email)
      .orderBy('created_at')
      .limit(1)
      .executeTakeFirst();
    if (existing) {
      if (!existing.phone) {
        await trx
          .updateTable('business_customers')
          .set({ phone: customer.phone, updated_at: now() })
          .where('id', '=', existing.id)
          .execute();
      }
      return existing;
    }
    return trx
      .insertInto('business_customers')
      .values({ business_id: businessId, ...customer })
      .returning(['id', 'blocked_at'])
      .executeTakeFirstOrThrow();
  }

  async function notify(trx: Kysely<Database>, bookingId: string, kind: BookingMailKind) {
    await queue.send(trx, jobs.notify, { bookingId, kind });
  }

  function loadBooking(trx: Kysely<Database>, where: { id: string } | { tokenHash: string }) {
    return bookingDetails(trx)
      .$if('id' in where, (qb) => qb.where('b.id', '=', (where as { id: string }).id))
      .$if('tokenHash' in where, (qb) =>
        qb.where('b.access_token_hash', '=', (where as { tokenHash: string }).tokenHash),
      )
      .executeTakeFirst();
  }

  /** Cambia el estado con la única función de transiciones y suma `version`. */
  async function transition(
    trx: Kysely<Database>,
    row: BookingRow,
    action: 'cancel' | 'complete' | 'no_show',
    extra: {
      cancelled_by?: 'customer' | 'business';
      cancelled_late?: boolean;
      cancel_reason?: string | null;
    } = {},
  ) {
    const status = nextStatus(row.status, action);
    const result = await trx
      .updateTable('bookings')
      .set({ status, ...extra, version: sql`version + 1`, updated_at: now() })
      .where('id', '=', row.id)
      .where('version', '=', row.version)
      .executeTakeFirst();
    if (result.numUpdatedRows === 0n) throw staleVersion();
  }

  /** ¿El recurso atiende ese turno a esa hora? (sin mirar los otros turnos) */
  async function fitsIn(trx: Kysely<Database>, row: BookingRow, resourceId: string) {
    const business = await findBusinessWithSettings(trx, { id: row.business_id });
    const service = business && (await findService(trx, business.id, row.service_id));
    if (!business || !service) return false;
    try {
      await assertBookable(trx, business, service, resourceId, row.starts_at.getTime(), {
        checkWindow: false,
        exceptBookingId: row.id,
      });
      return true;
    } catch (err) {
      if (err instanceof AppError) return false;
      throw err;
    }
  }

  /** Reprograma el mismo turno (fecha, hora o recurso) en una sola transacción. */
  async function reschedule(
    trx: Kysely<Database>,
    row: BookingRow,
    input: RescheduleInput,
    { checkWindow }: { checkWindow: boolean },
  ) {
    if (!activeStatuses.includes(row.status)) {
      throw new AppError(409, 'INVALID_TRANSITION', 'Ese turno ya no se puede reprogramar');
    }
    if (input.version !== row.version) throw staleVersion();
    const business = await findBusinessWithSettings(trx, { id: row.business_id });
    const service = business && (await findService(trx, business.id, row.service_id));
    if (!business || !service) throw unavailable();
    const startsAt = Date.parse(input.startsAt);
    await assertBookable(trx, business, service, input.resourceId, startsAt, {
      checkWindow,
      exceptBookingId: row.id,
    });
    // La foto del servicio no cambia: la duración y la preparación son las del turno.
    const timing = { ...timingOf(service), durationMinutes: row.duration_minutes };
    const range = blockedRange(startsAt, timing);
    try {
      const result = await trx
        .updateTable('bookings')
        .set({
          starts_at: new Date(startsAt),
          ends_at: new Date(startsAt + row.duration_minutes * 60_000),
          blocked_range: sql<string>`tstzrange(${new Date(range.start)}, ${new Date(range.end)}, '[)')`,
          resource_id: input.resourceId,
          version: sql`version + 1`,
          updated_at: now(),
        })
        .where('id', '=', row.id)
        .where('version', '=', row.version)
        .executeTakeFirst();
      if (result.numUpdatedRows === 0n) throw staleVersion();
    } catch (err) {
      if (isPgError(err, '23P01')) throw await slotTaken(business, service, startsAt);
      throw err;
    }
  }

  async function cancelAsCustomer(trx: Kysely<Database>, row: BookingRow, reason: string | null) {
    const late = now().getTime() > row.starts_at.getTime() - row.cancel_min_hours * HOUR;
    await transition(trx, row, 'cancel', {
      cancelled_by: 'customer',
      cancelled_late: late,
      cancel_reason: reason,
    });
    await trackEvent(trx, row.business_id, 'booking_cancelled', { by: 'customer', late });
    await notify(trx, row.id, 'cancelled');
  }

  function icsOf(row: BookingRow) {
    return bookingIcs({
      id: row.id,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      summary: `${row.service_name} en ${row.business_name}`,
      location: row.business_address,
      description: `Turno con ${row.resource_name}. ${appUrl}/${row.business_slug}`,
    });
  }

  /** Rango UTC del día local `date` en la zona del negocio. */
  function dayRange(date: string, tz: string) {
    return {
      from: new Date(zonedToUtc(date, 0, tz)),
      to: new Date(zonedToUtc(addLocalDays(date, 1), 0, tz)),
    };
  }

  return {
    // ── Página pública ──────────────────────────────────────────────

    async availability(
      slug: string,
      query: z.output<typeof availabilityQuerySchema>,
    ): Promise<Availability> {
      const [business] = await Promise.all([
        findBusinessWithSettings(db, { slug }),
        settleOverdue(),
      ]);
      const service = business && (await findService(db, business.id, query.serviceId));
      if (!business || !service) throw notFound();
      const slots = await freeSlots(db, business, service, query);
      return { timezone: business.timezone, slots: slots.map((s) => toSlot(s, business.timezone)) };
    },

    // ── Cliente ─────────────────────────────────────────────────────

    /**
     * Reserva online, sin cuenta: el turno se gestiona desde el enlace que llega por mail.
     * Idempotente por `(negocio, Idempotency-Key)`: el mismo pedido devuelve el mismo turno; otro
     * pedido con la misma clave responde 422. Dos clientes que reservan el mismo horario a la
     * vez: la base rechaza el segundo y se ofrecen los más cercanos.
     */
    async create(
      input: z.output<typeof createBookingInputSchema>,
      idempotencyKey: string,
    ): Promise<CreatedBooking & { replayed: boolean }> {
      const [business] = await Promise.all([
        findBusinessWithSettings(db, { slug: input.businessSlug }),
        settleOverdue(),
      ]);
      const service = business && (await findService(db, business.id, input.serviceId));
      if (!business || !service) throw notFound();
      const startsAt = Date.parse(input.startsAt);
      const payment =
        business.payment_mode === 'none'
          ? null
          : {
              alias: business.transfer_alias,
              cbu: business.transfer_cbu,
              holder: business.transfer_holder,
              policyText: business.deposit_policy_text,
            };

      const replay = async () => {
        const previous = await bookingDetails(db)
          .where('b.business_id', '=', business.id)
          .where(sql<boolean>`b.idempotency_key = ${idempotencyKey}`)
          .executeTakeFirst();
        if (!previous) return null;
        const same =
          previous.customer_email === input.customer.email &&
          previous.service_id === service.id &&
          previous.resource_id === input.resourceId &&
          previous.starts_at.getTime() === startsAt;
        if (!same) {
          throw new AppError(422, 'IDEMPOTENCY_MISMATCH', 'Esa clave ya se usó para otra reserva');
        }
        return {
          booking: toBooking(previous),
          payment: previous.status === 'pending_payment' ? payment : null,
          replayed: true,
        };
      };
      const previous = await replay();
      if (previous) return previous;

      let bookingId: string;
      try {
        bookingId = await db.transaction().execute(async (trx) => {
          await assertBookable(trx, business, service, input.resourceId, startsAt, {
            checkWindow: true,
          });
          const answers = await checkAnswers(trx, business.id, input.customAnswers);
          const customer = await customerFor(trx, business.id, input.customer);
          if (customer.blocked_at) {
            throw new AppError(
              403,
              'CUSTOMER_BLOCKED',
              'Este negocio no acepta reservas online con ese mail. Comunicate con el negocio.',
            );
          }
          const { count } = await trx
            .selectFrom('bookings')
            .select((eb) => eb.fn.countAll<string>().as('count'))
            .where('business_customer_id', '=', customer.id)
            .where('status', 'in', activeStatuses)
            .where('starts_at', '>', now())
            .executeTakeFirstOrThrow();
          if (Number(count) >= business.max_active_bookings_per_customer) {
            throw new AppError(
              409,
              'BOOKING_LIMIT_REACHED',
              `Ya tenés ${count} turnos por delante en este negocio, que es el máximo`,
            );
          }
          const price = Number(service.price_cents);
          const due = amountDue(business, price);
          const status: DbStatus = due > 0 ? 'pending_payment' : 'confirmed';
          const range = blockedRange(startsAt, timingOf(service));
          const row = await trx
            .insertInto('bookings')
            .values({
              business_id: business.id,
              business_customer_id: customer.id,
              service_id: service.id,
              resource_id: input.resourceId,
              starts_at: new Date(startsAt),
              ends_at: new Date(startsAt + service.duration_minutes * 60_000),
              blocked_range: sql<string>`tstzrange(${new Date(range.start)}, ${new Date(range.end)}, '[)')`,
              status,
              source: 'online',
              service_name: service.name,
              duration_minutes: service.duration_minutes,
              price_cents: price,
              amount_due_cents: due,
              payment_due_at:
                due > 0
                  ? new Date(now().getTime() + business.payment_window_minutes * 60_000)
                  : null,
              custom_answers: JSON.stringify(answers),
              idempotency_key: idempotencyKey,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await trackEvent(trx, business.id, 'booking_created', { source: 'online' });
          await notify(trx, row.id, status === 'confirmed' ? 'confirmed' : 'pending_payment');
          return row.id;
        });
      } catch (err) {
        if (isPgError(err, '23P01')) throw await slotTaken(business, service, startsAt);
        // Dos reintentos simultáneos con la misma clave: el segundo devuelve el primero.
        if (isPgError(err, '23505')) {
          const again = await replay();
          if (again) return again;
        }
        throw err;
      }
      void queue.drain();
      const row = await loadBooking(db, { id: bookingId });
      if (!row) throw notFound();
      return {
        booking: toBooking(row),
        payment: row.status === 'pending_payment' ? payment : null,
        replayed: false,
      };
    },

    // ── Enlace del mail (clientes sin cuenta) ───────────────────────

    /** Turno del enlace del mail, para subir el comprobante. */
    async idByToken(token: string): Promise<string> {
      const row = await db
        .selectFrom('bookings')
        .select('id')
        .where('access_token_hash', '=', hash(token))
        .executeTakeFirst();
      if (!row) throw notFound();
      return row.id;
    },

    async getByToken(token: string): Promise<Booking> {
      const row = await loadBooking(db, { tokenHash: hash(token) });
      if (!row) throw notFound();
      return toBooking(row);
    },

    async cancelByToken(token: string, reason: string | null): Promise<Booking> {
      await db.transaction().execute(async (trx) => {
        const row = await loadBooking(trx, { tokenHash: hash(token) });
        if (!row) throw notFound();
        await cancelAsCustomer(trx, row, reason);
      });
      void queue.drain();
      return this.getByToken(token);
    },

    // ── Bot de la demo (turnos sacados en su conversación) ───────────
    // El token del enlace se rota en cada mail, así que el bot no lo guarda: guarda el id en
    // `bot_proposals` y solo llega acá con los de su conversación. Mismas reglas que el enlace.

    async getById(id: string): Promise<Booking> {
      const row = await loadBooking(db, { id });
      if (!row) throw notFound();
      return toBooking(row);
    },

    async cancelById(id: string, reason: string | null): Promise<Booking> {
      await db.transaction().execute(async (trx) => {
        const row = await loadBooking(trx, { id });
        if (!row) throw notFound();
        await cancelAsCustomer(trx, row, reason);
      });
      void queue.drain();
      return this.getById(id);
    },

    /**
     * Cambio pedido por el cliente: dentro de la ventana de reserva del negocio y no más tarde
     * que el plazo para cancelar sin aviso (después, se cancela tarde o se habla con el negocio).
     */
    async rescheduleById(
      id: string,
      input: Pick<RescheduleInput, 'startsAt' | 'resourceId'>,
    ): Promise<Booking> {
      await settleOverdue();
      await db.transaction().execute(async (trx) => {
        const row = await loadBooking(trx, { id });
        if (!row) throw notFound();
        if (now().getTime() > row.starts_at.getTime() - row.cancel_min_hours * HOUR) {
          throw new AppError(
            409,
            'RESCHEDULE_TOO_LATE',
            `Ese turno ya no se puede cambiar por acá: faltan menos de ${row.cancel_min_hours} h`,
          );
        }
        await reschedule(trx, row, { ...input, version: row.version }, { checkWindow: true });
        await notify(trx, row.id, 'rescheduled');
      });
      void queue.drain();
      return this.getById(id);
    },

    async icsByToken(token: string): Promise<string> {
      const row = await loadBooking(db, { tokenHash: hash(token) });
      if (!row) throw notFound();
      return icsOf(row);
    },

    // ── Negocio ─────────────────────────────────────────────────────

    /**
     * Agenda de un día (en la zona del negocio). Con `since` devuelve solo lo que cambió desde
     * entonces (también lo cancelado); `serverTime` es el `since` de la próxima consulta.
     */
    async agenda(
      member: Member,
      query: z.output<typeof agendaQuerySchema>,
    ): Promise<{ data: AgendaBooking[]; date: string; serverTime: string }> {
      authorize(member, 'bookings:read');
      return tenant(member, async (trx) => {
        const business = await findBusinessWithSettings(trx, { id: member.businessId });
        if (!business) throw notFound();
        const date = query.date ?? localDate(now().getTime(), business.timezone);
        const { from, to } = dayRange(date, business.timezone);
        const resourceId =
          query.resourceId ??
          (member.role === 'staff' ? (member.resourceId ?? undefined) : undefined);
        // Margen de un minuto: lo que se confirmó mientras se leía vuelve en la próxima consulta.
        const serverTime = new Date(now().getTime() - 60_000).toISOString();
        const rows = await bookingDetails(trx)
          .where('b.starts_at', '>=', from)
          .where('b.starts_at', '<', to)
          .$call((qb) =>
            resourceId === undefined ? qb : qb.where('b.resource_id', '=', resourceId),
          )
          .$call((qb) =>
            query.status === undefined
              ? qb
              : qb.where('b.status', '=', fromApiStatus(query.status)),
          )
          .$call((qb) =>
            query.since === undefined ? qb : qb.where('b.updated_at', '>', new Date(query.since)),
          )
          .orderBy('b.starts_at')
          .limit(500)
          .execute();
        return { data: rows.map(toAgendaBooking), date, serverTime };
      });
    },

    /** El negocio carga un turno: nace confirmado y no mira antelación ni ventana. */
    /** Horarios libres para el panel: sin la antelación ni la ventana que ve el cliente. */
    async availabilityForBusiness(
      member: Member,
      { exceptBookingId, ...query }: z.output<typeof businessAvailabilityQuerySchema>,
    ): Promise<Availability> {
      authorize(member, 'bookings:write');
      await settleOverdue();
      return tenant(member, async (trx) => {
        const business = await findBusinessWithSettings(trx, { id: member.businessId });
        const service = business && (await findService(trx, business.id, query.serviceId));
        if (!business || !service) throw notFound();
        const slots = await freeSlots(trx, business, service, {
          ...query,
          exceptBookingId,
          ignoreWindow: true,
        });
        return {
          timezone: business.timezone,
          slots: slots
            .filter((s) => s.startsAt > now().getTime())
            .map((s) => toSlot(s, business.timezone)),
        };
      });
    },

    async createForCustomer(
      member: Member,
      input: z.output<typeof staffBookingInputSchema>,
    ): Promise<AgendaBooking> {
      authorize(member, 'bookings:write');
      await settleOverdue();
      const startsAt = Date.parse(input.startsAt);
      let business: BusinessWithSettings | undefined;
      let service: ServiceRow | undefined;
      let bookingId: string;
      try {
        bookingId = await tenant(member, async (trx) => {
          business = await findBusinessWithSettings(trx, { id: member.businessId });
          service = business && (await findService(trx, business.id, input.serviceId));
          if (!business || !service) throw notFound();
          await assertBookable(trx, business, service, input.resourceId, startsAt, {
            checkWindow: false,
          });
          const customer = input.customerId
            ? await trx
                .selectFrom('business_customers')
                .select(['id', 'user_id'])
                .where('id', '=', input.customerId)
                .executeTakeFirst()
            : await trx
                .insertInto('business_customers')
                .values({ business_id: member.businessId, ...(input.customer ?? { name: '' }) })
                .returning(['id', 'user_id'])
                .executeTakeFirstOrThrow();
          if (!customer) throw notFound();
          const range = blockedRange(startsAt, timingOf(service));
          const row = await trx
            .insertInto('bookings')
            .values({
              business_id: member.businessId,
              business_customer_id: customer.id,
              customer_user_id: customer.user_id,
              service_id: service.id,
              resource_id: input.resourceId,
              starts_at: new Date(startsAt),
              ends_at: new Date(startsAt + service.duration_minutes * 60_000),
              blocked_range: sql<string>`tstzrange(${new Date(range.start)}, ${new Date(range.end)}, '[)')`,
              status: 'confirmed',
              source: 'staff',
              service_name: service.name,
              duration_minutes: service.duration_minutes,
              price_cents: Number(service.price_cents),
              internal_notes: input.internalNotes,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          await trackEvent(trx, member.businessId, 'booking_created', { source: 'staff' });
          await leaveTenantRole(trx);
          await notify(trx, row.id, 'confirmed');
          return row.id;
        });
      } catch (err) {
        if (isPgError(err, '23P01') && business && service) {
          throw await slotTaken(business, service, startsAt);
        }
        throw err;
      }
      void queue.drain();
      return this.getForBusiness(member, bookingId);
    },

    async getForBusiness(member: Member, id: string): Promise<AgendaBooking> {
      authorize(member, 'bookings:read');
      const row = await tenant(member, (trx) => loadBooking(trx, { id }));
      if (!row) throw notFound();
      return toAgendaBooking(row);
    },

    async setNotes(member: Member, id: string, internalNotes: string | null) {
      authorize(member, 'bookings:write');
      const result = await tenant(member, (trx) =>
        trx
          .updateTable('bookings')
          .set({ internal_notes: internalNotes, updated_at: now() })
          .where('id', '=', id)
          .executeTakeFirst(),
      );
      if (result.numUpdatedRows === 0n) throw notFound();
      return this.getForBusiness(member, id);
    },

    async cancelForBusiness(member: Member, id: string, reason: string | null) {
      authorize(member, 'bookings:write');
      await tenant(member, async (trx) => {
        const row = await loadBooking(trx, { id });
        if (!row) throw notFound();
        await transition(trx, row, 'cancel', { cancelled_by: 'business', cancel_reason: reason });
        await recordAudit(trx, {
          businessId: member.businessId,
          actorUserId: member.userId,
          action: 'booking.cancelled',
          entityType: 'booking',
          entityId: row.id,
          data: { startsAt: row.starts_at.toISOString(), reason },
        });
        await trackEvent(trx, row.business_id, 'booking_cancelled', { by: 'business' });
        await leaveTenantRole(trx);
        await notify(trx, row.id, 'cancelled');
      });
      void queue.drain();
      return this.getForBusiness(member, id);
    },

    async rescheduleForBusiness(member: Member, id: string, input: RescheduleInput) {
      authorize(member, 'bookings:write');
      await settleOverdue();
      await tenant(member, async (trx) => {
        const row = await loadBooking(trx, { id });
        if (!row) throw notFound();
        await reschedule(trx, row, input, { checkWindow: false });
        await leaveTenantRole(trx);
        await notify(trx, row.id, 'rescheduled');
      });
      void queue.drain();
      return this.getForBusiness(member, id);
    },

    async complete(member: Member, id: string) {
      authorize(member, 'bookings:write');
      await tenant(member, async (trx) => {
        const row = await loadBooking(trx, { id });
        if (!row) throw notFound();
        if (row.starts_at > now()) {
          throw new AppError(409, 'INVALID_TRANSITION', 'El turno todavía no empezó');
        }
        await transition(trx, row, 'complete');
      });
      return this.getForBusiness(member, id);
    },

    /** «No vino»: hasta 7 días después del turno; suma al contador de la ficha. */
    async noShow(member: Member, id: string) {
      authorize(member, 'bookings:write');
      await tenant(member, async (trx) => {
        const row = await loadBooking(trx, { id });
        if (!row) throw notFound();
        const elapsed = now().getTime() - row.ends_at.getTime();
        if (elapsed < 0 || elapsed > 7 * DAY) {
          throw new AppError(
            409,
            'INVALID_TRANSITION',
            'Se marca «no vino» después del turno y hasta 7 días',
          );
        }
        await transition(trx, row, 'no_show');
        await trx
          .updateTable('business_customers')
          .set({ no_show_count: sql`no_show_count + 1`, updated_at: now() })
          .where('id', '=', row.business_customer_id)
          .execute();
      });
      return this.getForBusiness(member, id);
    },

    /**
     * Pasa los turnos futuros de un recurso a otro (antes de archivarlo). Los que chocan con
     * algo del recurso nuevo quedan donde estaban y se devuelven para resolverlos a mano.
     */
    async reassign(member: Member, fromResourceId: string, toResourceId: string) {
      authorize(member, 'bookings:reassign');
      const result = await tenant(member, async (trx) => {
        const target = await trx
          .selectFrom('resources')
          .select('id')
          .where('id', '=', toResourceId)
          .where('archived_at', 'is', null)
          .executeTakeFirst();
        if (!target || fromResourceId === toResourceId) {
          throw new AppError(422, 'VALIDATION_ERROR', 'Elegí otro recurso activo', [
            { path: ['toResourceId'], message: 'Recurso inválido' },
          ]);
        }
        const rows = await bookingDetails(trx)
          .where('b.resource_id', '=', fromResourceId)
          .where('b.status', 'in', activeStatuses)
          .where('b.starts_at', '>', now())
          .orderBy('b.starts_at')
          .execute();
        const moved: string[] = [];
        const failed: AgendaBooking[] = [];
        for (const row of rows) {
          // Horario semanal, bloqueos y servicios del recurso nuevo.
          const fits = await fitsIn(trx, row, toResourceId);
          const clash = await trx
            .selectFrom('bookings')
            .select('id')
            .where('resource_id', '=', toResourceId)
            .where('status', 'in', activeStatuses)
            .where(
              sql<boolean>`blocked_range && (select blocked_range from bookings where id = ${row.id})`,
            )
            .executeTakeFirst();
          if (!fits || clash) {
            failed.push(toAgendaBooking(row));
            continue;
          }
          await trx
            .updateTable('bookings')
            .set({ resource_id: toResourceId, version: sql`version + 1`, updated_at: now() })
            .where('id', '=', row.id)
            .execute();
          moved.push(row.id);
        }
        await leaveTenantRole(trx);
        for (const id of moved) await notify(trx, id, 'rescheduled');
        return { moved: moved.length, failed };
      });
      void queue.drain();
      return result;
    },

    // ── Fichas de clientes ──────────────────────────────────────────

    async listCustomers(
      member: Member,
      { query, cursor, limit }: z.output<typeof customersQuerySchema>,
    ): Promise<{ data: Customer[]; nextCursor: string | null }> {
      authorize(member, 'customers:read');
      const rows = await tenant(member, (trx) =>
        trx
          .selectFrom('business_customers')
          .selectAll()
          .$call((qb) =>
            !query
              ? qb
              : qb.where((eb) =>
                  eb.or([
                    eb(
                      sql`lower(name)`,
                      'like',
                      `%${query.toLowerCase().replace(/[%_\\]/g, '\\$&')}%`,
                    ),
                    eb('email', '=', query),
                    eb('phone', '=', query),
                  ]),
                ),
          )
          .$call((qb) => {
            if (cursor === undefined) return qb;
            const [name, id] = splitCursor(cursor);
            return qb.where(sql<boolean>`(lower(name), id) > (${name}, ${id}::uuid)`);
          })
          .orderBy(sql`lower(name)`)
          .orderBy('id')
          .limit(limit + 1)
          .execute(),
      );
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        data: page.map(toCustomer),
        nextCursor:
          rows.length > limit && last
            ? Buffer.from(JSON.stringify([last.name.toLowerCase(), last.id])).toString('base64url')
            : null,
      };
    },

    async getCustomer(
      member: Member,
      id: string,
    ): Promise<{ customer: Customer; bookings: AgendaBooking[] }> {
      authorize(member, 'customers:read');
      return tenant(member, async (trx) => {
        const row = await trx
          .selectFrom('business_customers')
          .selectAll()
          .where('id', '=', id)
          .executeTakeFirst();
        if (!row) throw notFound();
        // La ficha de un cliente (datos personales e historial) queda en la auditoría.
        await recordAudit(trx, {
          businessId: member.businessId,
          actorUserId: member.userId,
          action: 'customer.viewed',
          entityType: 'business_customer',
          entityId: id,
        });
        const history = await bookingDetails(trx)
          .where('b.business_customer_id', '=', id)
          .orderBy('b.starts_at', 'desc')
          .limit(50)
          .execute();
        return { customer: toCustomer(row), bookings: history.map(toAgendaBooking) };
      });
    },

    async updateCustomer(member: Member, id: string, notes: string | null) {
      authorize(member, 'customers:write');
      const result = await tenant(member, (trx) =>
        trx
          .updateTable('business_customers')
          .set({ notes, updated_at: now() })
          .where('id', '=', id)
          .executeTakeFirst(),
      );
      if (result.numUpdatedRows === 0n) throw notFound();
    },

    async setBlocked(member: Member, id: string, blocked: boolean) {
      authorize(member, 'customers:block');
      await tenant(member, async (trx) => {
        const result = await trx
          .updateTable('business_customers')
          .set({ blocked_at: blocked ? now() : null, updated_at: now() })
          .where('id', '=', id)
          .executeTakeFirst();
        if (result.numUpdatedRows === 0n) throw notFound();
        await recordAudit(trx, {
          businessId: member.businessId,
          actorUserId: member.userId,
          action: blocked ? 'customer.blocked' : 'customer.unblocked',
          entityType: 'customer',
          entityId: id,
        });
      });
    },

    // Tareas programadas (las llama `POST /internal/cron`).

    /**
     * Recordatorio 24 horas antes (D7) de los turnos confirmados. Sale una sola vez: la fila de
     * `notifications_sent` (única por turno, tipo y fecha) se inserta en la misma transacción que encola
     * el mail, así dos corridas simultáneas no lo duplican. Los turnos sacados con menos de 24
     * horas no lo llevan: ya tienen el mail de confirmación.
     */
    async sendReminders(): Promise<number> {
      const at = now();
      const candidates = await db
        .selectFrom('bookings as b')
        .leftJoin('notifications_sent as n', (join) =>
          join
            .onRef('n.booking_id', '=', 'b.id')
            .on('n.kind', '=', 'reminder_24h')
            // Uno mandado antes de esta ventana era para otra fecha (el turno se reprogramó).
            .on(sql<boolean>`n.sent_at >= b.starts_at - interval '24 hours'`),
        )
        .select(['b.id', 'b.business_id', 'b.starts_at'])
        .where('b.status', '=', 'confirmed')
        .where('b.starts_at', '>', at)
        .where('b.starts_at', '<=', new Date(at.getTime() + DAY))
        .where(sql<boolean>`b.created_at < b.starts_at - interval '24 hours'`)
        .where('n.id', 'is', null)
        .orderBy('b.starts_at')
        .limit(500)
        .execute();
      let sent = 0;
      for (const booking of candidates) {
        const queued = await db.transaction().execute(async (trx) => {
          const row = await trx
            .insertInto('notifications_sent')
            .values({
              business_id: booking.business_id,
              booking_id: booking.id,
              kind: 'reminder_24h',
              starts_at: booking.starts_at,
              sent_at: now(),
            })
            .onConflict((oc) => oc.columns(['booking_id', 'kind', 'starts_at']).doNothing())
            .returning('id')
            .executeTakeFirst();
          if (!row) return false;
          await notify(trx, booking.id, 'reminder');
          return true;
        });
        if (queued) sent++;
      }
      if (sent > 0) logger.info({ sent }, 'recordatorios encolados');
      return sent;
    },

    /** Pasa a atendidos los turnos confirmados que ya terminaron (D19). */
    async completeFinished(): Promise<number> {
      const result = await db
        .updateTable('bookings')
        .set({
          status: nextStatus('confirmed', 'complete'),
          version: sql`version + 1`,
          updated_at: now(),
        })
        .where('status', '=', 'confirmed')
        .where('ends_at', '<=', now())
        .executeTakeFirst();
      return Number(result.numUpdatedRows);
    },

    jobHandlers: {
      /**
       * Manda el aviso con un enlace nuevo para ver, cancelar o agregar al calendario sin cuenta
       * (el token nunca se guarda en claro: cada mail lleva uno nuevo y el anterior deja de andar).
       */
      async [jobs.notify](data: unknown) {
        const { bookingId, kind } = notifyJobSchema.parse(data);
        const row = await loadBooking(db, { id: bookingId });
        if (!row?.customer_email) return;
        // Si el turno se canceló o reprogramó entre medio, el recordatorio ya no corresponde.
        if (kind === 'reminder' && (row.status !== 'confirmed' || row.starts_at <= now())) return;
        const token = newToken();
        await db
          .updateTable('bookings')
          .set({ access_token_hash: hash(token) })
          .where('id', '=', bookingId)
          .execute();
        const tz = row.business_timezone;
        const when = new Intl.DateTimeFormat('es-AR', {
          timeZone: tz,
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          hour: '2-digit',
          minute: '2-digit',
        });
        const money = new Intl.NumberFormat('es-AR', {
          style: 'currency',
          currency: row.business_currency,
        });
        await mailSender.send(
          bookingMail(kind, {
            to: row.customer_email,
            customerName: row.customer_name,
            businessName: row.business_name,
            serviceName: row.service_name,
            resourceName: row.resource_name,
            when: when.format(row.starts_at),
            address: row.business_address,
            amountDue:
              Number(row.amount_due_cents) > 0
                ? money.format(Number(row.amount_due_cents) / 100)
                : null,
            paymentDue: row.payment_due_at ? when.format(row.payment_due_at) : null,
            reason: kind === 'payment_rejected' ? row.cancel_reason : null,
            link: `${appUrl}/turnos/ver?token=${token}`,
          }),
        );
        logger.debug({ bookingId, kind }, 'aviso de turno enviado');
      },
    },
  };
}

function staleVersion() {
  return new AppError(
    409,
    'STALE_VERSION',
    'El turno cambió mientras lo editabas. Volvé a cargarlo y probá de nuevo.',
  );
}

/** Cursor de la lista de clientes: `[nombre en minúsculas, id]` en base64url. */
function splitCursor(cursor: string): [string, string] {
  try {
    const [name, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown[];
    if (typeof name === 'string' && typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) {
      return [name, id];
    }
  } catch {
    // Cursor roto: se empieza desde el principio.
  }
  return ['', '00000000-0000-0000-0000-000000000000'];
}

function toCustomer(row: {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  user_id: string | null;
  notes: string | null;
  blocked_at: Date | null;
  no_show_count: number;
  created_at: Date;
}): Customer {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    hasAccount: row.user_id !== null,
    notes: row.notes,
    blocked: row.blocked_at !== null,
    noShowCount: row.no_show_count,
    createdAt: row.created_at.toISOString(),
  };
}
