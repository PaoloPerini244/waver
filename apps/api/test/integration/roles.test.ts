import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/database.ts';
import { createPgLimitStore } from '../../src/http/rate-limit.ts';

// La API (y estos tests) usan turnok_api; el dueño solo migra (🔐 Seguridad › Roles de la base).
const url = process.env.DATABASE_URL_DIRECT ?? process.env.DATABASE_URL;
if (!url) throw new Error('Falta DATABASE_URL_DIRECT para los tests de integración');
const db = createDatabase(url, { max: 2 });

afterAll(async () => {
  await db.destroy();
});

const fails = (query: string) =>
  expect(sql.raw(query).execute(db)).rejects.toThrow(/permission denied|must be owner/);

describe('usuario de la API', () => {
  it('es turnok_api, con los tiempos máximos de D50', async () => {
    const { rows } = await sql<{
      user: string;
      statement: string;
      idle: string;
    }>`select current_user as user, current_setting('statement_timeout') as statement,
        current_setting('idle_in_transaction_session_timeout') as idle`.execute(db);
    expect(rows[0]).toEqual({ user: 'turnok_api', statement: '15s', idle: '30s' });
  });

  it('no es dueño de nada ni puede cambiar el esquema', async () => {
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from pg_class c join pg_roles r on r.oid = c.relowner
      where r.rolname = current_user`.execute(db);
    expect(rows[0]?.n).toBe(0);
    await fails('create table intruso (id int)');
    await fails('alter table users add column intruso int');
    await fails('drop table bookings');
    await fails('truncate sessions');
    await fails('select * from kysely_migration');
    await fails('alter table bookings disable row level security');
  });

  it('la auditoría solo se agrega: no se edita ni se borra', async () => {
    await fails(`update audit_log set action = 'x'`);
    await fails('delete from audit_log');
    await fails('delete from product_events');
  });

  it('dentro de un negocio (turnok_app) no ve las filas de otro', async () => {
    const rows = await db.transaction().execute(async (trx) => {
      await sql`select set_config('app.business_id', ${randomUUID()}, true)`.execute(trx);
      await sql`set local role turnok_app`.execute(trx);
      return trx.selectFrom('bookings').select('id').execute();
    });
    expect(rows).toEqual([]);
  });

  it('dentro de un negocio no puede editar otro negocio', async () => {
    const other = await db.selectFrom('businesses').select('id').executeTakeFirst();
    if (!other) return;
    const result = await db.transaction().execute(async (trx) => {
      await sql`select set_config('app.business_id', ${randomUUID()}, true)`.execute(trx);
      await sql`set local role turnok_app`.execute(trx);
      return trx
        .updateTable('businesses')
        .set({ name: 'Intruso' })
        .where('id', '=', other.id)
        .executeTakeFirst();
    });
    expect(result.numUpdatedRows).toBe(0n);
  });
});

describe('límites de intentos en Postgres', () => {
  const store = createPgLimitStore(db);

  it('cuenta entre pedidos a la vez sin perder intentos y guarda la clave como hash', async () => {
    const key = `prueba|${randomUUID()}`;
    const results = await Promise.all(Array.from({ length: 5 }, () => store.hit(key, 60_000)));
    expect(results.map((r) => r.count).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(await store.count(key)).toBe(5);
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from rate_limits where key like ${'%' + key + '%'}`.execute(db);
    expect(rows[0]?.n).toBe(0);
    await store.reset(key);
    expect(await store.count(key)).toBe(0);
  });

  it('vuelve a empezar al vencer la ventana y purge borra lo vencido', async () => {
    const key = `prueba|${randomUUID()}`;
    await store.hit(key, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await store.count(key)).toBe(0);
    expect((await store.hit(key, 60_000)).count).toBe(1);
    const other = `prueba|${randomUUID()}`;
    await store.hit(other, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await store.purge();
    expect((await store.hit(other, 60_000)).count).toBe(1);
  });
});
