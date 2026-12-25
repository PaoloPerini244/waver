import type { AvailabilityRule, Resource } from '@waver/shared';
import {
  App,
  Button,
  Checkbox,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Space,
  Table,
  Tag,
  TimePicker,
  Typography,
} from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useState } from 'react';
import {
  useAvailability,
  useBusinessActions,
  useResources,
  useServices,
} from '../../api/businesses.ts';
import { hasFutureBookings } from '../../api/client.ts';
import { usePanel, useNotify } from './panel-context.ts';
import { ReassignModal } from './reassign-modal.tsx';
import { LoadError, QueryHandoff } from '../../components/load-error.tsx';
import { confirmHold, ProgressButton, TableSkeleton } from '../../craft/index.tsx';

const weekdays = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const weekOrder = [1, 2, 3, 4, 5, 6, 0];

export function ResourcesSection() {
  const { businessId, isAdmin } = usePanel();
  const resources = useResources(businessId);
  const services = useServices(businessId);
  const { saveResource, archiveResource, setResourceServices } = useBusinessActions(businessId);
  const notify = useNotify();
  const { modal } = App.useApp();
  const [editing, setEditing] = useState<Resource | 'new' | null>(null);
  const [schedule, setSchedule] = useState<Resource | null>(null);
  const [reassigning, setReassigning] = useState<Resource | null>(null);
  const [form] = Form.useForm<{ name: string; serviceIds: string[] }>();

  const activeServices = (services.data?.data ?? []).filter((s) => !s.archivedAt);
  const serviceName = (id: string) => services.data?.data.find((s) => s.id === id)?.name ?? '';

  const open = (resource: Resource | 'new') => {
    setEditing(resource);
    form.setFieldsValue(
      resource === 'new'
        ? { name: '', serviceIds: [] }
        : { name: resource.name, serviceIds: resource.serviceIds },
    );
  };

  const onFinish = async ({ name, serviceIds }: { name: string; serviceIds: string[] }) => {
    try {
      const id = editing === 'new' || !editing ? undefined : editing.id;
      const saved = await saveResource.mutateAsync({ name, id });
      // Si falla lo que sigue, reintentar edita este recurso en vez de crear otro.
      setEditing(saved);
      await setResourceServices.mutateAsync({ resourceId: saved.id, serviceIds });
      setEditing(null);
      notify.ok('Recurso guardado')();
    } catch (error) {
      notify.fail(error as Error);
    }
  };

  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center">
        <Typography.Title level={3}>Recursos y horarios</Typography.Title>
        {isAdmin && (
          <Button type="primary" onClick={() => open('new')}>
            Nuevo recurso
          </Button>
        )}
      </Flex>
      <Typography.Paragraph type="secondary">
        Un recurso es quien atiende o lo que se reserva: una persona, una silla, una sala.
      </Typography.Paragraph>
      <QueryHandoff query={resources} skeleton={<TableSkeleton />}>
        <Table<Resource>
          rowKey="id"
          dataSource={resources.data?.data}
          pagination={false}
          scroll={{ x: true }}
          columns={[
            {
              title: 'Recurso',
              render: (_, r) => (
                <>
                  {r.name} {r.archivedAt && <Tag>Archivado</Tag>}
                </>
              ),
            },
            {
              title: 'Servicios',
              render: (_, r) => r.serviceIds.map((id) => <Tag key={id}>{serviceName(id)}</Tag>),
            },
            {
              title: '',
              render: (_, r) =>
                !r.archivedAt && (
                  <Flex gap="small" wrap>
                    <Button size="small" onClick={() => setSchedule(r)}>
                      Horario
                    </Button>
                    {isAdmin && (
                      <>
                        <Button size="small" onClick={() => open(r)}>
                          Editar
                        </Button>
                        <Button
                          size="small"
                          danger
                          onClick={() =>
                            confirmHold(modal, {
                              title: '¿Archivar el recurso?',
                              okText: 'Archivar',
                              onConfirm: () =>
                                archiveResource.mutate(r.id, {
                                  onSuccess: notify.ok('Recurso archivado'),
                                  onError: (error) =>
                                    hasFutureBookings(error)
                                      ? setReassigning(r)
                                      : notify.fail(error),
                                }),
                            })
                          }
                        >
                          Archivar
                        </Button>
                      </>
                    )}
                  </Flex>
                ),
            },
          ]}
        />
      </QueryHandoff>
      {reassigning && (
        <ReassignModal
          businessId={businessId}
          fromResourceId={reassigning.id}
          title={`Archivar ${reassigning.name}`}
          onArchive={async () => {
            await archiveResource.mutateAsync(reassigning.id);
            notify.ok('Recurso archivado')();
          }}
          onClose={() => setReassigning(null)}
        />
      )}
      <Modal
        title={editing === 'new' ? 'Nuevo recurso' : 'Editar recurso'}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        footer={(_, { CancelBtn }) => (
          <>
            <CancelBtn />
            <ProgressButton
              type="primary"
              busy={saveResource.isPending || setResourceServices.isPending}
              onClick={() => form.submit()}
            >
              Guardar
            </ProgressButton>
          </>
        )}
        forceRender
      >
        <Form form={form} layout="vertical" onFinish={(v) => void onFinish(v)}>
          <Form.Item
            name="name"
            label="Nombre"
            rules={[{ required: true, message: 'Ingresá el nombre' }]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item name="serviceIds" label="Servicios que hace">
            <Checkbox.Group options={activeServices.map((s) => ({ value: s.id, label: s.name }))} />
          </Form.Item>
        </Form>
      </Modal>
      {schedule && (
        <ScheduleDrawer resource={schedule} editable={isAdmin} onClose={() => setSchedule(null)} />
      )}
    </Flex>
  );
}

