import { Alert, Card, Col, Flex, Row, Skeleton, Spin, Statistic } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError } from '../../api/client.ts';
import { platformBusinessQuery } from '../../api/platform.ts';
import { morphNavigate } from '../../craft/index.tsx';

export function Loading() {
  return (
    <Flex align="center" justify="center" style={{ minHeight: 200 }}>
      <Spin />
    </Flex>
  );
}

/** Esqueleto con la forma de una sección del panel (tarjetas de números), para el Handoff. */
export function SectionSkeleton({ cards = 2 }: { cards?: number }) {
  return (
    <Flex vertical gap="middle">
      {Array.from({ length: cards }, (_, i) => (
        <Card key={i} size="small">
          <Skeleton active title={{ width: '30%' }} paragraph={{ rows: 2, width: '100%' }} />
        </Card>
      ))}
    </Flex>
  );
}

/** Error de una lectura del panel; sin segundo factor (o con el del mail), cómo arreglarlo. */
export function PlatformError({ error }: { error: Error }) {
  if (error instanceof ApiError && error.code === 'MFA_APP_REQUIRED') {
    return (
      <Alert
        type="warning"
        showIcon
        title="El panel de la plataforma pide la app autenticadora"
        description={
          <>
            Tu segundo factor es por mail. Cambialo a la app en{' '}
            <Link to="/cuenta#seguridad">Mi cuenta</Link>.
          </>
        }
      />
    );
  }
  return error instanceof ApiError && error.code === 'MFA_REQUIRED' ? (
    <Alert
      type="warning"
      showIcon
      title="Activá el segundo factor para entrar al panel"
      description={<Link to="/cuenta">Ir a Mi cuenta</Link>}
    />
  ) : (
    <Alert type="error" showIcon title={error.message} />
  );
}

/** Tarjeta con números en fila (dos por renglón en el teléfono, cuatro en la compu). */
export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card title={title} size="small">
      <Row gutter={[16, 16]}>{children}</Row>
    </Card>
  );
}

export function Stat({ title, value }: { title: string; value: number | string }) {
  return (
    <Col xs={12} md={6}>
      <Statistic title={title} value={value} />
    </Col>
  );
}

/**
 * Enlace al detalle de un negocio: lo pide al pasar el mouse o enfocarlo (prefetch, Doherty) y
 * navega con la fila creciendo hasta la ficha (morphNavigate). Ctrl o Cmd + clic abre otra pestaña.
 */
export function BusinessLink({ id, children }: { id: string; children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const to = `/plataforma/negocios/${id}`;
  const prefetch = () => void queryClient.prefetchQuery(platformBusinessQuery(id));
  return (
    <Link
      to={to}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        prefetch();
        morphNavigate(e.currentTarget.closest('tr'), () => void navigate(to));
      }}
    >
      {children}
    </Link>
  );
}
