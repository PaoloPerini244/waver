import {
  ArrowLeftOutlined,
  AuditOutlined,
  CalendarOutlined,
  ClockCircleOutlined,
  FileDoneOutlined,
  FormOutlined,
  SettingOutlined,
  ShopOutlined,
  StopOutlined,
  TagsOutlined,
  TeamOutlined,
  UsergroupAddOutlined,
} from '@ant-design/icons';
import { Alert, Flex, Spin } from 'antd';
import { ApiError, isTemporaryError } from '../../api/client.ts';
import type { ReactNode } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { useMe } from '../../api/accounts.ts';
import { useBusiness } from '../../api/businesses.ts';
import { AppShell } from '../../components/app-shell.tsx';
import { LoadError } from '../../components/load-error.tsx';
import type { PanelContext } from './panel-context.ts';

interface Section {
  key: string;
  label: string;
  icon: ReactNode;
  adminOnly?: boolean;
}

const groups: { label: string; sections: Section[] }[] = [
  {
    label: 'Día a día',
    sections: [
      { key: 'agenda', label: 'Agenda', icon: <CalendarOutlined /> },
      { key: 'comprobantes', label: 'Comprobantes', icon: <FileDoneOutlined /> },
      { key: 'clientes', label: 'Clientes', icon: <TeamOutlined /> },
    ],
  },
  {
    label: 'Configuración',
    sections: [
      { key: '', label: 'Datos del negocio', icon: <ShopOutlined /> },
      { key: 'reglas', label: 'Reglas de reserva', icon: <SettingOutlined /> },
      { key: 'servicios', label: 'Servicios', icon: <TagsOutlined /> },
      { key: 'recursos', label: 'Recursos y horarios', icon: <ClockCircleOutlined /> },
      { key: 'campos', label: 'Datos a pedir', icon: <FormOutlined /> },
      { key: 'bloqueos', label: 'Bloqueos y feriados', icon: <StopOutlined /> },
    ],
  },
  {
    label: 'Administración',
    sections: [
      { key: 'equipo', label: 'Equipo', icon: <UsergroupAddOutlined />, adminOnly: true },
      { key: 'auditoria', label: 'Auditoría', icon: <AuditOutlined />, adminOnly: true },
    ],
  },
];

/** Panel del negocio: menú por sección y el contenido de la sección elegida. */
export function PanelPage() {
  const { businessId = '' } = useParams();
  const me = useMe();
  const business = useBusiness(businessId);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  if (me.isPending || business.isPending) {
    return (
      <Flex align="center" justify="center" style={{ minHeight: '100vh' }}>
        <Spin />
      </Flex>
    );
  }
  if (me.isError && !me.data) {
    return (
      <AppShell maxWidth={560}>
        <LoadError query={me} />
      </AppShell>
    );
  }
  if (!me.data) return <Navigate to={`/entrar?next=/panel/${businessId}`} replace />;
  if (business.isError && isTemporaryError(business.error) && !business.data) {
    return (
      <AppShell maxWidth={560}>
        <LoadError query={business} />
      </AppShell>
    );
  }
  // Con el panel ya abierto, un corte de red no lo cierra; perder el acceso, sí.
  if (business.isError && !(business.data && isTemporaryError(business.error))) {
    const needsMfa = business.error instanceof ApiError && business.error.code === 'MFA_REQUIRED';
    return (
      <AppShell maxWidth={560}>
        <Flex vertical gap="middle">
          <Alert
            type={needsMfa ? 'warning' : 'error'}
            showIcon
            title={business.error.message}
            description={
              needsMfa
                ? 'Así, aunque alguien consiga tu contraseña, no puede entrar a tu negocio.'
                : undefined
            }
          />
          <Link to="/cuenta#seguridad">
            {needsMfa ? 'Activar el segundo factor' : 'Volver a mi cuenta'}
          </Link>
        </Flex>
      </AppShell>
    );
  }

  const { role, resourceId } = business.data;
  const context: PanelContext = { businessId, role, resourceId, isAdmin: role === 'ADMIN' };
  const current = pathname.split('/')[3] ?? '';
  // Arriba de todo, la vuelta a la cuenta y los otros negocios: el panel es una parte de la cuenta.
  const others = me.data.businesses.filter((b) => b.businessId !== businessId);
  const items = [
    { key: '/cuenta', icon: <ArrowLeftOutlined />, label: 'Volver a mi cuenta' },
    ...(others.length > 0
      ? [
          {
            type: 'group' as const,
            label: 'Otros negocios',
            children: others.map((b) => ({
              key: `/panel/${b.businessId}`,
              icon: <ShopOutlined />,
              label: b.name,
            })),
          },
        ]
      : []),
    { type: 'divider' as const },
    ...groups
      .map((g) => ({
        type: 'group' as const,
        label: g.label,
        children: g.sections
          .filter((s) => context.isAdmin || !s.adminOnly)
          .map((s) => ({ key: s.key, label: s.label, icon: s.icon })),
      }))
      .filter((g) => g.children.length > 0),
  ];

  return (
    <AppShell
      context={business.data.business.name}
      nav={{
        items,
        selectedKey: current,
        onSelect: (key) =>
          void navigate(key.startsWith('/') ? key : `/panel/${businessId}${key ? `/${key}` : ''}`),
      }}
    >
      <Outlet context={context} />
    </AppShell>
  );
}
