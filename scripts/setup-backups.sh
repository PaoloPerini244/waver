#!/usr/bin/env bash
# Enciende los backups cifrados en Neon Object Storage (🚀 Deploy › Backups). Mientras Waver sea
# una demo están en pausa (D54); este script los deja andando. Se corre una vez desde la raíz del
# repo, con gh y age (brew install age) listos. Se puede repetir: no cambia la clave de age.
#
# 1. Genera la clave de age en .backup-age.key (ignorada por git): la pública va a una variable
#    del repo y la privada solo al environment «restore-drill». Guardá una copia fuera de la PC:
#    sin ella los backups no se pueden abrir.
# 2. Crea el environment «restore-drill» con el bucket y la credencial de solo lectura.
# 3. Pone BACKUPS_ENABLED=true: el nocturno y el ensayo mensual empiezan a correr.
#
# El nocturno usa BACKUP_S3_* del environment production (credencial del proyecto Neon
# turnok-backups, storage:read y write), que ya están cargadas.
#
# Uso: scripts/setup-backups.sh
set -euo pipefail

BUCKET=turnok-backups
S3_ENDPOINT=https://br-still-unit-bc6g23j4.storage.c-16.us-east-1.aws.neon.tech
NEON_PROJECT_ID=hidden-mud-46917444
REPO=PaoloPerini244/waver
KEY_FILE="$PWD/.backup-age.key"

umask 077
[ -f "$KEY_FILE" ] || age-keygen -o "$KEY_FILE" 2> /dev/null
gh variable set BACKUP_AGE_RECIPIENT --repo "$REPO" --body "$(age-keygen -y "$KEY_FILE")"

# El ensayo de restauración va en su propio environment: el deploy no ve la clave privada.
# Solo desde main, como production: una rama cualquiera no puede leer sus secretos.
gh api -X PUT "repos/$REPO/environments/restore-drill" --input - > /dev/null <<'EOF'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
EOF
gh api -X POST "repos/$REPO/environments/restore-drill/deployment-branch-policies" \
  -f name=main -f type=branch > /dev/null 2>&1 || true
gh variable set NEON_PROJECT_ID --repo "$REPO" --env restore-drill --body "$NEON_PROJECT_ID"
gh variable set BACKUP_S3_ENDPOINT --repo "$REPO" --env restore-drill --body "$S3_ENDPOINT"
gh variable set BACKUP_S3_BUCKET --repo "$REPO" --env restore-drill --body "$BUCKET"
gh secret set BACKUP_AGE_KEY --repo "$REPO" --env restore-drill < "$KEY_FILE"

ask() { local value; read -r -s -p "$1: " value; echo >&2; printf '%s' "$value"; }
cat <<EOF

Credencial de solo lectura para el ensayo (Neon › proyecto turnok-backups › Settings ›
Credentials › New credential, permiso storage:read). Dejá vacío lo que ya cargaste antes.
EOF
# Por la entrada estándar: el valor no aparece en la lista de procesos.
set_secret() { [ -z "$3" ] || printf '%s' "$3" | gh secret set "$1" --repo "$REPO" --env "$2"; }
set_secret BACKUP_S3_READ_ACCESS_KEY_ID restore-drill "$(ask 'Ensayo · Access Key ID')"
set_secret BACKUP_S3_READ_SECRET_ACCESS_KEY restore-drill "$(ask 'Ensayo · Secret Access Key')"
set_secret NEON_API_KEY restore-drill "$(ask 'Ensayo · API key de Neon (la misma de production)')"

gh variable set BACKUPS_ENABLED --repo "$REPO" --body true
echo "Listo: backups encendidos. Guardá $KEY_FILE en tu gestor de contraseñas."
