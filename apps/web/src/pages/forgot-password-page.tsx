import { emailSchema, type ForgotPasswordInput } from '@waver/shared';
import { Alert, Form, Input, Result } from 'antd';
import { ProgressButton } from '../craft/index.tsx';
import { Link } from 'react-router';
import { useForgotPassword } from '../api/accounts.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { zodRule } from '../forms.ts';

export function ForgotPasswordPage() {
  const forgot = useForgotPassword();

  if (forgot.isSuccess) {
    return (
      <AuthCard title="Recuperar contraseña">
        <Result
          status="success"
          title="Revisá tu mail"
          subTitle="Si hay una cuenta con ese mail, te mandamos un enlace para elegir una contraseña nueva. Vence en 15 minutos. Si no lo ves, revisá Spam o Promociones."
          extra={<Link to="/entrar">Volver a entrar</Link>}
        />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Recuperar contraseña"
      footer={
        <>
          ¿Te acordaste? <Link to="/entrar">Entrá</Link>
        </>
      }
    >
      <Form
        layout="vertical"
        onFinish={(values: ForgotPasswordInput) => forgot.mutate(values)}
        requiredMark={false}
      >
        <Form.Item
          name="email"
          label="Mail de tu cuenta"
          rules={[zodRule(emailSchema)]}
          extra="Te mandamos un enlace para elegir una contraseña nueva."
        >
          <Input type="email" autoComplete="email" />
        </Form.Item>
        {forgot.error && (
          <Form.Item>
            <Alert type="error" showIcon title={forgot.error.message} />
          </Form.Item>
        )}
        <ProgressButton type="primary" htmlType="submit" block busy={forgot.isPending}>
          Mandar enlace
        </ProgressButton>
      </Form>
    </AuthCard>
  );
}
