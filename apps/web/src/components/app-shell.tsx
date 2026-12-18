import {
  DashboardOutlined,
  LogoutOutlined,
  MenuOutlined,
  MoonOutlined,
  PlusOutlined,
  ShopOutlined,
  SunOutlined,
  UserOutlined,
} from '@ant-design/icons';
import {
  Avatar,
  Button,
  Drawer,
  Dropdown,
  Flex,
  Grid,
  Layout,
  Menu,
  Tooltip,
  Typography,
  theme,
  type MenuProps,
} from 'antd';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useLogout, useMe } from '../api/accounts.ts';
import { Reveal, SwapIcon, useGlidePill } from '../craft/index.tsx';
import { useThemeMode } from '../theme-mode.tsx';

type MenuItems = NonNullable<MenuProps['items']>;

export interface ShellNav {
  items: MenuItems;
  selectedKey: string;
  onSelect: (key: string) => void;
}

interface AppShellProps {
  children: ReactNode;
  /** Menú lateral (panel del negocio o zona de la persona). Sin menú, solo el header. */
  nav?: ShellNav;
  /** Lo que va al lado del logo, por ejemplo el nombre del negocio. */
  context?: ReactNode;
  /** Ancho máximo del contenido; `false` para usar todo el ancho. */
  maxWidth?: number | false;
  /** Botones «Entrar» y «Crear cuenta» sin sesión; las pantallas de cuenta ya tienen el suyo. */
  guestActions?: boolean;
  /** Centra el contenido en vertical entre el header y el pie (la portada). */
  centered?: boolean;
}

/**
 * Marco común de todas las pantallas, con la estética de Doctainer: header claro de 48 px con el
 * logo y el menú de usuario, menú lateral con íconos en escritorio y un cajón en celular.
 */
