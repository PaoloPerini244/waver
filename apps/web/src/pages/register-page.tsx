import { emailSchema, nameSchema, passwordSchema, type RegisterInput } from '@waver/shared';
import { Alert, Form, Input, Result, Typography } from 'antd';
import { ProgressButton } from '../craft/index.tsx';
import { useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useRegister, useSignupContinue } from '../api/accounts.ts';
import { fieldErrorsOf, showFieldErrors } from '../api/client.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { ResendVerification } from '../components/resend-verification.tsx';
import { safeNext, zodRule } from '../forms.ts';

export function RegisterPage() {
  const [form] = Form.useForm<RegisterInput>();
  const register = useRegister();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const signup = useSignupContinue(register.isSuccess);
  const confirmed = Boolean(signup.data);

  // Confirmó el mail (acá o en otro dispositivo): esta ventana ya tiene la sesión y sigue.
  useEffect(() => {
    if (confirmed) void navigate(safeNext(params.get('next')));
  }, [confirmed, navigate, params]);

  // Quien viene de una invitación del equipo no necesita código: la API comprueba el token.
  const invitationToken = teamInvitationToken(params.get('next'));
  const onFinish = (values: RegisterInput) => {
    register.mutate(invitationToken ? { ...values, invitationToken } : values, {
      onError: (error) => showFieldErrors(form, error),
    });
  };
  const generalError = register.error && fieldErrorsOf(register.error).length === 0;

  // La respuesta es la misma exista o no la cuenta: el mail dice qué sigue.
  if (register.isSuccess) {
    return (
      <AuthCard title="Crear cuenta">
        <Result
          status="success"
          title="Revisá tu mail"
          subTitle={`Te mandamos un mail a ${register.variables.email}. Abrí el enlace para confirmarlo, acá o en el celular: esta ventana sigue sola. Si no lo ves en unos minutos, revisá Spam o Promociones.`}
          extra={<ResendVerification email={register.variables.email} />}
        />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Crear cuenta"
      footer={
        <>
          ¿Ya tenés cuenta? <Link to={`/entrar${location.search}`}>Entrá</Link>
        </>
      }
    >
      <Form form={form} layout="vertical" onFinish={onFinish} requiredMark={false}>
        <Form.Item name="name" label="Nombre" rules={[zodRule(nameSchema)]}>
          <Input autoComplete="name" />
        </Form.Item>
        <Form.Item name="email" label="Mail" rules={[zodRule(emailSchema)]}>
          <Input type="email" autoComplete="email" />
        </Form.Item>
        {!invitationToken && (
          <Form.Item
            name="inviteCode"
            label="Código de invitación"
            extra="Crear cuenta es con invitación: pedime un código. Para mirar, usá la demo."
            rules={[{ required: true, whitespace: true, message: 'Ingresá tu código' }]}
          >
            <Input placeholder="WV-XXXX-XXXX-XXXX" autoComplete="off" />
          </Form.Item>
        )}
        <Form.Item
          name="password"
          label="Contraseña"
          extra="10 caracteres o más. Una frase larga es más segura y fácil de recordar."
          rules={[zodRule(passwordSchema)]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        {generalError && (
          <Form.Item>
            <Alert type="error" showIcon title={register.error.message} />
          </Form.Item>
        )}
        <ProgressButton type="primary" htmlType="submit" block busy={register.isPending}>
          Crear cuenta
        </ProgressButton>
        <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          Al crear la cuenta aceptás la <Link to="/privacidad">política de privacidad</Link>.
        </Typography.Paragraph>
      </Form>
    </AuthCard>
  );
}

/** Token de `/invitacion?token=…` si el `next` viene de ahí. */
function teamInvitationToken(next: string | null): string | undefined {
  if (!next?.startsWith('/invitacion?')) return undefined;
  return new URLSearchParams(next.slice('/invitacion?'.length)).get('token') ?? undefined;
}
