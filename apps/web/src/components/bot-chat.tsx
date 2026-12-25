import { RobotOutlined, SendOutlined } from '@ant-design/icons';
import type { DemoChatResponse } from '@waver/shared';
import { useMutation } from '@tanstack/react-query';
import { Alert, Avatar, Button, Card, Flex, Input, Space, Typography, theme } from 'antd';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { isDemoCodeError, sendDemoChat } from '../api/demo-access.ts';
import { Disclose, useRubberBand } from '../craft/index.tsx';

// Chat de `/probar` (copiado del de Fasttrack, adaptado): una sesión por pestaña en
// sessionStorage; cada mensaje gasta uno de la invitación.

const MAX_CHARS = 1000;
const SUGGESTIONS = [
  '¿Tenés turno para el jueves que viene?',
  '¿Hay turnos esta semana o la que viene?',
  '¿Cuánto sale un corte?',
];
const WELCOME =
  '¡Hola! Soy el asistente de la peluquería de la demo. Te digo servicios, precios y horarios libres, y te reservo el turno. ¿Qué turno buscás?';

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
  /** Botones de la respuesta (reservar, cancelar, cambiar o no): los resuelve el backend sin la IA. */
  buttons?: { id: string; title: string }[];
}

type Outgoing = { text: string } | { choice: string; title: string };

export function BotChat({
  code,
  session,
  remaining: initialRemaining,
  onCodeRejected,
  onReply,
}: {
  code: string;
  session: string;
  remaining: number;
  /** La API rechazó el código (venció, se gastó o lo revocaron). */
  onCodeRejected: (message: string) => void;
  /** Después de cada respuesta (el panel del negocio se refresca). */
  onReply?: () => void;
}) {
  const { token } = theme.useToken();
  const [messages, setMessages] = useState<Message[]>([{ from: 'bot', body: WELCOME }]);
  const [text, setText] = useState('');
  const [remaining, setRemaining] = useState(initialRemaining);
  const logRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  useRubberBand(logRef, innerRef);

  const chat = useMutation({
    mutationFn: (out: Outgoing) =>
      sendDemoChat(
        code,
        'choice' in out
          ? { sessionId: session, choice: out.choice }
          : { sessionId: session, text: out.text },
      ),
    onSuccess: ({ reply, remaining: left }: DemoChatResponse) => {
      setMessages((all) => [
        ...all,
        {
          from: 'bot',
          body: reply.body,
          ...(reply.kind === 'buttons' && { buttons: reply.buttons }),
        },
      ]);
      onReply?.();
      // El tope de la invitación y el de la conversación: se muestra el menor.
      setRemaining((before) => Math.min(before - 1, left));
    },
    onError: (error, out) => {
      if (isDemoCodeError(error)) return onCodeRejected(error.message);
      // No salió: vuelven los botones de la última respuesta, o lo escrito al campo.
      setMessages((all) => all.slice(0, -1));
      if ('text' in out) setText((now) => now || out.text);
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
    chat.mutate({ text: clean });
  };
  const choose = (button: { id: string; title: string }) => {
    if (done || chat.isPending) return;
    setMessages((all) => [...all, { from: 'me', body: button.title }]);
    chat.mutate({ choice: button.id, title: button.title });
  };
  const last = messages.length - 1;

  const bubble = (m: Message, i: number) => (
    <Flex
      key={i}
      gap="small"
      justify={m.from === 'me' ? 'flex-end' : 'flex-start'}
      // El saludo ya está al entrar; los mensajes nuevos entran desde abajo.
      className={i > 0 ? 'craft-msg-in' : undefined}
    >
      {m.from === 'bot' && <Avatar size="small" icon={<RobotOutlined />} />}
      <Flex
        vertical
        gap="small"
        align={m.from === 'me' ? 'flex-end' : 'flex-start'}
        style={{ maxWidth: '80%' }}
      >
        <div
          style={{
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
        {m.buttons && i === last && (
          <Space wrap>
            {m.buttons.map((b, j) => (
              <Button
                key={b.id}
                type={j === 0 ? 'primary' : 'default'}
                disabled={done || chat.isPending}
                onClick={() => choose(b)}
              >
                {b.title}
              </Button>
            ))}
          </Space>
        )}
      </Flex>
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
        <Flex vertical gap="middle" ref={innerRef} className="craft-rubber">
          {messages.map(bubble)}
          {chat.isPending && (
            <Typography.Text type="secondary" className="craft-msg-in">
              El bot está escribiendo…
            </Typography.Text>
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
        {/* Las sugerencias se pliegan al mandar el primer mensaje. */}
        <Disclose open={messages.length === 1}>
          <Space wrap>
            {SUGGESTIONS.map((s) => (
              <Button key={s} size="small" disabled={done} onClick={() => send(s)}>
                {s}
              </Button>
            ))}
          </Space>
        </Disclose>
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
