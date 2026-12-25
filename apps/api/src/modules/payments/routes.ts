import {
  auditQuerySchema,
  confirmReceiptInputSchema,
  receiptsQuerySchema,
  receiptUploadInputSchema,
  rejectReceiptInputSchema,
} from '@waver/shared';
import { Router, type Request, type RequestHandler } from 'express';
import { idParam } from '../../http/params.ts';
import { memberOf } from '../businesses/policies.ts';
import type { PaymentsService } from './service.ts';

const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};

/**
 * El cliente sube el comprobante desde el enlace del mail (`/public/booking/receipt`), sin cuenta:
 * el turno sale del token, que va en una cabecera.
 */
export function receiptRoutes({
  payments,
  bookingIdByToken,
}: {
  payments: PaymentsService;
  bookingIdByToken: (req: Request) => Promise<string>;
}): Router {
  const router = Router();
  router.use('/public/booking/receipt', noStore);
  router.post('/public/booking/receipt/upload-url', async (req, res) => {
    const input = receiptUploadInputSchema.parse(req.body);
    res.status(201).json(await payments.createReceiptUpload(await bookingIdByToken(req), input));
  });
  router.get('/public/booking/receipt/file-url', async (req, res) => {
    res.json(await payments.ownReceiptUrl(await bookingIdByToken(req)));
  });
  router.post('/public/booking/receipt', async (req, res) => {
    const input = confirmReceiptInputSchema.parse(req.body);
    await payments.confirmReceipt(await bookingIdByToken(req), input);
    res.status(204).end();
  });
  return router;
}

/** Revisión de comprobantes y auditoría, bajo `/businesses/:businessId`. */
export function businessPaymentRoutes(payments: PaymentsService): Router {
  const router = Router({ mergeParams: true });
  router.get('/receipts', async (req, res) => {
    const { status } = receiptsQuerySchema.parse(req.query);
    res.json({ data: await payments.list(memberOf(res), status) });
  });
  router.get('/receipts/:id/file-url', async (req, res) => {
    res.json(await payments.fileUrl(memberOf(res), idParam(req, 'id')));
  });
  router.post('/receipts/:id/approve', async (req, res) => {
    await payments.review(memberOf(res), idParam(req, 'id'), { approve: true });
    res.status(204).end();
  });
  router.post('/receipts/:id/reject', async (req, res) => {
    const { reason } = rejectReceiptInputSchema.parse(req.body);
    await payments.review(memberOf(res), idParam(req, 'id'), { approve: false, reason });
    res.status(204).end();
  });
  router.get('/audit-log', async (req, res) => {
    const { page } = auditQuerySchema.parse(req.query);
    res.json(await payments.auditLog(memberOf(res), page));
  });
  return router;
}
