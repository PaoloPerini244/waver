import type { CustomField, CustomFieldInput } from '@waver/shared';
import {
  App,
  Button,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Switch,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useBusinessActions, useCustomFields } from '../../api/businesses.ts';
import { showFieldErrors } from '../../api/client.ts';
import { usePanel, useNotify } from './panel-context.ts';
import { QueryHandoff } from '../../components/load-error.tsx';
import { confirmHold, ProgressButton, TableSkeleton } from '../../craft/index.tsx';

const typeLabels: Record<CustomField['type'], string> = {
  TEXT: 'Texto',
  NUMBER: 'Número',
  SELECT: 'Lista de opciones',
  DATE: 'Fecha',
};

export function CustomFieldsSection() {
  const { businessId, isAdmin } = usePanel();
  const fields = useCustomFields(businessId);
  const { saveCustomField, archiveCustomField } = useBusinessActions(businessId);
  const notify = useNotify();
  const { modal } = App.useApp();
  const [editing, setEditing] = useState<CustomField | 'new' | null>(null);
  const [form] = Form.useForm<CustomFieldInput>();
  const type = Form.useWatch('type', form);

  const open = (field: CustomField | 'new') => {
    setEditing(field);
    form.setFieldsValue(
      field === 'new' ? { label: '', type: 'TEXT', options: null, required: false } : field,
    );
  };

  const onFinish = (values: CustomFieldInput) => {
    const id = editing === 'new' || !editing ? undefined : editing.id;
    const options = values.type === 'SELECT' ? (values.options ?? []) : null;
    saveCustomField.mutate(
      { ...values, options, id },
      {
        onSuccess: () => {
          setEditing(null);
          notify.ok('Dato guardado')();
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
        <Typography.Title level={3}>Datos a pedir al reservar</Typography.Title>
        {isAdmin && (
          <Button type="primary" onClick={() => open('new')}>
            Nueva pregunta
          </Button>
        )}
      </Flex>
      <QueryHandoff query={fields} skeleton={<TableSkeleton />}>
        <Table<CustomField>
          rowKey="id"
          dataSource={fields.data?.data}
          pagination={false}
          scroll={{ x: true }}
          columns={[
            {
              title: 'Pregunta',
              render: (_, f) => (
                <>
                  {f.label} {f.required && <Tag color="blue">Obligatoria</Tag>}
                  {f.archivedAt && <Tag>Archivada</Tag>}
                </>
              ),
            },
            { title: 'Tipo', render: (_, f) => typeLabels[f.type] },
            { title: 'Opciones', render: (_, f) => f.options?.join(', ') },
            {
              title: '',
              render: (_, f) =>
                isAdmin &&
                !f.archivedAt && (
                  <Flex gap="small">
                    <Button size="small" onClick={() => open(f)}>
                      Editar
                    </Button>
                    <Button
                      size="small"
                      danger
                      onClick={() =>
                        confirmHold(modal, {
                          title: '¿Archivar la pregunta?',
                          okText: 'Archivar',
                          onConfirm: () =>
                            archiveCustomField.mutate(f.id, {
                              onSuccess: notify.ok('Pregunta archivada'),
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
        title={editing === 'new' ? 'Nueva pregunta' : 'Editar pregunta'}
        open={editing !== null}
        onCancel={() => setEditing(null)}
        footer={(_, { CancelBtn }) => (
          <>
            <CancelBtn />
            <ProgressButton
              type="primary"
              busy={saveCustomField.isPending}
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
            name="label"
            label="Pregunta"
            rules={[{ required: true, message: 'Ingresá la pregunta' }]}
          >
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item name="type" label="Tipo de respuesta">
            <Select
              disabled={editing !== 'new'}
              options={Object.entries(typeLabels).map(([value, label]) => ({ value, label }))}
            />
          </Form.Item>
          {type === 'SELECT' && (
            <Form.Item
              name="options"
              label="Opciones"
              rules={[{ required: true, message: 'Agregá al menos una opción' }]}
            >
              <Select
                mode="tags"
                tokenSeparators={[',']}
                open={false}
                placeholder="Escribí y apretá Enter"
              />
            </Form.Item>
          )}
          <Form.Item name="required" label="Obligatoria" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </Flex>
  );
}
