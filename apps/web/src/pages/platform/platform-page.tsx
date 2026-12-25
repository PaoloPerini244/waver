import type { PlatformSummary } from '@waver/shared';
import { Card, Flex, Tabs, Typography } from 'antd';
import { lazy, Suspense } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useMe } from '../../api/accounts.ts';
import { usePlatformSummary } from '../../api/platform.ts';
import { PersonShell } from '../../components/app-shell.tsx';
import { LoadError } from '../../components/load-error.tsx';
import { NotFoundPage } from '../not-found-page.tsx';
import { Handoff } from '../../craft/index.tsx';
import { Block, Loading, PlatformError, SectionSkeleton, Stat } from './platform-common.tsx';

const TrendChart = lazy(() => import('./trend-chart.tsx'));
const BusinessesSection = lazy(() => import('./businesses-section.tsx'));
const BusinessDetail = lazy(() => import('./business-detail.tsx'));
const UsersSection = lazy(() => import('./users-section.tsx'));
const SecuritySection = lazy(() => import('./security-section.tsx'));
const AuditSection = lazy(() => import('./audit-section.tsx'));
const OperationSection = lazy(() => import('./operation-section.tsx'));
const PrivacySection = lazy(() => import('./privacy-section.tsx'));

export type PlatformSection =
  'summary' | 'businesses' | 'business' | 'users' | 'security' | 'audit' | 'operation' | 'privacy';

const tabs = [
  { key: '/plataforma', label: 'Resumen' },
  { key: '/plataforma/negocios', label: 'Negocios' },
  { key: '/plataforma/cuentas', label: 'Cuentas' },
  { key: '/plataforma/seguridad', label: 'Seguridad' },
  { key: '/plataforma/auditoria', label: 'Auditoría' },
  { key: '/plataforma/operacion', label: 'Operación' },
  { key: '/plataforma/privacidad', label: 'Privacidad' },
];
const tabOf: Record<PlatformSection, string> = {
  summary: '/plataforma',
  businesses: '/plataforma/negocios',
  business: '/plataforma/negocios',
  users: '/plataforma/cuentas',
  security: '/plataforma/seguridad',
  audit: '/plataforma/auditoria',
  operation: '/plataforma/operacion',
  privacy: '/plataforma/privacidad',
};

/**
 * Panel de la plataforma (solo lectura, `PLATFORM_ADMINS`). Para el resto es una página que no
 * existe, igual que la API.
 */
export function PlatformPage({ section = 'summary' }: { section?: PlatformSection }) {
  const me = useMe();
  const navigate = useNavigate();
  if (me.isPending) return <Loading />;
  if (me.isError && !me.data) {
    return (
      <PersonShell>
        <LoadError query={me} />
      </PersonShell>
    );
  }
  if (!me.data) return <Navigate to="/entrar?next=/plataforma" replace />;
  if (!me.data.platformAdmin) return <NotFoundPage />;
  return (
    <PersonShell>
      <Flex vertical gap="middle">
        <Typography.Title level={2} style={{ margin: 0 }}>
          Plataforma
        </Typography.Title>
        <Typography.Text type="secondary">
          Todos los negocios, solo para mirar. Cada consulta queda en la auditoría.
        </Typography.Text>
        <Tabs
          activeKey={tabOf[section]}
          items={tabs}
          onChange={(key) => void navigate(key)}
          style={{ marginBottom: -16 }}
        />
        <Suspense fallback={<SectionSkeleton />}>
          {section === 'summary' && <Summary />}
          {section === 'businesses' && <BusinessesSection />}
          {section === 'business' && <BusinessDetail />}
          {section === 'users' && <UsersSection />}
          {section === 'security' && <SecuritySection />}
          {section === 'audit' && <AuditSection />}
          {section === 'operation' && <OperationSection />}
          {section === 'privacy' && <PrivacySection />}
        </Suspense>
      </Flex>
    </PersonShell>
  );
}

function Summary() {
  const summary = usePlatformSummary();
  return (
    <Handoff loading={summary.isPending} skeleton={<SectionSkeleton cards={4} />}>
      <Flex vertical gap="middle">
        {summary.isError && <PlatformError error={summary.error} />}
        {summary.data && <SummaryView data={summary.data} />}
      </Flex>
    </Handoff>
  );
}

function SummaryView({ data }: { data: PlatformSummary }) {
  const { businesses, users, bookings, jobs7 } = data;
  return (
    <>
      <Block title="Negocios">
        <Stat title="Activos" value={businesses.active} />
        <Stat title="Nuevos (7 días)" value={businesses.new7} />
        <Stat title="Nuevos (30 días)" value={businesses.new30} />
        <Stat title="Con turnos (30 días)" value={businesses.withBookings30} />
      </Block>
      <Block title="Personas">
        <Stat title="Cuentas" value={users.total} />
        <Stat title="Nuevas (7 días)" value={users.new7} />
        <Stat title="Mail confirmado" value={users.verified} />
        <Stat title="Con segundo factor" value={users.mfa} />
      </Block>
      <Block title="Turnos (30 días)">
        <Stat title="Creados" value={bookings.created30} />
        <Stat title="Cancelados" value={bookings.cancelled30} />
        <Stat title="Ausentes" value={bookings.noShow30} />
        <Stat title="Próximos" value={bookings.upcoming} />
      </Block>
      <Block title="Pendientes y cola (7 días)">
        <Stat title="Comprobantes por revisar" value={data.receiptsPending} />
        <Stat title="Trabajos hechos" value={jobs7.completed} />
        <Stat title="Trabajos fallidos" value={jobs7.failed} />
        <Stat title="Trabajos en espera" value={jobs7.pending} />
      </Block>
      <Card title="Turnos por día (30 días)" size="small">
        <Suspense fallback={<Loading />}>
          <TrendChart trend={data.trend} />
        </Suspense>
      </Card>
      <Typography.Text type="secondary">
        Actualizado: {new Date(data.generatedAt).toLocaleString('es-AR')}
      </Typography.Text>
    </>
  );
}
