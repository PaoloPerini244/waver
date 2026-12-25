import type { Booking } from '@waver/shared';
import { Alert, App, Button, Card, Flex, Result, Skeleton, Tag, Typography } from 'antd';
import { Link, useSearchParams } from 'react-router';
import { bookingTokenHeader, useBookingByToken, useCancelByToken } from '../../api/bookings.ts';
import { downloadFile, isTemporaryError } from '../../api/client.ts';
import { statusLabels, whenLabel } from './format.ts';
import { ReceiptUpload } from './receipt-upload.tsx';
import { AppShell } from '../../components/app-shell.tsx';
import { LoadError } from '../../components/load-error.tsx';
import { confirmHold, Handoff } from '../../craft/index.tsx';

/**
 * `/turnos/ver?token=`: ver, cancelar, agregar al calendario o subir el comprobante desde el mail,
 * sin cuenta.
 */
export function BookingTokenPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const booking = useBookingByToken(token);

  if (booking.isError && !booking.data && isTemporaryError(booking.error)) {
    return (
      <AppShell>
        <LoadError query={booking} />
      </AppShell>
    );
  }
  if (!token || (booking.isError && !(booking.data && isTemporaryError(booking.error)))) {
    return (
      <AppShell>
        <Result
          status="404"
          title="Este enlace ya no sirve"
          subTitle="Cada mail nuevo del turno trae un enlace nuevo: buscá el último que te mandamos."
          extra={<Link to="/">Ir al inicio</Link>}
        />
      </AppShell>
    );
  }
  return (
    <AppShell maxWidth={560}>
      <Handoff
        loading={booking.isPending}
        skeleton={
          <Card title={<Skeleton.Input active size="small" />}>
            <Skeleton active title={{ width: '70%' }} paragraph={{ rows: 2 }} />
          </Card>
        }
      >
        {booking.data && <BookingDetail b={booking.data} token={token} />}
      </Handoff>
    </AppShell>
  );
}

function BookingDetail({ b, token }: { b: Booking; token: string }) {
  const cancel = useCancelByToken(token);
  const { message, modal } = App.useApp();
  const status = statusLabels[b.status];
  const active = b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT';
  const late = new Date() > new Date(b.cancelDeadline);

  return (
    <Flex vertical gap="middle">
      <Card title={b.business.name} extra={<Tag color={status.color}>{status.text}</Tag>}>
        <Flex vertical gap="small">
          <Typography.Text strong>
            {b.serviceName} con {b.resourceName}
          </Typography.Text>
          <Typography.Text>{whenLabel(b.startsAt)}</Typography.Text>
          {b.business.address && (
            <Typography.Text type="secondary">{b.business.address}</Typography.Text>
          )}
          {b.status === 'PENDING_PAYMENT' && <ReceiptUpload booking={b} token={token} />}
          {b.receipt?.status === 'REJECTED' && b.receipt.rejectReason && (
            <Alert
              type="warning"
              showIcon
              title="El negocio rechazó el comprobante"
              description={b.receipt.rejectReason}
            />
          )}
          {cancel.isError && <Alert type="error" showIcon title={cancel.error.message} />}
          {active && (
            <Flex gap="small" wrap>
              <Button
                onClick={() =>
                  void downloadFile(
                    '/public/booking/calendar.ics',
                    'turno.ics',
                    bookingTokenHeader(token),
                  ).catch((error: Error) => void message.error(error.message))
                }
              >
                Agregar al calendario
              </Button>
              <Button
                danger
                loading={cancel.isPending}
                onClick={() =>
                  confirmHold(modal, {
                    title: '¿Cancelar el turno?',
                    content: late
                      ? 'Ya pasó el plazo del negocio: queda registrada como tardía.'
                      : undefined,
                    okText: 'Cancelar turno',
                    onConfirm: () => cancel.mutate(),
                  })
                }
              >
                Cancelar
              </Button>
            </Flex>
          )}
        </Flex>
      </Card>
      <Link to={`/${b.business.slug}`}>Sacar otro turno en {b.business.name}</Link>
    </Flex>
  );
}
