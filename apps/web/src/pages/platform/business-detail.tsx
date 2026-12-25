import type { PlatformBusiness } from '@waver/shared';
import { Card, Descriptions, Flex, Table, Tag } from 'antd';
import { Link, useParams } from 'react-router';
import { ApiError } from '../../api/client.ts';
import { usePlatformBusiness } from '../../api/platform.ts';
import { when } from './format.ts';
import { Handoff } from '../../craft/index.tsx';
import { PlatformError, SectionSkeleton } from './platform-common.tsx';

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Detalle de un negocio: ficha, equipo y conteos (nada de los datos de sus clientes). */
export default function BusinessDetail() {
  const { id = '' } = useParams();
  const business = usePlatformBusiness(id);
  return (
    <Handoff loading={business.isPending} skeleton={<SectionSkeleton cards={3} />}>
      {business.isError ? (
        business.error instanceof ApiError && business.error.code === 'NOT_FOUND' ? (
          <Flex vertical gap="small">
            <span>Ese negocio no existe.</span>
            <Link to="/plataforma/negocios">Volver a Negocios</Link>
          </Flex>
        ) : (
          <PlatformError error={business.error} />
        )
      ) : (
        business.data && <Detail data={business.data} />
      )}
    </Handoff>
  );
}

function Detail({ data }: { data: PlatformBusiness }) {
  const { counts } = data;
  return (
    <Flex vertical gap="middle">
      <Link to="/plataforma/negocios">← Negocios</Link>
      <Card
        data-morph-target
        size="small"
        extra={<Link to={`/plataforma/auditoria?negocio=${data.id}`}>Ver auditoría</Link>}
        title={
          <Flex gap="small" align="center" wrap>
            {data.name}
            {data.archived && <Tag>Archivado</Tag>}
          </Flex>
        }
      >
        <Descriptions
          size="small"
          column={{ xs: 1, md: 2 }}
          items={[
            { label: 'Dirección web', children: <a href={`/${data.slug}`}>/{data.slug}</a> },
            { label: 'Zona horaria', children: data.timezone },
            { label: 'Moneda', children: data.currency },
            { label: 'Alta', children: when(data.createdAt) },
            { label: 'Última actividad', children: when(data.lastActivityAt) },
          ]}
        />
      </Card>
      <Card size="small" title="Números">
        <Descriptions
          size="small"
          column={{ xs: 1, sm: 2, md: 3 }}
          items={[
            { label: 'Servicios', children: counts.services },
            { label: 'Profesionales o recursos', children: counts.resources },
            { label: 'Clientes', children: counts.customers },
            { label: 'Turnos en total', children: counts.bookingsTotal },
            { label: 'Turnos (30 días)', children: counts.bookings30 },
            { label: 'Turnos próximos', children: counts.upcoming },
            { label: 'Comprobantes por revisar', children: counts.receiptsPending },
            {
              label: 'Archivos',
              children: `${counts.files} (${megabytes(counts.filesBytes)})`,
            },
          ]}
        />
      </Card>
      <Card size="small" title="Equipo">
        <Table
          rowKey="email"
          size="small"
          dataSource={data.members}
          pagination={false}
          scroll={{ x: true }}
          columns={[
            { title: 'Mail', dataIndex: 'email' },
            {
              title: 'Rol',
              dataIndex: 'role',
              render: (role: string) => (role === 'admin' ? 'Administra' : 'Equipo'),
            },
            {
              title: 'Estado',
              key: 'state',
              render: (_, m) => (
                <Flex gap={4} wrap>
                  {m.mfa ? <Tag color="blue">Segundo factor</Tag> : <Tag>Sin segundo factor</Tag>}
                  {m.archived && <Tag>Dado de baja</Tag>}
                </Flex>
              ),
            },
          ]}
        />
      </Card>
    </Flex>
  );
}
