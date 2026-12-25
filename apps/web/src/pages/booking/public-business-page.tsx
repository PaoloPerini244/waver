import type {
  BookingCustomer,
  CreatedBooking,
  CustomField,
  PublicBusiness,
  Slot,
} from '@waver/shared';
import {
  Alert,
  App,
  Avatar,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Flex,
  Form,
  Input,
  InputNumber,
  Radio,
  Result,
  Row,
  Select,
  Skeleton,
  Typography,
  theme,
  type FormInstance,
} from 'antd';
import type { Dayjs } from 'dayjs';
import { useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useCreateBooking, usePublicBusiness } from '../../api/bookings.ts';
import { ApiError, isTemporaryError } from '../../api/client.ts';
import { AppShell } from '../../components/app-shell.tsx';
import { LoadError } from '../../components/load-error.tsx';
import { CopyButton, Disclose, Handoff, ProgressButton, Tilt } from '../../craft/index.tsx';
import { pesos } from '../panel/panel-context.ts';
import { timeOf, todayIn, whenLabel } from './format.ts';
import { attemptKey, type Attempt } from './idempotency.ts';
import { SlotPicker } from './slot-picker.tsx';

/**
 * Página pública del negocio (`/:slug`): se reserva sin cuenta, con nombre, mail y teléfono; el
 * turno se gestiona desde el enlace del mail.
 */
export function PublicBusinessPage() {
  const { slug = '' } = useParams();
  const page = usePublicBusiness(slug);

  if (page.isError && !page.data && isTemporaryError(page.error)) {
    return (
      <AppShell>
        <LoadError query={page} />
      </AppShell>
    );
  }
  if (page.isError && !page.data) {
    return (
      <AppShell>
        <Result
          status="404"
          title="No encontramos este negocio"
          subTitle="Revisá el enlace o pedile al negocio el nuevo."
          extra={<Link to="/">Ir al inicio</Link>}
        />
      </AppShell>
    );
  }
  return (
    <AppShell maxWidth={960}>
      <Handoff loading={page.isPending} skeleton={<BusinessSkeleton />}>
        {page.data && <BookingFlow slug={slug} data={page.data} />}
      </Handoff>
    </AppShell>
  );
}

/** Esqueleto con la forma de la página: encabezado del negocio y la tarjeta de servicios. */
function BusinessSkeleton() {
  return (
    <Flex vertical gap="large">
      <Flex gap="middle" align="center">
        <Skeleton.Avatar active size={72} />
        <Skeleton active title={{ width: 240 }} paragraph={{ rows: 1, width: 180 }} />
      </Flex>
      <Card title="1. Elegí el servicio">
        <Row gutter={[12, 12]}>
          {Array.from({ length: 4 }, (_, i) => (
            <Col key={i} xs={24} md={12}>
              <Skeleton.Node active style={{ width: '100%', height: 64 }} />
            </Col>
          ))}
        </Row>
      </Card>
    </Flex>
  );
}

