import type { AuditEntry } from '@waver/shared';
import { Button, Flex, Table, Typography } from 'antd';
import { useState } from 'react';
import { useAuditLog } from '../../api/payments.ts';
import { whenLabel } from '../booking/format.ts';
import { usePanel } from './panel-context.ts';
import { QueryHandoff } from '../../components/load-error.tsx';
import { TableSkeleton } from '../../craft/index.tsx';

const actionLabels: Record<string, string> = {
  'receipt.approved': 'Aprobó un comprobante',
  'receipt.rejected': 'Rechazó un comprobante',
  'receipt.viewed': 'Vio un comprobante',
  'customer.viewed': 'Vio la ficha de un cliente',
  'booking.cancelled': 'Canceló un turno',
  'customer.blocked': 'Bloqueó a un cliente',
  'customer.unblocked': 'Desbloqueó a un cliente',
  'settings.payment_updated': 'Cambió la configuración de cobro',
  'member.updated': 'Cambió el rol o el recurso de un miembro',
  'member.archived': 'Archivó a un miembro',
  'invitation.created': 'Invitó a una persona',
  'invitation.revoked': 'Canceló una invitación',
  'invitation.accepted': 'Aceptó una invitación',
};

const fieldLabels: Record<string, string> = {
  paymentMode: 'modo de cobro',
  depositKind: 'tipo de seña',
  depositValue: 'valor de la seña',
  depositPolicyText: 'política de seña',
  paymentWindowMinutes: 'plazo para pagar',
  transferAlias: 'alias',
  transferCbu: 'CBU',
  transferHolder: 'titular',
  role: 'rol',
  resourceId: 'recurso',
};

/** Lo más útil de cada movimiento: el motivo, el mail o qué campos cambiaron. */
function detail(entry: AuditEntry): string {
  const { reason, email, changes } = entry.data;
  if (typeof reason === 'string') return reason;
  if (typeof email === 'string') return email;
  if (changes && typeof changes === 'object') {
    return Object.keys(changes)
      .map((key) => fieldLabels[key] ?? key)
      .join(', ');
  }
  return '';
}

/** Auditoría del negocio (solo se agrega): quién hizo qué y cuándo. */
export function AuditSection() {
  const { businessId } = usePanel();
  const [page, setPage] = useState(1);
  const log = useAuditLog(businessId, page);
  const rows = log.data?.data ?? [];

  return (
    <Flex vertical gap="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        Auditoría
      </Typography.Title>
      <QueryHandoff query={log} skeleton={<TableSkeleton />}>
        <Table<AuditEntry>
          rowKey="id"
          dataSource={rows}
          pagination={false}
          scroll={{ x: true }}
          locale={{ emptyText: 'Todavía no hay movimientos' }}
          columns={[
            { title: 'Cuándo', key: 'when', render: (_, e) => whenLabel(e.createdAt) },
            { title: 'Quién', key: 'who', render: (_, e) => e.actorName ?? '—' },
            { title: 'Qué', key: 'what', render: (_, e) => actionLabels[e.action] ?? e.action },
            { title: 'Detalle', key: 'detail', render: (_, e) => detail(e) },
          ]}
        />
      </QueryHandoff>
      <Flex gap="small">
        <Button disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
          Más nuevos
        </Button>
        <Button disabled={rows.length < 50} onClick={() => setPage((p) => p + 1)}>
          Más viejos
        </Button>
      </Flex>
    </Flex>
  );
}
