import { randomUUID } from 'node:crypto';
import type {
  AuditEntry,
  confirmReceiptInputSchema,
  Receipt,
  ReceiptUpload,
  receiptUploadInputSchema,
  ReceiptStatus,
} from '@waver/shared';
import { RECEIPT_MAX_BYTES } from '@waver/shared';
import { sql, type Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { Database, ReceiptStatus as DbReceiptStatus } from '../../db/schema.ts';
import { leaveTenantRole, withTenant } from '../../db/tenant.ts';
import { AppError } from '../../http/errors.ts';
import { formatInZone } from '../availability/slots.ts';
import { jobs as bookingJobs } from '../bookings/service.ts';
import type { BookingAction } from '../bookings/transitions.ts';
import { activeStatuses, nextStatus } from '../bookings/transitions.ts';
import { recordAudit } from '../audit/log.ts';
import { authorize, type Member } from '../businesses/policies.ts';
import { isPdf, normalizeReceiptImage, sniffImageType } from '../files/images.ts';
import type { FileStorage } from '../files/storage.ts';
import type { JobQueue } from '../notifications/queue.ts';

export interface PaymentsDeps {
  db: Kysely<Database>;
  queue: JobQueue;
  logger: Logger;
  storage?: FileStorage | undefined;
  now?: () => Date;
}

const AUDIT_PAGE_SIZE = 50;
const DAY = 86_400_000;
const RECEIPT_RETENTION_DAYS = 180;

const notFound = () => new AppError(404, 'NOT_FOUND', 'No encontrado');
const toApiStatus = (status: DbReceiptStatus) => status.toUpperCase() as ReceiptStatus;
const fromApiStatus = (status: ReceiptStatus) => status.toLowerCase() as DbReceiptStatus;

const isUniqueViolation = (err: unknown) =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

export type PaymentsService = ReturnType<typeof createPaymentsService>;

/**
 * Cobro por transferencia con comprobante (D8): el cliente sube el comprobante con una URL
 * prefirmada, el negocio lo aprueba o rechaza, y los turnos sin comprobante vencen solos.
 */
/** URL firmada de 5 minutos para ver un comprobante (los PDF se descargan). */
async function signedReceiptUrl(
  files: FileStorage,
  file: { storage_key: string; content_type: string },
): Promise<string> {
  return files.presignGet(file.storage_key, {
    contentType: file.content_type,
    disposition: file.content_type === 'application/pdf' ? 'attachment' : 'inline',
  });
}

export function createPaymentsService({
  db,
  queue,
  logger,
  storage,
  now = () => new Date(),
}: PaymentsDeps) {
  const tenant = <T>(member: Member, fn: (trx: Kysely<Database>) => Promise<T>) =>
    withTenant(db, member, fn);

  function requireStorage(): FileStorage {
    if (!storage) {
      throw new AppError(503, 'NOT_READY', 'Las subidas de archivos no están configuradas');
    }
    return storage;
  }

  /** Cambia el estado del turno con la única función de transiciones (y suma `version`). */
  async function moveBooking(
    trx: Kysely<Database>,
    booking: { id: string; status: Database['bookings']['status'] },
    action: BookingAction,
    extra: { cancelled_by?: 'business'; cancel_reason?: string } = {},
  ) {
    await trx
      .updateTable('bookings')
      .set({
        status: nextStatus(booking.status, action),
        ...extra,
        version: sql`version + 1`,
        updated_at: now(),
      })
      .where('id', '=', booking.id)
      .execute();
  }

  /** Turno que todavía espera el comprobante (bloqueado para esta transacción). */
  async function payableBooking(trx: Kysely<Database>, bookingId: string) {
    const booking = await trx
      .selectFrom('bookings')
      .select(['id', 'business_id', 'status', 'payment_due_at'])
      .where('id', '=', bookingId)
      .forUpdate()
      .executeTakeFirst();
    if (!booking) throw notFound();
    if (booking.status !== 'pending_payment') {
      throw new AppError(409, 'INVALID_TRANSITION', 'Ese turno no espera un comprobante');
    }
    if (booking.payment_due_at && booking.payment_due_at < now()) {
      throw new AppError(409, 'PAYMENT_EXPIRED', 'Se venció el plazo para subir el comprobante');
    }
    const active = await trx
      .selectFrom('payment_receipts')
      .select('id')
      .where('booking_id', '=', bookingId)
      .where('status', 'in', ['pending_review', 'approved'])
      .executeTakeFirst();
    if (active) {
      throw new AppError(409, 'RECEIPT_ALREADY_SENT', 'Ya subiste el comprobante de este turno');
    }
    return booking;
  }

  return {
    // Cliente sin cuenta: la ruta ya resolvió el turno por el token del enlace del mail.

    async createReceiptUpload(
      bookingId: string,
      input: z.output<typeof receiptUploadInputSchema>,
    ): Promise<ReceiptUpload> {
      const files = requireStorage();
      // La clave lleva el turno: al confirmar se comprueba que el archivo es de este turno.
      const key = `uploads/${bookingId}/${randomUUID()}`;
      const file = await db.transaction().execute(async (trx) => {
        const booking = await payableBooking(trx, bookingId);
        return trx
          .insertInto('files')
          .values({
            business_id: booking.business_id,
            uploaded_by: null,
            kind: 'receipt',
            storage_key: key,
            content_type: input.contentType,
            size_bytes: input.sizeBytes,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      });
      const { url, headers } = await files.presignPut(
        'private',
        key,
        input.contentType,
        input.sizeBytes,
      );
      return { fileId: file.id, uploadUrl: url, headers };
    },

    /**
     * Confirma la subida: verifica tamaño y tipo real por la firma, re-codifica las imágenes
     * sin metadatos y deja el comprobante en revisión. Lo que no pasa se borra.
     */
    async confirmReceipt(
      bookingId: string,
      { fileId }: z.output<typeof confirmReceiptInputSchema>,
    ): Promise<void> {
      const files = requireStorage();
      const file = await db
        .selectFrom('files as f')
        .innerJoin('bookings as b', 'b.business_id', 'f.business_id')
        .select(['f.id', 'f.storage_key', 'f.business_id'])
        .where('f.id', '=', fileId)
        .where('b.id', '=', bookingId)
        .where('f.kind', '=', 'receipt')
        .where('f.status', '=', 'pending')
        .where('f.storage_key', 'like', `uploads/${bookingId}/%`)
        .executeTakeFirst();
      if (!file) throw notFound();

      const rejected = async (message: string) => {
        await files.delete('private', file.storage_key);
        await db.deleteFrom('files').where('id', '=', file.id).execute();
        return new AppError(422, 'VALIDATION_ERROR', message);
      };
      const bytes = await files.get('private', file.storage_key);
      if (!bytes) throw new AppError(422, 'VALIDATION_ERROR', 'Todavía no llegó el comprobante');
      if (bytes.length > RECEIPT_MAX_BYTES) {
        throw await rejected('El comprobante puede pesar hasta 5 MB');
      }
      let body: Buffer;
      let contentType: string;
      if (isPdf(bytes)) {
        body = bytes;
        contentType = 'application/pdf';
      } else if (sniffImageType(bytes)) {
        try {
          body = await normalizeReceiptImage(bytes);
        } catch {
          throw await rejected('No se pudo leer la imagen');
        }
        contentType = 'image/webp';
      } else {
        throw await rejected('El comprobante tiene que ser JPG, PNG, WEBP o PDF');
      }
      const finalKey = `receipts/${file.business_id}/${file.id}.${contentType === 'application/pdf' ? 'pdf' : 'webp'}`;
      await files.put('private', finalKey, body, contentType);
      await files.delete('private', file.storage_key);

      try {
        await db.transaction().execute(async (trx) => {
          const booking = await payableBooking(trx, bookingId);
          await trx
            .updateTable('files')
            .set({
              storage_key: finalKey,
              content_type: contentType,
              size_bytes: body.length,
              status: 'ready',
            })
            .where('id', '=', file.id)
            .execute();
          await trx
            .insertInto('payment_receipts')
            .values({ business_id: booking.business_id, booking_id: booking.id, file_id: file.id })
            .execute();
          // El negocio ve el cambio en la próxima consulta de la agenda.
          await trx
            .updateTable('bookings')
            .set({ updated_at: now() })
            .where('id', '=', booking.id)
            .execute();
        });
      } catch (err) {
        await files.delete('private', finalKey);
        await db.deleteFrom('files').where('id', '=', file.id).execute();
        if (isUniqueViolation(err)) {
          throw new AppError(
            409,
            'RECEIPT_ALREADY_SENT',
            'Ya subiste el comprobante de este turno',
          );
        }
        throw err;
      }
    },

    // Negocio.

    async list(member: Member, status: ReceiptStatus): Promise<Receipt[]> {
      authorize(member, 'receipts:review');
      const rows = await tenant(member, (trx) =>
        trx
          .selectFrom('payment_receipts as pr')
          .innerJoin('files as f', 'f.id', 'pr.file_id')
          .innerJoin('bookings as b', 'b.id', 'pr.booking_id')
          .innerJoin('resources as r', 'r.id', 'b.resource_id')
          .innerJoin('business_customers as c', 'c.id', 'b.business_customer_id')
          .innerJoin('businesses as bz', 'bz.id', 'pr.business_id')
          .select([
            'pr.id',
            'pr.status',
            'pr.created_at',
            'pr.reviewed_at',
            'pr.reject_reason',
            'f.content_type',
            'b.id as booking_id',
            'b.status as booking_status',
            'b.starts_at',
            'b.service_name',
            'b.amount_due_cents',
            'r.name as resource_name',
            'c.name as customer_name',
            'bz.timezone',
          ])
          .where('pr.status', '=', fromApiStatus(status))
          .orderBy('pr.created_at', status === 'PENDING_REVIEW' ? 'asc' : 'desc')
          .limit(100)
          .execute(),
      );
      return rows.map((row) => ({
        id: row.id,
        status: toApiStatus(row.status),
        contentType: row.content_type,
        createdAt: formatInZone(row.created_at.getTime(), row.timezone),
        reviewedAt: row.reviewed_at ? formatInZone(row.reviewed_at.getTime(), row.timezone) : null,
        rejectReason: row.reject_reason,
        booking: {
          id: row.booking_id,
          status: row.booking_status.toUpperCase(),
          startsAt: formatInZone(row.starts_at.getTime(), row.timezone),
          serviceName: row.service_name,
          resourceName: row.resource_name,
          amountDueCents: Number(row.amount_due_cents),
          customerName: row.customer_name,
        },
      }));
    },

    /** El negocio ve un comprobante; la lectura queda auditada. */
    async fileUrl(member: Member, id: string): Promise<{ url: string }> {
      authorize(member, 'receipts:review');
      const files = requireStorage();
      const file = await tenant(member, async (trx) => {
        const found = await trx
          .selectFrom('payment_receipts as pr')
          .innerJoin('files as f', 'f.id', 'pr.file_id')
          .select(['f.storage_key', 'f.content_type'])
          .where('pr.id', '=', id)
          .where('f.status', '=', 'ready')
          .executeTakeFirst();
        // Ver un comprobante (dato de pago de un cliente) también queda en la auditoría.
        if (found) {
          await recordAudit(trx, {
            businessId: member.businessId,
            actorUserId: member.userId,
            action: 'receipt.viewed',
            entityType: 'payment_receipt',
            entityId: id,
          });
        }
        return found;
      });
      if (!file) throw notFound();
      return { url: await signedReceiptUrl(files, file) };
    },

    /** El cliente ve el comprobante que subió para su turno (URL firmada de 5 minutos). */
    async ownReceiptUrl(bookingId: string): Promise<{ url: string }> {
      const files = requireStorage();
      const file = await db
        .selectFrom('payment_receipts as pr')
        .innerJoin('bookings as b', 'b.id', 'pr.booking_id')
        .innerJoin('files as f', 'f.id', 'pr.file_id')
        .select(['f.storage_key', 'f.content_type'])
        .where('b.id', '=', bookingId)
        .where('f.status', '=', 'ready')
        .orderBy('pr.created_at', 'desc')
        .executeTakeFirst();
      if (!file) throw notFound();
      return { url: await signedReceiptUrl(files, file) };
    },

    /** Aprobar confirma el turno; rechazar lo cancela y libera el horario. Los dos se auditan. */
    async review(
      member: Member,
      id: string,
      decision: { approve: true } | { approve: false; reason: string },
    ): Promise<void> {
      authorize(member, 'receipts:review');
      await tenant(member, async (trx) => {
        const receipt = await trx
          .selectFrom('payment_receipts')
          .select(['id', 'booking_id', 'status'])
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        if (!receipt) throw notFound();
        if (receipt.status !== 'pending_review') {
          throw new AppError(409, 'INVALID_TRANSITION', 'Ese comprobante ya se revisó');
        }
        const booking = await trx
          .selectFrom('bookings')
          .select(['id', 'status', 'amount_due_cents'])
          .where('id', '=', receipt.booking_id)
          .forUpdate()
          .executeTakeFirstOrThrow();
        // El turno se pudo cancelar con el comprobante en revisión: ya no se aprueba, pero se puede
        // rechazar para sacarlo de la lista (sin volver a cancelar ni avisar).
        const open = activeStatuses.includes(booking.status);
        if (!open && decision.approve) {
          throw new AppError(
            409,
            'INVALID_TRANSITION',
            'El turno ya no está activo: rechazá el comprobante para cerrarlo',
          );
        }
        await trx
          .updateTable('payment_receipts')
          .set({
            status: decision.approve ? 'approved' : 'rejected',
            reviewed_by: member.userId,
            reviewed_at: now(),
            reject_reason: decision.approve ? null : decision.reason,
          })
          .where('id', '=', id)
          .execute();
        if (decision.approve) {
          await moveBooking(trx, booking, 'approve_payment');
        } else if (open) {
          await moveBooking(trx, booking, 'cancel', {
            cancelled_by: 'business',
            cancel_reason: decision.reason,
          });
        }
        await recordAudit(trx, {
          businessId: member.businessId,
          actorUserId: member.userId,
          action: decision.approve ? 'receipt.approved' : 'receipt.rejected',
          entityType: 'payment_receipt',
          entityId: id,
          data: {
            bookingId: booking.id,
            amountDueCents: Number(booking.amount_due_cents),
            ...(decision.approve ? {} : { reason: decision.reason }),
          },
        });
        if (!open) return;
        await leaveTenantRole(trx);
        await queue.send(trx, bookingJobs.notify, {
          bookingId: booking.id,
          kind: decision.approve ? 'confirmed' : 'payment_rejected',
        });
      });
      void queue.drain();
    },

    async auditLog(member: Member, page: number): Promise<{ data: AuditEntry[]; page: number }> {
      authorize(member, 'audit:read');
      const rows = await tenant(member, (trx) =>
        trx
          .selectFrom('audit_log as a')
          .leftJoin('users as u', 'u.id', 'a.actor_user_id')
          .innerJoin('businesses as bz', 'bz.id', 'a.business_id')
          .select([
            'a.id',
            'a.action',
            'a.entity_type',
            'a.entity_id',
            'a.data',
            'a.created_at',
            'u.name as actor_name',
            'bz.timezone',
          ])
          .orderBy('a.created_at', 'desc')
          .orderBy('a.id', 'desc')
          .limit(AUDIT_PAGE_SIZE)
          .offset((page - 1) * AUDIT_PAGE_SIZE)
          .execute(),
      );
      return {
        page,
        data: rows.map((row) => ({
          id: row.id,
          action: row.action,
          entityType: row.entity_type,
          entityId: row.entity_id,
          actorName: row.actor_name,
          data: row.data,
          createdAt: formatInZone(row.created_at.getTime(), row.timezone),
        })),
      };
    },

    // Tareas programadas.

    /**
     * Vence los turnos `pending_payment` cuyo plazo pasó y que no tienen un comprobante en
     * revisión. Es idempotente: cada turno se bloquea y se vuelve a mirar en su transacción,
     * así una subida simultánea gana o pierde entera.
     */
    async expireOverdue(): Promise<number> {
      const candidates = await db
        .selectFrom('bookings')
        .select('id')
        .where('status', '=', 'pending_payment')
        .where('payment_due_at', '<', now())
        .orderBy('payment_due_at')
        .limit(500)
        .execute();
      let expired = 0;
      for (const { id } of candidates) {
        const done = await db.transaction().execute(async (trx) => {
          const booking = await trx
            .selectFrom('bookings')
            .select(['id', 'status', 'payment_due_at'])
            .where('id', '=', id)
            .forUpdate()
            .executeTakeFirst();
          if (
            booking?.status !== 'pending_payment' ||
            !booking.payment_due_at ||
            booking.payment_due_at >= now()
          ) {
            return false;
          }
          const inReview = await trx
            .selectFrom('payment_receipts')
            .select('id')
            .where('booking_id', '=', id)
            .where('status', '=', 'pending_review')
            .executeTakeFirst();
          if (inReview) return false;
          await moveBooking(trx, booking, 'expire');
          await queue.send(trx, bookingJobs.notify, { bookingId: id, kind: 'expired' });
          return true;
        });
        if (done) expired++;
      }
      if (expired > 0) logger.info({ expired }, 'turnos vencidos sin comprobante');
      return expired;
    },

    /**
     * Retención: borra los comprobantes de turnos de hace más de 180 días (🗄️ Base de datos ›
     * Datos personales y retención), primero el archivo y después las filas. Sin almacenamiento no hace nada.
     */
    async purgeOldReceipts(): Promise<number> {
      if (!storage) return 0;
      const old = await db
        .selectFrom('payment_receipts as r')
        .innerJoin('bookings as b', 'b.id', 'r.booking_id')
        .innerJoin('files as f', 'f.id', 'r.file_id')
        .select(['r.id', 'r.file_id', 'f.storage_key'])
        .where('b.starts_at', '<', new Date(now().getTime() - RECEIPT_RETENTION_DAYS * DAY))
        .limit(200)
        .execute();
      for (const receipt of old) {
        await storage.delete('private', receipt.storage_key);
        await db.transaction().execute(async (trx) => {
          await trx.deleteFrom('payment_receipts').where('id', '=', receipt.id).execute();
          await trx.deleteFrom('files').where('id', '=', receipt.file_id).execute();
        });
      }
      if (old.length > 0) logger.info({ deleted: old.length }, 'comprobantes viejos borrados');
      return old.length;
    },
  };
}
