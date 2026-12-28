#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ -e /run/current-system ] && [ -e /lib64/libgtk-3.so.0 ]; then
  export LD_LIBRARY_PATH=/lib64:${LD_LIBRARY_PATH:-}
fi
# An independent profile lets the normal ACP Remote stay open.
export ACP_WINDOW_TEST=1
export ACP_REMOTE_STATE_DIR="$PWD/.local/window-profile"
exec node_modules/electron/dist/electron --no-sandbox --user-data-dir="$PWD/.local/window-user" . "$@"
