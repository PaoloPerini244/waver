import { sql, type Kysely } from 'kysely';

// Bot de turnos con IA (ficha «Bot de turnos con IA»): una sesión por pestaña de `/probar` (con los
// datos del cliente que guardó), sus mensajes (con la traza de cada respuesta), los turnos que el
// bot propuso (y el que se reservó con el botón) y el gasto en la IA por mensaje. Solo la demo usa el
// bot; el reinicio nocturno no toca estas tablas.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('bot_sessions')
    .addColumn('id', 'uuid', (c) => c.primaryKey())
    .addColumn('invite_id', 'uuid', (c) => c.references('demo_invites.id').onDelete('set null'))
    .addColumn('customer', 'jsonb')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createTable('bot_messages')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('session_id', 'uuid', (c) =>
      c.notNull().references('bot_sessions.id').onDelete('cascade'),
    )
    .addColumn('direction', 'text', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull())
    .addColumn('buttons', 'jsonb')
    .addColumn('trace', 'jsonb')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addCheckConstraint(
      'bot_messages_check',
      sql`direction in ('in', 'out') and length(body) between 1 and 4000`,
    )
    .execute();
  await db.schema
    .createIndex('bot_messages_session_idx')
    .on('bot_messages')
    .columns(['session_id', 'created_at'])
    .execute();
  // Los turnos se nombran por número de la conversación: el modelo nunca ve ids ni tokens.
  await db.schema
    .createTable('bot_proposals')
    .addColumn('session_id', 'uuid', (c) =>
      c.notNull().references('bot_sessions.id').onDelete('cascade'),
    )
    .addColumn('n', 'integer', (c) => c.notNull())
    .addColumn('service_id', 'uuid', (c) => c.notNull())
    .addColumn('resource_id', 'uuid', (c) => c.notNull())
    .addColumn('starts_at', 'timestamptz', (c) => c.notNull())
    .addColumn('booking_id', 'uuid', (c) => c.references('bookings.id').onDelete('set null'))
    // Cambio propuesto con `cambiar_turno` (se aplica con el botón «Sí, cambiar»).
    .addColumn('change_starts_at', 'timestamptz')
    .addColumn('change_resource_id', 'uuid')
    // Lo último que hizo el chat con el turno, para resaltarlo en «Lo que ve el negocio».
    .addColumn('action', 'text', (c) =>
      c.check(sql`action in ('booked', 'cancelled', 'rescheduled')`),
    )
    .addColumn('acted_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('bot_proposals_pkey', ['session_id', 'n'])
    .execute();
  await db.schema
    .createIndex('bot_proposals_booking_idx')
    .on('bot_proposals')
    .column('booking_id')
    .execute();
  await db.schema
    .createTable('llm_usage')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('session_id', 'uuid', (c) => c.references('bot_sessions.id').onDelete('set null'))
    .addColumn('message_id', 'uuid', (c) =>
      c.unique().references('bot_messages.id').onDelete('set null'),
    )
    .addColumn('model', 'text', (c) => c.notNull())
    .addColumn('rounds', 'integer', (c) => c.notNull())
    .addColumn('input_tokens', 'integer', (c) => c.notNull())
    .addColumn('output_tokens', 'integer', (c) => c.notNull())
    .addColumn('cache_read_tokens', 'integer', (c) => c.notNull())
    .addColumn('cost_usd', sql`numeric(12, 6)`, (c) => c.notNull())
    .addColumn('ms', 'integer', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createIndex('llm_usage_created_idx')
    .on('llm_usage')
    .column('created_at')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('llm_usage').execute();
  await db.schema.dropTable('bot_proposals').execute();
  await db.schema.dropTable('bot_messages').execute();
  await db.schema.dropTable('bot_sessions').execute();
}
