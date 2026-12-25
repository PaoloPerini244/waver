import { demoCustomer } from '@waver/shared';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../../db/schema.ts';

/** El negocio está en Buenos Aires (UTC−3 todo el año). */
const utcOffsetHours = -3;

/** Fecha y hora del negocio pasadas a instante: `daysFromToday` días hábiles desde hoy. */
function localTime(daysFromToday: number, hour: number, minute = 0): Date {
  const today = new Date(Date.now() + utcOffsetHours * 3_600_000);
  const date = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + daysFromToday),
  );
  // Domingo cerrado: el turno pasa al lunes.
  if (date.getUTCDay() === 0) date.setUTCDate(date.getUTCDate() + (daysFromToday < 0 ? -1 : 1));
  date.setUTCHours(hour - utcOffsetHours, minute);
  return date;
}

export interface ExampleBusinessInput {
  slug: string;
  name: string;
  description: string;
  /** Quien entra como administradora (o nadie). */
  adminUserId?: string | null;
  /** Quien entra como empleada, atada a «Ana» (o nadie). */
  staffUserId?: string | null;
}

/** Información para el chat de la peluquería: la busca el bot (`buscar_info_del_negocio`). */
export const EXAMPLE_INFO_TEXT = `# Formas de pago
Aceptamos efectivo, transferencia y tarjetas de débito y crédito. Con tarjeta de crédito, hasta 3 cuotas sin interés. No aceptamos cheques.

# Seña
Para reservar se pide una seña del 30 % por transferencia. Se descuenta del total y no se devuelve si no venís.

# Cancelaciones y cambios
Podés cancelar o cambiar el turno sin cargo hasta 24 horas antes, desde el enlace del mail o por este chat. Si cancelás con menos de 24 horas, la seña no se devuelve.

# Llegadas tarde
Te esperamos hasta 15 minutos. Si llegás más tarde, puede que haya que acortar el servicio o pasarlo a otro horario.

# Horario de atención
De lunes a sábado, de 9 a 18. Domingos cerrado.

# Estacionamiento
No tenemos estacionamiento propio. Hay un garaje con descuento para clientes a media cuadra, en Corrientes 1250 (pedí el sello en la recepción).

# Chicos
Cortamos el pelo a niños desde los 3 años, siempre acompañados por un adulto. El corte infantil tiene el mismo precio que el corte.

# Mascotas
No se permiten mascotas en el local, salvo perros de asistencia.

# Accesibilidad
El local está en planta baja, sin escalones, y tiene baño adaptado.

# Productos
Usamos y vendemos productos sin TACC y veganos. Si tenés alergia a algún producto, avisá al reservar.

# Wifi
Hay wifi gratis para clientes: pedí la clave en la recepción.

# Regalos
Vendemos órdenes de regalo por el valor de cualquier servicio; se compran en el local y vencen a los 6 meses.`;

/**
 * Peluquería con datos de ejemplo (servicios, Ana y Bruno, horarios, clientes y turnos): la usan la
 * demo pública (`db:seed`) y el negocio propio de un código de crear cuenta por rol. Corre dentro
 * de la transacción de quien llama, como dueño o como `turnok_api` (sin RLS de negocio).
 */
