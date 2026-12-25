import type { PlatformAuditRow } from '@waver/shared';
import { DatePicker, Flex, Input, Select, Tag, Typography } from 'antd';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { usePlatformAudit, type PlatformAuditFilters } from '../../api/platform.ts';
import { when } from './format.ts';
import { ListSection } from './list-section.tsx';

/** Auditoría de los negocios y de la plataforma, con filtros. `?negocio=<id>` filtra uno. */
export default function AuditSection() {
  const [params] = useSearchParams();
  const [filters, setFilters] = useState<PlatformAuditFilters>({
    businessId: params.get('negocio') ?? undefined,
  });
  const list = usePlatformAudit(filters);
  const set = (patch: PlatformAuditFilters) => setFilters((f) => ({ ...f, ...patch }));
  return (
    <ListSection<PlatformAuditRow>
      list={list}
      toolbar={
        <Flex gap="small" wrap>
          <Select<'all' | 'business' | 'platform'>
            aria-label="Origen"
            style={{ width: 160 }}
            value={filters.scope ?? 'all'}
            onChange={(scope) => set({ scope: scope === 'all' ? undefined : scope })}
            options={[
              { value: 'all', label: 'Todo' },
              { value: 'business', label: 'Negocios' },
              { value: 'platform', label: 'Plataforma' },
            ]}
          />
          <Input.Search
            placeholder="Mail de quién lo hizo"
            aria-label="Mail de quién lo hizo"
            allowClear
            maxLength={100}
            onSearch={(actor) => set({ actor: actor.trim() || undefined })}
            style={{ width: 240 }}
          />
          <Input.Search
            placeholder="Acción (ej. booking)"
            aria-label="Acción"
            allowClear
            maxLength={60}
            onSearch={(action) => set({ action: action.trim() || undefined })}
            style={{ width: 200 }}
          />
          <DatePicker.RangePicker
            aria-label="Fechas"
            format="YYYY-MM-DD"
            onChange={(_, [from, to]) => set({ from: from || undefined, to: to || undefined })}
          />
          {filters.businessId && (
            <Tag closable onClose={() => set({ businessId: undefined })}>
              Un negocio
            </Tag>
          )}
        </Flex>
      }
      columns={[
        { title: 'Cuándo', dataIndex: 'at', render: when },
        {
          title: 'Origen',
          dataIndex: 'scope',
          render: (scope: PlatformAuditRow['scope']) =>
            scope === 'platform' ? <Tag color="purple">Plataforma</Tag> : <Tag>Negocio</Tag>,
        },
        { title: 'Quién', dataIndex: 'actorEmail', render: (e: string | null) => e ?? '—' },
        {
          title: 'Acción',
          key: 'action',
          render: (_, row) => (
            <Flex vertical>
              <Typography.Text code>{row.action}</Typography.Text>
              {row.data && (
                <Typography.Text type="secondary">
                  {Object.entries(row.data)
                    .map(([k, v]) => `${k}: ${String(v)}`)
                    .join(' · ')}
                </Typography.Text>
              )}
            </Flex>
          ),
        },
        {
          title: 'Negocio',
          key: 'business',
          render: (_, row) =>
            row.businessId ? (
              <Link to={`/plataforma/negocios/${row.businessId}`}>{row.businessName}</Link>
            ) : (
              '—'
            ),
        },
      ]}
    />
  );
}
