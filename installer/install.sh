#!/bin/sh
set -eu
cd "$(dirname "$0")"
unset COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE
export COMPOSE_FILE=compose.yaml
image=pcre-runtime:2.0.0-beta.5
file=pcre-runtime-2.0.0-beta.5-linux-amd64.tar.gz
printf '%s  %s\n' 'fd7fb7de1dc9a610f917c6ee73c6dc8f5990ebbfca17252be1b8ac50374d21bc' compose.yaml '@POLICY_SHA256@' compose.policy.yaml '818790e4dabb508631db292e125504dc4a2b7ec23082433b53e1f0114b551ebd' "$file" | sha256sum -c -
if [ ! -e .env ]; then
  port=${PCRE_HOST_PORT:-43872}
  printf '%s\n' "$port" | grep -Exq '0|[1-9][0-9]{0,4}' && [ "$port" -le 65535 ] || { echo "Invalid PCRE_HOST_PORT" >&2; exit 1; }
  id=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  (set -C; printf 'COMPOSE_PROJECT_NAME=pcre-b5-%s\nPCRE_HOST_PORT=%s\n' "$id" "$port" > .env)
fi
# Never evaluate an environment file as a script.
test -f .env && test ! -L .env || exit 1
project=$(sed -n '1s/^COMPOSE_PROJECT_NAME=//p' .env)
port=$(sed -n '2s/^PCRE_HOST_PORT=//p' .env)
printf '%s\n' "$project" | grep -Exq 'pcre-b5-[0-9a-f]{32}'
printf '%s\n' "$port" | grep -Exq '0|[1-9][0-9]{0,4}'
[ "$port" -le 65535 ]
printf 'COMPOSE_PROJECT_NAME=%s\nPCRE_HOST_PORT=%s\n' "$project" "$port" | cmp - .env
export COMPOSE_PROJECT_NAME="$project" PCRE_HOST_PORT="$port"
docker compose version
docker info --format '{{.OSType}} {{.Architecture}}' | grep -Exq 'linux (x86_64|amd64)' || { echo "Linux amd64 Docker required" >&2; exit 1; }
if ! docker image inspect "$image" >/dev/null 2>&1; then docker load --input "$file"; fi
case $(docker image inspect --format '{{.Id}}' "$image") in
  'sha256:aea7dfa37a7e0b3a4bc346a7947f4899a42bad3a30d83b181740b6f86ce3b4a5'|'sha256:233db4f9330621e422b9274003c433a536ce7392a607da746e1e1c0672850ca8') ;;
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
