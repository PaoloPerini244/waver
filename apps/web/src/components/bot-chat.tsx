import { RobotOutlined, SendOutlined } from '@ant-design/icons';
import type { DemoChatResponse } from '@waver/shared';
import { useMutation } from '@tanstack/react-query';
import { Alert, Avatar, Button, Card, Flex, Input, Space, Typography, theme } from 'antd';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { isDemoCodeError, sendDemoChat } from '../api/demo-access.ts';

// Chat de `/probar` (copiado del de Fasttrack, adaptado): una sesión por pestaña en
// sessionStorage; cada mensaje gasta uno de la invitación.

const SESSION_KEY = 'waver.botSession';
const MAX_CHARS = 1000;
const SUGGESTIONS = [
  '¿Tenés turno para el jueves que viene?',
  '¿Hay turnos esta semana o la que viene?',
  '¿Cuánto sale un corte?',
];
const WELCOME =
  '¡Hola! Soy el asistente de la peluquería de la demo. Te digo servicios, precios y horarios libres. ¿Qué turno buscás?';

/** Una sesión por pestaña: el bot la usa para el historial de la conversación. */
function sessionId(): string {
  try {
    const saved = sessionStorage.getItem(SESSION_KEY);
    if (saved) return saved;
    const id = crypto.randomUUID();
    sessionStorage.setItem(SESSION_KEY, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/** El bot marca la negrita con asteriscos: `*negrita*`. */
function formatted(body: string): ReactNode {
  return body
    .split(/\*([^*\n]+)\*/)
    .map((part, i) =>
      i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>,
    );
}

interface Message {
  from: 'bot' | 'me';
  body: string;
}

export function BotChat({
  code,
  remaining: initialRemaining,
  onCodeRejected,
}: {
  code: string;
  remaining: number;
  /** La API rechazó el código (venció, se gastó o lo revocaron). */
  onCodeRejected: (message: string) => void;
}) {
  const { token } = theme.useToken();
  const [session] = useState(sessionId);
  const [messages, setMessages] = useState<Message[]>([{ from: 'bot', body: WELCOME }]);
  const [text, setText] = useState('');
  const [remaining, setRemaining] = useState(initialRemaining);
  const logRef = useRef<HTMLDivElement>(null);

  const chat = useMutation({
    mutationFn: (message: string) => sendDemoChat(code, { sessionId: session, text: message }),
    onSuccess: ({ reply, remaining: left }: DemoChatResponse) => {
      setMessages((all) => [...all, { from: 'bot', body: reply.body }]);
      // El tope de la invitación y el de la conversación: se muestra el menor.
      setRemaining((before) => Math.min(before - 1, left));
    },
    onError: (error) => {
      if (isDemoCodeError(error)) onCodeRejected(error.message);
    },
  });

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [messages, chat.isPending]);

  const done = remaining <= 0;
  const send = (message: string) => {
    const clean = message.trim();
    if (!clean || done || chat.isPending) return;
    setMessages((all) => [...all, { from: 'me', body: clean }]);
    setText('');
    chat.mutate(clean);
  };

  const bubble = (m: Message, i: number) => (
    <Flex key={i} gap="small" justify={m.from === 'me' ? 'flex-end' : 'flex-start'}>
      {m.from === 'bot' && <Avatar size="small" icon={<RobotOutlined />} />}
      <div
        style={{
          maxWidth: '80%',
          padding: '8px 12px',
          borderRadius: token.borderRadiusLG,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          background: m.from === 'me' ? token.colorPrimary : token.colorFillTertiary,
          color: m.from === 'me' ? token.colorTextLightSolid : token.colorText,
        }}
      >
        {formatted(m.body)}
      </div>
    </Flex>
  );

  return (
    <Card styles={{ body: { padding: 0 } }}>
      <div
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-label="Conversación con el bot"
        tabIndex={0}
        style={{ height: 'min(55vh, 520px)', overflowY: 'auto', padding: 16 }}
      >
        <Flex vertical gap="middle">
          {messages.map(bubble)}
          {chat.isPending && (
            <Typography.Text type="secondary">El bot está escribiendo…</Typography.Text>
          )}
        </Flex>
      </div>
      <Flex
        vertical
        gap="small"
        style={{ padding: 16, borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        {chat.isError && !isDemoCodeError(chat.error) && (
          <Alert type="error" showIcon title={chat.error.message} />
        )}
        {messages.length === 1 && (
          <Space wrap>
            {SUGGESTIONS.map((s) => (
              <Button key={s} size="small" disabled={done} onClick={() => send(s)}>
                {s}
              </Button>
            ))}
          </Space>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <Space.Compact block>
            <Input
              aria-label="Tu mensaje"
              placeholder={done ? 'Llegaste al máximo de mensajes' : 'Escribí tu consulta…'}
              value={text}
              maxLength={MAX_CHARS}
              disabled={done}
              onChange={(e) => setText(e.target.value)}
            />
            <Button
              type="primary"
              htmlType="submit"
              icon={<SendOutlined />}
              loading={chat.isPending}
              disabled={done || !text.trim()}
            >
              Enviar
            </Button>
          </Space.Compact>
        </form>
        <Typography.Text type="secondary">
          Te quedan {Math.max(remaining, 0)} mensajes.
        </Typography.Text>
      </Flex>
    </Card>
  );
}
