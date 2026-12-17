import { RobotOutlined } from '@ant-design/icons';
import type { DemoAccessResponse } from '@waver/shared';
import { useMutation } from '@tanstack/react-query';
import { Alert, Button, Flex, Form, Input, Space, Spin, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { checkDemoCode, getDemoCode, isDemoCodeError, setDemoCode } from '../api/demo-access.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { BotChat } from '../components/bot-chat.tsx';

/**
 * `/probar`: el bot de turnos con IA, solo con código de invitación: la compuerta y el chat (el
 * panel «Lo que ve el negocio» llega en el Hito 3 de la ficha del bot).
 */
export function TryBotPage() {
  const [access, setAccess] = useState<DemoAccessResponse | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const check = useMutation({
    mutationFn: checkDemoCode,
    onSuccess: (data, code) => {
      setDemoCode(code);
      setRejected(null);
      setAccess(data);
    },
    onError: (error) => {
      if (isDemoCodeError(error)) setDemoCode(null);
    },
  });
  const saved = getDemoCode();
  const code = saved;

  // Con un código guardado, lo vuelve a comprobar (puede haber vencido o estar revocado).
  useEffect(() => {
    if (saved) check.mutate(saved);
    // Solo al entrar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (access && code) {
    return (
      <Flex vertical gap="middle" style={{ maxWidth: 760, margin: '0 auto', padding: '24px 16px' }}>
        <Flex justify="space-between" align="center" gap="small" wrap>
          <div>
            <Typography.Title level={3} style={{ marginBottom: 4 }}>
              <RobotOutlined /> Probá el bot
            </Typography.Title>
            <Typography.Text type="secondary">
              ¡Hola, {access.label}! Atiende por la peluquería de la demo con los horarios reales.
            </Typography.Text>
          </div>
          <Space>
            <Button
              onClick={() => {
                setDemoCode(null);
                setAccess(null);
              }}
            >
              Usar otro código
            </Button>
            <Link to="/">Portada</Link>
          </Space>
        </Flex>
        <BotChat
          code={code}
          remaining={access.remaining}
          onCodeRejected={(message) => {
            setDemoCode(null);
            setAccess(null);
            setRejected(message);
          }}
        />
      </Flex>
    );
  }

  if (saved && check.isPending) {
    return (
      <AuthCard title="Probá el bot">
        <Spin description="Comprobando tu código…">
          <div style={{ minHeight: 80 }} />
        </Spin>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Probá el bot (con invitación)"
      footer={<Link to="/">Volver a la portada</Link>}
    >
      <Typography.Paragraph type="secondary">
        Un asistente con IA que responde por la peluquería de la demo, busca horarios libres y
        reserva el turno en el sistema real. Para usarlo hace falta un código de acceso: pedímelo.
      </Typography.Paragraph>
      <Form<{ code: string }>
        layout="vertical"
        requiredMark={false}
        onFinish={({ code }) => check.mutate(code.trim())}
      >
        {(check.isError || rejected) && (
          <Form.Item>
            <Alert type="error" showIcon title={check.error?.message ?? rejected} />
          </Form.Item>
        )}
        <Form.Item
          name="code"
          label="Código de acceso"
          rules={[{ required: true, whitespace: true, message: 'Ingresá tu código' }]}
        >
          <Input placeholder="WV-XXXX-XXXX-XXXX" autoComplete="off" autoFocus />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={check.isPending}>
          Entrar al bot
        </Button>
      </Form>
    </AuthCard>
  );
}
