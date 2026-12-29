#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

image=${1:?Expected image digest}
registry_user=${2:?Expected GitHub registry username}
deploy_dir=${BOT_DEPLOY_DIR:-/opt/aternos-afk-bot}
container=aternos-afk-bot
previous=aternos-afk-bot-previous
data_volume=aternos-afk-bot-data
label=io.aternos-afk.managed
registry_config=''
switched=0
original_id=''
previous_running=false
previous_restart=unless-stopped
committed=0

[[ "$image" =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$ ]] || exit 1
[[ "$registry_user" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]*$ ]] || exit 1
[[ "$deploy_dir" == /* && "$deploy_dir" != / && "$deploy_dir" != *,* ]] || exit 1
for command in docker flock mktemp; do command -v "$command" >/dev/null; done
[[ -d "$deploy_dir" && -f "$deploy_dir/settings.json" ]] || {
  echo 'Create /opt/aternos-afk-bot/settings.json before the first deployment.' >&2
  exit 1
}

# This lock also serializes manual deployments from another Actions run.
exec 9>"$deploy_dir/deploy.lock"
flock -w 60 9 || { echo 'Another deployment holds the VPS lock.' >&2; exit 1; }

exists() { docker container inspect "$1" >/dev/null 2>&1; }
managed() {
  [[ "$(docker inspect --format "{{index .Config.Labels \"$label\"}}" "$1")" == true ]]
}

# Keep this tool directive: cleanup is invoked indirectly by the EXIT trap.
# shellcheck disable=SC2317,SC2329
cleanup() {
  local result=$?
  trap - EXIT INT TERM HUP
  set +e
  if [[ -n "$registry_config" ]]; then
    rm -f -- "$registry_config/config.json"
    rmdir -- "$registry_config"
  fi
  if (( switched && !committed )); then
    echo 'Deployment did not become ready; restoring the previous container.' >&2
    if exists "$container" && managed "$container" && \
        [[ "$(docker inspect --format '{{.Id}}' "$container")" != "$original_id" ]]; then
      docker stop --time 15 "$container" >/dev/null
      if [[ -n "$original_id" ]]; then
        docker rm "$container" >/dev/null
      else
        docker update --restart=no "$container" >/dev/null
        echo 'First deployment failed. The stopped container is retained for docker logs.' >&2
      fi
    fi
    if [[ -n "$original_id" ]] && exists "$original_id"; then
      if [[ "$(docker inspect --format '{{.Name}}' "$original_id")" == "/$container" ]] || \
          docker rename "$original_id" "$container"; then
        docker update --restart="$previous_restart" "$container" >/dev/null
        if [[ "$previous_running" == true ]]; then
          docker start "$container" >/dev/null || echo 'ERROR: previous bot could not be restarted.' >&2
        fi
      else
        echo 'ERROR: restore failed; inspect both named containers on the VPS.' >&2
      fi
    fi
  fi
  exit "$result"
}
trap 'cleanup' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

for candidate in "$container" "$previous"; do
  if exists "$candidate" && ! managed "$candidate"; then
    echo "Container $candidate was not created by this workflow; migrate it explicitly first." >&2
    exit 1
  fi
done

# Read the short-lived GITHUB_TOKEN from stdin; never put it in arguments or logs.
registry_config=$(mktemp -d)
docker --config "$registry_config" login ghcr.io --username "$registry_user" --password-stdin >/dev/null
docker --config "$registry_config" pull "$image"
rm -f -- "$registry_config/config.json"
rmdir -- "$registry_config"
registry_config=''

docker run --rm --network none --entrypoint node \
  --mount "type=bind,source=$deploy_dir/settings.json,target=/app/settings.json,readonly" \
  "$image" scripts/preflight.js
docker run --rm --entrypoint node \
  --mount "type=bind,source=$deploy_dir/settings.json,target=/app/settings.json,readonly" \
  "$image" scripts/preflight.js --connect

# Keep panel message IDs outside the image/container, including during rollback.
if docker volume inspect "$data_volume" >/dev/null 2>&1; then
  [[ "$(docker volume inspect --format "{{index .Labels \"$label\"}}" "$data_volume")" == true ]] || {
    echo "Volume $data_volume is not managed by this workflow; inspect it before adopting it." >&2
    exit 1
  }
else
  docker volume create --label "$label=true" "$data_volume" >/dev/null
fi

docker run --rm --network none --entrypoint node \
  --mount "type=volume,source=$data_volume,target=/app/data" \
  "$image" -e "const fs = require('node:fs'); const dir = fs.mkdtempSync('/app/data/.write-check-'); try { fs.writeFileSync(dir + '/test', 'ok'); } finally { fs.rmSync(dir, { recursive: true, force: true }); } console.log('Persistent data volume is writable.');"

if exists "$previous"; then
  # Backups must never be running concurrently with the active player.
  [[ "$(docker inspect --format '{{.State.Running}}' "$previous")" == false ]] || {
    echo 'The previous container is unexpectedly running; stop it before deploying.' >&2
    exit 1
  }
  docker rm "$previous" >/dev/null
fi

if exists "$container"; then
  original_id=$(docker inspect --format '{{.Id}}' "$container")
  previous_running=$(docker inspect --format '{{.State.Running}}' "$container")
  previous_restart=$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$container")
  # Mark the transaction before the first operation that interrupts the old bot.
  switched=1
  docker update --restart=no "$container" >/dev/null
  docker stop --time 20 "$container" >/dev/null
  docker rename "$container" "$previous"
else
  switched=1
fi

docker run -d --name "$container" \
  --label "$label=true" \
  --restart unless-stopped --stop-timeout 20 \
  --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
  --mount "type=bind,source=$deploy_dir/settings.json,target=/app/settings.json,readonly" \
  --mount "type=volume,source=$data_volume,target=/app/data" \
  "$image" >/dev/null

readiness_started=$SECONDS
deadline=$((readiness_started + 300))
next_report=$SECONDS
echo 'Waiting up to 300 seconds for Minecraft readiness; status is printed every 15 seconds.'
while (( SECONDS < deadline )); do
  if docker exec "$container" node scripts/healthcheck.js --ready; then
    # Preserve the previous container (stopped, restart=no) for inspection.
    printf '%s\n' "$image" > "$deploy_dir/current-image"
    committed=1
    echo 'Deployment ready: bot connected or verified players online in player-aware mode for at least 15 seconds.'
    exit 0
  fi
  if (( SECONDS >= next_report )); then
    echo "Readiness: waiting $((SECONDS - readiness_started))s / 300s"
    docker exec "$container" node scripts/healthcheck.js --status || true
    next_report=$((SECONDS + 15))
  fi
  if [[ "$(docker inspect --format '{{.RestartCount}}' "$container")" -ge 2 ]]; then
    echo 'The new application is repeatedly restarting.' >&2
    break
  fi
  sleep 5
done

echo 'New bot did not become ready within 300 seconds. Inspect Docker logs on the VPS.' >&2
exit 1
