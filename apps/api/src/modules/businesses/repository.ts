import { sql, type Kysely, type Updateable } from 'kysely';
import type { Database, MemberRole } from '../../db/schema.ts';

type Db = Kysely<Database>;

export const businessColumns = [
  'businesses.id',
  'businesses.slug',
  'businesses.name',
  'businesses.description',
  'businesses.address',
  'businesses.phone',
  'businesses.timezone',
  'businesses.currency',
  'businesses.booking_info_text',
  'businesses.info_text',
  'businesses.photo_file_id',
] as const;

/** Membresía activa en un negocio activo (con la conexión de la API, antes de entrar al negocio). */
export function findMembership(db: Db, businessId: string, userId: string) {
  return db
    .selectFrom('business_members')
    .innerJoin('businesses', 'businesses.id', 'business_members.business_id')
    .select(['business_members.role', 'business_members.resource_id'])
    .where('business_members.business_id', '=', businessId)
    .where('business_members.user_id', '=', userId)
    .where('business_members.archived_at', 'is', null)
    .where('businesses.archived_at', 'is', null)
    .executeTakeFirst();
}

export function listMemberships(db: Db, userId: string) {
  return db
    .selectFrom('business_members')
    .innerJoin('businesses', 'businesses.id', 'business_members.business_id')
    .select(['businesses.id', 'businesses.name', 'businesses.slug', 'business_members.role'])
    .where('business_members.user_id', '=', userId)
    .where('business_members.archived_at', 'is', null)
    .where('businesses.archived_at', 'is', null)
    .orderBy('businesses.name')
    .execute();
}

/** ¿El enlace ya lo usa otro negocio, hoy o antes? (los viejos redirigen, no se reciclan). */
export async function slugTaken(db: Db, slug: string, exceptBusinessId?: string) {
  const current = db.selectFrom('businesses').select('id as business_id').where('slug', '=', slug);
  const old = db
    .selectFrom('business_slug_history')
    .select('business_id')
    .where('old_slug', '=', slug);
  const rows = await current.unionAll(old).execute();
  return rows.some((row) => row.business_id !== exceptBusinessId);
}

export function insertBusiness(db: Db, values: { slug: string; name: string; timezone: string }) {
  return db
    .insertInto('businesses')
    .values(values)
    .returning(businessColumns)
    .executeTakeFirstOrThrow();
}

export function findBusiness(db: Db, id: string) {
  return db
    .selectFrom('businesses')
    .select(businessColumns)
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

export function findBusinessBySlug(db: Db, slug: string) {
  return db
    .selectFrom('businesses')
    .select(businessColumns)
    .where('slug', '=', slug)
    .where('archived_at', 'is', null)
    .executeTakeFirst();
}

export function findSlugRedirect(db: Db, oldSlug: string) {
  return db
    .selectFrom('business_slug_history')
    .innerJoin('businesses', 'businesses.id', 'business_slug_history.business_id')
    .select('businesses.slug')
    .where('business_slug_history.old_slug', '=', oldSlug)
    .where('businesses.archived_at', 'is', null)
    .executeTakeFirst();
}

export function updateBusiness(
  db: Db,
  id: string,
  changes: Partial<{
    name: string;
    slug: string;
    timezone: string;
    description: string | null;
    address: string | null;
    phone: string | null;
    booking_info_text: string | null;
    info_text: string | null;
    photo_file_id: string | null;
  }>,
) {
  return db
    .updateTable('businesses')
    .set({ ...changes, updated_at: new Date() })
    .where('id', '=', id)
    .returning(businessColumns)
    .executeTakeFirstOrThrow();
}

export async function recordSlugChange(
  db: Db,
  businessId: string,
  oldSlug: string,
  newSlug: string,
) {
  // Si vuelve a un enlace propio anterior, ese deja de ser una redirección.
  await db
    .deleteFrom('business_slug_history')
    .where('old_slug', '=', newSlug)
    .where('business_id', '=', businessId)
    .execute();
  await db
    .insertInto('business_slug_history')
    .values({ old_slug: oldSlug, business_id: businessId })
    .onConflict((oc) => oc.column('old_slug').doUpdateSet({ changed_at: sql`now()` }))
    .execute();
}

export function findSettings(db: Db, businessId: string) {
  return db
    .selectFrom('business_settings')
    .selectAll()
    .where('business_id', '=', businessId)
    .executeTakeFirstOrThrow();
}

export function updateSettings(
  db: Db,
  businessId: string,
  changes: Updateable<Database['business_settings']>,
) {
  return db
    .updateTable('business_settings')
    .set({ ...changes, updated_at: new Date() })
    .where('business_id', '=', businessId)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export function listMembers(db: Db, businessId: string) {
  return db
    .selectFrom('business_members')
    .innerJoin('users', 'users.id', 'business_members.user_id')
    .select([
      'business_members.user_id',
      'users.name',
      'users.email',
      'business_members.role',
      'business_members.resource_id',
      'business_members.archived_at',
    ])
    .where('business_members.business_id', '=', businessId)
    .orderBy('business_members.created_at')
    .execute();
}

export function countActiveAdmins(db: Db, businessId: string) {
  return db
    .selectFrom('business_members')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('business_id', '=', businessId)
    .where('role', '=', 'admin')
    .where('archived_at', 'is', null)
    .executeTakeFirstOrThrow()
    .then((row) => Number(row.count));
}

export function upsertMember(
  db: Db,
  member: { business_id: string; user_id: string; role: MemberRole; resource_id: string | null },
) {
  return db
    .insertInto('business_members')
    .values(member)
    .onConflict((oc) =>
      oc.columns(['business_id', 'user_id']).doUpdateSet({
        role: member.role,
        resource_id: member.resource_id,
        archived_at: null,
      }),
    )
    .execute();
}

export function updateMember(
  db: Db,
  businessId: string,
  userId: string,
  changes: { role?: MemberRole; resource_id?: string | null; archived_at?: Date | null },
) {
  return db
    .updateTable('business_members')
    .set(changes)
    .where('business_id', '=', businessId)
    .where('user_id', '=', userId)
    .returning(['user_id'])
    .executeTakeFirst();
}

export const invitationColumns = [
  'invitations.id',
  'invitations.email',
  'invitations.role',
  'invitations.resource_id',
  'invitations.expires_at',
] as const;

export function listPendingInvitations(db: Db, businessId: string, now: Date) {
  return db
    .selectFrom('invitations')
    .select(invitationColumns)
    .where('business_id', '=', businessId)
    .where('accepted_at', 'is', null)
    .where('expires_at', '>', now)
    .orderBy('created_at', 'desc')
    .execute();
}
