import { totpCodeSchema, type MfaDisableInput, type MfaMethod } from '@waver/shared';
import { Alert, Button, Card, Flex, Form, Input, Modal, QRCode, Radio, Typography } from 'antd';
import { HoldButton, ProgressButton } from '../craft/index.tsx';
import { useState } from 'react';
import {
  useEmailMfaCode,
  useEmailMfaEnable,
  useEmailMfaStart,
  useMfaDisable,
  useMfaEnable,
  useMfaSetup,
  useMfaStatus,
  useRegenerateRecoveryCodes,
} from '../api/accounts.ts';
import { fieldErrorsOf, showFieldErrors } from '../api/client.ts';
import { zodRule } from '../forms.ts';
import { ResendCode } from './resend-code.tsx';

/** Campo del código de 6 dígitos de la app autenticadora o del mail. */
function CodeField({ method = 'totp' }: { method?: MfaMethod }) {
  return method === 'totp' ? (
    <Form.Item name="code" label="Código de la app" rules={[zodRule(totpCodeSchema)]}>
      <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} />
    </Form.Item>
  ) : (
    <Form.Item
      name="code"
      label="Código del mail"
      rules={[
        { pattern: /^\s*\d{6}\s*$/, required: true, message: 'Ingresá los 6 dígitos del mail' },
      ]}
    >
      <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} />
    </Form.Item>
  );
}

/** Con el mail activo, desactivar o regenerar pide un código que se manda en el momento. */
function MailCodeSender() {
  const send = useEmailMfaCode();
  const resend = useEmailMfaCode();
  return (
    <Form.Item>
      {send.isSuccess ? (
        <Flex vertical gap={8}>
          <Typography.Text>
            Te mandamos un código a tu mail. Si no llega, revisá Spam o Promociones.
          </Typography.Text>
          <ResendCode mutation={resend} variables={undefined} />
        </Flex>
      ) : (
        <Flex vertical gap={8} align="start">
          <Button onClick={() => send.mutate()} loading={send.isPending}>
            Mandarme el código por mail
          </Button>
          {send.error && <Alert type="error" showIcon title={send.error.message} />}
        </Flex>
      )}
    </Form.Item>
  );
}

/** Los códigos de recuperación se ven una sola vez: copiar, bajar y confirmar. */
function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'waver-codigos-de-recuperacion.txt';
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Flex vertical gap="middle">
      <Alert
        type="warning"
        showIcon
        title="Guardá estos códigos ahora: no se vuelven a mostrar"
        description="Cada uno sirve una vez para entrar si perdés el celular o el acceso al mail. Guardalos en tu gestor de contraseñas o en un lugar seguro."
      />
      <Typography.Paragraph copyable={{ text }} style={{ marginBottom: 0 }}>
        <pre aria-label="Códigos de recuperación" style={{ margin: 0 }}>
          {text}
        </pre>
      </Typography.Paragraph>
      <Flex gap="small" wrap>
        <Button onClick={download}>Bajar como archivo</Button>
        <Button type="primary" onClick={onDone}>
          Ya los guardé
        </Button>
      </Flex>
    </Flex>
  );
}

function PasswordStep({
  submit,
  loading,
  error,
  onCancel,
}: {
  submit: (
    password: string,
    form: ReturnType<typeof Form.useForm<{ password: string }>>[0],
  ) => void;
  loading: boolean;
  error: Error | null;
  onCancel: () => void;
}) {
  const [form] = Form.useForm<{ password: string }>();
  return (
    <Form
      form={form}
      layout="vertical"
      requiredMark={false}
      onFinish={({ password }) => submit(password, form)}
    >
      <Form.Item
        name="password"
        label="Tu contraseña"
        rules={[{ required: true, message: 'Ingresá tu contraseña' }]}
      >
        <Input.Password autoComplete="current-password" />
      </Form.Item>
      {error && fieldErrorsOf(error).length === 0 && (
        <Form.Item>
          <Alert type="error" showIcon title={error.message} />
        </Form.Item>
      )}
      <Flex gap="small" wrap>
        <ProgressButton type="primary" htmlType="submit" busy={loading}>
          Empezar
        </ProgressButton>
        <Button onClick={onCancel}>Cancelar</Button>
      </Flex>
    </Form>
  );
}

