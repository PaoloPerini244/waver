#!/bin/sh
# Códigos de la portada en PRODUCCIÓN (Neon `turnok-prod`, branch `main`). Mismos argumentos que
# `pnpm --filter @waver/api demo:invite`, por ejemplo:
#
#   scripts/demo-invite-prod.sh --all-roles --label "Empresa X" --days 30
#   scripts/demo-invite-prod.sh --list
#   scripts/demo-invite-prod.sh --revoke WV-XXXX-XXXX-XXXX
#
# Ojo: `divine-thunder-87486501` es `turnok-dev` aunque su branch se llame «production»; la carpeta
# está enlazada (`.neon`) a dev, así que `neonctl` sin `--project-id` también va a dev.
set -eu
PROD_PROJECT=hidden-mud-46917444 # turnok-prod
PROD_BRANCH=main
url=$(neonctl connection-string "$PROD_BRANCH" --project-id "$PROD_PROJECT" --role-name neondb_owner)
case "$url" in
  postgres*) ;;
  *) echo "No pude sacar la cadena de turnok-prod con neonctl (¿neonctl auth?)." >&2; exit 1 ;;
esac
MIGRATION_DATABASE_URL="$url" exec pnpm -s -C "$(dirname "$0")/../apps/api" demo:invite "$@"
