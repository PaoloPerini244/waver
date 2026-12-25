# Cómo contribuir

1. Abrí un issue contando qué querés cambiar.
2. Creá una rama desde `main`: `feat/…`, `fix/…` o `docs/…`.
3. Commits en [Conventional Commits](https://www.conventionalcommits.org/es/): `feat(bookings): reprogramar turno`.
4. Antes del PR: `pnpm lint && pnpm typecheck && pnpm test`.
5. Abrí el PR a `main`; el CI tiene que quedar en verde.

Reglas del código: TypeScript estricto, validación con Zod en todo lo que entra, componentes de Ant Design (estilos con tokens del tema) y ningún secreto en el repo.

Para entender por qué el código está armado así, leé antes [Arquitectura y decisiones](README.md#arquitectura-y-decisiones).

## Dónde está cada cosa

| Carpeta                         | Qué hay                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| `apps/api/src/modules/<módulo>` | Un módulo por dominio: `routes.ts` → `service.ts` → `repository.ts`, con sus tests |
| `apps/api/src/db`               | Conexión, esquema de Kysely, migraciones, roles y `withTenant` (RLS por negocio)   |
| `apps/api/src/http`             | Errores, cookies, límites de intentos y la puerta del proxy                        |
| `apps/api/test/integration`     | Tests de integración contra Postgres                                               |
| `apps/web/src/pages`            | Pantallas: públicas, `panel/` (negocio), `booking/` y `platform/`                  |
| `apps/web/worker`               | Worker que sirve la SPA y hace de proxy hacia la API                               |
| `apps/cron-worker`              | Worker que dispara las tareas programadas una vez por hora                         |
| `apps/e2e`                      | Tests de punta a punta con Playwright                                              |
| `packages/shared`               | Esquemas Zod y tipos compartidos entre front y back                                |

Módulos de la API: `accounts`, `availability`, `bookings`, `businesses`, `catalog`, `payments`, `notifications` (cola de mails), `files`, `privacy`, `audit`, `platform`, `metrics`, `cron`, `health`, `bot` (asistente con Gemini) y `demo` (invitaciones y chat de `/probar`).

## Agregar una función

1. Si cambia la base: una migración nueva en `apps/api/src/db/migrations` (nunca editar una ya aplicada).
2. El esquema Zod en `packages/shared`.
3. En el módulo: `repository` → `service` (con test unitario) → `routes` (con test de integración). Si es de un negocio, las consultas van dentro de `withTenant`.
4. Si manda un mail, se encola con `queue.send(trx, …)` dentro de la misma transacción.
5. La pantalla en `apps/web` con componentes de Ant Design.
6. Si es un recorrido importante, un E2E en `apps/e2e`.

## Tests

| Tipo        | Comando                 | Dónde corre                           |
| ----------- | ----------------------- | ------------------------------------- |
| Unitarios   | `pnpm test`             | En tu PC, sin base                    |
| Integración | `pnpm test:integration` | En el CI, con un Postgres 18 temporal |
| E2E         | `pnpm test:e2e`         | En el CI (levanta la API y la web)    |

No hace falta correr integración ni E2E en tu PC: el CI los corre en cada PR. Si querés correrlos local, necesitás un Postgres 18 **descartable** (nunca la base de Neon) y los mismos pasos que el job de integración de `.github/workflows/ci.yml`:

```bash
export MIGRATION_DATABASE_URL=postgresql://turnok:turnok@localhost:5432/turnok_test
export DATABASE_URL=postgresql://turnok_api:turnok_api@localhost:5432/turnok_test
export DATABASE_URL_DIRECT=$DATABASE_URL
pnpm db:migrate                                   # crea el esquema y el rol turnok_api
psql "$MIGRATION_DATABASE_URL" -c "alter role turnok_api password 'turnok_api'"
pnpm test:integration
```

El dueño (`turnok`) solo migra; los tests usan `turnok_api`, igual que en producción, así se prueban también los permisos y RLS.
