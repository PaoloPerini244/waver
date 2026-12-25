import { RobotOutlined } from '@ant-design/icons';
import type { DemoAccessResponse } from '@waver/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Flex,
  Form,
  Grid,
  Input,
  Segmented,
  Skeleton,
  Space,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  botSessionId,
  businessViewKey,
  checkDemoCode,
  getDemoCode,
  isDemoCodeError,
  setDemoCode,
} from '../api/demo-access.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { BotChat } from '../components/bot-chat.tsx';
import { BusinessViewPanel } from '../components/business-view-panel.tsx';
import { ProgressButton } from '../craft/index.tsx';

/**
 * `/probar`: el bot de turnos con IA, solo con código de invitación: la compuerta, el chat y al
 * lado el panel «Lo que ve el negocio» (en el celular, se elige Chat o Negocio).
 */
export function TryBotPage() {
  const [session] = useState(botSessionId);
  const queryClient = useQueryClient();
  const screens = Grid.useBreakpoint();
  const [view, setView] = useState<'chat' | 'negocio'>('chat');
  const shows = (part: typeof view) => (screens.lg || view === part ? undefined : 'none');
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
    const chat = (
      <BotChat
        code={code}
        session={session}
        remaining={access.remaining}
        onCodeRejected={(message) => {
          setDemoCode(null);
          setAccess(null);
          setRejected(message);
        }}
        onReply={() => void queryClient.invalidateQueries({ queryKey: businessViewKey(session) })}
      />
    );
    const panel = <BusinessViewPanel code={code} session={session} />;
    return (
      <Flex
        vertical
        gap="middle"
        style={{ maxWidth: 1200, margin: '0 auto', padding: '24px 16px' }}
      >
        <Flex justify="space-between" align="center" gap="small" wrap>
          <div>
            <Typography.Title level={3} style={{ marginBottom: 4 }}>
              <RobotOutlined /> Probá el bot
            </Typography.Title>
            <Typography.Text type="secondary">
              ¡Hola, {access.label}! Atiende por la peluquería de la demo con los horarios reales y
              reserva de verdad: mirá cómo aparece el turno en la agenda del negocio.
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
        {!screens.lg && (
          <Segmented
            block
            aria-label="Qué ver"
            value={view}
            onChange={setView}
            options={[
              { value: 'chat', label: 'Chat' },
              { value: 'negocio', label: 'Negocio' },
            ]}
          />
        )}
        {/* Los dos siempre montados: girar la tablet o cambiar de vista no borra la conversación. */}
        <Flex gap="large" align="flex-start">
          <div style={{ flex: 3, minWidth: 0, display: shows('chat') }}>{chat}</div>
          <div style={{ flex: 2, minWidth: 0, display: shows('negocio') }}>{panel}</div>
        </Flex>
      </Flex>
    );
  }

  if (saved && check.isPending) {
    return (
      <AuthCard title="Probá el bot">
        <Flex vertical gap="small" aria-busy aria-label="Comprobando tu código…">
          <Skeleton active title={false} paragraph={{ rows: 2 }} />
          <Skeleton.Button active block />
        </Flex>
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
        <ProgressButton type="primary" htmlType="submit" block busy={check.isPending}>
          Entrar al bot
        </ProgressButton>
      </Form>
    </AuthCard>
  );
}
