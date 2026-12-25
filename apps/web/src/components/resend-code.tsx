import type { UseMutationResult } from '@tanstack/react-query';
import { Alert, Button, Flex, Typography } from 'antd';
import { useEffect, useState } from 'react';

/** La API deja pedir otro código recién al minuto del anterior. */
const COOLDOWN_SECONDS = 60;

/** «Reenviar el código» con cuenta regresiva; el código anterior acaba de salir. */
export function ResendCode<Variables>({
  mutation,
  variables,
}: {
  mutation: UseMutationResult<unknown, Error, Variables>;
  variables: Variables;
}) {
  // Se cuenta contra el reloj (no restando de a uno): si la pestaña duerme, igual queda al día.
  const [until, setUntil] = useState(() => Date.now() + COOLDOWN_SECONDS * 1000);
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, Math.ceil((until - now) / 1000));

  useEffect(() => {
    if (left <= 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [left]);

  return (
    <Flex vertical gap={8} align="start">
      <Button
        type="link"
        style={{ paddingInline: 0 }}
        disabled={left > 0}
        loading={mutation.isPending}
        onClick={() =>
          mutation.mutate(variables, {
            onSuccess: () => {
              setNow(Date.now());
              setUntil(Date.now() + COOLDOWN_SECONDS * 1000);
            },
          })
        }
      >
        {left > 0 ? `Reenviar el código en ${left} s` : 'Reenviar el código'}
      </Button>
      <div role="status">
        {mutation.isSuccess && (
          <Typography.Text type="success">Te mandamos un código nuevo.</Typography.Text>
        )}
      </div>
      {mutation.error && <Alert type="error" showIcon title={mutation.error.message} />}
    </Flex>
  );
}
