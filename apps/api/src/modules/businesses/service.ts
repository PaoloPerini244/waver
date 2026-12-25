import { createHash, randomUUID } from 'node:crypto';
import {
  PHOTO_MAX_BYTES,
  photoContentTypes,
  settingsProblems,
  type acceptInvitationInputSchema,
  type Business,
  type BusinessDetail,
  type confirmPhotoInputSchema,
  type createBusinessInputSchema,
  type Invitation,
  type invitationInputSchema,
  type Member as MemberDto,
  type Membership,
  type photoUploadInputSchema,
  type PhotoUpload,
  type Settings,
  type updateBusinessInputSchema,
  type updateMemberInputSchema,
  type updateSettingsInputSchema,
  type User,
} from '@waver/shared';
import type { Kysely } from 'kysely';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Database, MemberRole } from '../../db/schema.ts';
import { leaveTenantRole, withTenant } from '../../db/tenant.ts';
import { AppError } from '../../http/errors.ts';
import { hashToken, newToken } from '../accounts/tokens.ts';
import { changedFields, recordAudit } from '../audit/log.ts';
import { findFutureBookings } from '../bookings/future.ts';
import { normalizePhoto, sniffImageType } from '../files/images.ts';
import type { FileStorage } from '../files/storage.ts';
import type { MailSender } from '../notifications/mail.ts';
import type { JobQueue } from '../notifications/queue.ts';
import { invitationMail } from './emails.ts';
import { authorize, type Member } from './policies.ts';
import * as repo from './repository.ts';
import { trackEvent } from '../metrics/events.ts';

const DAY = 24 * 60 * 60_000;
const INVITATION_TTL_MS = 7 * DAY;

export const jobs = { invitationCreated: 'business.invitation-created' } as const;
const invitationJobSchema = z.object({ invitationId: z.uuid() });

export interface BusinessesDeps {
  db: Kysely<Database>;
  queue: JobQueue;
  mailSender: MailSender;
  logger: Logger;
  appUrl: string;
  /** Secreto para el HMAC de los tokens de invitación (`SESSION_SECRET`). */
  tokenSecret: string;
  /** Sin almacenamiento configurado, las subidas responden 503. */
  storage?: FileStorage | undefined;
  now?: () => Date;
}

type BusinessRow = Awaited<ReturnType<typeof repo.findBusiness>>;
type SettingsRow = Awaited<ReturnType<typeof repo.findSettings>>;

const toRole = (role: MemberRole) => role.toUpperCase() as 'ADMIN' | 'STAFF';
const fromRole = (role: 'ADMIN' | 'STAFF') => role.toLowerCase() as MemberRole;
const isUniqueViolation = (err: unknown) => (err as { code?: unknown }).code === '23505';

const slugTaken = () => new AppError(409, 'SLUG_TAKEN', 'Ese enlace ya lo usa otro negocio');
const unknownResource = () =>
  new AppError(422, 'VALIDATION_ERROR', 'El recurso no existe en este negocio', [
    { path: ['resourceId'], message: 'Recurso inexistente' },
  ]);

function toSettings(row: SettingsRow): Settings {
  return {
    minNoticeMinutes: row.min_notice_minutes,
    maxAdvanceDays: row.max_advance_days,
    slotIntervalMinutes: row.slot_interval_minutes,
    cancelMinHours: row.cancel_min_hours,
    maxActiveBookingsPerCustomer: row.max_active_bookings_per_customer,
    paymentMode: row.payment_mode.toUpperCase() as Settings['paymentMode'],
    depositKind: row.deposit_kind ? (row.deposit_kind.toUpperCase() as 'AMOUNT' | 'PERCENT') : null,
    depositValue: row.deposit_value === null ? null : Number(row.deposit_value),
    depositPolicyText: row.deposit_policy_text,
    paymentWindowMinutes: row.payment_window_minutes,
    transferAlias: row.transfer_alias,
    transferCbu: row.transfer_cbu,
    transferHolder: row.transfer_holder,
  };
}

export type BusinessesService = ReturnType<typeof createBusinessesService>;

