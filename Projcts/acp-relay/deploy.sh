#!/bin/sh
# Run from the local workspace. SSH host keys must already be trusted.
set -eu
cd "$(dirname "$0")"
target=${1:?Pass your SSH user@host or alias}
port=${2:-22}
ssh -o StrictHostKeyChecking=yes -p "$port" "$target" 'set -eu
command -v node
node -e "if(+process.versions.node.split(\".\")[0]<22)process.exit(1)"
mkdir -p "$HOME/acp-link"
test ! -e "$HOME/acp-link/relay.mjs"
umask 077
cat > "$HOME/acp-link/relay.mjs"' < relay.mjs
ssh -o StrictHostKeyChecking=yes -p "$port" "$target" 'set -eu
cd "$HOME/acp-link"
umask 077
HOST=0.0.0.0 PORT=8787 nohup node relay.mjs >relay.log 2>&1 </dev/null &
pid=$!
sleep 1
kill -0 "$pid" || { cat relay.log; exit 1; }
echo "$pid" > relay.pid
echo "ACP Link running on port 8787, PID $pid"'
