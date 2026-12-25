import { z } from 'zod';
import { slugSchema } from './businesses.ts';

const dateTime = z.iso.datetime({ offset: true });
const localDate = z.iso.date();

export const bookingStatuses = [
  'PENDING_PAYMENT',
  'CONFIRMED',
  'COMPLETED',
  'NO_SHOW',
  'CANCELLED',
  'EXPIRED',
] as const;
export const bookingStatusSchema = z.enum(bookingStatuses);
export type BookingStatus = z.infer<typeof bookingStatusSchema>;

/** Respuestas a los campos personalizados: id del campo → valor (texto, número o fecha). */
export const customAnswersSchema = z
  .record(z.uuid(), z.union([z.string().trim().max(500), z.number()]))
  .default({});

/** `GET /public/businesses/:slug/availability`: rango máximo de 31 días. */
export const availabilityQuerySchema = z
  .object({
    serviceId: z.uuid(),
    resourceId: z.uuid().optional(),
    from: localDate,
    to: localDate,
  })
  .refine((q) => q.from <= q.to, { path: ['to'], message: 'Tiene que ser después de «desde»' })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 31, {
    path: ['to'],
    message: 'Hasta 31 días',
  });

/**
 * `GET /businesses/:id/availability`: lo mismo para el panel, sin la antelación ni la ventana de la
 * página pública. `exceptBookingId`: el turno que se está moviendo no ocupa su propio lugar.
 */
export const businessAvailabilityQuerySchema = availabilityQuerySchema.safeExtend({
  exceptBookingId: z.uuid().optional(),
});

export const slotSchema = z.object({
  startsAt: dateTime,
  endsAt: dateTime,
  resourceIds: z.array(z.uuid()),
});
export type Slot = z.infer<typeof slotSchema>;

export const availabilitySchema = z.object({
  timezone: z.string(),
  slots: z.array(slotSchema),
});
export type Availability = z.infer<typeof availabilitySchema>;

/** Datos del cliente que reserva sin cuenta: el turno se gestiona desde el enlace del mail. */
export const bookingCustomerSchema = z.object({
  name: z.string().trim().min(1, 'Poné tu nombre').max(80),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email('Mail inválido')),
  phone: z
    .string()
    .trim()
    .min(6, 'Poné un teléfono')
    .max(30)
    .regex(/^[0-9+()\s-]+$/, 'Teléfono inválido'),
});
export type BookingCustomer = z.infer<typeof bookingCustomerSchema>;

/** `POST /public/bookings`: reserva desde la página pública, sin cuenta. */
export const createBookingInputSchema = z.object({
  businessSlug: slugSchema,
  serviceId: z.uuid(),
  resourceId: z.uuid(),
  startsAt: dateTime,
  customAnswers: customAnswersSchema,
  customer: bookingCustomerSchema,
});
export type CreateBookingInput = z.input<typeof createBookingInputSchema>;

/** `POST /businesses/:id/bookings`: el negocio carga un turno (cliente existente o nuevo). */
export const staffBookingInputSchema = z
  .object({
    serviceId: z.uuid(),
    resourceId: z.uuid(),
    startsAt: dateTime,
    customerId: z.uuid().optional(),
    customer: z
      .object({
        name: z.string().trim().min(1, 'Poné el nombre').max(80),
        email: z
          .string()
          .trim()
          .toLowerCase()
          .max(254)
          .pipe(z.email('Mail inválido'))
          .nullable()
          .default(null),
        phone: z.string().trim().max(30).nullable().default(null),
      })
      .refine((c) => c.email !== null || c.phone !== null, {
        path: ['phone'],
        message: 'Poné un teléfono o un mail',
      })
      .optional(),
    internalNotes: z.string().trim().max(2000).nullable().default(null),
  })
  .refine((b) => (b.customerId === undefined) !== (b.customer === undefined), {
    path: ['customerId'],
    message: 'Elegí un cliente o cargá uno nuevo',
  });
