import { RobotOutlined } from '@ant-design/icons';
import type { DemoAccessResponse } from '@waver/shared';
import { useMutation } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Result, Spin, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { checkDemoCode, getDemoCode, isDemoCodeError, setDemoCode } from '../api/demo-access.ts';
import { AuthCard } from '../components/auth-card.tsx';

/**
 * `/probar`: el bot de turnos con IA, solo con código de invitación. Por ahora la compuerta y un
 * lugar reservado para el chat (llega en el Hito 2 de la ficha del bot).
 */
export function TryBotPage() {
  const [access, setAccess] = useState<DemoAccessResponse | null>(null);
  const check = useMutation({
    mutationFn: checkDemoCode,
    onSuccess: (data, code) => {
      setDemoCode(code);
      setAccess(data);
    },
    onError: (error) => {
      if (isDemoCodeError(error)) setDemoCode(null);
    },
  });
  const saved = getDemoCode();

  // Con un código guardado, lo vuelve a comprobar (puede haber vencido o estar revocado).
  useEffect(() => {
    if (saved) check.mutate(saved);
    // Solo al entrar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (access) {
    return (
      <AuthCard title="Probá el bot" footer={<Link to="/">Volver a la portada</Link>}>
        <Result
          icon={<RobotOutlined />}
          title={`¡Hola, ${access.label}!`}
          subTitle={`Tu código está activo hasta el ${new Date(access.expiresAt).toLocaleDateString('es-AR')}. Te quedan ${access.remaining} mensajes. El chat con el bot se está terminando: volvé pronto.`}
          extra={
            <Button
              onClick={() => {
                setDemoCode(null);
                setAccess(null);
              }}
            >
              Usar otro código
            </Button>
          }
        />
      </AuthCard>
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
        {check.isError && (
          <Form.Item>
            <Alert type="error" showIcon title={check.error.message} />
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
