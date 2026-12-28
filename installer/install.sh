#!/bin/sh
set -eu
cd "$(dirname "$0")"
unset COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE
export COMPOSE_FILE=compose.yaml
image=pcre-runtime:2.0.0-beta.8
file=pcre-runtime-2.0.0-beta.8-linux-amd64.tar.gz
printf '%s  %s\n' 'd3eefaca84213f471325bfcf49f1bf32920f6f546b90a0e242b764ed1d334deb' compose.yaml '@POLICY_SHA256@' compose.policy.yaml 'b899121b55ad9c278a52a9916f474c804e9d23dd87494359d5241ffb79255532' "$file" | sha256sum -c -
if [ ! -e .env ]; then
  port=${PCRE_HOST_PORT:-43872}
  printf '%s\n' "$port" | grep -Exq '0|[1-9][0-9]{0,4}' && [ "$port" -le 65535 ] || { echo "Invalid PCRE_HOST_PORT" >&2; exit 1; }
  id=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  (set -C; printf 'COMPOSE_PROJECT_NAME=pcre-b8-%s\nPCRE_HOST_PORT=%s\n' "$id" "$port" > .env)
fi
# Never evaluate an environment file as a script.
test -f .env && test ! -L .env || exit 1
project=$(sed -n '1s/^COMPOSE_PROJECT_NAME=//p' .env)
port=$(sed -n '2s/^PCRE_HOST_PORT=//p' .env)
printf '%s\n' "$project" | grep -Exq 'pcre-b8-[0-9a-f]{32}'
printf '%s\n' "$port" | grep -Exq '0|[1-9][0-9]{0,4}'
[ "$port" -le 65535 ]
printf 'COMPOSE_PROJECT_NAME=%s\nPCRE_HOST_PORT=%s\n' "$project" "$port" | cmp - .env
export COMPOSE_PROJECT_NAME="$project" PCRE_HOST_PORT="$port"
docker compose version
docker info --format '{{.OSType}} {{.Architecture}}' | grep -Exq 'linux (x86_64|amd64)' || { echo "Linux amd64 Docker required" >&2; exit 1; }
if ! docker image inspect "$image" >/dev/null 2>&1; then docker load --input "$file"; fi
case $(docker image inspect --format '{{.Id}}' "$image") in
  'sha256:986249fb9c74a2d7dbc65cf88912f8ee23721e2ca153012988b7562c1c41ed98'|'sha256:674ec157c2305fd16151d30bb192b322cd901f2b296bbbdec55519459ce77e02') ;;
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
