import type { AgendaBooking, Slot } from '@waver/shared';
import {
  App,
  Button,
  Card,
  DatePicker,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Skeleton,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useAgenda, useAgendaActions } from '../../api/bookings.ts';
import { useBusiness, useResources, useServices } from '../../api/businesses.ts';
import { showFieldErrors } from '../../api/client.ts';
import { dateOf, statusOf, timeOf, todayIn, whenLabel } from '../booking/format.ts';
import { SlotPicker } from '../booking/slot-picker.tsx';
import { usePanel } from './panel-context.ts';
import { QueryHandoff } from '../../components/load-error.tsx';
import { confirmHold, ProgressButton, SavedPulse } from '../../craft/index.tsx';

/** Agenda del día por recurso; se actualiza sola cada 45 s con la pestaña visible (D22). */
export function AgendaSection() {
  const { businessId, resourceId: ownResource } = usePanel();
  const business = useBusiness(businessId);
  const resources = useResources(businessId);
  const timezone = business.data?.business.timezone ?? 'America/Argentina/Buenos_Aires';
  const [date, setDate] = useState(() => todayIn(timezone));
  const [resourceId, setResourceId] = useState<string | undefined>(ownResource ?? undefined);
  const agenda = useAgenda(businessId, date, resourceId);
  const [creating, setCreating] = useState(false);
  const [rescheduling, setRescheduling] = useState<AgendaBooking | null>(null);

  const active = (resources.data?.data ?? []).filter((r) => !r.archivedAt);
  const bookings = agenda.data?.data ?? [];

  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center" wrap gap="small">
        <Typography.Title level={3} style={{ margin: 0 }}>
          Agenda
        </Typography.Title>
        <Button type="primary" onClick={() => setCreating(true)}>
          Cargar turno
        </Button>
      </Flex>
      <Flex gap="small" wrap>
        <Button onClick={() => setDate(dayjs(date).subtract(1, 'day').format('YYYY-MM-DD'))}>
          Anterior
        </Button>
        <DatePicker
          value={dayjs(date)}
          onChange={(value) => value && setDate(value.format('YYYY-MM-DD'))}
          allowClear={false}
          format="dddd DD/MM"
          style={{ minWidth: 180 }}
          aria-label="Día"
        />
        <Button onClick={() => setDate(dayjs(date).add(1, 'day').format('YYYY-MM-DD'))}>
          Siguiente
        </Button>
        <Button onClick={() => setDate(todayIn(timezone))}>Hoy</Button>
        <Select
          value={resourceId ?? ''}
          onChange={(value) => setResourceId(value || undefined)}
          options={[
            { value: '', label: 'Todos los recursos' },
            ...active.map((r) => ({ value: r.id, label: r.name })),
          ]}
          style={{ minWidth: 200 }}
          aria-label="Recurso"
        />
      </Flex>

      <QueryHandoff query={agenda} skeleton={<AgendaSkeleton />}>
        {bookings.length === 0 ? (
          <Empty description="No hay turnos este día." />
        ) : (
          <Flex vertical gap="middle">
            {bookings.map((booking) => (
              <AgendaCard
                key={booking.id}
                businessId={businessId}
                booking={booking}
                onReschedule={() => setRescheduling(booking)}
              />
            ))}
          </Flex>
        )}
      </QueryHandoff>

      {creating && business.data && (
        <CreateBookingModal
          businessId={businessId}
          initialDate={date}
          today={todayIn(timezone)}
          onClose={() => setCreating(false)}
        />
      )}
      {rescheduling && business.data && (
        <RescheduleModal
          businessId={businessId}
          today={todayIn(timezone)}
          booking={rescheduling}
          onClose={() => setRescheduling(null)}
        />
      )}
    </Flex>
  );
}

/** Forma de la agenda mientras carga: tres tarjetas de turno. */
function AgendaSkeleton() {
  return (
    <Flex vertical gap="middle">
      {[0, 1, 2].map((i) => (
        <Card key={i} size="small">
          <Skeleton active title={{ width: '45%' }} paragraph={{ rows: 2 }} />
        </Card>
      ))}
    </Flex>
  );
}

