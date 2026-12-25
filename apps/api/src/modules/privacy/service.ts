import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import type { Database } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';
import { verifyPassword } from '../accounts/passwords.ts';
import type { FileStorage } from '../files/storage.ts';
import { recordPlatformEvent } from '../platform/events.ts';

export type PrivacyService = ReturnType<typeof createPrivacyService>;

export interface PrivacyDeps {
  db: Kysely<Database>;
  logger: Logger;
  storage?: FileStorage | undefined;
  now?: () => Date;
}

/** Nombre que queda en la agenda del negocio cuando el cliente borra su cuenta. */
export const DELETED_CUSTOMER_NAME = 'Cliente eliminado';

/**
 * Derechos sobre los datos personales (Ley 25.326, ver 🔐 Seguridad › Privacidad): descargar
 * todo lo que hay de la persona y borrar la cuenta. Corre con el rol de la API, no el del
 * negocio: toca filas de todos los negocios donde la persona reservó.
 */
export function createPrivacyService({ db, logger, storage, now = () => new Date() }: PrivacyDeps) {
  return {
    /** Todo lo de la persona en un JSON: cuenta, negocios donde trabaja, fichas y turnos. */
    async exportData(userId: string) {
      const user = await db
        .selectFrom('users')
        .select(['id', 'name', 'email', 'phone', 'email_verified_at', 'created_at'])
        .where('id', '=', userId)
        .executeTakeFirstOrThrow();
      const [memberships, customerProfiles, bookings] = await Promise.all([
        db
          .selectFrom('business_members as m')
          .innerJoin('businesses as b', 'b.id', 'm.business_id')
          .select(['b.name as business', 'm.role', 'm.archived_at', 'm.created_at'])
          .where('m.user_id', '=', userId)
          .execute(),
        db
          .selectFrom('business_customers as c')
          .innerJoin('businesses as b', 'b.id', 'c.business_id')
          .select(['b.name as business', 'c.name', 'c.email', 'c.phone', 'c.created_at'])
          .where('c.user_id', '=', userId)
          .execute(),
        db
          .selectFrom('bookings as k')
          .innerJoin('businesses as b', 'b.id', 'k.business_id')
          .select([
            'b.name as business',
            'k.service_name',
            'k.starts_at',
            'k.ends_at',
            'k.status',
            'k.price_cents',
            'k.amount_due_cents',
            'k.custom_answers',
            'k.cancel_reason',
            'k.created_at',
          ])
          .where('k.customer_user_id', '=', userId)
          .orderBy('k.starts_at', 'desc')
          .execute(),
      ]);
      await recordPlatformEvent(db, logger, 'privacy.export', { userId });
      return {
        exportedAt: now().toISOString(),
        account: {
          name: user.name,
          email: user.email,
          phone: user.phone,
          emailVerifiedAt: user.email_verified_at?.toISOString() ?? null,
          createdAt: user.created_at.toISOString(),
        },
        businessMemberships: memberships.map((m) => ({
          business: m.business,
          role: m.role.toUpperCase(),
          archivedAt: m.archived_at?.toISOString() ?? null,
          since: m.created_at.toISOString(),
        })),
        customerProfiles: customerProfiles.map((c) => ({
          business: c.business,
          name: c.name,
          email: c.email,
          phone: c.phone,
          since: c.created_at.toISOString(),
        })),
        bookings: bookings.map((k) => ({
          business: k.business,
          service: k.service_name,
          startsAt: k.starts_at.toISOString(),
          endsAt: k.ends_at.toISOString(),
          status: k.status.toUpperCase(),
          priceCents: Number(k.price_cents),
          amountDueCents: Number(k.amount_due_cents),
          customAnswers: k.custom_answers,
          cancelReason: k.cancel_reason,
          createdAt: k.created_at.toISOString(),
        })),
      };
    },

    /**
     * Borra la cuenta (pide la contraseña). Antes tiene que cancelar sus turnos futuros y dejar
     * otro administrador en sus negocios. Los turnos pasados quedan en la agenda del negocio,
     * anonimizados; sus comprobantes se borran (🗄️ Base de datos › Datos personales y retención).
     */
    async deleteAccount(userId: string, password: string): Promise<void> {
      const user = await db
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', userId)
        .executeTakeFirst();
      if (!user || !(await verifyPassword(user.password_hash, password))) {
        throw new AppError(403, 'FORBIDDEN', 'La contraseña no es correcta');
      }

      const onlyAdminOf = await db
        .selectFrom('business_members as m')
        .innerJoin('businesses as b', 'b.id', 'm.business_id')
        .select(['b.id as businessId', 'b.name'])
        .where('m.user_id', '=', userId)
        .where('m.role', '=', 'admin')
        .where('m.archived_at', 'is', null)
        .where('b.archived_at', 'is', null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('business_members as o')
                .select('o.user_id')
                .whereRef('o.business_id', '=', 'm.business_id')
                .where('o.user_id', '!=', userId)
                .where('o.role', '=', 'admin')
                .where('o.archived_at', 'is', null),
            ),
          ),
        )
        .execute();
      if (onlyAdminOf.length > 0) {
        throw new AppError(
          409,
          'LAST_ADMIN',
          'Sos el único administrador de un negocio: sumá otro administrador antes',
          onlyAdminOf,
        );
      }

      const future = await db
        .selectFrom('bookings')
        .select(['id', 'starts_at as startsAt', 'service_name as serviceName'])
        .where('customer_user_id', '=', userId)
        .where('status', 'in', ['pending_payment', 'confirmed'])
        .where('starts_at', '>', now())
        .execute();
      if (future.length > 0) {
        throw new AppError(
          409,
          'HAS_FUTURE_BOOKINGS',
          'Tenés turnos por venir: cancelalos antes de borrar la cuenta',
          future,
        );
      }

      const receipts = await db
        .selectFrom('payment_receipts as r')
        .innerJoin('bookings as k', 'k.id', 'r.booking_id')
        .innerJoin('files as f', 'f.id', 'r.file_id')
        .select(['r.id', 'r.file_id', 'f.storage_key'])
        .where('k.customer_user_id', '=', userId)
        .execute();

      await db.transaction().execute(async (trx) => {
        if (receipts.length > 0) {
          await trx
            .deleteFrom('payment_receipts')
            .where(
              'id',
              'in',
              receipts.map((r) => r.id),
            )
            .execute();
          await trx
            .deleteFrom('files')
            .where(
              'id',
              'in',
              receipts.map((r) => r.file_id),
            )
            .execute();
        }
        await trx
          .updateTable('business_customers')
          .set({
            name: DELETED_CUSTOMER_NAME,
            email: null,
            phone: null,
            notes: null,
            updated_at: now(),
          })
          .where('user_id', '=', userId)
          .execute();
        await trx
          .updateTable('bookings')
          .set({ custom_answers: '{}', access_token_hash: null, updated_at: now() })
          .where('customer_user_id', '=', userId)
          .execute();
        // Sesiones, enlaces y membresías se van en cascada; turnos y fichas quedan sin usuario.
        await trx.deleteFrom('users').where('id', '=', userId).execute();
      });

      // Los archivos se borran después de confirmar: si falla, quedan huérfanos y se avisa.
      for (const receipt of receipts) {
        try {
          await storage?.delete('private', receipt.storage_key);
        } catch (err) {
          logger.warn({ err, key: receipt.storage_key }, 'no se pudo borrar un comprobante');
        }
      }
      await recordPlatformEvent(db, logger, 'privacy.delete');
      logger.info({ receipts: receipts.length }, 'cuenta borrada');
    },
  };
}
