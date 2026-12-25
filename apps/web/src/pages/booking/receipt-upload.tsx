import { RECEIPT_MAX_BYTES, receiptContentTypes, type Booking } from '@waver/shared';
import { Alert, App, Flex, Typography, Upload } from 'antd';
import { ProgressButton } from '../../craft/index.tsx';
import { useUploadReceipt } from '../../api/payments.ts';
import { pesos } from '../panel/panel-context.ts';
import { whenLabel } from './format.ts';

/**
 * Estado del cobro de un turno `PENDING_PAYMENT` y el botón para subir el comprobante (desde el
 * enlace del mail: `token` es el de ese enlace).
 */
export function ReceiptUpload({ booking, token }: { booking: Booking; token: string }) {
  const { message } = App.useApp();
  const upload = useUploadReceipt(token);
  const { receipt } = booking;

  if (receipt?.status === 'PENDING_REVIEW') {
    return (
      <Alert
        type="info"
        showIcon
        title="Comprobante en revisión"
        description="El negocio lo va a revisar y te avisamos por mail cuando confirme el turno."
      />
    );
  }

  const pick = (file: File) => {
    if (!(receiptContentTypes as readonly string[]).includes(file.type)) {
      void message.error('El comprobante tiene que ser JPG, PNG, WEBP o PDF');
    } else if (file.size > RECEIPT_MAX_BYTES) {
      void message.error('El comprobante puede pesar hasta 5 MB');
    } else {
      upload.mutate(file, {
        onSuccess: () => void message.success('Comprobante enviado'),
        onError: (error) => void message.error(error.message),
      });
    }
    return false;
  };

  return (
    <Flex vertical gap="small">
      <Typography.Text>
        Transferí <Typography.Text strong>{pesos(booking.amountDueCents)}</Typography.Text>
        {booking.paymentDueAt &&
          ` y subí el comprobante antes del ${whenLabel(booking.paymentDueAt)}`}
        . Si no llega a tiempo, el turno se libera.
      </Typography.Text>
      <Upload accept={receiptContentTypes.join(',')} showUploadList={false} beforeUpload={pick}>
        <ProgressButton type="primary" busy={upload.isPending}>
          Subir comprobante
        </ProgressButton>
      </Upload>
      <Typography.Text type="secondary">JPG, PNG, WEBP o PDF, hasta 5 MB.</Typography.Text>
    </Flex>
  );
}
