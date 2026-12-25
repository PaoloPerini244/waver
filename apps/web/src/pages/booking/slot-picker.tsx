import type { Slot } from '@waver/shared';
import { Alert, Button, DatePicker, Empty, Flex, Skeleton, Typography } from 'antd';
import dayjs from 'dayjs';
import { useAvailability, type AvailabilitySource } from '../../api/bookings.ts';
import { Handoff } from '../../craft/index.tsx';
import { dayLabel, timeOf } from './format.ts';

/** Elegir día y horario libre de un servicio (página pública, reprogramar y cargar turnos). */
export function SlotPicker({
  source,
  serviceId,
  resourceId,
  date,
  onDateChange,
  selected,
  onSelect,
  minDate,
}: {
  source: AvailabilitySource;
  serviceId: string | undefined;
  resourceId?: string | undefined;
  date: string;
  onDateChange: (date: string) => void;
  selected: string | undefined;
  onSelect: (slot: Slot) => void;
  minDate: string;
}) {
  const availability = useAvailability(source, { serviceId, resourceId, from: date, to: date });
  const slots = availability.data?.slots ?? [];

  return (
    <Flex vertical gap="middle">
      <DatePicker
        value={dayjs(date)}
        onChange={(value) => value && onDateChange(value.format('YYYY-MM-DD'))}
        minDate={dayjs(minDate)}
        allowClear={false}
        format="DD/MM/YYYY"
        aria-label="Día del turno"
      />
      <Typography.Text strong>{dayLabel(date)}</Typography.Text>
      <Handoff
        loading={availability.isPending && !!serviceId}
        skeleton={
          <Flex wrap gap="small">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton.Button key={i} active style={{ width: 64 }} />
            ))}
          </Flex>
        }
      >
        {availability.isError ? (
          <Alert type="error" showIcon title={availability.error.message} />
        ) : slots.length === 0 ? (
          <Empty description="No hay horarios libres este día. Probá con otro." />
        ) : (
          <Flex wrap gap="small">
            {slots.map((slot) => (
              <Button
                key={slot.startsAt}
                type={slot.startsAt === selected ? 'primary' : 'default'}
                onClick={() => onSelect(slot)}
              >
                {timeOf(slot.startsAt)}
              </Button>
            ))}
          </Flex>
        )}
      </Handoff>
    </Flex>
  );
}