/** Código por mail: contraseña, el código que llega al mail y los de recuperación. */
function EmailEnableFlow({
  onCodes,
  onCancel,
}: {
  onCodes: (codes: string[]) => void;
  onCancel: () => void;
}) {
  const start = useEmailMfaStart();
  const resend = useEmailMfaStart();
  const enable = useEmailMfaEnable();
  const [codeForm] = Form.useForm<{ code: string }>();

  if (!start.isSuccess) {
    return (
      <PasswordStep
        loading={start.isPending}
        error={start.error}
        onCancel={onCancel}
        submit={(password, form) =>
          start.mutate(password, { onError: (error) => showFieldErrors(form, error) })
        }
      />
    );
  }

  return (
    <Flex vertical gap="middle">
      <Typography.Text>
        Te mandamos un código de 6 dígitos a tu mail. Vence en 10 minutos.
      </Typography.Text>
      <Alert type="info" showIcon title="¿No llegó? Revisá Spam o Promociones." />
      <Form
        form={codeForm}
        layout="vertical"
        requiredMark={false}
        onFinish={({ code }) =>
          enable.mutate(code, {
            onSuccess: (data) => onCodes(data.recoveryCodes),
            onError: (error) => showFieldErrors(codeForm, error),
          })
        }
      >
        <CodeField method="email" />
        {enable.error && fieldErrorsOf(enable.error).length === 0 && (
          <Form.Item>
            <Alert type="error" showIcon title={enable.error.message} />
          </Form.Item>
        )}
        <Flex gap="small" wrap>
          <ProgressButton type="primary" htmlType="submit" busy={enable.isPending}>
            Activar
          </ProgressButton>
          <Button onClick={onCancel}>Cancelar</Button>
        </Flex>
      </Form>
      <ResendCode mutation={resend} variables={start.variables} />
    </Flex>
  );
}

/** App autenticadora: contraseña, escanear el QR y confirmar con el primer código. */
function EnableFlow({
  onCodes,
  onCancel,
}: {
  onCodes: (codes: string[]) => void;
  onCancel: () => void;
}) {
  const setup = useMfaSetup();
  const enable = useMfaEnable();
  const [codeForm] = Form.useForm<{ code: string }>();

  if (!setup.data) {
    return (
      <PasswordStep
        loading={setup.isPending}
        error={setup.error}
        onCancel={onCancel}
        submit={(password, form) =>
          setup.mutate(password, { onError: (error) => showFieldErrors(form, error) })
        }
      />
    );
  }

  return (
    <Flex vertical gap="middle">
      <Typography.Text>
        1. Escaneá el código con tu app autenticadora (Google Authenticator, 1Password, Authy…).
      </Typography.Text>
      {/* Decorativo para lectores de pantalla: la misma clave va abajo en texto. */}
      <div aria-hidden="true">
        <QRCode value={setup.data.uri} bgColor="#fff" color="#000" marginSize={2} />
      </div>
      <Typography.Text>
        ¿No podés escanear? Cargá esta clave a mano:{' '}
        <Typography.Text code copyable>
          {setup.data.secret}
        </Typography.Text>
      </Typography.Text>
      <Typography.Text>2. Escribí el código de 6 dígitos que muestra la app.</Typography.Text>
      <Form
        form={codeForm}
        layout="vertical"
        requiredMark={false}
        onFinish={({ code }) =>
          enable.mutate(code, {
            onSuccess: (data) => onCodes(data.recoveryCodes),
            onError: (error) => showFieldErrors(codeForm, error),
          })
        }
      >
        <CodeField />
        {enable.error && fieldErrorsOf(enable.error).length === 0 && (
          <Form.Item>
            <Alert type="error" showIcon title={enable.error.message} />
          </Form.Item>
        )}
        <Flex gap="small" wrap>
          <ProgressButton type="primary" htmlType="submit" busy={enable.isPending}>
            Activar
          </ProgressButton>
          <Button onClick={onCancel}>Cancelar</Button>
        </Flex>
      </Form>
    </Flex>
  );
}

const methodNames: Record<MfaMethod, string> = {
  totp: 'la app autenticadora',
  email: 'código por mail',
};

