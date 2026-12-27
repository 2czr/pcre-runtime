#!/usr/bin/env bash
# GitHub-hosted runners only. A base backup contains the whole synthetic DB,
# including disposable roles. Never substitute an existing cluster or volume.
set -euo pipefail
[[ "$GITHUB_ACTIONS" == true && "$RUNNER_ENVIRONMENT" == github-hosted ]]
[[ "$GITHUB_RUN_ID" =~ ^[0-9]+$ && "$GITHUB_RUN_ATTEMPT" =~ ^[0-9]+$ ]]
export COMPOSE_PROJECT_NAME="pcre-drill-$GITHUB_RUN_ID-origin"
export RUNNER_FINGERPRINT=$(sha256sum /proc/sys/kernel/random/boot_id | cut -d' ' -f1)
image=$(docker compose config --format json | jq -er .services.postgres.image)
[[ "$image" == postgres@sha256:* ]]
machine=$(echo "$RUNNER_FINGERPRINT" | grep -Ex '[a-f0-9]{64}')
db() {
  if [[ "$mode" == origin ]]; then
    docker compose exec -T -u postgres postgres "$@"
  else
    docker exec -i -u postgres "$target" "$@"
  fi
}
query() { db psql -XAtq -v ON_ERROR_STOP=1 -U pcre -d pcre -c "$1"; }
snapshot() {
  query "select system_identifier from pg_control_system()"
  query "select count(*),sum(octet_length(body)) from original"
  query "select count(*) from chunk"
  local tables table
  tables=$(query "select tablename from pg_tables where schemaname='public' order by 1")
  for table in $tables; do
    [[ "$table" =~ ^[a-z][a-z_0-9]*$ ]]
    printf '%s ' "$table"
    query "select to_jsonb(t)::text from public.\"$table\" t order by 1" | sha256sum
  done
}
check_access() {
  local logins login
  logins=$(query 'select login from principal order by login')
  [[ "$logins" == $'v2_codex\nv2_dsh' ]]
  for login in $logins; do
    [[ "$login" =~ ^[a-zA-Z0-9_]+$ ]]
    case "$login:$(query "set session authorization \"$login\"; select count(*) from original")" in
      v2_dsh:26) ;;
      v2_codex:0) ;;
      *) return 1;;
    esac
  done
}
mode=$1
mkdir -p artifacts
if [[ "$mode" == origin ]]; then
  node scripts/drill.mjs origin
  docker compose stop api
  [[ "$(query 'select count(*) from original')" == 26 ]]
  [[ "$(query 'select count(*) from chunk')" -ge 26 ]]
  check_access
  snapshot > artifacts/source.txt
  echo "$machine" > artifacts/boot.txt
  db pg_basebackup -U pcre -D /tmp/base -X stream -c fast --manifest-checksums=SHA256
  db pg_verifybackup /tmp/base
  db tar -C /tmp/base -cf - . | gzip -1 > artifacts/base.tar.gz
  docker compose down -v
  [[ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")" ]]
  (cd artifacts && sha256sum base.tar.gz boot.txt source.txt > checksums)
  echo "digest=$(sha256sum artifacts/checksums | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
  echo "verified-origin $machine $(sha256sum artifacts/checksums) $(sha256sum artifacts/source.txt)"
elif [[ "$mode" == target ]]; then
  echo "$EXPECTED  artifacts/checksums" | sha256sum -c -
  (cd artifacts && sha256sum -c checksums)
  [[ "$(cat artifacts/boot.txt)" != "$machine" ]]
  target="restore-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
  volume="$target-data"
  if docker volume inspect "$volume" >/dev/null 2>&1; then exit 1; fi
  docker volume create "$volume"
  data=/var/lib/postgresql/data
  gzip -dc artifacts/base.tar.gz | docker run --rm --network none -i -v "$volume:$data" "$image" sh -ec '
    cd "$PGDATA"
    test -z "$(ls -A)"
    tar -xf -
    chown postgres:postgres .
    chmod 700 .
    su-exec postgres pg_verifybackup .
  '
  # No application secrets copied. Only local Unix sockets are available.
  docker run -d --network none --name "$target" -v "$volume:$data" "$image" postgres -c listen_addresses=
  ready() {
    for i in $(seq 1 90); do
      if [[ "$(query "select not pg_is_in_recovery()" 2>/dev/null || true)" == t ]]; then return; fi
      sleep 1
    done
    return 1
  }
  ready
  snapshot > artifacts/target.txt
  cmp artifacts/source.txt artifacts/target.txt
  check_access
  query "insert into audit(action,subject) values('restore_probe','$target')"
  docker restart -t 60 "$target"
  ready
  [[ "$(query "select count(*) from audit where action='restore_probe' and subject='$target'")" == 1 ]]
  check_access
  echo "verified-target $machine $(sha256sum artifacts/checksums) $(sha256sum artifacts/target.txt)"
  head -n 3 artifacts/target.txt
  echo "tables=$(($(wc -l < artifacts/target.txt)-3)) access=26/0 restart=ok"
else
  exit 1
fi
