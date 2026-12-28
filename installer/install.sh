#!/bin/sh
set -eu
cd "$(dirname "$0")"
unset COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE
export COMPOSE_FILE=compose.yaml
image=pcre-runtime:2.0.0-beta.7
file=pcre-runtime-2.0.0-beta.7-linux-amd64.tar.gz
printf '%s  %s\n' '1fe4a6d3401fbebd160ae4786bd9a93786943271efceb1ae46789e0669f555b8' compose.yaml '@POLICY_SHA256@' compose.policy.yaml '3201b704ef87fc5d2ee07493c4dc776a998a84068aa25f7c22b51350b9ebfa3f' "$file" | sha256sum -c -
if [ ! -e .env ]; then
  port=${PCRE_HOST_PORT:-43872}
  printf '%s\n' "$port" | grep -Exq '0|[1-9][0-9]{0,4}' && [ "$port" -le 65535 ] || { echo "Invalid PCRE_HOST_PORT" >&2; exit 1; }
  id=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  (set -C; printf 'COMPOSE_PROJECT_NAME=pcre-b7-%s\nPCRE_HOST_PORT=%s\n' "$id" "$port" > .env)
fi
# Never evaluate an environment file as a script.
test -f .env && test ! -L .env || exit 1
project=$(sed -n '1s/^COMPOSE_PROJECT_NAME=//p' .env)
port=$(sed -n '2s/^PCRE_HOST_PORT=//p' .env)
printf '%s\n' "$project" | grep -Exq 'pcre-b7-[0-9a-f]{32}'
printf '%s\n' "$port" | grep -Exq '0|[1-9][0-9]{0,4}'
[ "$port" -le 65535 ]
printf 'COMPOSE_PROJECT_NAME=%s\nPCRE_HOST_PORT=%s\n' "$project" "$port" | cmp - .env
export COMPOSE_PROJECT_NAME="$project" PCRE_HOST_PORT="$port"
docker compose version
docker info --format '{{.OSType}} {{.Architecture}}' | grep -Exq 'linux (x86_64|amd64)' || { echo "Linux amd64 Docker required" >&2; exit 1; }
if ! docker image inspect "$image" >/dev/null 2>&1; then docker load --input "$file"; fi
case $(docker image inspect --format '{{.Id}}' "$image") in
  'sha256:8abe1606e8c6abc12eff774be4079399abeee1dbcb4ff039640a77b9432318e4'|'sha256:633ae2fb20e9d9cad8fb6d40e106bb7efe99e014b185e6d791218075d7f53e12') ;;
  *) echo "Unexpected Docker image. No containers started." >&2; exit 1 ;;
esac
set -- -f compose.yaml
unset PCRE_POLICY_SHA256
if [ -L policies.json ]; then
  echo "Expected a regular policies.json file." >&2
  exit 1
fi
if [ -f policies.json ]; then
  digest=$(sha256sum policies.json)
  export PCRE_POLICY_SHA256="${digest%% *}"
  if [ ! -e .policy-enabled ]; then (set -C; echo enabled > .policy-enabled); fi
  set -- "$@" -f compose.policy.yaml
elif [ -e .policy-enabled ]; then
  echo "Missing policies.json. Restore the policy before restarting." >&2
  exit 1
fi
docker compose "$@" up -d --no-build --wait --wait-timeout 180
docker compose -f compose.yaml port api 43872
echo 'PCRE is running. Open the address above using http.'
echo 'Use docker compose stop in this directory to stop it.'