export type StaffBookingInput = z.input<typeof staffBookingInputSchema>;

export const rescheduleInputSchema = z.object({
  startsAt: dateTime,
  resourceId: z.uuid(),
  version: z.number().int().positive(),
});
export type RescheduleInput = z.infer<typeof rescheduleInputSchema>;

export const cancelInputSchema = z.object({
  reason: z.string().trim().max(500).nullable().default(null),
});

export const bookingNotesInputSchema = z.object({
  internalNotes: z.string().trim().max(2000).nullable(),
});

export const reassignInputSchema = z.object({
  fromResourceId: z.uuid(),
  toResourceId: z.uuid(),
});

export const bookingSchema = z.object({
  id: z.uuid(),
  status: bookingStatusSchema,
  source: z.enum(['ONLINE', 'STAFF']),
  startsAt: dateTime,
  endsAt: dateTime,
  serviceId: z.uuid(),
  serviceName: z.string(),
  durationMinutes: z.number(),
  priceCents: z.number(),
  amountDueCents: z.number(),
  paymentDueAt: dateTime.nullable(),
  /** El último comprobante subido, si hay. */
  receipt: z
    .object({
      status: z.enum(['PENDING_REVIEW', 'APPROVED', 'REJECTED']),
      rejectReason: z.string().nullable(),
    })
    .nullable(),
  resourceId: z.uuid(),
  resourceName: z.string(),
  customAnswers: z.record(z.string(), z.union([z.string(), z.number()])),
  cancelledBy: z.enum(['CUSTOMER', 'BUSINESS']).nullable(),
  cancelledLate: z.boolean(),
  version: z.number(),
  business: z.object({
    name: z.string(),
    slug: z.string(),
    timezone: z.string(),
    address: z.string().nullable(),
  }),
  /** Hasta cuándo el cliente puede cancelar o reprogramar sin que cuente como tarde. */
  cancelDeadline: dateTime,
  updatedAt: dateTime,
});
export type Booking = z.infer<typeof bookingSchema>;

/** Un turno visto por el negocio: suma la ficha del cliente y las notas internas. */
export const agendaBookingSchema = bookingSchema.extend({
  customer: z.object({
    id: z.uuid(),
    name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    noShowCount: z.number(),
  }),
  internalNotes: z.string().nullable(),
});
export type AgendaBooking = z.infer<typeof agendaBookingSchema>;

export const agendaQuerySchema = z.object({
  date: localDate.optional(),
  resourceId: z.uuid().optional(),
  status: bookingStatusSchema.optional(),
  since: dateTime.optional(),
});

/** Respuesta de `POST /bookings`: si cobra, los datos de la transferencia. */
export const createdBookingSchema = z.object({
  booking: bookingSchema,
  payment: z
    .object({
      alias: z.string().nullable(),
      cbu: z.string().nullable(),
      holder: z.string().nullable(),
      policyText: z.string().nullable(),
    })
    .nullable(),
});
export type CreatedBooking = z.infer<typeof createdBookingSchema>;

export const customerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  hasAccount: z.boolean(),
  notes: z.string().nullable(),
  blocked: z.boolean(),
  noShowCount: z.number(),
  createdAt: dateTime,
});
export type Customer = z.infer<typeof customerSchema>;

export const customerUpdateSchema = z.object({
  notes: z.string().trim().max(2000).nullable(),
});

const invalidCursor = 'El cursor de la página no es válido';

/**
 * Cursor de clientes: `[nombre, id]` en JSON y base64url (lo arma la API). Acá se valida la forma;
 * si el contenido no cierra, la API empieza desde el principio.
 */
const customersCursorSchema = z
  .string()
  .max(200)
  .regex(/^[\w-]+$/, invalidCursor);

export const customersQuerySchema = z.object({
  query: z.string().trim().max(100).optional(),
  cursor: customersCursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
