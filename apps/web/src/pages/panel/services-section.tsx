import type { Service, ServiceInput } from '@waver/shared';
import { App, Button, Flex, Form, Input, InputNumber, Modal, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useBusinessActions, useServices } from '../../api/businesses.ts';
import { showFieldErrors } from '../../api/client.ts';
import { pesos, usePanel, useNotify } from './panel-context.ts';
import { QueryHandoff } from '../../components/load-error.tsx';
import { confirmHold, ProgressButton, TableSkeleton } from '../../craft/index.tsx';

type FormValues = Omit<ServiceInput, 'priceCents'> & { price: number };

export function ServicesSection() {
  const { businessId, isAdmin } = usePanel();
  const services = useServices(businessId);
  const { saveService, archiveService } = useBusinessActions(businessId);
  const notify = useNotify();
  const { modal } = App.useApp();
  const [editing, setEditing] = useState<Service | 'new' | null>(null);
  const [form] = Form.useForm<FormValues>();

  const open = (service: Service | 'new') => {
    setEditing(service);
    form.setFieldsValue(
      service === 'new'
        ? {
            name: '',
            description: '',
            durationMinutes: 30,
            bufferBeforeMinutes: 0,
            bufferAfterMinutes: 0,
            price: 0,
          }
        : { ...service, description: service.description ?? '', price: service.priceCents / 100 },
    );
  };

  const onFinish = ({ price, ...values }: FormValues) => {
    const id = editing === 'new' || !editing ? undefined : editing.id;
    saveService.mutate(
      { ...values, priceCents: Math.round(price * 100), id },
      {
        onSuccess: () => {
          setEditing(null);
          notify.ok('Servicio guardado')();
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
        <Typography.Title level={3}>Servicios</Typography.Title>
        {isAdmin && (
          <Button type="primary" onClick={() => open('new')}>
            Nuevo servicio
          </Button>
        )}
      </Flex>
      <QueryHandoff query={services} skeleton={<TableSkeleton />}>
        <Table<Service>
          rowKey="id"
          dataSource={services.data?.data}
          pagination={false}
          scroll={{ x: true }}
          columns={[
            {
              title: 'Servicio',
              render: (_, s) => (
                <>
                  {s.name} {s.archivedAt && <Tag>Archivado</Tag>}
                </>
              ),
            },
            { title: 'Duración', render: (_, s) => `${s.durationMinutes} min` },
            {
              title: 'Preparación',
              render: (_, s) => `${s.bufferBeforeMinutes} antes · ${s.bufferAfterMinutes} después`,
            },
            { title: 'Precio', render: (_, s) => pesos(s.priceCents) },
            {
              title: '',
              render: (_, s) =>
                isAdmin &&
                !s.archivedAt && (
                  <Flex gap="small">
                    <Button size="small" onClick={() => open(s)}>
                      Editar
                    </Button>
                    <Button
                      size="small"
                      danger
                      onClick={() =>
                        confirmHold(modal, {
                          title: '¿Archivar el servicio?',
                          content: 'Deja de ofrecerse para reservar.',
                          okText: 'Archivar',
                          onConfirm: () =>
                            archiveService.mutate(s.id, {
                              onSuccess: notify.ok('Servicio archivado'),
                              onError: notify.fail,
                            }),
                        })
                      }
                    >
                      Archivar
                    </Button>
                  </Flex>
                ),
            },
          ]}
        />
      </QueryHandoff>
      <Modal
        title={editing === 'new' ? 'Nuevo servicio' : 'Editar servicio'}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        footer={(_, { CancelBtn }) => (
          <>
            <CancelBtn />
            <ProgressButton
              type="primary"
              busy={saveService.isPending}
              onClick={() => form.submit()}
            >
              Guardar
            </ProgressButton>
          </>
        )}
        forceRender
      >
        <Form form={form} layout="vertical" onFinish={onFinish}>
          <Form.Item
            name="name"
            label="Nombre"
            rules={[{ required: true, message: 'Ingresá el nombre' }]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item name="description" label="Descripción">
            <Input.TextArea maxLength={500} autoSize={{ minRows: 2, maxRows: 4 }} />
          </Form.Item>
          <Flex gap="middle" wrap>
            <Form.Item name="durationMinutes" label="Duración (min)" rules={[{ required: true }]}>
              <InputNumber min={1} max={720} />
            </Form.Item>
            <Form.Item name="bufferBeforeMinutes" label="Preparación antes (min)">
              <InputNumber min={0} max={240} />
            </Form.Item>
            <Form.Item name="bufferAfterMinutes" label="Preparación después (min)">
              <InputNumber min={0} max={240} />
            </Form.Item>
            <Form.Item name="price" label="Precio ($)">
              <InputNumber min={0} step={100} />
            </Form.Item>
          </Flex>
        </Form>
      </Modal>
    </Flex>
  );
}