/** Configuración de cobro y datos de transferencia: sus cambios se auditan. */
const PAYMENT_SETTINGS_FIELDS = [
  'paymentMode',
  'depositKind',
  'depositValue',
  'depositPolicyText',
  'paymentWindowMinutes',
  'transferAlias',
  'transferCbu',
  'transferHolder',
] as const;

export function createBusinessesService(deps: BusinessesDeps) {
  const { db, queue, mailSender, logger, appUrl, tokenSecret, storage } = deps;
  const now = deps.now ?? (() => new Date());
  const hash = (token: string) => hashToken(token, tokenSecret);

  async function present(trx: Kysely<Database>, row: BusinessRow): Promise<Business> {
    let photoUrl: string | null = null;
    if (row.photo_file_id && storage) {
      const file = await trx
        .selectFrom('files')
        .select('storage_key')
        .where('id', '=', row.photo_file_id)
        .executeTakeFirst();
      if (file) photoUrl = storage.publicUrl(file.storage_key);
    }
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      address: row.address,
      phone: row.phone,
      timezone: row.timezone,
      currency: row.currency,
      bookingInfoText: row.booking_info_text,
      infoText: row.info_text,
      photoUrl,
    };
  }

  const actor = (member: Member) => ({
    businessId: member.businessId,
    actorUserId: member.userId,
  });

  const tenant = <T>(member: Member, fn: (trx: Kysely<Database>) => Promise<T>) =>
    withTenant(db, member, fn);

  function requireStorage(): FileStorage {
    if (!storage)
      throw new AppError(503, 'NOT_READY', 'Las subidas de archivos no están configuradas');
    return storage;
  }

  async function assertResourceExists(trx: Kysely<Database>, resourceId: string | null) {
    if (!resourceId) return;
    const found = await trx
      .selectFrom('resources')
      .select('id')
      .where('id', '=', resourceId)
      .where('archived_at', 'is', null)
      .executeTakeFirst();
    if (!found) throw unknownResource();
  }

  return {
    async membershipsOf(userId: string): Promise<Membership[]> {
      const rows = await repo.listMemberships(db, userId);
      return rows.map((row) => ({
        businessId: row.id,
        name: row.name,
        slug: row.slug,
        role: toRole(row.role),
      }));
    },

    /** Membresía activa de la persona en ese negocio; `null` si no es miembro (se responde 404). */
    async findMember(businessId: string, userId: string): Promise<Member | null> {
      const row = await repo.findMembership(db, businessId, userId);
      return row ? { businessId, userId, role: row.role, resourceId: row.resource_id } : null;
    },

    async create(
      user: User,
      input: z.output<typeof createBusinessInputSchema>,
    ): Promise<BusinessDetail> {
      if (!user.emailVerified) {
        throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Confirmá tu mail antes de crear un negocio');
      }
      if (await repo.slugTaken(db, input.slug)) throw slugTaken();
      try {
        const business = await db.transaction().execute(async (trx) => {
          const row = await repo.insertBusiness(trx, input);
          await trx.insertInto('business_settings').values({ business_id: row.id }).execute();
          await trackEvent(trx, row.id, 'business_created');
          await repo.upsertMember(trx, {
            business_id: row.id,
            user_id: user.id,
            role: 'admin',
            resource_id: null,
          });
          return present(trx, row);
        });
        return { business, role: 'ADMIN', resourceId: null };
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    async get(member: Member): Promise<BusinessDetail> {
      authorize(member, 'business:read');
      const business = await tenant(member, async (trx) =>
        present(trx, await repo.findBusiness(trx, member.businessId)),
      );
      return { business, role: toRole(member.role), resourceId: member.resourceId };
    },

    async update(
      member: Member,
      input: z.output<typeof updateBusinessInputSchema>,
    ): Promise<Business> {
      authorize(member, 'business:update');
      // La historia de enlaces de otros negocios no se ve desde adentro del negocio (RLS).
      if (input.slug && (await repo.slugTaken(db, input.slug, member.businessId)))
        throw slugTaken();
      try {
        return await tenant(member, async (trx) => {
          const current = await repo.findBusiness(trx, member.businessId);
          const { bookingInfoText, infoText, ...rest } = input;
          const row = await repo.updateBusiness(trx, member.businessId, {
            ...rest,
            ...(bookingInfoText !== undefined && { booking_info_text: bookingInfoText }),
            ...(infoText !== undefined && { info_text: infoText }),
          });
          if (input.slug && input.slug !== current.slug) {
            await repo.recordSlugChange(trx, member.businessId, current.slug, input.slug);
          }
          return present(trx, row);
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw slugTaken();
        throw err;
      }
    },

    async getSettings(member: Member): Promise<Settings> {
      authorize(member, 'business:read');
      return toSettings(await tenant(member, (trx) => repo.findSettings(trx, member.businessId)));
    },

    async updateSettings(
      member: Member,
      input: z.output<typeof updateSettingsInputSchema>,
    ): Promise<Settings> {
      authorize(member, 'business:update');
      return tenant(member, async (trx) => {
        const before = toSettings(await repo.findSettings(trx, member.businessId));
        const next = { ...before, ...input };
        const problems = settingsProblems(next);
        if (problems.length > 0) {
          throw new AppError(422, 'VALIDATION_ERROR', 'Datos inválidos', problems);
        }
        const row = await repo.updateSettings(trx, member.businessId, {
          min_notice_minutes: next.minNoticeMinutes,
          max_advance_days: next.maxAdvanceDays,
          slot_interval_minutes: next.slotIntervalMinutes,
          cancel_min_hours: next.cancelMinHours,
          max_active_bookings_per_customer: next.maxActiveBookingsPerCustomer,
          payment_mode: next.paymentMode.toLowerCase() as 'none' | 'deposit' | 'full',
          deposit_kind:
            next.paymentMode === 'DEPOSIT' && next.depositKind
              ? (next.depositKind.toLowerCase() as 'amount' | 'percent')
              : null,
          deposit_value: next.paymentMode === 'DEPOSIT' ? next.depositValue : null,
          deposit_policy_text: next.depositPolicyText,
          payment_window_minutes: next.paymentWindowMinutes,
          transfer_alias: next.transferAlias,
          transfer_cbu: next.transferCbu,
          transfer_holder: next.transferHolder,
        });
        const after = toSettings(row);
        const changes = changedFields(before, after, PAYMENT_SETTINGS_FIELDS);
        if (Object.keys(changes).length > 0) {
          await recordAudit(trx, {
            ...actor(member),
            action: 'settings.payment_updated',
            entityType: 'business',
            entityId: member.businessId,
            data: { changes },
          });
        }
        return after;
      });
    },

    // Miembros.
    async listMembers(member: Member): Promise<MemberDto[]> {
      authorize(member, 'members:manage');
      const rows = await tenant(member, (trx) => repo.listMembers(trx, member.businessId));
      return rows.map((row) => ({
        userId: row.user_id,
        name: row.name,
        email: row.email,
        role: toRole(row.role),
        resourceId: row.resource_id,
        archivedAt: row.archived_at?.toISOString() ?? null,
      }));
    },

    async updateMember(
      member: Member,
      userId: string,
      input: z.output<typeof updateMemberInputSchema>,
    ): Promise<void> {
      authorize(member, 'members:manage');
      await tenant(member, async (trx) => {
        if (input.resourceId !== undefined) await assertResourceExists(trx, input.resourceId);
        if (input.role === 'STAFF' && (await isLastAdmin(trx, member.businessId, userId))) {
          throw lastAdmin();
        }
        const before = await trx
          .selectFrom('business_members')
          .select(['role', 'resource_id'])
          .where('user_id', '=', userId)
          .executeTakeFirst();
        const updated = await repo.updateMember(trx, member.businessId, userId, {
          ...(input.role && { role: fromRole(input.role) }),
          ...(input.resourceId !== undefined && { resource_id: input.resourceId }),
        });
        if (!before || !updated) throw new AppError(404, 'NOT_FOUND', 'No encontrado');
        const changes = changedFields(
          { role: toRole(before.role), resourceId: before.resource_id },
          {
            role: input.role ?? toRole(before.role),
            resourceId: input.resourceId !== undefined ? input.resourceId : before.resource_id,
          },
          ['role', 'resourceId'],
        );
        if (Object.keys(changes).length > 0) {
          await recordAudit(trx, {
            ...actor(member),
            action: 'member.updated',
            entityType: 'user',
            entityId: userId,
            data: { changes },
          });
        }
      });
    },

    async archiveMember(member: Member, userId: string): Promise<void> {
      authorize(member, 'members:manage');
      await tenant(member, async (trx) => {
        if (await isLastAdmin(trx, member.businessId, userId)) throw lastAdmin();
        const target = await trx
          .selectFrom('business_members')
          .select('resource_id')
          .where('user_id', '=', userId)
          .executeTakeFirst();
        if (!target) throw new AppError(404, 'NOT_FOUND', 'No encontrado');
        if (target.resource_id) {
          const future = await findFutureBookings(trx, { resourceId: target.resource_id });
          if (future.length > 0) {
            throw new AppError(
              409,
              'HAS_FUTURE_BOOKINGS',
              'Tiene turnos futuros: reasignalos antes',
              future,
            );
          }
        }
        await repo.updateMember(trx, member.businessId, userId, { archived_at: now() });
        await recordAudit(trx, {
          ...actor(member),
          action: 'member.archived',
          entityType: 'user',
          entityId: userId,
        });
      });
    },

    // Invitaciones.
    async listInvitations(member: Member): Promise<Invitation[]> {
      authorize(member, 'members:manage');
      const rows = await tenant(member, (trx) =>
        repo.listPendingInvitations(trx, member.businessId, now()),
      );
      return rows.map(toInvitation);
    },

    async invite(
      member: Member,
      input: z.output<typeof invitationInputSchema>,
    ): Promise<Invitation> {
      authorize(member, 'members:manage');
      const invitation = await tenant(member, async (trx) => {
        await assertResourceExists(trx, input.resourceId);
        const already = await trx
          .selectFrom('business_members')
          .innerJoin('users', 'users.id', 'business_members.user_id')
          .select('users.id')
          .where('users.email', '=', input.email)
          .where('business_members.archived_at', 'is', null)
          .executeTakeFirst();
        if (already) throw new AppError(409, 'CONFLICT', 'Esa persona ya es miembro del negocio');
        // Invitar de nuevo al mismo mail reemplaza la invitación pendiente.
        await trx
          .deleteFrom('invitations')
          .where('email', '=', input.email)
          .where('accepted_at', 'is', null)
          .execute();
        const row = await trx
          .insertInto('invitations')
          .values({
            business_id: member.businessId,
            email: input.email,
            role: fromRole(input.role),
            resource_id: input.resourceId,
            invited_by: member.userId,
            expires_at: new Date(now().getTime() + INVITATION_TTL_MS),
          })
          .returning(repo.invitationColumns)
          .executeTakeFirstOrThrow();
        await recordAudit(trx, {
          ...actor(member),
          action: 'invitation.created',
          entityType: 'invitation',
          entityId: row.id,
          data: { email: input.email, role: input.role },
        });
        await leaveTenantRole(trx);
        await queue.send(trx, jobs.invitationCreated, { invitationId: row.id });
        return row;
      });
      void queue.drain();
      return toInvitation(invitation);
    },

    async revokeInvitation(member: Member, invitationId: string): Promise<void> {
      authorize(member, 'members:manage');
      await tenant(member, async (trx) => {
        const deleted = await trx
          .deleteFrom('invitations')
          .where('id', '=', invitationId)
          .where('accepted_at', 'is', null)
          .returning('email')
          .executeTakeFirst();
        if (!deleted) throw new AppError(404, 'NOT_FOUND', 'No encontrado');
        await recordAudit(trx, {
          ...actor(member),
          action: 'invitation.revoked',
          entityType: 'invitation',
          entityId: invitationId,
          data: { email: deleted.email },
        });
      });
    },

    /** Hay una invitación del equipo vigente con ese token (para crear cuenta sin código). */
    async isInvitationPending(token: string): Promise<boolean> {
      const invitation = await db
        .selectFrom('invitations')
        .select('id')
        .where('token_hash', '=', hash(token))
        .where('accepted_at', 'is', null)
        .where('expires_at', '>', now())
        .executeTakeFirst();
      return Boolean(invitation);
    },

    /** La acepta solo la cuenta con el mail invitado, ya verificado. */
    async acceptInvitation(
      user: User,
      { token }: z.output<typeof acceptInvitationInputSchema>,
    ): Promise<Membership> {
      const invitation = await db
        .selectFrom('invitations')
        .innerJoin('businesses', 'businesses.id', 'invitations.business_id')
        .select([
          'invitations.id',
          'invitations.business_id',
          'invitations.email',
          'invitations.role',
          'invitations.resource_id',
          'businesses.name',
          'businesses.slug',
        ])
        .where('invitations.token_hash', '=', hash(token))
        .where('invitations.accepted_at', 'is', null)
        .where('invitations.expires_at', '>', now())
        .where('businesses.archived_at', 'is', null)
        .executeTakeFirst();
      if (!invitation) {
        throw new AppError(404, 'NOT_FOUND', 'La invitación no existe, ya se usó o venció');
      }
      if (invitation.email.toLowerCase() !== user.email.toLowerCase()) {
        throw new AppError(403, 'FORBIDDEN', 'Esta invitación es para otro mail');
      }
      if (!user.emailVerified) {
        throw new AppError(
          403,
          'EMAIL_NOT_VERIFIED',
          'Confirmá tu mail antes de aceptar la invitación',
        );
      }
      await db.transaction().execute(async (trx) => {
        const used = await trx
          .updateTable('invitations')
          .set({ accepted_at: now() })
          .where('id', '=', invitation.id)
          .where('accepted_at', 'is', null)
          .executeTakeFirst();
        if (used.numUpdatedRows === 0n) {
          throw new AppError(404, 'NOT_FOUND', 'La invitación no existe, ya se usó o venció');
        }
        await repo.upsertMember(trx, {
          business_id: invitation.business_id,
          user_id: user.id,
          role: invitation.role,
          resource_id: invitation.resource_id,
        });
        await recordAudit(trx, {
          businessId: invitation.business_id,
          actorUserId: user.id,
          action: 'invitation.accepted',
          entityType: 'invitation',
          entityId: invitation.id,
          data: { email: invitation.email, role: toRole(invitation.role) },
        });
      });
      return {
        businessId: invitation.business_id,
        name: invitation.name,
        slug: invitation.slug,
        role: toRole(invitation.role),
      };
    },

    // Foto de perfil.
    async createPhotoUpload(
      member: Member,
      input: z.output<typeof photoUploadInputSchema>,
    ): Promise<PhotoUpload> {
      authorize(member, 'business:update');
      const files = requireStorage();
      const key = `uploads/${randomUUID()}`;
      const file = await tenant(member, (trx) =>
        trx
          .insertInto('files')
          .values({
            business_id: member.businessId,
            uploaded_by: member.userId,
            kind: 'business_photo',
            storage_key: key,
            content_type: input.contentType,
            size_bytes: input.sizeBytes,
          })
          .returning('id')
          .executeTakeFirstOrThrow(),
      );
      const { url, headers } = await files.presignPut(
        'private',
        key,
        input.contentType,
        input.sizeBytes,
      );
      return { fileId: file.id, uploadUrl: url, headers };
    },

    /** Verifica la firma y el tamaño reales, re-codifica sin metadatos y la publica. */
    async confirmPhoto(
      member: Member,
      { fileId }: z.output<typeof confirmPhotoInputSchema>,
    ): Promise<Business> {
      authorize(member, 'business:update');
      const files = requireStorage();
      const file = await tenant(member, (trx) =>
        trx
          .selectFrom('files')
          .select(['id', 'storage_key'])
          .where('id', '=', fileId)
          .where('kind', '=', 'business_photo')
          .where('status', '=', 'pending')
          .executeTakeFirst(),
      );
      if (!file) throw new AppError(404, 'NOT_FOUND', 'No encontrado');

      const rejected = async (message: string) => {
        await files.delete('private', file.storage_key);
        return new AppError(422, 'VALIDATION_ERROR', message);
      };
      const bytes = await files.get('private', file.storage_key);
      if (!bytes) throw new AppError(422, 'VALIDATION_ERROR', 'Todavía no llegó la foto');
      if (bytes.length > PHOTO_MAX_BYTES) throw await rejected('La foto puede pesar hasta 2 MB');
      const type = sniffImageType(bytes);
      if (!type || !(photoContentTypes as readonly string[]).includes(type)) {
        throw await rejected('La foto tiene que ser JPG, PNG o WEBP');
      }
      let photo: Buffer;
      try {
        photo = await normalizePhoto(bytes);
      } catch {
        throw await rejected('No se pudo leer la imagen');
      }
      const digest = createHash('sha256').update(photo).digest('hex').slice(0, 16);
      // Con el id del archivo: la misma foto subida dos veces no repite la clave (es única).
      const finalKey = `business-photos/${member.businessId}/${digest}-${file.id}.webp`;
      await files.put('public', finalKey, photo, 'image/webp');
      await files.delete('private', file.storage_key);

      const { business, previousKey } = await tenant(member, async (trx) => {
        const previous = await repo.findBusiness(trx, member.businessId);
        await trx
          .updateTable('files')
          .set({
            storage_key: finalKey,
            content_type: 'image/webp',
            size_bytes: photo.length,
            status: 'ready',
          })
          .where('id', '=', file.id)
          .execute();
        let previousKey: string | undefined;
        if (previous.photo_file_id && previous.photo_file_id !== file.id) {
          const old = await trx
            .deleteFrom('files')
            .where('id', '=', previous.photo_file_id)
            .returning('storage_key')
            .executeTakeFirst();
          previousKey = old?.storage_key;
        }
        const row = await repo.updateBusiness(trx, member.businessId, { photo_file_id: file.id });
        return { business: await present(trx, row), previousKey };
      });
      if (previousKey && previousKey !== finalKey) {
        await files.delete('public', previousKey).catch((err: unknown) => {
          logger.warn({ err }, 'no se pudo borrar la foto anterior');
        });
      }
      return business;
    },

    /** Página pública: el negocio por su enlace, o el enlace nuevo si cambió. */
    async findPublic(
      slug: string,
    ): Promise<{ business: Business } | { redirectTo: string } | null> {
      const row = await repo.findBusinessBySlug(db, slug);
      if (row) return { business: await present(db, row) };
      const moved = await repo.findSlugRedirect(db, slug);
      return moved ? { redirectTo: moved.slug } : null;
    },

    jobHandlers: {
      /** Crea el enlace al mandar el mail: el token nunca se guarda en claro. */
      async [jobs.invitationCreated](data: unknown) {
        const { invitationId } = invitationJobSchema.parse(data);
        const invitation = await db
          .selectFrom('invitations')
          .innerJoin('businesses', 'businesses.id', 'invitations.business_id')
          .select(['invitations.email', 'invitations.role', 'businesses.name'])
          .where('invitations.id', '=', invitationId)
          .where('invitations.accepted_at', 'is', null)
          .where('invitations.expires_at', '>', now())
          .executeTakeFirst();
        if (!invitation) return;
        const token = newToken();
        await db
          .updateTable('invitations')
          .set({ token_hash: hash(token) })
          .where('id', '=', invitationId)
          .execute();
        await mailSender.send(
          invitationMail(
            invitation.email,
            invitation.name,
            invitation.role,
            `${appUrl}/invitacion?token=${token}`,
          ),
        );
      },
    },
  };

  async function isLastAdmin(trx: Kysely<Database>, businessId: string, userId: string) {
    // Bloquea a los administradores: dos que se quitan a la vez no dejan el negocio sin ninguno.
    await trx
      .selectFrom('business_members')
      .select('user_id')
      .where('business_id', '=', businessId)
      .where('role', '=', 'admin')
      .where('archived_at', 'is', null)
      .orderBy('user_id')
      .forUpdate()
      .execute();
    const target = await trx
      .selectFrom('business_members')
      .select(['role', 'archived_at'])
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (!target || target.role !== 'admin' || target.archived_at) return false;
    return (await repo.countActiveAdmins(trx, businessId)) <= 1;
  }
}

function lastAdmin() {
  return new AppError(409, 'LAST_ADMIN', 'El negocio necesita al menos un administrador');
}

function toInvitation(row: {
  id: string;
  email: string;
  role: MemberRole;
  resource_id: string | null;
  expires_at: Date;
}): Invitation {
  return {
    id: row.id,
    email: row.email,
    role: toRole(row.role),
    resourceId: row.resource_id,
    expiresAt: row.expires_at.toISOString(),
  };
}