export async function insertExampleBusiness(
  trx: Kysely<Database>,
  { slug, name, description, adminUserId = null, staffUserId = null }: ExampleBusinessInput,
): Promise<{ businessId: string }> {
  const { id: businessId } = await trx
    .insertInto('businesses')
    .values({
      slug,
      name,
      description,
      address: 'Av. Corrientes 1234, CABA',
      phone: '+54 11 5555-0000',
      booking_info_text:
        'Llegá 5 minutos antes. Si no podés venir, cancelá desde el enlace del mail.',
      info_text: EXAMPLE_INFO_TEXT,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('business_settings')
    .values({
      business_id: businessId,
      payment_mode: 'deposit',
      deposit_kind: 'percent',
      deposit_value: 30,
      deposit_policy_text: 'La seña se descuenta del total y no se devuelve si no venís.',
      payment_window_minutes: 1440,
      transfer_alias: 'waver.demo',
      transfer_holder: name,
    })
    .execute();

  const services = await trx
    .insertInto('services')
    .values([
      {
        business_id: businessId,
        name: 'Corte',
        duration_minutes: 30,
        price_cents: 1_500_000,
        position: 0,
      },
      {
        business_id: businessId,
        name: 'Color',
        duration_minutes: 90,
        price_cents: 4_500_000,
        position: 1,
      },
      {
        business_id: businessId,
        name: 'Barba',
        duration_minutes: 20,
        price_cents: 800_000,
        position: 2,
      },
    ])
    .returning(['id', 'name', 'duration_minutes', 'price_cents'])
    .execute();
  const [cut, color] = services as [(typeof services)[number], (typeof services)[number]];
  const resources = await trx
    .insertInto('resources')
    .values([
      { business_id: businessId, name: 'Ana', position: 0 },
      { business_id: businessId, name: 'Bruno', position: 1 },
    ])
    .returning('id')
    .execute();
  const [ana, bruno] = resources.map((row) => row.id) as [string, string];

  await trx
    .insertInto('resource_services')
    .values(
      [ana, bruno].flatMap((resourceId) =>
        services.map((service) => ({
          business_id: businessId,
          resource_id: resourceId,
          service_id: service.id,
        })),
      ),
    )
    .execute();
  // Lunes a sábado (0 es domingo), de 9 a 18.
  await trx
    .insertInto('availability_rules')
    .values(
      [ana, bruno].flatMap((resourceId) =>
        [1, 2, 3, 4, 5, 6].map((weekday) => ({
          business_id: businessId,
          resource_id: resourceId,
          weekday,
          start_time: '09:00',
          end_time: '18:00',
        })),
      ),
    )
    .execute();
  const members = [
    ...(adminUserId
      ? [
          {
            business_id: businessId,
            user_id: adminUserId,
            role: 'admin' as const,
            resource_id: null,
          },
        ]
      : []),
    ...(staffUserId
      ? [
          {
            business_id: businessId,
            user_id: staffUserId,
            role: 'staff' as const,
            resource_id: ana,
          },
        ]
      : []),
  ];
  if (members.length > 0) await trx.insertInto('business_members').values(members).execute();

  const customers = await trx
    .insertInto('business_customers')
    .values([
      { business_id: businessId, ...demoCustomer },
      { business_id: businessId, name: 'María López', phone: '+54 11 5555-0101' },
    ])
    .returning('id')
    .execute();
  const [carlos, maria] = customers.map((row) => row.id) as [string, string];

  const booking = (
    service: typeof cut,
    resourceId: string,
    startsAt: Date,
    extra: Partial<{
      status: Database['bookings']['status'];
      customerId: string;
      source: Database['bookings']['source'];
      amountDue: number;
      paymentDueAt: Date | null;
    }> = {},
  ) => {
    const endsAt = new Date(startsAt.getTime() + service.duration_minutes * 60_000);
    return {
      business_id: businessId,
      business_customer_id: extra.customerId ?? carlos,
      service_id: service.id,
      resource_id: resourceId,
      starts_at: startsAt,
      ends_at: endsAt,
      blocked_range: sql<string>`tstzrange(${startsAt}, ${endsAt}, '[)')`,
      status: extra.status ?? 'confirmed',
      source: extra.source ?? 'online',
      service_name: service.name,
      duration_minutes: service.duration_minutes,
      price_cents: Number(service.price_cents),
      amount_due_cents: extra.amountDue ?? 0,
      payment_due_at: extra.paymentDueAt ?? null,
    };
  };
  await trx
    .insertInto('bookings')
    .values([
      booking(cut, ana, localTime(-7, 11), { status: 'completed' }),
      booking(cut, ana, localTime(1, 10)),
      booking(color, bruno, localTime(2, 15), {
        status: 'pending_payment',
        amountDue: Math.round(Number(color.price_cents) * 0.3),
        paymentDueAt: new Date(Date.now() + 1440 * 60_000),
      }),
      booking(cut, bruno, localTime(1, 11), {
        customerId: maria,
        source: 'staff',
      }),
    ])
    .execute();
  return { businessId };
}