export function AppShell({
  children,
  nav,
  context,
  maxWidth = 1200,
  guestActions = true,
  centered = false,
}: AppShellProps) {
  const { token } = theme.useToken();
  const isMobile = Grid.useBreakpoint().md === false;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { pathname } = useLocation();
  const { mode } = useThemeMode();
  // Píldora con resorte detrás de la sección activa del menú lateral.
  const railRef = useRef<HTMLDivElement>(null);
  const pill = useGlidePill(railRef, [nav?.selectedKey, mode, isMobile]);

  const menu = nav && (
    <Menu
      mode="inline"
      selectedKeys={[nav.selectedKey]}
      items={nav.items}
      onClick={({ key }) => {
        setDrawerOpen(false);
        nav.onSelect(key);
      }}
      style={{ paddingBlock: 8 }}
    />
  );

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Layout.Header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        {nav && isMobile && (
          <Button
            type="text"
            icon={<MenuOutlined />}
            aria-label="Abrir el menú"
            onClick={() => setDrawerOpen(true)}
          />
        )}
        <Link
          to="/"
          style={{
            color: token.colorPrimary,
            fontWeight: 700,
            fontSize: 17,
            textDecoration: 'none',
            flexShrink: 0,
          }}
        >
          Waver
        </Link>
        <Flex align="center" style={{ flex: 1, minWidth: 0 }}>
          {context && (
            <Typography.Text strong ellipsis style={{ marginInlineStart: 4 }}>
              <span style={{ color: token.colorTextTertiary, marginInlineEnd: 8 }}>/</span>
              {context}
            </Typography.Text>
          )}
        </Flex>
        <ThemeSwitch />
        <UserMenu compact={isMobile} guestActions={guestActions} />
      </Layout.Header>
      <Layout hasSider={!!nav && !isMobile}>
        {nav && !isMobile && (
          <Layout.Sider
            theme="light"
            width={232}
            style={{
              position: 'sticky',
              top: 48,
              height: 'calc(100vh - 48px)',
              overflowY: 'auto',
              borderRight: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div
              ref={railRef}
              className="craft-rail"
              style={{ ['--craft-pill-bg' as string]: token.colorFillSecondary }}
            >
              {pill && (
                <span className="craft-pill" style={{ top: pill.top, height: pill.height }} />
              )}
              {menu}
            </div>
          </Layout.Sider>
        )}
        <Layout.Content
          style={{
            padding: isMobile ? 16 : 24,
            minWidth: 0,
            ...(centered && { display: 'flex', flexDirection: 'column', justifyContent: 'center' }),
          }}
        >
          <div
            style={{
              ...(maxWidth && { maxWidth, margin: '0 auto' }),
              ...(centered && { width: '100%' }),
            }}
          >
            {/* Cada pantalla entra destapándose (reveal con máscara). */}
            <Reveal key={pathname}>{children}</Reveal>
          </div>
        </Layout.Content>
      </Layout>
      <Layout.Footer style={{ textAlign: 'center', padding: '12px 16px' }}>
        <Typography.Text type="secondary">
          Waver · <Link to="/privacidad">Privacidad</Link>
        </Typography.Text>
      </Layout.Footer>
      {nav && isMobile && (
        <Drawer
          placement="left"
          size={280}
          title="Menú"
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          styles={{ body: { padding: 0, background: token.colorBgLayout } }}
        >
          {menu}
        </Drawer>
      )}
    </Layout>
  );
}

/** Sol y luna: un botón que alterna el modo, con el ícono cruzándose. */
function ThemeSwitch() {
  const { mode, setMode } = useThemeMode();
  const dark = mode === 'dark';
  const label = dark ? 'Cambiar a modo día' : 'Cambiar a modo noche';
  return (
    <Tooltip title={label}>
      <Button
        type="text"
        shape="circle"
        aria-label={label}
        icon={<SwapIcon swapKey={mode}>{dark ? <SunOutlined /> : <MoonOutlined />}</SwapIcon>}
        onClick={() => setMode(dark ? 'light' : 'dark')}
        // A la derecha aunque no haya contexto (el Flex vacío no ocupa lugar).
        style={{ flexShrink: 0, marginInlineStart: 'auto' }}
      />
    </Tooltip>
  );
}

/** Solo para `PLATFORM_ADMINS` (`/me` trae `platformAdmin`). */
const platformItem = { key: '/plataforma', icon: <DashboardOutlined />, label: 'Plataforma' };

/** Menú de usuario del header: la cuenta, los turnos, los negocios y salir. */
function UserMenu({ compact, guestActions }: { compact: boolean; guestActions: boolean }) {
  const me = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const { token } = theme.useToken();

  if (me.isPending) return null;
  if (!me.data) {
    if (!guestActions) return null;
    return (
      <Flex gap="small">
        <Button onClick={() => void navigate('/entrar')}>Entrar</Button>
        {!compact && (
          <Button type="primary" onClick={() => void navigate('/registro')}>
            Crear cuenta
          </Button>
        )}
      </Flex>
    );
  }

  const { user, businesses, platformAdmin } = me.data;
  const firstName = user.name.split(' ')[0] ?? user.name;
  const items: MenuItems = [
    { key: '/cuenta', icon: <UserOutlined />, label: 'Mi cuenta' },
    ...(platformAdmin ? [platformItem] : []),
    {
      key: 'negocios',
      icon: <ShopOutlined />,
      label: 'Mis negocios',
      children: [
        ...businesses.map((b) => ({ key: `/panel/${b.businessId}`, label: b.name })),
        { key: '/negocios/nuevo', icon: <PlusOutlined />, label: 'Crear un negocio' },
      ],
    },
    { type: 'divider' },
    { key: 'salir', icon: <LogoutOutlined />, label: 'Salir', danger: true },
  ];

  const onClick: MenuProps['onClick'] = async ({ key }) => {
    if (key !== 'salir') return void navigate(key);
    await logout.mutateAsync();
    // Recarga completa: no queda nada de la sesión en memoria ni en la caché de consultas.
    window.location.assign('/');
  };

  return (
    <Dropdown menu={{ items, onClick }} trigger={['click']} placement="bottomRight">
      <Button
        type="text"
        aria-label={`${firstName} · menú de la cuenta`}
        loading={logout.isPending}
      >
        <Flex align="center" gap="small">
          <Avatar
            size={24}
            icon={<UserOutlined />}
            style={{ background: token.colorPrimary, color: token.colorTextLightSolid }}
          />
          {!compact && <span>{firstName}</span>}
        </Flex>
      </Button>
    </Dropdown>
  );
}

/** Zona de la persona (Mi cuenta y sus negocios): el shell con su menú lateral. */
export function PersonShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const businesses = me.data?.businesses ?? [];

  const items: MenuItems = [
    { key: '/cuenta', icon: <UserOutlined />, label: 'Mi cuenta' },
    ...(me.data?.platformAdmin ? [platformItem] : []),
    {
      type: 'group',
      label: 'Mis negocios',
      children: [
        ...businesses.map((b) => ({
          key: `/panel/${b.businessId}`,
          icon: <ShopOutlined />,
          label: b.name,
        })),
        { key: '/negocios/nuevo', icon: <PlusOutlined />, label: 'Crear un negocio' },
      ],
    },
  ];

  return (
    <AppShell
      nav={{
        items,
        selectedKey: pathname.startsWith('/plataforma') ? '/plataforma' : pathname,
        onSelect: (key) => void navigate(key),
      }}
    >
      {children}
    </AppShell>
  );
}