function BookingFlow({ slug, data }: { slug: string; data: PublicBusiness }) {
  const { business, services, resources, customFields } = data;
  // La elección queda en la URL: se puede compartir o recargar sin perderla.
  const [params, setParams] = useSearchParams();
  const serviceId = params.get('servicio') ?? undefined;
  const resourceId = params.get('recurso') ?? undefined;
  const startsAt = params.get('hora') ?? undefined;
  const slotResource = params.get('con') ?? undefined;
  const today = todayIn(business.timezone);
  const date = params.get('fecha') ?? today;
  const [created, setCreated] = useState<CreatedBooking | null>(null);
  const { token } = theme.useToken();
  // Vive acá y no en la tarjeta: al cambiar de día u horario, los datos ya escritos no se pierden.
  const [form] = Form.useForm<Values>();

  const update = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined) next.delete(key);
      else next.set(key, value);
    }
    setParams(next, { replace: true });
  };

  const service = services.find((s) => s.id === serviceId);
  const offered = resources.filter((r) => serviceId && r.serviceIds.includes(serviceId));
  const chosenResource = resources.find((r) => r.id === (resourceId ?? slotResource));

  return (
    <Flex vertical gap="large">
      <Flex gap="middle" align="center">
        <Avatar size={72} src={business.photoUrl ?? undefined} alt="">
          {business.name.slice(0, 1)}
        </Avatar>
        <div>
          <Typography.Title level={2} style={{ margin: 0 }}>
            {business.name}
          </Typography.Title>
          {business.address && (
            <Typography.Text type="secondary">{business.address}</Typography.Text>
          )}
        </div>
      </Flex>
      {business.description && <Typography.Paragraph>{business.description}</Typography.Paragraph>}

      {created ? (
        <Confirmation created={created} />
      ) : (
        <>
          <Card title="1. Elegí el servicio">
            {services.length === 0 ? (
              <Typography.Text type="secondary">
                Este negocio todavía no cargó sus servicios.
              </Typography.Text>
            ) : (
              <Radio.Group
                value={serviceId}
                onChange={(e) =>
                  update({
                    servicio: String(e.target.value),
                    recurso: undefined,
                    hora: undefined,
                    con: undefined,
                  })
                }
                style={{ width: '100%' }}
              >
                <Row gutter={[12, 12]}>
                  {services.map((s) => (
                    <Col key={s.id} xs={24} md={12}>
                      <Tilt style={{ height: '100%' }}>
                        <Radio
                          value={s.id}
                          style={{
                            width: '100%',
                            height: '100%',
                            padding: 12,
                            borderRadius: token.borderRadius,
                            border: `1px solid ${
                              s.id === serviceId ? token.colorPrimary : token.colorBorderSecondary
                            }`,
                          }}
                        >
                          <strong>{s.name}</strong> · {s.durationMinutes} min
                          {s.priceCents > 0 && ` · ${pesos(s.priceCents)}`}
                          {s.description && (
                            <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
                              {s.description}
                            </Typography.Paragraph>
                          )}
                        </Radio>
                      </Tilt>
                    </Col>
                  ))}
                </Row>
              </Radio.Group>
            )}
          </Card>

          <Disclose open={!!service}>
            {service && (
              <Card title="2. Elegí día y horario">
                <Flex vertical gap="middle">
                  {offered.length > 1 && (
                    <Select
                      value={resourceId ?? ''}
                      onChange={(value) =>
                        update({ recurso: value || undefined, hora: undefined, con: undefined })
                      }
                      options={[
                        { value: '', label: 'Con cualquiera' },
                        ...offered.map((r) => ({ value: r.id, label: r.name })),
                      ]}
                      style={{ maxWidth: 280 }}
                      aria-label="Con quién"
                    />
                  )}
                  <SlotPicker
                    source={{ slug }}
                    serviceId={service.id}
                    resourceId={resourceId}
                    date={date}
                    minDate={today}
                    onDateChange={(fecha) => update({ fecha, hora: undefined, con: undefined })}
                    selected={startsAt}
                    onSelect={(slot: Slot) =>
                      update({ hora: slot.startsAt, con: resourceId ?? slot.resourceIds[0] })
                    }
                  />
                </Flex>
              </Card>
            )}
          </Disclose>

          <Disclose open={!!(service && startsAt && chosenResource)}>
            {service && startsAt && chosenResource && (
              <ConfirmCard
                form={form}
                slug={slug}
                serviceId={service.id}
                resourceId={chosenResource.id}
                startsAt={startsAt}
                summary={`${service.name} con ${chosenResource.name}, ${whenLabel(startsAt)}`}
                customFields={customFields}
                bookingInfo={business.bookingInfoText}
                onBooked={setCreated}
                onAlternative={(slot) => {
                  // Si con quien se eligió no está libre a esa hora, pasa a quien sí.
                  const same = resourceId !== undefined && slot.resourceIds.includes(resourceId);
                  update({
                    fecha: slot.startsAt.slice(0, 10),
                    hora: slot.startsAt,
                    recurso: same ? resourceId : undefined,
                    con: same ? resourceId : slot.resourceIds[0],
                  });
                }}
              />
            )}
          </Disclose>
        </>
      )}
    </Flex>
  );
}

type Answers = Record<string, string | number | Dayjs | undefined>;
type Values = { customer: BookingCustomer; answers?: Answers };

