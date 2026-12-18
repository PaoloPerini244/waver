import { emailSchema, type LoginInput, type Me, type MfaMethod } from '@waver/shared';
import { Alert, Button, Flex, Form, Input, Typography } from 'antd';
import { ProgressButton } from '../craft/index.tsx';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useLogin, useLoginMfa, useLoginMfaResend } from '../api/accounts.ts';
import { ApiError } from '../api/client.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { ResendCode } from '../components/resend-code.tsx';
import { ResendVerification } from '../components/resend-verification.tsx';
import { homePath, maskEmail, safeNext, zodRule } from '../forms.ts';

export function LoginPage() {
  const login = useLogin();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [form] = Form.useForm<LoginInput>();

  // Con segundo factor, el método que pidió la API (con `email`, el código ya salió).
  const [method, setMethod] = useState<MfaMethod | null>(null);
  const goNext = (me: Me) => void navigate(safeNext(params.get('next'), homePath(me)));

  const onFinish = (values: LoginInput) => {
    login.mutate(values, {
      onSuccess: (data) => ('mfaRequired' in data ? setMethod(data.method) : goNext(data)),
    });
  };

  if (method && login.variables) {
    return (
      <SecondFactor
        method={method}
        email={login.variables.email}
        onDone={goNext}
        onRestart={() => {
          login.reset();
          setMethod(null);
        }}
      />
    );
  }

  return (
    <AuthCard
      title="Entrar"
      footer={
        <>
          ¿No tenés cuenta? <Link to={`/registro${location.search}`}>Creá una</Link> ·{' '}
          <Link to="/">Ver la demo</Link>
        </>
      }
    >
      <Form form={form} layout="vertical" onFinish={onFinish} requiredMark={false}>
        <Form.Item name="email" label="Mail" rules={[zodRule(emailSchema)]}>
          <Input type="email" autoComplete="email" />
        </Form.Item>
        <Form.Item
          name="password"
          label="Contraseña"
          rules={[{ required: true, message: 'Ingresá tu contraseña' }]}
          extra={<Link to="/recuperar-clave">¿Olvidaste tu contraseña?</Link>}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        {login.error && (
          <Form.Item>
            <Alert
              type="error"
              showIcon
              title={login.error.message}
              description={
                login.error instanceof ApiError && login.error.status === 401 ? (
                  <Flex vertical gap={8}>
                    ¿Recién creaste la cuenta? Primero abrí el enlace que te mandamos por mail (si
                    no lo ves, revisá Spam o Promociones).
                    <ResendVerification key={login.variables.email} email={login.variables.email} />
                  </Flex>
                ) : undefined
              }
            />
          </Form.Item>
        )}
        <ProgressButton type="primary" htmlType="submit" block busy={login.isPending}>
          Entrar
        </ProgressButton>
      </Form>
    </AuthCard>
  );
}

/** Segundo paso: código de la app o del mail o, si no hay acceso, uno de recuperación. */
function SecondFactor({
  method,
  email,
  onDone,
  onRestart,
}: {
  method: MfaMethod;
  email: string;
  onDone: (me: Me) => void;
  onRestart: () => void;
}) {
  const loginMfa = useLoginMfa();
  const resend = useLoginMfaResend();
  const [recovery, setRecovery] = useState(false);
  const [form] = Form.useForm<{ code: string }>();
  // El desafío venció o se gastaron los intentos: hay que volver a poner la contraseña.
  const expired = loginMfa.error instanceof ApiError && loginMfa.error.status === 400;
  const byEmail = method === 'email';

  return (
    <AuthCard title="Segundo factor">
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={({ code }) => loginMfa.mutate(code, { onSuccess: onDone })}
      >
        {recovery ? (
          <Typography.Paragraph>
            Escribí uno de los códigos de recuperación que guardaste al activar el segundo factor.
            Cada uno sirve una sola vez.
          </Typography.Paragraph>
        ) : byEmail ? (
          <>
            <Typography.Paragraph>
              Te mandamos un código de 6 dígitos a <strong>{maskEmail(email)}</strong>. Vence en 10
              minutos.
            </Typography.Paragraph>
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: 16 }}
              title="¿No llegó? Revisá Spam o Promociones."
            />
          </>
        ) : (
          <Typography.Paragraph>
            Abrí tu app autenticadora y escribí el código de 6 dígitos de Waver.
          </Typography.Paragraph>
        )}
        <Form.Item
          name="code"
          label={
            recovery ? 'Código de recuperación' : byEmail ? 'Código del mail' : 'Código de la app'
          }
          rules={[{ required: true, message: 'Ingresá el código' }]}
        >
          {recovery ? (
            <Input autoComplete="off" maxLength={20} />
          ) : (
            <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} />
          )}
        </Form.Item>
        {loginMfa.error && (
          <Form.Item>
            <Alert type="error" showIcon title={loginMfa.error.message} />
          </Form.Item>
        )}
        {expired ? (
          <Button type="primary" block onClick={onRestart}>
            Volver a entrar
          </Button>
        ) : (
          <ProgressButton type="primary" htmlType="submit" block busy={loginMfa.isPending}>
            Verificar
          </ProgressButton>
        )}
        {byEmail && !recovery && !expired && (
          <div style={{ marginTop: 8 }}>
            <ResendCode mutation={resend} variables={undefined} />
          </div>
        )}
        <Button
          type="link"
          block
          style={{ marginTop: 8 }}
          onClick={() => {
            form.resetFields();
            setRecovery(!recovery);
          }}
        >
          {recovery
            ? byEmail
              ? 'Usar el código del mail'
              : 'Usar el código de la app'
            : byEmail
              ? 'Usar un código de recuperación'
              : 'Perdí el celular: usar un código de recuperación'}
        </Button>
      </Form>
    </AuthCard>
  );
}
