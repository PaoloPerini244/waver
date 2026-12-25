import type { Customer } from '@waver/shared';
import { App, Button, Flex, Input, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useCustomerActions, useCustomers } from '../../api/bookings.ts';
import { usePanel } from './panel-context.ts';
import { QueryHandoff } from '../../components/load-error.tsx';
import { confirmHold, TableSkeleton } from '../../craft/index.tsx';

/** Fichas de clientes del negocio: buscar, ausencias, notas y bloquear la reserva online. */
export function CustomersSection() {
  const { businessId, isAdmin } = usePanel();
  const { message, modal } = App.useApp();
  const [query, setQuery] = useState('');
  const customers = useCustomers(businessId, query);
  const { setBlocked } = useCustomerActions(businessId);

  const toggle = (customer: Customer) =>
    setBlocked.mutate(
      { id: customer.id, blocked: !customer.blocked },
      {
        onSuccess: () =>
          void message.success(customer.blocked ? 'Cliente desbloqueado' : 'Cliente bloqueado'),
        onError: (error) => void message.error(error.message),
      },
    );

  return (
    <Flex vertical gap="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        Clientes
      </Typography.Title>
      <Input.Search
        placeholder="Buscar por nombre, mail o teléfono"
        allowClear
        onSearch={setQuery}
        style={{ maxWidth: 360 }}
        aria-label="Buscar clientes"
      />
      <QueryHandoff query={customers} skeleton={<TableSkeleton />}>
        <Table<Customer>
          rowKey="id"
          dataSource={customers.data?.pages.flatMap((p) => p.data) ?? []}
          pagination={false}
          scroll={{ x: true }}
          columns={[
            {
              title: 'Nombre',
              dataIndex: 'name',
              render: (name: string, c) => (
                <Flex gap="small" wrap>
                  {name}
                  {!c.hasAccount && <Tag>Sin cuenta</Tag>}
                  {c.blocked && <Tag color="red">Bloqueado</Tag>}
                </Flex>
              ),
            },
            {
              title: 'Contacto',
              render: (_, c) => [c.phone, c.email].filter(Boolean).join(' · ') || '—',
            },
            { title: 'Ausencias', dataIndex: 'noShowCount', width: 110 },
            ...(isAdmin
              ? [
                  {
                    title: '',
                    key: 'actions',
                    render: (_: unknown, c: Customer) => (
                      <Button
                        size="small"
                        danger={!c.blocked}
                        onClick={() =>
                          c.blocked
                            ? toggle(c)
                            : confirmHold(modal, {
                                title: '¿Bloquear la reserva online?',
                                content: 'No va a poder reservar desde la página del negocio.',
                                okText: 'Bloquear',
                                onConfirm: () => toggle(c),
                              })
                        }
                      >
                        {c.blocked ? 'Desbloquear' : 'Bloquear'}
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
        />
        {customers.hasNextPage && (
          <Flex justify="center" style={{ marginTop: 16 }}>
            <Button
              loading={customers.isFetchingNextPage}
              onClick={() => void customers.fetchNextPage()}
            >
              Ver más
            </Button>
          </Flex>
        )}
      </QueryHandoff>
    </Flex>
  );
}
