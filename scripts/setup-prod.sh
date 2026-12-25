#!/usr/bin/env bash
# Prepara los secretos de producción (🚀 Deploy). Se corre una vez desde la raíz del repo, con
# wrangler, neonctl y gh con sesión iniciada. Se puede repetir: no cambia los secretos ya creados.
#
# 1. Genera CRON_SECRET y PROXY_SECRET y arma .env.production.local (ignorado por git) con todo
#    lo que va en Render, incluidas las cadenas del proyecto de Neon de producción.
# 2. Carga PROXY_SECRET y API_ORIGIN en el Worker del front (turnok) y CRON_SECRET en el de cron.
# 3. Crea el environment «production» de GitHub con sus variables y los secretos conocidos.
#
# Uso: scripts/setup-prod.sh [URL de la API en Render]
set -euo pipefail

API_ORIGIN="${1:-https://turnok-api.onrender.com}"
APP_URL=https://waver.paoloperini.dev
NEON_PROJECT_ID=hidden-mud-46917444
CLOUDFLARE_ACCOUNT_ID=222a4696e49c94ba3f41e7db6a639396
REPO=PaoloPerini244/waver
ENV_FILE="$PWD/.env.production.local"
WRANGLER="$PWD/apps/cron-worker/node_modules/.bin/wrangler"

umask 077
neon_url() {
  npx --yes neonctl@2 connection-string main --project-id "$NEON_PROJECT_ID" --role-name neondb_owner --ssl verify-full "$@"
}

if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
# Producción de Waver: valores para pegar en Render (Environment). Nunca va a git.
APP_URL=$APP_URL
CRON_SECRET=$(openssl rand -base64 33 | tr -d '\n')
PROXY_SECRET=$(openssl rand -base64 33 | tr -d '\n')
MAIL_PROVIDER=resend
MAIL_FROM="Waver <no-reply@waver.paoloperini.dev>"
# Resend (D56): API key de envío (Resend › API Keys, «Sending access»).
RESEND_API_KEY=COMPLETAR_re_…
# Credencial de Neon «turnok-api» (proyecto turnok-prod › Settings › Credentials, storage:read y write).
S3_ACCESS_KEY_ID=COMPLETAR_nak_live_…
S3_SECRET_ACCESS_KEY=COMPLETAR_nsk_live_…
EOF
  echo "✔ $ENV_FILE creado (completá Resend y la credencial de archivos antes de pegarlo en Render)"
fi
value() { grep "^$1=" "$ENV_FILE" | cut -d= -f2-; }

# Clave de los segundos factores (Hito 16): se agrega una sola vez y no se cambia; si se pierde,
# los códigos dejan de servir. Guardala también en el gestor de contraseñas.
if ! grep -q '^MFA_KEY=' "$ENV_FILE"; then
  echo "MFA_KEY=$(openssl rand -base64 33 | tr -d '\n')" >> "$ENV_FILE"
  echo "✔ MFA_KEY agregada a $ENV_FILE (pegala en Render y guardala en el gestor de contraseñas)"
fi

# La API se conecta con turnok_api (mínimo privilegio, 🔐 Seguridad › Roles de la base), nunca con
# el dueño. Necesita la migración 0008 aplicada (workflow «Deploy» o pnpm db:migrate).
if ! grep -q '^DATABASE_URL=postgresql://turnok_api' "$ENV_FILE"; then
  (cd apps/api && MIGRATION_DATABASE_URL="$(neon_url)" node src/scripts/api-role-password.ts "$ENV_FILE")
fi

# Worker del front (turnok): se corre en apps/web para que wrangler lea su wrangler.jsonc.
(cd apps/web && value PROXY_SECRET | "$WRANGLER" secret put PROXY_SECRET)
(cd apps/web && printf %s "$API_ORIGIN" | "$WRANGLER" secret put API_ORIGIN)
(cd apps/cron-worker && value CRON_SECRET | "$WRANGLER" secret put CRON_SECRET)

gh api -X PUT "repos/$REPO/environments/production" > /dev/null
# El dueño de la base solo en GitHub: migraciones, backup y seed de la demo.
neon_url | gh secret set MIGRATION_DATABASE_URL --env production -R "$REPO"
printf %s "$CLOUDFLARE_ACCOUNT_ID" | gh secret set CLOUDFLARE_ACCOUNT_ID --env production -R "$REPO"
gh variable set NEON_PROJECT_ID --env production -R "$REPO" --body "$NEON_PROJECT_ID"
gh variable set APP_URL --env production -R "$REPO" --body "$APP_URL"
gh variable set API_ORIGIN --env production -R "$REPO" --body "$API_ORIGIN"
echo "✔ Workers y GitHub listos. Faltan en GitHub (gh secret set <NOMBRE> --env production):"
echo "  NEON_API_KEY, CLOUDFLARE_API_TOKEN y RENDER_DEPLOY_HOOK_URL."
echo "  Los backups se preparan aparte: scripts/setup-backups.sh"
