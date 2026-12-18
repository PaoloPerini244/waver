import type { TimeOff } from '@waver/shared';
import { App, Button, DatePicker, Flex, Form, Input, Modal, Select, Table, Typography } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useState } from 'react';
import { useBusinessActions, useResources, useTimeOff } from '../../api/businesses.ts';
import { showFieldErrors } from '../../api/client.ts';
import { usePanel, useNotify } from './panel-context.ts';
import { confirmHold, Handoff, ProgressButton, TableSkeleton } from '../../craft/index.tsx';

interface FormValues {
  resourceId: string | null;
  range: [Dayjs, Dayjs];
  reason: string;
}

const ALL = '';
const format = (iso: string) => dayjs(iso).format('DD/MM/YYYY HH:mm');

export function TimeOffSection() {
  const { businessId, isAdmin, resourceId: ownResource } = usePanel();
  const timeOff = useTimeOff(businessId);
  const resources = useResources(businessId);
  const { saveTimeOff, deleteTimeOff } = useBusinessActions(businessId);
  const notify = useNotify();
  const { modal } = App.useApp();
  const [editing, setEditing] = useState<TimeOff | 'new' | null>(null);
  const [form] = Form.useForm<FormValues>();

  // El empleado bloquea solo su recurso; el administrador, cualquiera o todo el negocio.
  const canEdit = (t: { resourceId: string | null }) =>
    isAdmin || (ownResource !== null && t.resourceId === ownResource);
  const active = (resources.data?.data ?? []).filter((r) => !r.archivedAt);
  const resourceOptions = [
    ...(isAdmin ? [{ value: ALL, label: 'Todo el negocio' }] : []),
    ...active
      .filter((r) => isAdmin || r.id === ownResource)
      .map((r) => ({ value: r.id, label: r.name })),
  ];
  const resourceName = (id: string | null) =>
    id ? (resources.data?.data.find((r) => r.id === id)?.name ?? '') : 'Todo el negocio';

  const open = (t: TimeOff | 'new') => {
    setEditing(t);
    form.setFieldsValue(
      t === 'new'
        ? { resourceId: isAdmin ? ALL : ownResource, range: undefined, reason: '' }
        : {
            resourceId: t.resourceId ?? ALL,
            range: [dayjs(t.startsAt), dayjs(t.endsAt)],
            reason: t.reason ?? '',
          },
    );
  };

  const onFinish = ({ resourceId, range, reason }: FormValues) => {
    const id = editing === 'new' || !editing ? undefined : editing.id;
    saveTimeOff.mutate(
      {
        id,
        resourceId: resourceId || null,
        startsAt: range[0].format(),
        endsAt: range[1].format(),
        reason: reason || null,
      },
      {
        onSuccess: () => {
          setEditing(null);
          notify.ok('Bloqueo guardado')();
        },
        onError: (error) => {
          if (!showFieldErrors(form, error)) notify.fail(error);
        },
      },
    );
  };

  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center">
        <Typography.Title level={3}>Bloqueos y feriados</Typography.Title>
        {resourceOptions.length > 0 && (
          <Button type="primary" onClick={() => open('new')}>
            Nuevo bloqueo
          </Button>
        )}
      </Flex>
      <Handoff loading={timeOff.isPending} skeleton={<TableSkeleton />}>
        <Table<TimeOff>
          rowKey="id"
          dataSource={timeOff.data?.data}
          pagination={false}
          scroll={{ x: true }}
          columns={[
            { title: 'Para', render: (_, t) => resourceName(t.resourceId) },
            { title: 'Desde', render: (_, t) => format(t.startsAt) },
            { title: 'Hasta', render: (_, t) => format(t.endsAt) },
            { title: 'Motivo', dataIndex: 'reason' },
            {
              title: '',
              render: (_, t) =>
                canEdit(t) && (
                  <Flex gap="small">
                    <Button size="small" onClick={() => open(t)}>
                      Editar
                    </Button>
                    <Button
                      size="small"
                      danger
                      onClick={() =>
                        confirmHold(modal, {
                          title: '¿Borrar el bloqueo?',
                          okText: 'Borrar',
                          onConfirm: () =>
                            deleteTimeOff.mutate(t.id, {
                              onSuccess: notify.ok('Bloqueo borrado'),
                              onError: notify.fail,
                            }),
                        })
                      }
                    >
                      Borrar
                    </Button>
                  </Flex>
                ),
            },
          ]}
        />
      </Handoff>
      <Modal
        title={editing === 'new' ? 'Nuevo bloqueo' : 'Editar bloqueo'}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        footer={(_, { CancelBtn }) => (
          <>
            <CancelBtn />
            <ProgressButton
              type="primary"
              busy={saveTimeOff.isPending}
              onClick={() => form.submit()}
            >
              Guardar
            </ProgressButton>
          </>
        )}
        forceRender
      >
        <Form form={form} layout="vertical" onFinish={onFinish}>
          <Form.Item name="resourceId" label="Para">
            <Select options={resourceOptions} />
          </Form.Item>
          <Form.Item
            name="range"
            label="Desde y hasta"
            rules={[{ required: true, message: 'Elegí las fechas' }]}
          >
            <DatePicker.RangePicker
              showTime={{ format: 'HH:mm', minuteStep: 5 }}
              format="DD/MM/YYYY HH:mm"
            />
          </Form.Item>
          <Form.Item name="reason" label="Motivo">
            <Input maxLength={200} placeholder="Vacaciones, feriado…" />
          </Form.Item>
        </Form>
      </Modal>
    </Flex>
  );
}
