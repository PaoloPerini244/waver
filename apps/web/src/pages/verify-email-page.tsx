import { emailSchema } from '@waver/shared';
import { Button, Flex, Input, Result, Spin, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMe, useVerifyEmail } from '../api/accounts.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { ResendVerification } from '../components/resend-verification.tsx';

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  const verify = useVerifyEmail();
  const me = useMe();
  const { mutate } = verify;
  const sent = useRef(false);
  const [email, setEmail] = useState('');

  useEffect(() => {
    // Una sola vez aunque StrictMode monte dos veces: el enlace es de un solo uso.
    if (!token || sent.current) return;
    sent.current = true;
    mutate(token);
  }, [token, mutate]);

  // El enlace también abre la sesión acá, por si la ventana donde se creó la cuenta ya no está.
  const continueHere = (
    <Link to="/cuenta">
      <Button>Seguir acá</Button>
    </Link>
  );

  return (
    <AuthCard title="Confirmar mail">
      {verify.isSuccess ? (
        <Result
          status="success"
          title="¡Mail confirmado!"
          subTitle="Volvé a la ventana donde creaste la cuenta: ya sigue sola, aunque esté en otro dispositivo. Podés cerrar esta."
          extra={continueHere}
        />
      ) : (verify.isError || !token) && me.data?.user.emailVerified ? (
        // El enlace ya se usó (por ejemplo, en el celular) y esta ventana ya tiene la sesión.
        <Result
          status="success"
          title="Tu mail ya está confirmado"
          subTitle="No hace falta hacer nada más."
          extra={
            <Link to="/cuenta">
              <Button type="primary">Ir a Mi cuenta</Button>
            </Link>
          }
        />
      ) : verify.isError || !token ? (
        <Result
          status="error"
          title="No pudimos confirmar tu mail"
          subTitle={
            <>
              {verify.error?.message ?? 'Falta el enlace. Abrí el que te mandamos por mail.'} Si ya
              lo confirmaste (por ejemplo, desde otro dispositivo), entrá con tu mail y tu
              contraseña.
            </>
          }
          extra={
            <Flex vertical gap="middle" align="center">
              <Link to="/entrar">
                <Button type="primary">Entrar</Button>
              </Link>
              <Typography.Text type="secondary">O pedí otro enlace con tu mail:</Typography.Text>
              <Input
                type="email"
                autoComplete="email"
                aria-label="Tu mail"
                placeholder="Tu mail"
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={{ maxWidth: 320 }}
              />
              <ResendVerification email={email} disabled={!emailSchema.safeParse(email).success} />
            </Flex>
          }
        />
      ) : (
        <Spin description="Confirmando…">
          <div style={{ minHeight: 120 }} />
        </Spin>
      )}
    </AuthCard>
  );
}