/** Segundo factor en Mi cuenta: elegir el método, cambiarlo, códigos de recuperación y desactivar. */
export function MfaCard() {
  const status = useMfaStatus();
  const [choice, setChoice] = useState<MfaMethod>('totp');
  // El método que se está activando (también para pasarse de uno al otro).
  const [enabling, setEnabling] = useState<MfaMethod | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const regenerate = useRegenerateRecoveryCodes();
  const disable = useMfaDisable();
  const [regenerateForm] = Form.useForm<{ code: string }>();
  const [disableForm] = Form.useForm<MfaDisableInput>();
  const method = status.data?.method ?? 'totp';
  const emailAllowed = status.data?.emailAllowed ?? false;

  const showCodes = (next: string[]) => {
    setEnabling(null);
    setRegenerating(false);
    setCodes(next);
  };

  return (
    <Card title="Segundo factor" id="seguridad">
      {codes ? (
        <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
      ) : !status.data ? (
        status.error ? (
          <Alert type="error" showIcon title={status.error.message} />
        ) : null
      ) : enabling === 'totp' ? (
        <EnableFlow onCodes={showCodes} onCancel={() => setEnabling(null)} />
      ) : enabling === 'email' ? (
        <EmailEnableFlow onCodes={showCodes} onCancel={() => setEnabling(null)} />
      ) : status.data.enabled ? (
        <Flex vertical gap="middle" align="start">
          <Typography.Text>
            Activado con {methodNames[method]}:{' '}
            {method === 'email'
              ? 'para entrar te mandamos un código a tu mail.'
              : 'para entrar te pedimos el código de tu app.'}{' '}
            Te quedan {status.data.recoveryCodesLeft} códigos de recuperación.
          </Typography.Text>
          {method === 'email' && !emailAllowed && (
            <Alert
              type="warning"
              showIcon
              title="El panel de la plataforma pide la app autenticadora: cambiate a la app para entrar."
            />
          )}
          <Flex gap="small" wrap>
            {method === 'email' ? (
              <Button onClick={() => setEnabling('totp')}>Cambiar a la app autenticadora</Button>
            ) : (
              emailAllowed && (
                <Button onClick={() => setEnabling('email')}>Cambiar a código por mail</Button>
              )
            )}
            <Button
              onClick={() => {
                regenerate.reset();
                setRegenerating(true);
              }}
            >
              Generar códigos nuevos
            </Button>
            {!status.data.required && (
              <Button
                danger
                onClick={() => {
                  disable.reset();
                  setDisabling(true);
                }}
              >
                Desactivar
              </Button>
            )}
          </Flex>
        </Flex>
      ) : (
        <Flex vertical gap="middle" align="start">
          {status.data.required && (
            <Alert
              type="warning"
              showIcon
              title="Administrás un negocio: activá el segundo factor para entrar al panel"
            />
          )}
          <Typography.Text>
            Además de la contraseña, te pedimos un código. Si alguien consigue tu contraseña, igual
            no puede entrar.
          </Typography.Text>
          <Radio.Group
            aria-label="Cómo querés recibir el código"
            value={choice}
            onChange={(event) => setChoice(event.target.value as MfaMethod)}
          >
            <Flex vertical gap="small">
              <Radio value="totp">
                App autenticadora (recomendado)
                <br />
                <Typography.Text type="secondary">
                  Google Authenticator, 1Password, Authy… Funciona sin señal.
                </Typography.Text>
              </Radio>
              <Radio value="email" disabled={!emailAllowed}>
                Código por mail
                <br />
                <Typography.Text type="secondary">
                  {emailAllowed
                    ? 'Te mandamos un código cada vez que entrás. Más simple, pero menos seguro.'
                    : 'El panel de la plataforma solo acepta la app.'}
                </Typography.Text>
              </Radio>
            </Flex>
          </Radio.Group>
          <Button type="primary" onClick={() => setEnabling(choice)}>
            Activar el segundo factor
          </Button>
        </Flex>
      )}

      <Modal
        title="Generar códigos de recuperación nuevos"
        open={regenerating}
        onCancel={() => setRegenerating(false)}
        footer={(_, { CancelBtn }) => (
          <>
            <CancelBtn />
            <ProgressButton type="primary" htmlType="submit" busy={regenerate.isPending}>
              Generar
            </ProgressButton>
          </>
        )}
        destroyOnHidden
        modalRender={(dom) => (
          <Form
            form={regenerateForm}
            layout="vertical"
            requiredMark={false}
            clearOnDestroy
            onFinish={({ code }) =>
              regenerate.mutate(code, {
                onSuccess: (data) => showCodes(data.recoveryCodes),
                onError: (error) => showFieldErrors(regenerateForm, error),
              })
            }
          >
            {dom}
          </Form>
        )}
      >
        <Typography.Paragraph>Los códigos que tenés ahora dejan de servir.</Typography.Paragraph>
        {method === 'email' && <MailCodeSender />}
        <CodeField method={method} />
        {regenerate.error && fieldErrorsOf(regenerate.error).length === 0 && (
          <Alert type="error" showIcon title={regenerate.error.message} />
        )}
      </Modal>

      <Modal
        title="Desactivar el segundo factor"
        open={disabling}
        onCancel={() => setDisabling(false)}
        footer={
          <>
            <Button onClick={() => setDisabling(false)}>Volver</Button>
            <HoldButton
              type="primary"
              danger
              loading={disable.isPending}
              onConfirm={() => disableForm.submit()}
            >
              Desactivar
            </HoldButton>
          </>
        }
        destroyOnHidden
        modalRender={(dom) => (
          <Form
            form={disableForm}
            layout="vertical"
            requiredMark={false}
            clearOnDestroy
            onFinish={(values) =>
              disable.mutate(values, {
                onSuccess: () => setDisabling(false),
                onError: (error) => showFieldErrors(disableForm, error),
              })
            }
          >
            {dom}
          </Form>
        )}
      >
        <Typography.Paragraph type="secondary">
          Mantené apretado «Desactivar» para confirmar.
        </Typography.Paragraph>
        <Form.Item
          name="password"
          label="Tu contraseña"
          rules={[{ required: true, message: 'Ingresá tu contraseña' }]}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        {method === 'email' && <MailCodeSender />}
        <CodeField method={method} />
        {disable.error && fieldErrorsOf(disable.error).length === 0 && (
          <Alert type="error" showIcon title={disable.error.message} />
        )}
      </Modal>
    </Card>
  );
}
