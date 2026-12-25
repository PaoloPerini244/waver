import { CalendarOutlined, CheckCircleOutlined, ShopOutlined } from '@ant-design/icons';
import { Card, Col, Flex, Row, Typography, theme } from 'antd';
import type { ReactNode } from 'react';
import { AppShell } from './app-shell.tsx';

interface AuthCardProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}

const points = [
  { icon: <ShopOutlined />, text: 'Tu negocio con su propia página para reservar.' },
  { icon: <CalendarOutlined />, text: 'Turnos sin superposiciones, con recordatorio por mail.' },
  { icon: <CheckCircleOutlined />, text: 'Seña o pago con comprobante, aprobado desde el panel.' },
];

/**
 * Pantallas de cuenta (entrar, registrarse, recuperar): la tarjeta del formulario y, en
 * escritorio, un panel al costado con qué es Waver.
 */
export function AuthCard({ title, children, footer }: AuthCardProps) {
  const { token } = theme.useToken();

  return (
    <AppShell maxWidth={960} guestActions={false}>
      <Row gutter={[48, 24]} align="middle" style={{ minHeight: 'calc(100vh - 144px)' }}>
        <Col xs={0} md={12}>
          <Flex
            vertical
            gap="large"
            style={{
              padding: 32,
              borderRadius: token.borderRadiusLG,
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Typography.Title level={2} style={{ margin: 0 }}>
              Turnos online para cualquier negocio
            </Typography.Title>
            {points.map((p) => (
              <Flex key={p.text} gap="middle" align="start">
                <span style={{ color: token.colorPrimary, fontSize: 20 }}>{p.icon}</span>
                <Typography.Text>{p.text}</Typography.Text>
              </Flex>
            ))}
          </Flex>
        </Col>
        <Col xs={24} md={12}>
          <Flex vertical gap="middle" align="center">
            <Card title={title} style={{ width: '100%', maxWidth: 420 }}>
              {children}
            </Card>
            {footer && <Typography.Text type="secondary">{footer}</Typography.Text>}
          </Flex>
        </Col>
      </Row>
    </AppShell>
  );
}
