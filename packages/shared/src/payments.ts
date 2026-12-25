import { z } from 'zod';

const dateTime = z.iso.datetime({ offset: true });

/** Comprobantes: JPG, PNG, WEBP o PDF, hasta 5 MB (ver 🔐 Seguridad › Subida de archivos). */
export const receiptContentTypes = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;
export const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;

export const receiptUploadInputSchema = z.object({
  contentType: z.enum(receiptContentTypes, 'El comprobante tiene que ser JPG, PNG, WEBP o PDF'),
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(RECEIPT_MAX_BYTES, 'El comprobante puede pesar hasta 5 MB'),
});
export type ReceiptUploadInput = z.infer<typeof receiptUploadInputSchema>;
export const receiptUploadSchema = z.object({
  fileId: z.string(),
  uploadUrl: z.string(),
  headers: z.record(z.string(), z.string()),
});
export type ReceiptUpload = z.infer<typeof receiptUploadSchema>;
export const confirmReceiptInputSchema = z.object({ fileId: z.uuid() });

export const receiptStatuses = ['PENDING_REVIEW', 'APPROVED', 'REJECTED'] as const;
export const receiptStatusSchema = z.enum(receiptStatuses);
export type ReceiptStatus = z.infer<typeof receiptStatusSchema>;

/** Un comprobante visto por el negocio, con lo justo del turno para decidir. */
export const receiptSchema = z.object({
  id: z.uuid(),
  status: receiptStatusSchema,
  contentType: z.string(),
  createdAt: dateTime,
  reviewedAt: dateTime.nullable(),
  rejectReason: z.string().nullable(),
  booking: z.object({
    id: z.uuid(),
    status: z.string(),
    startsAt: dateTime,
    serviceName: z.string(),
    resourceName: z.string(),
    amountDueCents: z.number(),
    customerName: z.string(),
  }),
});
export type Receipt = z.infer<typeof receiptSchema>;

export const receiptsQuerySchema = z.object({
  status: receiptStatusSchema.default('PENDING_REVIEW'),
});

export const rejectReceiptInputSchema = z.object({
  reason: z.string().trim().min(1, 'Contale al cliente por qué').max(500),
});

export const auditEntrySchema = z.object({
  id: z.uuid(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.uuid().nullable(),
  actorName: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
  createdAt: dateTime,
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;

export const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