/** Errores por campo de la API (`customer.email`, `customAnswers.<id>`) a los campos del formulario. */
function bookingFieldErrors(error: unknown) {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) return [];
  const where: Record<string, string> = { customer: 'customer', customAnswers: 'answers' };
  return (error.details as { path?: unknown[]; message?: string }[]).flatMap((d) => {
    const [root, field] = d.path ?? [];
    const group = typeof root === 'string' ? where[root] : undefined;
    return group && typeof field === 'string' && d.message
      ? [{ name: [group, field], errors: [d.message] }]
      : [];
  });
}

function ConfirmCard({
  form,
  slug,
  serviceId,
  resourceId,
  startsAt,
  summary,
  customFields,
  bookingInfo,
  onBooked,
  onAlternative,
}: {
  form: FormInstance<Values>;
  slug: string;
  serviceId: string;
  resourceId: string;
  startsAt: string;
  summary: string;
  customFields: PublicBusiness['customFields'];
  bookingInfo: string | null;
  onBooked: (created: CreatedBooking) => void;
  onAlternative: (slot: Slot) => void;
}) {
  const create = useCreateBooking();
  // Una clave por pedido: si se reintenta igual (se cortó la red), la API devuelve el mismo turno.
  const attempt = useRef<Attempt | null>(null);
  // El horario que otro tomó mientras se confirmaba, con los libres más cercanos.
  const [taken, setTaken] = useState<{ slot: string; alternatives: Slot[] } | null>(null);
  const currentSlot = `${resourceId} ${startsAt}`;
  const isTaken = taken?.slot === currentSlot;

  const submit = ({ customer, answers = {} }: Values) => {
    const customAnswers = Object.fromEntries(
      Object.entries(answers)
        .filter(([, value]) => value !== undefined && value !== '')
        .map(([id, value]) => [
          id,
          typeof value === 'object' && value !== null ? value.format('YYYY-MM-DD') : value,
        ]),
    ) as Record<string, string | number>;
    const input = {
      businessSlug: slug,
      serviceId,
      resourceId,
      startsAt,
      customAnswers,
      customer,
    };
    attempt.current = attemptKey(attempt.current, input);
    create.mutate(
      { input, idempotencyKey: attempt.current.key },
      {
        onSuccess: onBooked,
        onError: (error) => {
          if (error instanceof ApiError && error.code === 'SLOT_TAKEN') {
            const details = error.details as { alternatives?: Slot[] } | undefined;
            setTaken({ slot: currentSlot, alternatives: details?.alternatives ?? [] });
            return;
          }
          form.setFields(bookingFieldErrors(error) as Parameters<typeof form.setFields>[0]);
        },
      },
    );
  };

  return (
    <Card title="3. Confirmá el turno">
      <Flex vertical gap="middle">
        <Typography.Text strong>{summary}</Typography.Text>
        {bookingInfo && <Alert type="info" showIcon title={bookingInfo} />}
        {isTaken && (
          <Alert
            type="warning"
            showIcon
            title={
              taken.alternatives.length > 0
                ? 'Ese horario se acaba de tomar. Estos están libres:'
                : 'Ese horario se acaba de tomar. Elegí otro arriba: tus datos quedan cargados.'
            }
            description={
              taken.alternatives.length > 0 && (
                <Flex wrap gap="small" style={{ marginTop: 8 }}>
                  {taken.alternatives.map((slot) => (
                    <Button key={slot.startsAt} onClick={() => onAlternative(slot)}>
                      {whenLabel(slot.startsAt)}
                    </Button>
                  ))}
                </Flex>
              )
            }
          />
        )}
        <Form form={form} layout="vertical" onFinish={submit} disabled={create.isPending}>
          <Row gutter={12}>
            <Col xs={24} md={8}>
              <Form.Item
                name={['customer', 'name']}
                label="Nombre"
                rules={[{ required: true, whitespace: true, message: 'Poné tu nombre' }]}
              >
                <Input autoComplete="name" maxLength={80} />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                name={['customer', 'email']}
                label="Mail"
                rules={[{ required: true, type: 'email', message: 'Poné un mail válido' }]}
                extra="Te mandamos el enlace para ver o cancelar el turno."
              >
                <Input type="email" autoComplete="email" maxLength={254} />
              </Form.Item>
            </Col>
            <Col xs={24} md={8}>
              <Form.Item
                name={['customer', 'phone']}
                label="Teléfono"
                rules={[{ required: true, whitespace: true, message: 'Poné un teléfono' }]}
              >
                <Input type="tel" autoComplete="tel" maxLength={30} />
              </Form.Item>
            </Col>
          </Row>
          {customFields.map((field) => (
            <Form.Item
              key={field.id}
              name={['answers', field.id]}
              label={field.label}
              rules={[{ required: field.required, message: `Completá «${field.label}»` }]}
            >
              <FieldInput field={field} />
            </Form.Item>
          ))}
          {create.isError &&
            !(create.error instanceof ApiError && create.error.code === 'SLOT_TAKEN') && (
              <Alert
                type="error"
                showIcon
                title={create.error.message}
                style={{ marginBottom: 16 }}
              />
            )}
          {/* `disabled` propio: el formulario se deshabilita mientras reserva, pero el botón muestra el avance. */}
          <ProgressButton
            type="primary"
            htmlType="submit"
            size="large"
            busy={create.isPending}
            disabled={isTaken}
          >
            Reservar a las {timeOf(startsAt)}
          </ProgressButton>
        </Form>
      </Flex>
    </Card>
  );
}