function AgendaCard({
  businessId,
  booking,
  onReschedule,
}: {
  businessId: string;
  booking: AgendaBooking;
  onReschedule: () => void;
}) {
  const { message, modal } = App.useApp();
  const actions = useAgendaActions(businessId);
  const status = statusOf(booking);
  const started = new Date(booking.startsAt) <= new Date();
  const ended = new Date(booking.endsAt) <= new Date();
  const run = (mutation: { mutate: (id: string, o: object) => void }, text: string) =>
    mutation.mutate(booking.id, {
      onSuccess: () => void message.success(text),
      onError: (error: Error) => void message.error(error.message),
    });
  // Solo mientras se escribe hay borrador; si no, se ve la nota que trae el sondeo.
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null);
  const serverNotes = booking.internalNotes ?? '';
  const [savedAt, setSavedAt] = useState(0);

  const saveNotes = () => {
    if (!draft) return;
    if (draft.text.trim() === serverNotes) return setDraft(null);
    if (draft.base !== serverNotes) {
      setDraft({ ...draft, base: serverNotes });
      void message.warning(
        `Otra persona cambió la nota mientras escribías: «${serverNotes || 'vacía'}». Revisá la tuya antes de guardarla.`,
        8,
      );
      return;
    }
    actions.notes.mutate(
      { id: booking.id, internalNotes: draft.text.trim() || null },
      {
        onSuccess: () => {
          setSavedAt(Date.now());
          setDraft((now) => (now?.text === draft.text ? null : now));
        },
        onError: (error) => void message.error(error.message),
      },
    );
  };

  return (
    <Card
      size="small"
      title={`${timeOf(booking.startsAt)} – ${timeOf(booking.endsAt)} · ${booking.serviceName}`}
      extra={<Tag color={status.color}>{status.text}</Tag>}
    >
      <Flex vertical gap="small">
        <Typography.Text>
          <strong>{booking.customer.name}</strong> con {booking.resourceName}
          {booking.customer.noShowCount > 0 && (
            <Tag color="red" style={{ marginLeft: 8 }}>
              {booking.customer.noShowCount} ausencia{booking.customer.noShowCount > 1 ? 's' : ''}
            </Tag>
          )}
        </Typography.Text>
        <Typography.Text type="secondary">
          {[booking.customer.phone, booking.customer.email].filter(Boolean).join(' · ')}
        </Typography.Text>
        <Input.TextArea
          value={draft?.text ?? serverNotes}
          onChange={(e) => {
            const text = e.target.value;
            setDraft((now) => ({ text, base: now?.base ?? serverNotes }));
          }}
          onBlur={saveNotes}
          placeholder="Notas internas (solo las ve el negocio)"
          autoSize={{ minRows: 1, maxRows: 4 }}
          maxLength={2000}
          aria-label="Notas internas"
        />
        <SavedPulse at={savedAt} />
        <Flex gap="small" wrap>
          {booking.status === 'CONFIRMED' && started && (
            <Button size="small" onClick={() => run(actions.complete, 'Marcado como atendido')}>
              Atendido
            </Button>
          )}
          {(booking.status === 'CONFIRMED' || booking.status === 'COMPLETED') && ended && (
            <Button size="small" onClick={() => run(actions.noShow, 'Marcado como «no vino»')}>
              No vino
            </Button>
          )}
          {(booking.status === 'CONFIRMED' || booking.status === 'PENDING_PAYMENT') && !started && (
            <Button size="small" onClick={onReschedule}>
              Reprogramar
            </Button>
          )}
          {(booking.status === 'CONFIRMED' || booking.status === 'PENDING_PAYMENT') && (
            <Button
              size="small"
              danger
              onClick={() =>
                confirmHold(modal, {
                  title: '¿Cancelar el turno?',
                  content: 'Le avisamos al cliente por mail.',
                  okText: 'Cancelar turno',
                  onConfirm: () => run(actions.cancel, 'Turno cancelado'),
                })
              }
            >
              Cancelar
            </Button>
          )}
        </Flex>
      </Flex>
    </Card>
  );
}

interface NewCustomer {
  name: string;
  phone?: string;
  email?: string;
  internalNotes?: string;
}

