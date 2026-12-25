#!/usr/bin/env bash
# Run from the repo root as a regular user with a display (CI uses Xvfb).
set -euo pipefail
image=$PWD/release/Conduit-linux-x86_64.AppImage
# A runner with libfuse2 installed would mask a regression to the legacy runtime.
file "$image" | grep -E 'static-pie linked|statically linked'
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export HOME=$work
cd "$work"
"$image" --appimage-extract AppRun
"$image" --appimage-extract '*.desktop'
cmp "$OLDPWD/build/AppRun" squashfs-root/AppRun
test -x squashfs-root/AppRun
grep -Fx 'Exec=AppRun %U' squashfs-root/dev.conduit.desktop

# Building a deb must not switch the AppImage to the native updater.
# The runtime may call "nothing matched" a failure, so its exit code is only told, and a real extraction error
# shows as AppRun, extracted above the same way, no longer coming out.
if ! "$image" --appimage-extract resources/package-type; then
  echo 'Extracting resources/package-type failed; checking that extraction itself still works' >&2
  rm squashfs-root/AppRun
  "$image" --appimage-extract AppRun
  test -x squashfs-root/AppRun
fi
if [[ -e squashfs-root/resources/package-type ]]; then
  echo 'The AppImage carries resources/package-type, so it would use the native updater' >&2
  exit 1
fi
# Exercise mounting (or extraction) and the updater's silent quit path even
# on Ubuntu runners where only the installed package can create a sandbox.
args=()
if [[ ! -c /dev/fuse ]]; then args+=(--appimage-extract-and-run); fi
APPIMAGE_EXIT_AFTER_INSTALL=1 timeout 30 "$image" "${args[@]}"
if [[ $# == 1 ]]; then
  grep -Fx "Exec=$1 %U" /usr/share/applications/dev.conduit.desktop
else
  set -- "$image" "${args[@]}"
fi
setsid "$@" --user-data-dir="$work/profile" &
app=$!
cleanup() {
  # Let Electron shut down its GPU and zygotes before removing any stragglers.
  kill "$app" 2>/dev/null || true
  for _ in {1..50}; do
    kill -0 "$app" 2>/dev/null || break
    sleep 0.1
  done
  kill -KILL -- "-$app" 2>/dev/null || true
  wait "$app" || true
  rm -rf "$work"
}
trap cleanup EXIT
for _ in {1..60}; do
  # An app that exits early gets the diagnostic below.
  kill -0 "$app" 2>/dev/null || break
  renderer=$(pgrep -o -s "$app" -f 'conduit-desktop --type=renderer ' || true)
  if [[ -n $renderer ]] &&
    xwininfo -name Conduit 2>/dev/null | grep -F 'Map State: IsViewable' &&
    grep -E '^NoNewPrivs:[[:space:]]+1$' "/proc/$renderer/status" &&
    grep -E '^Seccomp:[[:space:]]+2$' "/proc/$renderer/status"; then
    exit 0
  fi
  sleep 0.5
done
if kill -0 "$app" 2>/dev/null; then
  echo 'No Conduit renderer started' >&2
else
  echo 'Conduit exited before a renderer started' >&2
fi
exit 1
