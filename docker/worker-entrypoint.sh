#!/usr/bin/env bash
set -euo pipefail

mkdir -p /tmp/space-jobs
export PATH="/opt/space-tools/bin:${PATH}"

exec node /app/worker-server.mjs
