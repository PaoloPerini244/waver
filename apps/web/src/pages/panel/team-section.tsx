import type { Invitation, InvitationInput, Member, MemberRole } from '@waver/shared';
import { App, Button, Card, Flex, Form, Input, Select, Table, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import { useState } from 'react';
import {
  useBusinessActions,
  useInvitations,
  useMembers,
  useResources,
} from '../../api/businesses.ts';
import { hasFutureBookings, showFieldErrors } from '../../api/client.ts';
import { usePanel, useNotify } from './panel-context.ts';
import { ReassignModal } from './reassign-modal.tsx';
import { QueryHandoff } from '../../components/load-error.tsx';
import { confirmHold, ProgressButton, TableSkeleton } from '../../craft/index.tsx';

const roleOptions: { value: MemberRole; label: string }[] = [
  { value: 'ADMIN', label: 'Administrador' },
  { value: 'STAFF', label: 'Empleado' },
];
const roleLabel = (role: MemberRole) => (role === 'ADMIN' ? 'Administrador' : 'Empleado');

export function TeamSection() {
  const { businessId } = usePanel();
  const members = useMembers(businessId, true);
  const invitations = useInvitations(businessId, true);
  const resources = useResources(businessId);
  const { invite, revokeInvitation, updateMember, archiveMember } = useBusinessActions(businessId);
  const notify = useNotify();
  const { modal } = App.useApp();
  const [form] = Form.useForm<InvitationInput>();
  const [reassigning, setReassigning] = useState<Member | null>(null);

  const resourceOptions = [
    { value: '', label: 'Sin recurso' },
    ...(resources.data?.data ?? [])
      .filter((r) => !r.archivedAt)
      .map((r) => ({ value: r.id, label: r.name })),
  ];
  const resourceName = (id: string | null) =>
    resources.data?.data.find((r) => r.id === id)?.name ?? '—';

  const onInvite = (values: InvitationInput) => {
    invite.mutate(
      { ...values, resourceId: values.resourceId || null },
      {
        onSuccess: () => {
          form.resetFields();
          notify.ok('Invitación enviada por mail')();
        },
        onError: (error) => {
          if (!showFieldErrors(form, error)) notify.fail(error);
        },
      },
    );
  };

  return (
    <Flex vertical gap="middle">
      <Typography.Title level={3}>Equipo</Typography.Title>
      <QueryHandoff query={members} skeleton={<TableSkeleton />}>
        <Table<Member>
          rowKey="userId"
          dataSource={members.data?.data.filter((m) => !m.archivedAt)}
          pagination={false}
          scroll={{ x: true }}
          columns={[
            { title: 'Nombre', render: (_, m) => `${m.name} (${m.email})` },
            {
              title: 'Rol',
              render: (_, m) => (
                <Select
                  size="small"
                  aria-label={`Rol de ${m.name}`}
                  value={m.role}
                  options={roleOptions}
                  onChange={(role) =>
                    updateMember.mutate(
                      { userId: m.userId, role },
                      { onSuccess: notify.ok('Rol cambiado'), onError: notify.fail },
                    )
                  }
                />
              ),
            },
            {
              title: 'Recurso',
              render: (_, m) => (
                <Select
                  size="small"
                  aria-label={`Recurso de ${m.name}`}
                  style={{ minWidth: 140 }}
                  value={m.resourceId ?? ''}
                  options={resourceOptions}
                  onChange={(value) =>
                    updateMember.mutate(
                      { userId: m.userId, resourceId: value || null },
                      { onSuccess: notify.ok('Recurso cambiado'), onError: notify.fail },
                    )
                  }
                />
              ),
            },
            {
              title: '',
              render: (_, m) => (
                <Button
                  size="small"
                  danger
                  onClick={() =>
                    confirmHold(modal, {
                      title: '¿Quitar a esta persona del negocio?',
                      okText: 'Quitar',
                      onConfirm: () =>
                        archiveMember.mutate(m.userId, {
                          onSuccess: notify.ok('Persona quitada'),
                          onError: (error) =>
                            hasFutureBookings(error) && m.resourceId
                              ? setReassigning(m)
                              : notify.fail(error),
                        }),
                    })
                  }
                >
                  Quitar
                </Button>
              ),
            },
          ]}
        />
      </QueryHandoff>
      <Card title="Invitar a alguien">
        <Form
          form={form}
          layout="vertical"
          onFinish={onInvite}
          initialValues={{ role: 'STAFF', resourceId: '' }}
        >
          <Flex gap="middle" wrap align="end">
            <Form.Item
              name="email"
              label="Mail"
              rules={[{ required: true, type: 'email', message: 'Mail inválido' }]}
            >
              <Input style={{ minWidth: 240 }} />
            </Form.Item>
            <Form.Item name="role" label="Rol">
              <Select options={roleOptions} style={{ minWidth: 140 }} />
            </Form.Item>
            <Form.Item name="resourceId" label="Recurso que atiende">
              <Select options={resourceOptions} style={{ minWidth: 140 }} />
            </Form.Item>
            <Form.Item>
              <ProgressButton type="primary" htmlType="submit" busy={invite.isPending}>
                Invitar
              </ProgressButton>
            </Form.Item>
          </Flex>
        </Form>
        <Table<Invitation>
          rowKey="id"
          size="small"
          dataSource={invitations.data?.data}
          pagination={false}
          locale={{ emptyText: 'No hay invitaciones pendientes' }}
          columns={[
            { title: 'Mail', dataIndex: 'email' },
            { title: 'Rol', render: (_, i) => <Tag>{roleLabel(i.role)}</Tag> },
            { title: 'Recurso', render: (_, i) => resourceName(i.resourceId) },
            { title: 'Vence', render: (_, i) => dayjs(i.expiresAt).format('DD/MM/YYYY') },
            {
              title: '',
              render: (_, i) => (
                <Button
                  size="small"
                  onClick={() =>
                    revokeInvitation.mutate(i.id, {
                      onSuccess: notify.ok('Invitación cancelada'),
                      onError: notify.fail,
                    })
                  }
                >
                  Cancelar
                </Button>
              ),
            },
          ]}
        />
      </Card>
      {reassigning?.resourceId && (
        <ReassignModal
          businessId={businessId}
          fromResourceId={reassigning.resourceId}
          title={`Quitar a ${reassigning.name}`}
          onArchive={async () => {
            await archiveMember.mutateAsync(reassigning.userId);
            notify.ok('Persona quitada')();
          }}
          onClose={() => setReassigning(null)}
        />
      )}
    </Flex>
  );
}
