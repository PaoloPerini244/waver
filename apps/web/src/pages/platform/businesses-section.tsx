import type { PlatformBusinessRow } from '@waver/shared';
import { Flex, Tag } from 'antd';
import { useState } from 'react';
import { usePlatformBusinesses } from '../../api/platform.ts';
import { ListSection } from './list-section.tsx';
import { BusinessLink } from './platform-common.tsx';
import { when } from './format.ts';

/** Todos los negocios, del más nuevo al más viejo; de sus clientes, solo conteos. */
export default function BusinessesSection() {
  const [query, setQuery] = useState('');
  const list = usePlatformBusinesses(query);
  return (
    <ListSection<PlatformBusinessRow>
      list={list}
      placeholder="Buscar por nombre, dirección web o mail del dueño"
      onSearch={setQuery}
      columns={[
        {
          title: 'Negocio',
          key: 'name',
          render: (_, b) => (
            <Flex gap="small" wrap align="center">
              <BusinessLink id={b.id}>{b.name}</BusinessLink>
              <Tag>{b.slug}</Tag>
              {b.archived && <Tag color="default">Archivado</Tag>}
            </Flex>
          ),
        },
        { title: 'Dueño', dataIndex: 'ownerEmail', render: (email: string | null) => email ?? '—' },
        { title: 'Equipo', dataIndex: 'members', align: 'right' },
        { title: 'Servicios', dataIndex: 'services', align: 'right' },
        { title: 'Turnos (30 días)', dataIndex: 'bookings30', align: 'right' },
        { title: 'Alta', dataIndex: 'createdAt', render: when },
        { title: 'Última actividad', dataIndex: 'lastActivityAt', render: when },
      ]}
    />
  );
}
