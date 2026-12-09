#!/bin/sh
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
DB_HOST="${DB_HOST:-db}"
DB_PORT="${DB_PORT:-5432}"
DB_NAME="${POSTGRES_DB:-sistema_impressao}"
DB_USER="${POSTGRES_USER:-root}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
INTERVAL_SECONDS="${BACKUP_INTERVAL_SECONDS:-86400}"

mkdir -p "$BACKUP_DIR"

wait_for_database() {
  until pg_isready -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; do
    echo "[backup] aguardando PostgreSQL..."
    sleep 5
  done
}

create_backup() {
  timestamp="$(date -u +%Y%m%d_%H%M%S)"
  db_file="$BACKUP_DIR/postgres_${timestamp}.dump"
  uploads_file="$BACKUP_DIR/uploads_${timestamp}.tar"
  instances_file="$BACKUP_DIR/whatsapp_instances_${timestamp}.tar.gz"

  echo "[backup] iniciando backup ${timestamp}"
  export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD não definido}"

  pg_dump \
    --host="$DB_HOST" \
    --port="$DB_PORT" \
    --username="$DB_USER" \
    --dbname="$DB_NAME" \
    --format=custom \
    --file="$db_file"

  # Imagens e anexos já são compactados; usar tar sem gzip evita uma espera
  # muito longa e preserva todos os arquivos integralmente.
  tar -cf "$uploads_file" -C /uploads .
  tar -czf "$instances_file" -C /evolution_instances .

  sha256sum "$db_file" "$uploads_file" "$instances_file" > "$BACKUP_DIR/sha256_${timestamp}.txt"

  find "$BACKUP_DIR" -type f -mtime "+$RETENTION_DAYS" -delete
  echo "[backup] concluído: ${timestamp}"
}

wait_for_database
create_backup

while true; do
  sleep "$INTERVAL_SECONDS"
  wait_for_database
  create_backup
done
