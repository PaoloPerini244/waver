import { Card, Typography } from 'antd';
import { AppShell } from '../components/app-shell.tsx';

const { Title, Paragraph, Text } = Typography;

const contactEmail = 'waverop244@gmail.com';

/**
 * Política de privacidad (Ley 25.326). Es la URL declarada en Google Auth Platform: si cambia la
 * ruta, hay que cambiarla también allá.
 */
export function PrivacyPage() {
  return (
    <AppShell maxWidth={760}>
      <Card>
        <Typography>
          <Title level={2}>Política de privacidad</Title>
          <Paragraph type="secondary">Última actualización: 24 de diciembre de 2026.</Paragraph>
          <Paragraph>
            Waver es un sistema de turnos online para negocios. Esta política explica qué datos
            personales guardamos, para qué los usamos y cómo podés ejercer tus derechos según la Ley
            25.326 de Protección de los Datos Personales de la República Argentina.
          </Paragraph>

          <Title level={3}>Qué datos guardamos</Title>
          <ul>
            <li>
              <Text strong>Tu cuenta:</Text> nombre, mail, teléfono si lo cargás y contraseña
              (guardada cifrada con argon2id, nunca en texto plano). Si activás el segundo factor,
              su clave va cifrada.
            </li>
            <li>
              <Text strong>Tus turnos:</Text> nombre, mail y teléfono, el servicio y el horario, y
              las respuestas a los campos que pida cada negocio.
            </li>
            <li>
              <Text strong>Comprobantes de pago</Text> que subas para una seña o un pago.
            </li>
            <li>
              <Text strong>Datos de seguridad:</Text> dirección IP y navegador de los inicios de
              sesión, para avisarte de un ingreso nuevo y frenar intentos de acceso.
            </li>
            <li>
              <Text strong>Chat con el bot</Text> (solo si lo usás, con invitación): los mensajes y
              los datos que le des para reservar.
            </li>
          </ul>
          <Paragraph>Usamos solo cookies propias, necesarias para las cuentas:</Paragraph>
          <ul>
            <li>La de la sesión, hasta 30 días.</li>
            <li>La que recuerda el dispositivo, para avisarte de un ingreso nuevo: un año.</li>
            <li>La del paso del segundo factor al entrar: 5 minutos.</li>
            <li>
              La de la ventana donde creaste la cuenta, para seguir sola cuando confirmás el mail:
              24 horas.
            </li>
          </ul>
          <Paragraph>
            Además, guardamos en tu navegador si elegiste el modo día o noche y, si usás el bot, tu
            código de acceso y el identificador de la conversación. No usamos cookies de publicidad
            ni de seguimiento.
          </Paragraph>

          <Title level={3}>Para qué los usamos</Title>
          <Paragraph>
            Solo para dar el servicio: que reserves y gestiones tus turnos, que el negocio vea su
            agenda, mandarte los mails de confirmación, recordatorio y seguridad, y proteger tu
            cuenta. No vendemos ni compartimos tus datos con terceros para publicidad. Cada negocio
            ve únicamente los datos de quienes reservaron con él.
          </Paragraph>

          <Title level={3}>Dónde se guardan</Title>
          <Paragraph>
            En proveedores de infraestructura que usamos para funcionar: Neon (base de datos y
            archivos), Render (servidor), Cloudflare (sitio web) y Resend (envío de mails).
          </Paragraph>
          <Paragraph>
            Si usás el bot, lo que escribís en el chat, incluidos los datos que le des para
            reservar, se manda a Gemini (Google), la inteligencia artificial que arma las
            respuestas.
          </Paragraph>

          <Title level={3}>Cuánto tiempo</Title>
          <ul>
            <li>Tu cuenta y tus turnos, mientras tengas la cuenta.</li>
            <li>Los comprobantes de pago, hasta 180 días después del turno.</li>
            <li>Las sesiones y los enlaces de los mails, hasta que vencen.</li>
            <li>
              Lo que borrás puede quedar hasta 15 días en copias de seguridad cifradas antes de
              desaparecer.
            </li>
          </ul>

          <Title level={3}>Tus derechos</Title>
          <Paragraph>
            Podés ejercer en forma gratuita tus derechos de acceso, rectificación, actualización y
            supresión de tus datos:
          </Paragraph>
          <ul>
            <li>
              <Text strong>Acceso:</Text> desde «Mi cuenta» podés descargar todos tus datos.
            </li>
            <li>
              <Text strong>Rectificación:</Text> podés cambiar tu nombre y tu teléfono desde «Mi
              cuenta», o pedir otro cambio por mail.
            </li>
            <li>
              <Text strong>Supresión:</Text> desde «Mi cuenta» podés borrar tu cuenta. Los turnos
              que tenías quedan en la agenda del negocio sin tus datos personales.
            </li>
          </ul>
          <Paragraph>
            El derecho de acceso puede ejercerse en forma gratuita a intervalos no inferiores a seis
            meses, salvo que se acredite un interés legítimo (art. 14, inc. 3, Ley 25.326). La
            Agencia de Acceso a la Información Pública, como órgano de control de la Ley 25.326,
            atiende las denuncias y reclamos por incumplimiento de las normas sobre protección de
            datos personales.
          </Paragraph>

          <Title level={3}>Contacto</Title>
          <Paragraph>
            Por cualquier consulta sobre tus datos, escribinos a{' '}
            <Typography.Link href={`mailto:${contactEmail}`}>{contactEmail}</Typography.Link>.
          </Paragraph>
        </Typography>
      </Card>
    </AppShell>
  );
}
