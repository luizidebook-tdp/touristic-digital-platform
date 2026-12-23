#!/usr/bin/env bash
# Exercise the already scanned local image. No registry, published ports or shared disks.
set -euo pipefail
[[ $# == 2 && ( $2 == staging || $2 == production ) ]] || exit 2
image=$(docker image inspect --format '{{.Id}}' "$1")
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]]
[[ $(docker info --format '{{.MemoryLimit}} {{.SwapLimit}}') == 'true true' ]] || {
  echo 'Required memory/swap enforcement unavailable' >&2
  exit 1
}
platform=$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image")
[[ $platform == linux/amd64 ]]
commit=$(git rev-parse --verify 'HEAD^{commit}')
if [[ ${GITHUB_ACTIONS:-} == true ]]; then
  [[ $commit == "${GITHUB_SHA:?Missing Actions SHA}" ]] || exit 1
fi
echo "MySQL bootstrap $2 commit=$commit image=$image platform=$platform"
sha256sum "$0" "tooling/render/mysql-$2/Dockerfile"
cid=
volume=
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ -n $cid ]]; then docker rm -fv "$cid" >/dev/null || rc=1; fi
  if [[ -n $volume ]]; then docker volume rm "$volume" >/dev/null || rc=1; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
volume=$(docker volume create --label purpose=mysql-bootstrap-smoke)
[[ -n $volume ]]
opts=(--network none --pull=never --memory 512m --memory-swap 512m
      --mount "type=volume,source=$volume,target=/var/lib/mysql")
# Random, disposable values local to this isolated fixture.
pw=$(openssl rand -hex 24)
env_args=(-e "MYSQL_ROOT_PASSWORD=$pw")
for domain in AUTH AUDIT DESTINATIONS CONTENT BUSINESS ORDERING FINANCIAL TICKETING NOTIFICATIONS AFFILIATES ANALYTICS CRM COMMERCE; do
  db=fixture_${domain,,}
  env_args+=(-e "${domain}_DATABASE_NAME=$db" -e "${domain}_DATABASE_USER=${db}_owner"
             -e "${domain}_RUNTIME_DATABASE_USER=${db}_runtime"
             -e "${domain}_DATABASE_PASSWORD=$pw" -e "${domain}_RUNTIME_DATABASE_PASSWORD=$pw")
done
# Linux monotonic uptime in hundredths of a second. Never pass 0 to timeout.
ticks() {
  local uptime_s rest
  read -r uptime_s rest </proc/uptime || return 1
  [[ $uptime_s =~ ^[0-9]+[.][0-9]{2}$ ]] || return 1
  echo "$((10#${uptime_s/./}))"
}
bounded() {
  local now remaining limit
  now=$(ticks) || return 1
  remaining=$((deadline - now))
  (( remaining > 0 )) || return 1
  printf -v limit '%d.%02ds' "$((remaining / 100))" "$((remaining % 100))"
  LC_ALL=C timeout --signal=KILL "$limit" "$@"
}
sql() {
  local -a query=(docker exec "$cid" sh -ec 'MYSQL_PWD=$MYSQL_ROOT_PASSWORD exec mysql --protocol=socket -uroot -BN -e "$1"' sh "$1")
  if [[ ${2:-} == bounded ]]; then bounded "${query[@]}"; else "${query[@]}"; fi
}
for phase in fresh existing; do
  if [[ $phase == existing ]]; then
    docker run --rm "${opts[@]}" --entrypoint sh "$image" -ec '
      for dir in /var/lib/mysql /var/lib/mysql/probe; do
        chown 0:0 "$dir"
        test "$(stat -c %u "$dir")" = 0
      done'
  fi
  cid=$(docker create "${opts[@]}" "${env_args[@]}" "$image" mysqld)
  now=$(ticks)
  deadline=$((now + 12000))
  actual=$(bounded docker inspect -f '{{.Image}}' "$cid")
  [[ $actual == "$image" ]]
  bounded docker start "$cid" >/dev/null
  while :; do
    if bounded docker exec "$cid" grep -qx mysqld /proc/1/comm; then
      if reply=$(sql 'SELECT 1' bounded 2>/dev/null); then
        now=$(ticks)
        [[ $reply == 1 && $now -lt $deadline ]] || exit 1
        break
      elif [[ -n $reply ]]; then
        exit 1
      fi
    fi
    running=$(bounded docker inspect -f '{{.State.Running}}' "$cid")
    [[ $running == true ]]
    bounded sleep 1
  done
  docker exec "$cid" sh -ec '
    uid=$(id -u mysql)
    test "$uid" -gt 0
    test "$(awk "/^Uid:/{print \$3}" /proc/1/status)" = "$uid"
    test "$(stat -c %u /var/lib/mysql)" = "$uid"
    if [ "$1" = existing ]; then test "$(stat -c %u /var/lib/mysql/probe)" = "$uid"; fi
    echo "mysqld effective UID=$uid"' sh "$phase"
  docker exec "$cid" sha256sum /usr/local/bin/docker-entrypoint.sh /usr/local/bin/gosu
  count=$(sql "SELECT COUNT(*) FROM information_schema.schemata WHERE LEFT(schema_name,8)='fixture_'")
  if [[ $2 == production ]]; then
    [[ $count == 13 ]]
    init_mode=$(docker exec "$cid" stat -c '%U:%G:%a' /dev/shm/morro-runtime-users.sql)
    [[ $init_mode == mysql:mysql:400 ]]
  else
    [[ $count == 10 ]]
  fi
  if [[ $phase == fresh ]]; then
    sql 'CREATE DATABASE probe; CREATE TABLE probe.t(i INT); INSERT INTO probe.t VALUES (42)'
  fi
  result=$(sql 'SELECT i FROM probe.t')
  [[ $result == 42 ]]
  docker stop -t 30 "$cid" >/dev/null
  [[ $(docker inspect -f '{{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}} {{.HostConfig.Memory}} {{.HostConfig.MemorySwap}} {{.HostConfig.NetworkMode}}' "$cid") == '0 false 0 536870912 536870912 none' ]]
  docker rm -v "$cid" >/dev/null
  cid=
  echo "$2 $phase PASS"
done
