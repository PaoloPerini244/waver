#!/usr/bin/env bash
# Instala el cliente de Postgres 18 (la versión de Neon) en un runner de GitHub Actions.
set -euo pipefail
sudo apt-get install -y -qq postgresql-common > /dev/null
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y > /dev/null
sudo apt-get install -y -qq postgresql-client-18 > /dev/null
echo "$(pg_dump --version)"
