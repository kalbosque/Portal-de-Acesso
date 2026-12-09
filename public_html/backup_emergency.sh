#!/bin/sh
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
DB_HOST="${DB_HOST:-db}"
DB_PORT="${DB_PORT:-5432}"
DB_NAME="${POSTGRES_DB:-sistema_impressao}"
DB_USER="${POSTGRES_USER:-root}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
BACKUP_TIMES="${BACKUP_TIMES:-12:00,18:00}"
WORK_DIR="${WORK_DIR:-/tmp/sistema-backup}"

mkdir -p "$BACKUP_DIR"

wait_for_database() {
  until pg_isready -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; do
    echo "[backup] aguardando PostgreSQL..."
    sleep 5
  done
}

create_backup() {
  timestamp="$(date +%Y%m%d_%H%M%S)"
  archive="$BACKUP_DIR/sistema_impressao_${timestamp}.tar.gz"
  staging="$WORK_DIR/$timestamp"
  echo "[backup] iniciando backup completo ${timestamp}"
  rm -rf "$staging"
  mkdir -p "$staging/uploads"
  export PGPASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD nao definido}"
  pg_dump --host="$DB_HOST" --port="$DB_PORT" --username="$DB_USER" --dbname="$DB_NAME" --format=custom --file="$staging/postgres.dump"
  tar -cf - -C /uploads . | tar -xf - -C "$staging/uploads"
  tar -czf "$staging/whatsapp_instances.tar.gz" -C /evolution_instances .
  echo "timestamp=$timestamp" > "$staging/manifest.txt"
  echo "timezone=${TZ:-UTC}" >> "$staging/manifest.txt"
  echo "database=$DB_NAME" >> "$staging/manifest.txt"
  sha256sum "$staging/postgres.dump" "$staging/whatsapp_instances.tar.gz" > "$staging/sha256.txt"
  tar -czf "$archive" -C "$staging" .
  sha256sum "$archive" > "$archive.sha256"
  rm -rf "$staging"
  find "$BACKUP_DIR" -type f -mtime "+$RETENTION_DAYS" -delete
  echo "[backup] concluido: ${archive}"
}

last_run=""
while true; do
  current="$(date +%H:%M)"
  case ",$BACKUP_TIMES," in
    *",$current,"*)
      if [ "$last_run" != "$current" ]; then
        wait_for_database
        create_backup
        last_run="$current"
      fi
      ;;
  esac
  sleep 30
done
