import { Card, Flex, Table, Tag } from 'antd';
import { usePlatformSecurity } from '../../api/platform.ts';
import { when } from './format.ts';
import { Handoff } from '../../craft/index.tsx';
import { Block, PlatformError, SectionSkeleton, Stat } from './platform-common.tsx';

const kinds: Record<string, { label: string; color?: string }> = {
  'login.failed': { label: 'Login fallido', color: 'orange' },
  'mfa.failed': { label: 'Código incorrecto', color: 'orange' },
  'rate.limited': { label: 'Bloqueo por intentos', color: 'red' },
  'security.new_login': { label: 'Entrada desde un equipo nuevo' },
  'security.mfa_enabled': { label: 'Activó el segundo factor', color: 'green' },
  'security.mfa_disabled': { label: 'Apagó el segundo factor', color: 'red' },
  'security.recovery_code_used': { label: 'Usó un código de recuperación', color: 'gold' },
  'security.recovery_codes_regenerated': { label: 'Nuevos códigos de recuperación' },
};

type Data = NonNullable<ReturnType<typeof usePlatformSecurity>['data']>;

/** Intentos fallidos, bloqueos, cambios de seguridad y administradores sin segundo factor. */
export default function SecuritySection() {
  const security = usePlatformSecurity();
  return (
    <Handoff loading={security.isPending} skeleton={<SectionSkeleton cards={3} />}>
      {security.isError ? (
        <PlatformError error={security.error} />
      ) : (
        security.data && <SecuritySectionView data={security.data} />
      )}
    </Handoff>
  );
}

function SecuritySectionView({ data }: { data: Data }) {
  const { counts, adminsWithoutMfa, recent } = data;
  return (
    <Flex vertical gap="middle">
      <Block title="Últimos 7 días">
        <Stat title="Logins fallidos (24 h)" value={counts.loginFailed24h} />
        <Stat title="Logins fallidos" value={counts.loginFailed7d} />
        <Stat title="Bloqueos por intentos" value={counts.rateLimited7d} />
        <Stat title="Cambios de seguridad" value={counts.securityChanges7d} />
      </Block>
      <Card title="Administradores de negocio sin segundo factor" size="small">
        <Table
          rowKey="email"
          size="small"
          pagination={false}
          dataSource={adminsWithoutMfa}
          locale={{ emptyText: 'Todos tienen el segundo factor activo' }}
          columns={[
            { title: 'Mail', dataIndex: 'email' },
            { title: 'Negocios', dataIndex: 'businesses' },
          ]}
        />
      </Card>
      <Card title="Eventos recientes" size="small">
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          scroll={{ x: true }}
          dataSource={recent}
          columns={[
            {
              title: 'Qué',
              dataIndex: 'kind',
              render: (kind: string) => {
                const known = kinds[kind];
                return <Tag color={known?.color}>{known?.label ?? kind}</Tag>;
              },
            },
            { title: 'Cuenta', dataIndex: 'email', render: (email: string | null) => email ?? '—' },
            { title: 'Ruta', dataIndex: 'path', render: (path: string | null) => path ?? '—' },
            { title: 'Cuándo', dataIndex: 'at', render: when },
          ]}
        />
      </Card>
    </Flex>
  );
}
