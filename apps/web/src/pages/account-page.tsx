import {
  nameSchema,
  phoneSchema,
  type Membership,
  type UpdateMeInput,
  type User,
} from '@waver/shared';
import {
  Alert,
  App,
  Button,
  Card,
  Col,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Row,
  Spin,
  Typography,
} from 'antd';
import { HoldButton, ProgressButton } from '../craft/index.tsx';
import { ShopOutlined } from '@ant-design/icons';
import { Link, Navigate, useNavigate } from 'react-router';
import { useDeleteAccount, useMe, useResendVerification, useUpdateMe } from '../api/accounts.ts';
import { ApiError, showFieldErrors } from '../api/client.ts';
import { AppShell, PersonShell } from '../components/app-shell.tsx';
import { LoadError } from '../components/load-error.tsx';
import { MfaCard } from '../components/mfa-card.tsx';
import { publicUrl, zodRule } from '../forms.ts';
import { useState } from 'react';

export function AccountPage() {
  const me = useMe();

  if (me.isPending) {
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
  if (!me.data) return <Navigate to="/entrar?next=/cuenta" replace />;
  return <Account user={me.data.user} businesses={me.data.businesses} />;
}

function Account({ user, businesses }: { user: User; businesses: Membership[] }) {
  const [form] = Form.useForm<UpdateMeInput>();
  const update = useUpdateMe();
  const resend = useResendVerification();
  const { message } = App.useApp();

  const onFinish = (values: UpdateMeInput) => {
    update.mutate(values, {
      onSuccess: () => void message.success('Datos guardados'),
      onError: (error) => {
        if (!showFieldErrors(form, error)) void message.error(error.message);
      },
    });
  };

  return (
    <PersonShell>
      <Flex vertical gap="middle">
        <Typography.Title level={2} style={{ margin: 0 }}>
          Mi cuenta
        </Typography.Title>
        {!user.emailVerified && (
          <Alert
            type="warning"
            showIcon
            title="Confirmá tu mail"
            description={`Te mandamos un enlace a ${user.email}. Lo necesitás para crear tu negocio.`}
            action={
              <Button
                size="small"
                loading={resend.isPending}
                disabled={resend.isSuccess}
                onClick={() =>
                  resend.mutate(undefined, {
                    onSuccess: () => void message.success('Te mandamos otro mail'),
                    onError: (error) => void message.error(error.message),
                  })
                }
              >
                {resend.isSuccess ? 'Enviado' : 'Reenviar'}
              </Button>
            }
          />
        )}

        <Row gutter={[16, 16]}>
          <Col xs={24} lg={14}>
            <Flex vertical gap="middle">
              <Card title="Mis negocios" extra={<Link to="/negocios/nuevo">Crear un negocio</Link>}>
                {businesses.length === 0 ? (
                  <Typography.Text type="secondary">
                    Todavía no tenés negocios. Creá el tuyo o aceptá una invitación.
                  </Typography.Text>
                ) : (
                  <Flex vertical gap="small">
                    {businesses.map((b) => (
                      <BusinessRow key={b.businessId} business={b} />
                    ))}
                  </Flex>
                )}
              </Card>

              <Card title="Mis datos personales">
                <Descriptions
                  column={1}
                  items={[
                    { key: 'email', label: 'Mail', children: user.email },
                    {
                      key: 'verified',
                      label: 'Estado',
                      children: user.emailVerified ? 'Mail confirmado' : 'Falta confirmar el mail',
                    },
                  ]}
                  style={{ marginBottom: 16 }}
                />
                <Form
                  form={form}
                  layout="vertical"
                  initialValues={{ name: user.name, phone: user.phone ?? '' }}
                  onFinish={onFinish}
                  requiredMark={false}
                >
                  <Form.Item name="name" label="Nombre" rules={[zodRule(nameSchema)]}>
                    <Input autoComplete="name" />
                  </Form.Item>
                  <Form.Item
                    name="phone"
                    label="Teléfono (opcional)"
                    rules={[zodRule(phoneSchema)]}
                  >
                    <Input type="tel" autoComplete="tel" />
                  </Form.Item>
                  <ProgressButton type="primary" htmlType="submit" busy={update.isPending}>
                    Guardar
                  </ProgressButton>
                </Form>
              </Card>
            </Flex>
          </Col>
          <Col xs={24} lg={10}>
            <Flex vertical gap="middle">
              <MfaCard />
              <PrivacyCard />
            </Flex>
          </Col>
        </Row>
      </Flex>
    </PersonShell>
  );
}

/** Derechos sobre los datos (🔐 Seguridad › Privacidad): descargarlos y borrar la cuenta. */
function PrivacyCard() {
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm<{ password: string }>();
  const remove = useDeleteAccount();
  const { message } = App.useApp();

  const onDelete = async ({ password }: { password: string }) => {
    try {
      await remove.mutateAsync(password);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'FORBIDDEN') {
        form.setFields([{ name: 'password', errors: [error.message] }]);
      } else {
        void message.error(error instanceof Error ? error.message : 'No se pudo borrar la cuenta');
        setOpen(false);
      }
      return;
    }
    // Recarga completa: no queda nada de la sesión en memoria ni en la caché de consultas.
    window.location.assign('/');
  };

  return (
    <Card title="Privacidad">
      <Flex vertical gap="middle" align="start">
        <Typography.Text>
          Podés descargar todo lo que Waver guarda de vos: tu cuenta, tus turnos y tus fichas en
          cada negocio.
        </Typography.Text>
        <Button href="/api/v1/me/export" download>
          Descargar mis datos
        </Button>
        <Typography.Text>
          Si borrás la cuenta, los negocios conservan tus turnos pasados sin tu nombre ni tus datos
          de contacto, y tus comprobantes se borran. Antes tenés que cancelar los turnos que tengas
          por venir. Lo borrado sigue hasta 15 días en las copias de seguridad cifradas y después se
          elimina solo.
        </Typography.Text>
        <Button danger onClick={() => setOpen(true)}>
          Borrar mi cuenta
        </Button>
      </Flex>
      <Modal
        title="Borrar mi cuenta"
        open={open}
        onCancel={() => setOpen(false)}
        // Destructivo: se confirma manteniendo apretado (hold to confirm), no con un clic suelto.
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancelar</Button>
            <HoldButton
              type="primary"
              danger
              loading={remove.isPending}
              onConfirm={() => form.submit()}
            >
              Borrar para siempre
            </HoldButton>
          </>
        }
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary">
          Mantené apretado «Borrar para siempre» para confirmar.
        </Typography.Paragraph>
        <Form form={form} layout="vertical" onFinish={onDelete} requiredMark={false}>
          <Form.Item
            name="password"
            label="Escribí tu contraseña para confirmar"
            rules={[{ required: true, message: 'Escribí tu contraseña' }]}
          >
            <Input.Password autoComplete="current-password" />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}

/** Un negocio de la cuenta: cómo entrar a su panel y el enlace para pasarles a los clientes. */
function BusinessRow({ business }: { business: Membership }) {
  const navigate = useNavigate();
  return (
    <Card size="small">
      <Flex align="center" justify="space-between" gap="middle" wrap>
        <Flex vertical gap={2} style={{ minWidth: 0 }}>
          <Typography.Text strong>
            {business.name}{' '}
            <Typography.Text type="secondary">
              · {business.role === 'ADMIN' ? 'Administrador' : 'Empleado'}
            </Typography.Text>
          </Typography.Text>
          <Typography.Text type="secondary" copyable={{ text: publicUrl(business.slug) }}>
            {publicUrl(business.slug)}
          </Typography.Text>
        </Flex>
        <Button
          type="primary"
          icon={<ShopOutlined />}
          onClick={() => void navigate(`/panel/${business.businessId}`)}
        >
          Abrir el panel
        </Button>
      </Flex>
    </Card>
  );
}