function CreateBookingModal({
  businessId,
  initialDate,
  today,
  onClose,
}: {
  businessId: string;
  initialDate: string;
  today: string;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<NewCustomer>();
  const services = useServices(businessId);
  const { create } = useAgendaActions(businessId);
  const [serviceId, setServiceId] = useState<string>();
  const [date, setDate] = useState(initialDate < today ? today : initialDate);
  const [slot, setSlot] = useState<Slot | null>(null);

  const submit = (values: NewCustomer) => {
    if (!serviceId || !slot?.resourceIds[0]) return;
    create.mutate(
      {
        serviceId,
        resourceId: slot.resourceIds[0],
        startsAt: slot.startsAt,
        customer: {
          name: values.name,
          phone: values.phone?.trim() || null,
          email: values.email?.trim() || null,
        },
        internalNotes: values.internalNotes?.trim() || null,
      },
      {
        onSuccess: () => {
          void message.success('Turno cargado');
          onClose();
        },
        onError: (error) => {
          if (!showFieldErrors(form, error, 'customer')) void message.error(error.message);
        },
      },
    );
  };

  return (
    <Modal
      open
      title="Cargar un turno"
      onCancel={onClose}
      cancelText="Volver"
      footer={(_, { CancelBtn }) => (
        <>
          <CancelBtn />
          <ProgressButton
            type="primary"
            disabled={!slot}
            busy={create.isPending}
            onClick={() => form.submit()}
          >
            Cargar
          </ProgressButton>
        </>
      )}
      destroyOnHidden
    >
      <Flex vertical gap="middle">
        <Select
          placeholder="Servicio"
          value={serviceId}
          onChange={(value) => {
            setServiceId(value);
            setSlot(null);
          }}
          options={(services.data?.data ?? [])
            .filter((s) => !s.archivedAt)
            .map((s) => ({ value: s.id, label: s.name }))}
          aria-label="Servicio"
        />
        {serviceId && (
          <SlotPicker
            source={{ businessId }}
            serviceId={serviceId}
            date={date}
            minDate={today}
            onDateChange={(next) => {
              setDate(next);
              setSlot(null);
            }}
            selected={slot?.startsAt}
            onSelect={setSlot}
          />
        )}
        <Form form={form} layout="vertical" onFinish={submit}>
          <Form.Item
            name="name"
            label="Cliente"
            rules={[{ required: true, message: 'Poné el nombre' }]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item
            name="phone"
            label="Teléfono"
            dependencies={['email']}
            rules={[
              ({ getFieldValue }) => ({
                validator: (_rule, value?: string) =>
                  value?.trim() || (getFieldValue('email') as string | undefined)?.trim()
                    ? Promise.resolve()
                    : Promise.reject(new Error('Poné un teléfono o un mail')),
              }),
            ]}
          >
            <Input maxLength={30} />
          </Form.Item>
          <Form.Item
            name="email"
            label="Mail (para mandarle la confirmación)"
            rules={[{ type: 'email', message: 'Mail inválido' }]}
          >
            <Input maxLength={254} />
          </Form.Item>
          <Form.Item name="internalNotes" label="Notas internas">
            <Input.TextArea maxLength={2000} autoSize={{ minRows: 1, maxRows: 4 }} />
          </Form.Item>
        </Form>
      </Flex>
    </Modal>
  );
}

/** Mueve el turno a otro horario; si el recurso actual no está libre, toma el primero que sí. */
function RescheduleModal({
  businessId,
  today,
  booking,
  onClose,
}: {
  businessId: string;
  today: string;
  booking: AgendaBooking;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const { reschedule } = useAgendaActions(businessId);
  const [date, setDate] = useState(dateOf(booking.startsAt));
  const [slot, setSlot] = useState<Slot | null>(null);

  const save = () => {
    if (!slot) return;
    reschedule.mutate(
      {
        id: booking.id,
        input: {
          startsAt: slot.startsAt,
          resourceId: slot.resourceIds.includes(booking.resourceId)
            ? booking.resourceId
            : (slot.resourceIds[0] ?? booking.resourceId),
          version: booking.version,
        },
      },
      {
        onSuccess: () => {
          void message.success('Turno reprogramado. Le avisamos al cliente por mail.');
          onClose();
        },
        onError: (error) => void message.error(error.message),
      },
    );
  };

  return (
    <Modal
      open
      title={`Reprogramar el turno de ${booking.customer.name}`}
      onCancel={onClose}
      cancelText="Volver"
      footer={(_, { CancelBtn }) => (
        <>
          <CancelBtn />
          <ProgressButton
            type="primary"
            disabled={!slot}
            busy={reschedule.isPending}
            onClick={save}
          >
            Guardar
          </ProgressButton>
        </>
      )}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        {booking.serviceName} con {booking.resourceName} · ahora: {whenLabel(booking.startsAt)}
      </Typography.Paragraph>
      <SlotPicker
        source={{ businessId, exceptBookingId: booking.id }}
        serviceId={booking.serviceId}
        date={date < today ? today : date}
        minDate={today}
        onDateChange={(next) => {
          setDate(next);
          setSlot(null);
        }}
        selected={slot?.startsAt}
        onSelect={setSlot}
      />
    </Modal>
  );
}