type Ranges = Record<number, [Dayjs, Dayjs][]>;

function ScheduleDrawer({
  resource,
  editable,
  onClose,
}: {
  resource: Resource;
  editable: boolean;
  onClose: () => void;
}) {
  const { businessId } = usePanel();
  const availability = useAvailability(businessId, resource.id);
  const { setAvailability } = useBusinessActions(businessId);
  const notify = useNotify();
  const [ranges, setRanges] = useState<Ranges | null>(null);

  const fromRules = (rules: AvailabilityRule[]): Ranges => {
    const out: Ranges = {};
    for (const rule of rules) {
      (out[rule.weekday] ??= []).push([
        dayjs(rule.startTime, 'HH:mm'),
        dayjs(rule.endTime, 'HH:mm'),
      ]);
    }
    return out;
  };
  const current = ranges ?? (availability.data ? fromRules(availability.data.rules) : null);

  const change = (weekday: number, list: [Dayjs, Dayjs][]) =>
    setRanges({ ...(current ?? {}), [weekday]: list });

  const save = () => {
    if (!current) return;
    const rules = Object.entries(current).flatMap(([weekday, list]) =>
      list.map(([start, end]) => ({
        weekday: Number(weekday),
        startTime: start.format('HH:mm'),
        endTime: end.format('HH:mm'),
      })),
    );
    setAvailability.mutate(
      { resourceId: resource.id, rules },
      {
        onSuccess: () => {
          notify.ok('Horario guardado')();
          onClose();
        },
        onError: notify.fail,
      },
    );
  };

  return (
    <Drawer
      open
      title={`Horario de ${resource.name}`}
      onClose={onClose}
      size="large"
      extra={
        editable && (
          <ProgressButton type="primary" onClick={save} busy={setAvailability.isPending}>
            Guardar
          </ProgressButton>
        )
      }
    >
      {availability.isError && <LoadError query={availability} />}
      {current && (
        <Flex vertical gap="middle">
          {weekOrder.map((weekday) => {
            const list = current[weekday] ?? [];
            return (
              <Flex key={weekday} gap="small" align="start" wrap>
                <Typography.Text strong style={{ width: 90 }}>
                  {weekdays[weekday]}
                </Typography.Text>
                <Space vertical>
                  {list.length === 0 && <Typography.Text type="secondary">Cerrado</Typography.Text>}
                  {list.map((range, i) => (
                    <Space key={i}>
                      <TimePicker.RangePicker
                        format="HH:mm"
                        minuteStep={5}
                        value={range}
                        disabled={!editable}
                        allowClear={false}
                        onChange={(value) => {
                          if (!value?.[0] || !value[1]) return;
                          const next = [...list];
                          next[i] = [value[0], value[1]];
                          change(weekday, next);
                        }}
                      />
                      {editable && (
                        <Button
                          size="small"
                          onClick={() =>
                            change(
                              weekday,
                              list.filter((_, j) => j !== i),
                            )
                          }
                        >
                          Quitar
                        </Button>
                      )}
                    </Space>
                  ))}
                  {editable && (
                    <Button
                      size="small"
                      type="dashed"
                      onClick={() =>
                        change(weekday, [
                          ...list,
                          [dayjs('09:00', 'HH:mm'), dayjs('13:00', 'HH:mm')],
                        ])
                      }
                    >
                      Agregar tramo
                    </Button>
                  )}
                </Space>
              </Flex>
            );
          })}
        </Flex>
      )}
    </Drawer>
  );
}
