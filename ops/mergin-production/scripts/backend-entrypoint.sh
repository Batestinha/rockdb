#!/bin/sh
set -eu
umask 027

read_secret() {
  secret_path="$1"
  [ -f "${secret_path}" ] && [ -r "${secret_path}" ] || {
    printf '%s\n' 'required Mergin secret is unavailable' >&2
    exit 1
  }
  secret_value="$(cat -- "${secret_path}")"
  [ -n "${secret_value}" ] || {
    printf '%s\n' 'required Mergin secret is empty' >&2
    exit 1
  }
  printf '%s' "${secret_value}"
}

DB_PASSWORD="$(read_secret /run/secrets/mergin-database-password)"
SECRET_KEY="$(read_secret /run/secrets/mergin-flask-secret)"
SECURITY_BEARER_SALT="$(read_secret /run/secrets/mergin-bearer-salt)"
SECURITY_EMAIL_SALT="$(read_secret /run/secrets/mergin-email-salt)"
SECURITY_PASSWORD_SALT="$(read_secret /run/secrets/mergin-password-salt)"
redis_password="$(read_secret /run/secrets/mergin-redis-password)"
BROKER_URL="redis://default:${redis_password}@redis:6379/0"
CELERY_RESULT_BACKEND="${BROKER_URL}"
export DB_PASSWORD SECRET_KEY SECURITY_BEARER_SALT SECURITY_EMAIL_SALT \
  SECURITY_PASSWORD_SALT BROKER_URL CELERY_RESULT_BACKEND
unset redis_password secret_value

case "${1:-}" in
  init-db)
    exec /app/entrypoint.sh 'flask init-db'
    ;;
  server)
    exec /app/entrypoint.sh 'gunicorn --config config.py application:application'
    ;;
  server-check)
    exec /app/entrypoint.sh 'flask server check'
    ;;
  celery-worker)
    export GEVENT_WORKER=0 NO_MONKEY_PATCH=1
    exec /app/entrypoint.sh 'celery -A application.celery worker --loglevel=info'
    ;;
  celery-beat)
    export GEVENT_WORKER=0 NO_MONKEY_PATCH=1
    exec /app/entrypoint.sh 'celery -A application.celery beat --loglevel=info --schedule /data/celerybeat-schedule'
    ;;
  *)
    printf '%s\n' 'unsupported Mergin backend role' >&2
    exit 64
    ;;
esac
