#!/bin/sh
set -eu

if [ -z "${VNC_PASSWORD:-}" ]; then
  echo "VNC_PASSWORD is required. Set an 8-character password in .env." >&2
  exit 64
fi
if [ "${#VNC_PASSWORD}" -ne 8 ]; then
  echo "VNC_PASSWORD must be exactly 8 characters for VNC authentication." >&2
  exit 64
fi
case "$VNC_PASSWORD" in
  *[!A-Za-z0-9]*)
    echo "VNC_PASSWORD may contain only ASCII letters and digits." >&2
    exit 64
    ;;
esac

umask 077
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp -noreset >/tmp/xvfb.log 2>&1 &
export DISPLAY=:99
sleep 1
x11vnc -storepasswd "$VNC_PASSWORD" /tmp/vnc.pass >/dev/null
x11vnc -display "$DISPLAY" -rfbauth /tmp/vnc.pass -forever -shared -localhost \
  -rfbport 5900 -noxdamage -quiet >/tmp/x11vnc.log 2>&1 &
websockify --web=/usr/share/novnc/ 6080 localhost:5900 >/tmp/websockify.log 2>&1 &

sleep 2
exec node /app/clevertronic-tg.mjs "$@"