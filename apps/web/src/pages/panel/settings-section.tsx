import type { Settings } from '@waver/shared';
import { Card, Flex, Form, Input, InputNumber, Radio, Typography } from 'antd';
import { useState } from 'react';
import { useBusinessActions, useSettings } from '../../api/businesses.ts';
import { showFieldErrors } from '../../api/client.ts';
import { usePanel, useNotify } from './panel-context.ts';
import { ProgressButton, SavedPulse } from '../../craft/index.tsx';

export function SettingsSection() {
  const { businessId, isAdmin } = usePanel();
  const settings = useSettings(businessId);
  const { updateSettings } = useBusinessActions(businessId);
  const notify = useNotify();
  const [savedAt, setSavedAt] = useState(0);
  const [form] = Form.useForm<Settings>();
  const paymentMode = Form.useWatch('paymentMode', form);
  if (!settings.data) return null;

  const onFinish = (values: Settings) => {
    const nullIfEmpty = (v: string | null | undefined) => (v ? v : null);
    updateSettings.mutate(
      {
        ...values,
        transferAlias: nullIfEmpty(values.transferAlias),
        transferCbu: nullIfEmpty(values.transferCbu),
      },
      {
        onSuccess: () => {
          setSavedAt(Date.now());
          notify.ok('Reglas guardadas')();
        },
        onError: (error) => {
          if (!showFieldErrors(form, error)) notify.fail(error);
        },
      },
    );
  };

  return (
    <Flex vertical gap="middle">
      <Typography.Title level={3}>Reglas de reserva</Typography.Title>
      <Form
        form={form}
        layout="vertical"
        disabled={!isAdmin}
        initialValues={settings.data}
        onFinish={onFinish}
      >
        <Card title="Plazos" style={{ marginBottom: 16 }}>
          <Flex gap="middle" wrap>
            <Form.Item name="minNoticeMinutes" label="Anticipación mínima (minutos)">
              <InputNumber min={0} max={43200} />
            </Form.Item>
            <Form.Item name="maxAdvanceDays" label="Ventana de reserva (días)">
              <InputNumber min={1} max={365} />
            </Form.Item>
            <Form.Item name="slotIntervalMinutes" label="Intervalo entre horarios (minutos)">
              <InputNumber min={5} max={240} step={5} />
            </Form.Item>
            <Form.Item name="cancelMinHours" label="Cancelar hasta (horas antes)">
              <InputNumber min={0} max={720} />
            </Form.Item>
            <Form.Item name="maxActiveBookingsPerCustomer" label="Turnos activos por cliente">
              <InputNumber min={1} max={50} />
            </Form.Item>
          </Flex>
        </Card>
        <Card title="Cobro" style={{ marginBottom: 16 }}>
          <Form.Item name="paymentMode" label="Al reservar">
            <Radio.Group
              options={[
                { value: 'NONE', label: 'Sin pago' },
                { value: 'DEPOSIT', label: 'Seña' },
                { value: 'FULL', label: 'Pago total' },
              ]}
            />
          </Form.Item>
          {paymentMode === 'DEPOSIT' && (
            <Flex gap="middle" wrap>
              <Form.Item name="depositKind" label="Tipo de seña">
                <Radio.Group
                  options={[
                    { value: 'AMOUNT', label: 'Monto (centavos)' },
                    { value: 'PERCENT', label: 'Porcentaje' },
                  ]}
                />
              </Form.Item>
              <Form.Item name="depositValue" label="Valor">
                <InputNumber min={1} />
              </Form.Item>
            </Flex>
          )}
          {paymentMode !== 'NONE' && (
            <>
              <Form.Item name="paymentWindowMinutes" label="Plazo para pagar (minutos)">
                <InputNumber min={15} max={1440} />
              </Form.Item>
              <Flex gap="middle" wrap>
                <Form.Item name="transferAlias" label="Alias">
                  <Input maxLength={20} />
                </Form.Item>
                <Form.Item name="transferCbu" label="CBU/CVU">
                  <Input maxLength={22} />
                </Form.Item>
                <Form.Item name="transferHolder" label="Titular">
                  <Input maxLength={80} />
                </Form.Item>
              </Flex>
              <Form.Item name="depositPolicyText" label="Política de la seña">
                <Input.TextArea maxLength={1000} autoSize={{ minRows: 2, maxRows: 5 }} />
              </Form.Item>
            </>
          )}
        </Card>
        {isAdmin && (
          <Flex align="center" gap="middle">
            <ProgressButton type="primary" htmlType="submit" busy={updateSettings.isPending}>
              Guardar
            </ProgressButton>
            <SavedPulse at={savedAt} />
          </Flex>
        )}
      </Form>
    </Flex>
  );
}
