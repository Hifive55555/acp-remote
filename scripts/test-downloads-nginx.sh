#!/bin/sh
# Test the download location in the same nginx version as the mirror.
set -eu

source_config="$(dirname "$0")/../deploy/acp-remote-downloads/nginx-location.conf"
fixture=$(mktemp -d)
container=""
cleanup_fixture() {
  if [ -n "$container" ]; then docker rm -f "$container" >/dev/null; fi
  rm -rf "$fixture"
}
trap cleanup_fixture EXIT

chmod 755 "$fixture"
active="$fixture/www/acp-remote-dl/beta"
current="acp-remote-0.1.0-beta.10-win-x64-setup.exe"
previous="acp-remote-0.1.0-beta.9-win-x64-setup.exe"
missing="acp-remote-0.1.0-beta.8-win-x64-setup.exe"
archives="$fixture/www/acp-remote-releases"
mkdir -p "$active" "$archives/v0.1.0-beta.10" "$archives/v0.1.0-beta.9"
printf 'active blockmap' > "$active/$current.blockmap"
printf 'current installer' > "$active/$current"
printf 'archived duplicate' > "$archives/v0.1.0-beta.10/$current.blockmap"
printf 'historical blockmap' > "$archives/v0.1.0-beta.9/$previous.blockmap"
printf 'historical installer' > "$archives/v0.1.0-beta.9/$previous"
{ printf 'server { listen 80;\n'; cat "$source_config"; printf '\n}\n'; } > "$fixture/default.conf"

set -- -v "$fixture/www:/var/www:ro" -v "$fixture/default.conf:/etc/nginx/conf.d/default.conf:ro"
docker run --rm --entrypoint nginx "$@" nginx:1.22.1 -t
container=$(docker run -d --rm --entrypoint nginx -p 127.0.0.1::80 "$@" nginx:1.22.1 -g 'daemon off;')
base="http://$(docker port "$container" 80)/dl/acp-remote"
curl --retry 5 --retry-connrefused -fsS "$base/beta/$current.blockmap" -o /dev/null

assert_status() {
  expected=$1
  shift
  actual=$(curl -sS -o "$fixture/body" -w '%{http_code}' "$@")
  if [ "$actual" != "$expected" ]; then
    printf 'Expected %s, got %s for %s\n' "$expected" "$actual" "$*" >&2
    exit 1
  fi
}

assert_status 200 "$base/beta/$current.blockmap"
test "$(cat "$fixture/body")" = 'active blockmap'
assert_status 200 "$base/beta/$previous.blockmap?cacheBust=1"
test "$(cat "$fixture/body")" = 'historical blockmap'
assert_status 200 -I "$base/beta/$previous.blockmap"
assert_status 403 -X POST "$base/beta/$previous.blockmap"
assert_status 404 "$base/beta/$missing.blockmap"
assert_status 404 "$base/beta/$previous"
assert_status 404 "$base/other/$previous.blockmap"
assert_status 206 -H 'Range: bytes=0-6' "$base/beta/$current"
test "$(cat "$fixture/body")" = 'current'
printf 'Download mirror nginx checks passed.\n'
