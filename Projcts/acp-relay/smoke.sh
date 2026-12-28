set -eu
export HOME=$(mktemp -d)
export PATH=/nix/store/cysrxk66vzypbxb19vvg2a0jjlmcj1k3-system-path/bin:$PATH
export DISPLAY=:92
Xvfb :92 -screen 0 1024x768x24 -nolisten tcp &
pid=$!
trap 'kill "$pid" || true; rm -rf "$HOME"' EXIT
/nix/store/cpc81*/bin/unzip -p ACP-Link.apk assets/index.html > "$HOME/index.html"
sleep 1
timeout 30 ../../node_modules/electron/dist/electron --no-sandbox --disable-gpu "${1:-smoke.mjs}"
