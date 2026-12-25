import {
  agendaQuerySchema,
  availabilityQuerySchema,
  businessAvailabilityQuerySchema,
  bookingNotesInputSchema,
  cancelInputSchema,
  createBookingInputSchema,
  customersQuerySchema,
  customerUpdateSchema,
  reassignInputSchema,
  rescheduleInputSchema,
  slugSchema,
  staffBookingInputSchema,
} from '@waver/shared';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { AppError } from '../../http/errors.ts';
import { idParam } from '../../http/params.ts';
import { byIp, rateLimit } from '../../http/rate-limit.ts';
import { memberOf } from '../businesses/policies.ts';
import type { BookingsService } from './service.ts';

const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};

/** Token del enlace del mail: va en una cabecera, nunca en la URL (que queda en los logs). */
export const bookingToken = (req: Request) => (req.get('X-Booking-Token') ?? '').slice(0, 100);

function sendIcs(res: Response, ics: string) {
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="turno.ics"');
  res.send(ics);
}

/** Clave del límite por mail: el del cliente que reserva, en minúsculas. */
const byCustomerEmail = (req: Request): string | undefined => {
  const email: unknown = (req.body as { customer?: { email?: unknown } } | undefined)?.customer
    ?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : undefined;
};

/** Página pública y enlace del mail (clientes sin cuenta). */
export function bookingRoutes({ bookings }: { bookings: BookingsService }): Router {
  const router = Router();

  router.get(
    '/public/businesses/:slug/availability',
    noStore,
    rateLimit('public-ip', { limit: 60, windowMs: 60_000 }, byIp),
    async (req, res) => {
      const slug = slugSchema.safeParse(req.params.slug);
      if (!slug.success) throw new AppError(404, 'NOT_FOUND', 'No encontrado');
      const query = availabilityQuerySchema.parse(req.query);
      res.json(await bookings.availability(slug.data, query));
    },
  );

  router.use('/public/booking', noStore);
  router.get('/public/booking', async (req, res) => {
    res.json(await bookings.getByToken(bookingToken(req)));
  });
  router.post('/public/booking/cancel', async (req, res) => {
    const { reason } = cancelInputSchema.parse(req.body ?? {});
    res.json(await bookings.cancelByToken(bookingToken(req), reason));
  });
  router.get('/public/booking/calendar.ics', async (req, res) => {
    sendIcs(res, await bookings.icsByToken(bookingToken(req)));
  });

  /**
   * Reserva sin cuenta. Contra el abuso: pocas por IP y por mail, el tope de turnos activos por
   * cliente del negocio (D18) y la gestión solo desde el enlace que llega al mail.
   */
  router.post(
    '/public/bookings',
    noStore,
    rateLimit('booking-ip', { limit: 5, windowMs: 10 * 60_000 }, byIp),
    rateLimit('booking-email', { limit: 5, windowMs: 60 * 60_000 }, byCustomerEmail),
    async (req, res) => {
      const key = req.get('Idempotency-Key');
      if (!key || key.length > 100) {
        throw new AppError(400, 'BAD_REQUEST', 'Falta la cabecera Idempotency-Key');
      }
      const input = createBookingInputSchema.parse(req.body);
      const { replayed, ...created } = await bookings.create(input, key);
      res.status(replayed ? 200 : 201).json(created);
    },
  );

  return router;
}

/** Agenda, turnos y clientes del negocio, bajo `/businesses/:businessId`. */
export function businessBookingRoutes(bookings: BookingsService): Router {
  const router = Router({ mergeParams: true });

  router.get('/availability', async (req, res) => {
    const query = businessAvailabilityQuerySchema.parse(req.query);
    res.json(await bookings.availabilityForBusiness(memberOf(res), query));
  });
  router.get('/bookings', async (req, res) => {
    const query = agendaQuerySchema.parse(req.query);
    res.json(await bookings.agenda(memberOf(res), query));
  });
  router.post('/bookings', async (req, res) => {
    const input = staffBookingInputSchema.parse(req.body);
    res.status(201).json(await bookings.createForCustomer(memberOf(res), input));
  });
  router.post('/bookings/reassign', async (req, res) => {
    const { fromResourceId, toResourceId } = reassignInputSchema.parse(req.body);
    res.json(await bookings.reassign(memberOf(res), fromResourceId, toResourceId));
  });
  router.get('/bookings/:id', async (req, res) => {
    res.json(await bookings.getForBusiness(memberOf(res), idParam(req, 'id')));
  });
  router.patch('/bookings/:id/notes', async (req, res) => {
    const { internalNotes } = bookingNotesInputSchema.parse(req.body);
    res.json(await bookings.setNotes(memberOf(res), idParam(req, 'id'), internalNotes));
  });
  router.post('/bookings/:id/cancel', async (req, res) => {
    const { reason } = cancelInputSchema.parse(req.body ?? {});
    res.json(await bookings.cancelForBusiness(memberOf(res), idParam(req, 'id'), reason));
  });
  router.post('/bookings/:id/reschedule', async (req, res) => {
    const input = rescheduleInputSchema.parse(req.body);
    res.json(await bookings.rescheduleForBusiness(memberOf(res), idParam(req, 'id'), input));
  });
  router.post('/bookings/:id/complete', async (req, res) => {
    res.json(await bookings.complete(memberOf(res), idParam(req, 'id')));
  });
  router.post('/bookings/:id/no-show', async (req, res) => {
    res.json(await bookings.noShow(memberOf(res), idParam(req, 'id')));
  });

  router.get('/customers', async (req, res) => {
    const query = customersQuerySchema.parse(req.query);
    res.json(await bookings.listCustomers(memberOf(res), query));
  });
  router.get('/customers/:id', async (req, res) => {
    res.json(await bookings.getCustomer(memberOf(res), idParam(req, 'id')));
  });
  router.patch('/customers/:id', async (req, res) => {
    const { notes } = customerUpdateSchema.parse(req.body);
    await bookings.updateCustomer(memberOf(res), idParam(req, 'id'), notes);
    res.sendStatus(204);
  });
  router.post('/customers/:id/block', async (req, res) => {
    await bookings.setBlocked(memberOf(res), idParam(req, 'id'), true);
    res.sendStatus(204);
  });
  router.post('/customers/:id/unblock', async (req, res) => {
    await bookings.setBlocked(memberOf(res), idParam(req, 'id'), false);
    res.sendStatus(204);
  });

  return router;
}
