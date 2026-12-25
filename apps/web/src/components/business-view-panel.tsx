import { ShopOutlined } from '@ant-design/icons';
import type { BookingStatus, DemoBusinessView } from '@waver/shared';
import { useQuery } from '@tanstack/react-query';
import { Alert, Card, Empty, Flex, Skeleton, Tag, Typography, theme } from 'antd';
import { businessViewKey, getDemoBusinessView } from '../api/demo-access.ts';
import { useUserActive } from '../api/idle.ts';

// Panel «Lo que ve el negocio» de `/probar` (como el de Fasttrack, adaptado): la agenda real de la
// demo de hoy a 7 días, con los turnos que sacó esta conversación resaltados. Se refresca después
// de cada respuesta del bot y cada 20 s.

const STATUS: Record<BookingStatus, { label: string; color: string }> = {
  CONFIRMED: { label: 'Confirmado', color: 'green' },
  PENDING_PAYMENT: { label: 'Falta la seña', color: 'gold' },
  CANCELLED: { label: 'Cancelado', color: 'default' },
  EXPIRED: { label: 'Venció la seña', color: 'default' },
  COMPLETED: { label: 'Atendido', color: 'blue' },
  NO_SHOW: { label: 'No vino', color: 'red' },
};

type ViewBooking = DemoBusinessView['bookings'][number];

/** Lo que hizo el chat con el turno (el último, además, con el borde marcado). */
const ACTION: Record<NonNullable<ViewBooking['chatAction']>, string> = {
  BOOKED: 'reservado',
  CANCELLED: 'cancelado',
  RESCHEDULED: 'cambiado',
};

function byDay(bookings: ViewBooking[], timeZone: string) {
  const days = new Map<string, ViewBooking[]>();
  for (const b of bookings) {
    const day = new Date(b.startsAt).toLocaleDateString('es-AR', {
      weekday: 'long',
      day: 'numeric',
      month: 'numeric',
      timeZone,
    });
    days.set(day, [...(days.get(day) ?? []), b]);
  }
  return [...days];
}

export function BusinessViewPanel({ code, session }: { code: string; session: string }) {
  const { token } = theme.useToken();
  const active = useUserActive();
  const view = useQuery({
    queryKey: businessViewKey(session),
    queryFn: () => getDemoBusinessView(code, session),
    refetchInterval: active ? 20_000 : false,
  });
  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString('es-AR', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: view.data?.timezone,
    });

  return (
    <Card
      title={
        <span>
          <ShopOutlined /> Lo que ve el negocio
        </span>
      }
      styles={{ body: { maxHeight: 'min(70vh, 640px)', overflowY: 'auto' } }}
    >
      <Typography.Paragraph type="secondary">
        La agenda real de la peluquería de la demo (próximos 7 días). Los turnos que reserve,
        cancele o cambie el bot aparecen acá, como en el panel del negocio.
      </Typography.Paragraph>
      {view.isPending && <Skeleton active />}
      {view.isError && <Alert type="error" showIcon title={view.error.message} />}
      {view.data && view.data.bookings.length === 0 && (
        <Empty description="Sin turnos en los próximos 7 días" />
      )}
      {view.data && (
        <Flex vertical gap="middle">
          {byDay(view.data.bookings, view.data.timezone).map(([day, bookings]) => (
            <Flex key={day} vertical gap="small">
              <Typography.Text strong style={{ textTransform: 'capitalize' }}>
                {day}
              </Typography.Text>
              {bookings.map((b) => {
                const status = STATUS[b.status];
                const mine = b.chatTurn !== null;
                const cancelled = b.chatAction === 'CANCELLED';
                return (
                  <Flex
                    key={`${b.startsAt}-${b.resource}`}
                    gap="small"
                    align="center"
                    wrap
                    style={{
                      padding: '6px 10px',
                      borderRadius: token.borderRadius,
                      border: `${b.chatLatest ? 2 : 1}px solid ${
                        b.chatLatest
                          ? cancelled
                            ? token.colorError
                            : token.colorPrimary
                          : mine
                            ? token.colorPrimaryBorder
                            : token.colorBorderSecondary
                      }`,
                      background: mine
                        ? cancelled
                          ? token.colorErrorBg
                          : token.colorPrimaryBg
                        : undefined,
                    }}
                  >
                    <Typography.Text strong>{time(b.startsAt)}</Typography.Text>
                    <Typography.Text>
                      {b.service} · {b.resource} · {b.customer}
                    </Typography.Text>
                    <Tag color={status.color}>{status.label}</Tag>
                    {mine && (
                      <Tag color={cancelled ? 'red' : 'blue'}>
                        Turno {b.chatTurn} del chat
                        {b.chatAction && b.chatAction !== 'BOOKED' && ` · ${ACTION[b.chatAction]}`}
                      </Tag>
                    )}
                  </Flex>
                );
              })}
            </Flex>
          ))}
        </Flex>
      )}
    </Card>
  );
}
