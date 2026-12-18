# Waver

[![CI](https://github.com/PaoloPerini244/waver/actions/workflows/ci.yml/badge.svg)](https://github.com/PaoloPerini244/waver/actions/workflows/ci.yml)
[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)
![Node 24](https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-estricto-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Ant Design](https://img.shields.io/badge/Ant%20Design-6-1677FF?logo=antdesign&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-4169E1?logo=postgresql&logoColor=white)
[![Demo](https://img.shields.io/badge/demo-waver.paoloperini.dev-F38020?logo=cloudflare&logoColor=white)](https://waver.paoloperini.dev)

Sistema de turnos online **multi-negocio**: cualquier negocio (peluquería, consultorio, taller) se registra y tiene su propia página para que sus clientes saquen turno.

**[Ver la demo](https://waver.paoloperini.dev)** · [Página de un negocio](https://waver.paoloperini.dev/peluqueria-demo)

![Recorrido de la demo: reservar un turno sin cuenta en la página del negocio y un recorrido por el panel (agenda, comprobantes, clientes, servicios, recursos y equipo)](docs/recorrido.gif)

## Qué hace

- **Página pública por negocio** (`/tu-negocio`, con QR): servicios, profesionales y horarios libres.
- **Reservas sin doble turno**: la base rechaza dos turnos que se pisan, aunque lleguen a la vez.
- **Cobro con comprobante**: seña o total por transferencia; el cliente sube el comprobante y el negocio lo aprueba. Sin comprobante, el turno vence solo.
- **Agenda y clientes**: por día y profesional, ausencias, notas, bloqueo de clientes.
- **Avisos**: confirmación, cancelación, reprogramación y recordatorio 24 h antes, por mail.
- **Equipo**: administradores y empleados, con invitación por mail y permisos por rol.
- **Privacidad y auditoría**: descargar tus datos, borrar tu cuenta y registro de acciones del negocio.
- **Chatbot de turnos con IA** (Gemini, en `/probar`): atiende por el negocio de la demo, contesta precios, dirección y horarios libres reales, y reserva, cancela o cambia turnos con las mismas reglas que la página pública. Nada cambia sin que el cliente toque un botón, y al lado se ve la agenda del negocio actualizándose.

## Demo

En <https://waver.paoloperini.dev> (la API duerme cuando no se usa: el primer pedido puede tardar unos segundos). La portada tiene tres caminos:

- **Ver la demo**: elegís un rol (Administradora, Empleada o Cliente) y entrás sin clave.
- **Probá el bot** y **Crear cuenta**: con código de invitación (lo da el dueño del proyecto con `demo:invite`), para cuidar el gasto de la IA.

Usuarios de prueba, todos con la contraseña `waver-demo-2026` (el login con mail está en `/entrar`):

| Rol            | Mail                  |
| -------------- | --------------------- |
| Administradora | `admin@demo.waver`    |
| Empleada       | `empleado@demo.waver` |

Los datos de la demo se reinician cada noche y los mails a `@demo.waver` no se mandan. Si te registrás con tu mail, los mails llegan de verdad.

**Backups en pausa.** Mientras Waver sea una demo, el backup nocturno (cifrado con age en Neon Object Storage, 15 días) y el ensayo de restauración mensual están apagados: los datos se recrean con el seed. Ante un deploy que salga mal quedan la branch de Neon que se crea antes de cada migración y el historial de Neon. Para encenderlos: `scripts/setup-backups.sh`.

## Stack

| Capa          | Tecnología                                                           |
| ------------- | -------------------------------------------------------------------- |
| Frontend      | React + Vite + TypeScript, Ant Design, React Router, TanStack Query  |
| Backend       | Node.js 24 + Express 5 + TypeScript (monolito modular)               |
| Base de datos | PostgreSQL en Neon, con Kysely y sus migraciones                     |
| Validación    | Zod, con esquemas compartidos entre front y back (`packages/shared`) |
| IA            | Gemini (REST, sin SDK) con herramientas, topes de gasto y caja negra |
| Calidad       | ESLint, Prettier, Vitest, Supertest, Playwright + axe y Semgrep      |
| Hosting       | Cloudflare Workers, Render, Neon (base y archivos) (planes gratis)   |

## Estructura

```text
apps/
  api/          API Express (módulos en src/modules, base en src/db)
  web/          SPA con React + Vite + Ant Design (y el Worker que la sirve y hace de proxy /api, en worker/)
  cron-worker/  Worker de Cloudflare que dispara las tareas programadas
  e2e/          tests de punta a punta con Playwright
packages/
  shared/     esquemas Zod y tipos compartidos
```

## Arquitectura y decisiones

```mermaid
flowchart LR
  U[Navegador] --> P[Cloudflare Worker<br/>SPA + proxy /api]
  P -- X-Proxy-Secret --> A[API Express<br/>Render]
  W[Cloudflare Worker<br/>cron cada 15 min] --> A
  A --> DB[(Postgres en Neon<br/>datos + cola pg-boss)]
  A --> S[(Neon Object Storage<br/>archivos)]
  A --> M[Resend<br/>mails]
```

Un **monolito modular** (un módulo por dominio en `apps/api/src/modules`) con **una sola base Postgres**, todo en planes gratis. Las decisiones que más pesan:

- **El doble turno lo impide la base, no el código.** Una restricción de exclusión (`EXCLUDE USING gist`) sobre el profesional y el rango horario de los turnos activos, preparación incluida. Dos reservas simultáneas no pueden pisarse; se descartó validar solo en el código (falla con pedidos a la vez) y el aislamiento serializable (obliga a reintentar).
- **Aislamiento entre negocios en dos capas.** Cada consulta filtra por negocio en el código y, además, **Row Level Security**: dentro de cada transacción del negocio (`withTenant`) la API toma un rol sin login con `set local role` y fija el negocio como variable local. Funciona con el pooler de Neon sin otra cadena de conexión.
- **La API no es dueña de la base.** Se conecta con un rol con permisos mínimos (no puede borrar tablas, saltar RLS ni tocar migraciones); el dueño solo migra y carga la demo. Los permisos se reaplican en cada `db:migrate`, así cubren tablas nuevas y bases restauradas. Los tiempos máximos de consulta van en el rol, porque el pooler no pasa parámetros de arranque.
- **Cola de mails sobre Postgres con patrón outbox.** pg-boss guarda el trabajo en la misma transacción que el cambio: si la reserva se deshace, el mail no existe; si se guarda, el mail sale aunque la API se caiga. Tiene reintentos y cola de fallidos, sin sumar Redis ni otro servicio.
- **Nada consulta la base de forma continua.** Neon gratis tiene horas de cómputo contadas y se apaga sin uso, así que la cola no queda escuchando: los trabajos se procesan al confirmar la transacción, y vencimientos y recordatorios corren cada 15 min desde un Worker de Cloudflare. El costo aceptado es hasta 15 min de demora en esas tareas.
- **La API solo atiende a través de Cloudflare.** El Worker del front manda un secreto compartido y la IP real del cliente; sin el secreto, la API responde 403. Así nadie llama directo a Render para falsificar la IP y esquivar los límites de intentos.
- **Login propio**, con argon2id, cookie `__Host-` y límites por cuenta e IP. El registro no revela si un mail ya existe y hay segundo factor (TOTP o por mail), obligatorio para administradores.
- **Caché solo en el borde para lo público.** La página del negocio se cachea 60 s en Cloudflare; la disponibilidad y todo lo que tiene sesión va sin caché, para no mostrar huecos que ya no existen. La agenda se actualiza con consultas periódicas, no con WebSocket ni SSE.
- **Contratos compartidos.** Los esquemas Zod de `packages/shared` validan en el back todo lo que entra y tipan los formularios del front.

## Levantarlo en local

Requisitos: Node.js 24 y pnpm (`corepack enable pnpm`). No hace falta Docker: la base de desarrollo está en [Neon](https://neon.tech) (plan gratis).

```bash
git clone https://github.com/PaoloPerini244/waver.git
cd waver
cp .env.example .env     # pegar las cadenas del proyecto de Neon de desarrollo
pnpm install
pnpm mail:ethereal       # opcional: crea el buzón de prueba para los mails
pnpm db:migrate
pnpm dev                 # API en http://localhost:3100 y web en http://localhost:5180
```

Comprobar que todo está conectado: <http://localhost:5180/api/v1/health/ready>.

## Scripts

| Script                                 | Qué hace                                                        |
| -------------------------------------- | --------------------------------------------------------------- |
| `pnpm dev`                             | Levanta API y web en modo desarrollo                            |
| `pnpm db:migrate`                      | Aplica las migraciones pendientes                               |
| `pnpm db:seed`                         | Carga (o reinicia) los datos de la demo                         |
| `pnpm test`                            | Tests unitarios                                                 |
| `pnpm test:integration`                | Tests de integración (necesitan una base; corren en el CI)      |
| `pnpm lint` / `pnpm typecheck`         | ESLint, Prettier y tipos                                        |
| `pnpm build`                           | Build de la web                                                 |
| `pnpm --filter @waver/api demo:invite` | Crea, lista o revoca códigos de invitación (bot o cuenta)       |
| `pnpm --filter @waver/api bot:eval`    | Caja negra del bot: conversaciones de prueba, calidad y tiempos |

## Contribuir

Ver [CONTRIBUTING.md](CONTRIBUTING.md).

## Licencia

[MIT](LICENSE)