function FieldInput({
  field,
  ...props
}: {
  field: CustomField | PublicBusiness['customFields'][number];
}) {
  if (field.type === 'NUMBER') return <InputNumber style={{ width: 200 }} {...props} />;
  if (field.type === 'DATE') return <DatePicker format="DD/MM/YYYY" {...props} />;
  if (field.type === 'SELECT') {
    return (
      <Select
        options={(field.options ?? []).map((o) => ({ value: o, label: o }))}
        style={{ maxWidth: 320 }}
        {...props}
      />
    );
  }
  return <Input maxLength={500} {...props} />;
}

function Confirmation({ created }: { created: CreatedBooking }) {
  const { booking, payment } = created;
  const pending = booking.status === 'PENDING_PAYMENT';
  const { message } = App.useApp();
  const copyable = (value: string | null, label: string) =>
    value ? (
      <Flex align="center" justify="space-between" gap="small">
        {value}
        <CopyButton
          text={value}
          label={label}
          onCopied={() => void message.success(`${label} copiado`)}
          onFailed={() => void message.error(`No se pudo copiar el ${label}`)}
        />
      </Flex>
    ) : (
      '—'
    );
  return (
    <Result
      status={pending ? 'warning' : 'success'}
      title={pending ? 'Reservaste: falta la seña para confirmar' : '¡Turno confirmado!'}
      subTitle={`${booking.serviceName} con ${booking.resourceName}, ${whenLabel(booking.startsAt)}.`}
    >
      <Alert
        type="info"
        showIcon
        title="Revisá tu mail"
        description={
          pending
            ? 'Te mandamos un mail con un enlace para subir el comprobante, ver o cancelar el turno. Si no lo ves, buscalo en Spam.'
            : 'Te mandamos un mail con un enlace para ver o cancelar el turno y agregarlo al calendario. Si no lo ves, buscalo en Spam.'
        }
        style={{ marginBottom: 16, textAlign: 'left' }}
      />
      {pending && payment && (
        <Descriptions
          column={1}
          bordered
          size="small"
          title="Datos para la transferencia"
          items={[
            { key: 'amount', label: 'Monto', children: pesos(booking.amountDueCents) },
            { key: 'alias', label: 'Alias', children: copyable(payment.alias, 'alias') },
            { key: 'cbu', label: 'CBU/CVU', children: copyable(payment.cbu, 'CBU') },
            { key: 'holder', label: 'Titular', children: payment.holder ?? '—' },
            ...(booking.paymentDueAt
              ? [{ key: 'due', label: 'Hasta', children: whenLabel(booking.paymentDueAt) }]
              : []),
            ...(payment.policyText
              ? [{ key: 'policy', label: 'Política de seña', children: payment.policyText }]
              : []),
          ]}
        />
      )}
    </Result>
  );
}
