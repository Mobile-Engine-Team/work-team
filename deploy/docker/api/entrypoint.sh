#!/bin/sh
set -eu
: "${DATABASE_URL:?DATABASE_URL is required}"
: "${JWT_SECRET:?JWT_SECRET is required}"
: "${MULTICA_PUBLIC_URL:?MULTICA_PUBLIC_URL is required}"
: "${FRONTEND_ORIGIN:?FRONTEND_ORIGIN is required}"
export CORS_ALLOWED_ORIGINS="${CORS_ALLOWED_ORIGINS:-$FRONTEND_ORIGIN}"
export LOCAL_UPLOAD_BASE_URL="${LOCAL_UPLOAD_BASE_URL:-$MULTICA_PUBLIC_URL}"
export MULTICA_SERVER_URL="${MULTICA_SERVER_URL:-$MULTICA_PUBLIC_URL}"
export LISTEN_ADDR="${LISTEN_ADDR:-0.0.0.0}"
export PORT="${PORT:-8080}"
export HOME="${HOME:-/var/lib/workbench}"
: "${MULTICA_VCS_SECRET_KEY:?stable encryption key required}"
cd /var/lib/workbench
/usr/local/bin/migrate up
exec /usr/local/bin/api
