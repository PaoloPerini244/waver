import { passwordSchema } from '@waver/shared';
import { Alert, Button, Form, Input, Result } from 'antd';
import { ProgressButton } from '../craft/index.tsx';
import { Link, useSearchParams } from 'react-router';
import { useResetPassword } from '../api/accounts.ts';
import { fieldErrorsOf, showFieldErrors } from '../api/client.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { zodRule } from '../forms.ts';

interface Values {
  password: string;
  confirm: string;
}

export function ResetPasswordPage() {
  const [form] = Form.useForm<Values>();
  const [params] = useSearchParams();
  const token = params.get('token');
  const reset = useResetPassword();

  if (!token) {
    return (
      <AuthCard title="Elegir contraseña nueva">
        <Result
          status="warning"
          title="Falta el enlace"
          subTitle="Abrí el enlace que te mandamos por mail, o pedí uno nuevo."
          extra={<Link to="/recuperar-clave">Pedir un enlace nuevo</Link>}
        />
      </AuthCard>
    );
  }

  if (reset.isSuccess) {
    return (
      <AuthCard title="Elegir contraseña nueva">
        <Result
          status="success"
          title="Contraseña cambiada"
          subTitle="Por seguridad cerramos todas tus sesiones. Entrá con la contraseña nueva."
          extra={
            <Link to="/entrar">
              <Button type="primary">Entrar</Button>
            </Link>
          }
        />
      </AuthCard>
    );
  }

  const onFinish = ({ password }: Values) => {
    reset.mutate({ token, password }, { onError: (error) => showFieldErrors(form, error) });
  };
  const generalError = reset.error && fieldErrorsOf(reset.error).length === 0;

  return (
    <AuthCard title="Elegir contraseña nueva">
      <Form form={form} layout="vertical" onFinish={onFinish} requiredMark={false}>
        <Form.Item name="password" label="Contraseña nueva" rules={[zodRule(passwordSchema)]}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirm"
          label="Repetila"
          dependencies={['password']}
          rules={[
            ({ getFieldValue }) => ({
              validator: (_rule, value) =>
                value === getFieldValue('password')
                  ? Promise.resolve()
                  : Promise.reject(new Error('Las contraseñas no coinciden')),
            }),
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        {generalError && (
          <Form.Item>
            <Alert
              type="error"
              showIcon
              title={reset.error.message}
              description={
                // El enlace es de un solo uso: si ya se cambió desde otra pestaña o el celular, alcanza con entrar.
                <>
                  Si ya la cambiaste con este enlace, <Link to="/entrar">entrá</Link> con la
                  contraseña nueva.
                </>
              }
              action={<Link to="/recuperar-clave">Pedir otro</Link>}
            />
          </Form.Item>
        )}
        <ProgressButton type="primary" htmlType="submit" block busy={reset.isPending}>
          Guardar contraseña
        </ProgressButton>
      </Form>
    </AuthCard>
  );
}
