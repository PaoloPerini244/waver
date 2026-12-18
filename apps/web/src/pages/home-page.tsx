import {
  EyeOutlined,
  RobotOutlined,
  ShopOutlined,
  TeamOutlined,
  UserAddOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { demoPassword, demoSlug, demoUsers } from '@waver/shared';
import { Alert, Button, Flex, Modal, Typography } from 'antd';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useLogin, useMe } from '../api/accounts.ts';
import { fetchHealthReady } from '../api/health.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { ProgressButton } from '../craft/index.tsx';
import { homePath } from '../forms.ts';

const roleIcons = { Administradora: <ShopOutlined />, Empleada: <TeamOutlined /> };

/**
 * Portada (como la de Fasttrack): ver la demo con un rol, probar el bot o crear cuenta (estos
 * dos, con invitación). El login con mail queda en `/entrar`, enlazado al pie.
 */
export function HomePage() {
  const me = useMe();
  const login = useLogin();
  const navigate = useNavigate();
  const [roles, setRoles] = useState(false);
  // Sin mostrar nada: despierta la API (Render duerme sin uso) mientras se lee la portada.
  useQuery({ queryKey: ['health', 'ready'], queryFn: fetchHealthReady, retry: 1 });

  const enterAs = (email: string) => {
    login.mutate(
      { email, password: demoPassword },
      { onSuccess: (data) => 'mfaRequired' in data || void navigate(homePath(data)) },
    );
  };

  return (
    <AuthCard
      title="Probá Waver"
      footer={
        me.data ? undefined : (
          <>
            ¿Ya tenés cuenta? <Link to="/entrar">Entrar con tu mail</Link>
          </>
        )
      }
    >
      {me.data ? (
        <Button type="primary" size="large" block onClick={() => void navigate(homePath(me.data))}>
          {homePath(me.data) === '/cuenta' ? 'Mi cuenta' : 'Ir a mi negocio'}
        </Button>
      ) : (
        <Flex vertical gap={12}>
          <Button
            type="primary"
            size="large"
            block
            icon={<EyeOutlined />}
            onClick={() => setRoles(true)}
          >
            Ver la demo
          </Button>
          <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
            Entrá a una peluquería de prueba como administradora, empleada o cliente. Los datos se
            reinician todos los días.
          </Typography.Paragraph>
          <Button
            size="large"
            block
            icon={<RobotOutlined />}
            onClick={() => void navigate('/probar')}
          >
            Probá el bot (con invitación)
          </Button>
          <Button
            size="large"
            block
            icon={<UserAddOutlined />}
            onClick={() => void navigate('/registro')}
          >
            Crear cuenta (con invitación)
          </Button>
          <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
            Para hablar con el bot o crear una cuenta, pedime un código de acceso.
          </Typography.Paragraph>
        </Flex>
      )}
      <Modal
        title="¿Cómo querés ver la demo?"
        open={roles}
        onCancel={() => setRoles(false)}
        footer={null}
        destroyOnHidden
      >
        <Flex vertical gap={12} style={{ paddingTop: 8 }}>
          {login.isError && <Alert type="error" showIcon title={login.error.message} />}
          {demoUsers.map((user) => (
            <ProgressButton
              key={user.email}
              size="large"
              block
              icon={roleIcons[user.role]}
              busy={login.isPending && login.variables.email === user.email}
              // Entra con uno: los demás roles esperan (no hay dos logins a la vez).
              disabled={login.isPending && login.variables.email !== user.email}
              onClick={() => enterAs(user.email)}
            >
              {user.role}: ve el panel del negocio
            </ProgressButton>
          ))}
          <Button
            size="large"
            block
            icon={<UserOutlined />}
            onClick={() => void navigate(`/${demoSlug}`)}
          >
            Cliente: reservá un turno sin cuenta
          </Button>
        </Flex>
      </Modal>
    </AuthCard>
  );
}
