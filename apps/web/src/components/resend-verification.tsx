import { Alert, Button, Flex, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { useResendVerificationPublic } from '../api/accounts.ts';

const WAIT_SECONDS = 60;

/**
 * Reenvía el mail de confirmación sin sesión y espera 60 s antes de dejar pedirlo otra vez. El
 * mensaje es el mismo exista o no la cuenta (la API tampoco lo revela).
 */
export function ResendVerification({
  email,
  disabled = false,
}: {
  email: string;
  disabled?: boolean;
}) {
  const resend = useResendVerificationPublic();
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((seconds) => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  return (
    <Flex vertical gap={8} align="center">
      <Button
        loading={resend.isPending}
        disabled={disabled || wait > 0}
        onClick={() => resend.mutate(email, { onSuccess: () => setWait(WAIT_SECONDS) })}
      >
        {wait > 0 ? `Reenviar mail (${wait} s)` : 'Reenviar mail'}
      </Button>
      {resend.isSuccess && (
        <Typography.Text type="success">
          Si la cuenta espera confirmación, te mandamos un mail nuevo.
        </Typography.Text>
      )}
      {resend.error && <Alert type="error" showIcon title={resend.error.message} />}
    </Flex>
  );
}
