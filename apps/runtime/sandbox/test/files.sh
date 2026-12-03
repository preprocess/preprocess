#!/usr/bin/env bash
# Case files (../files, PRE-211): copy.sh puts a case's files, sent as the
# runtime's tar stream (tar.mjs), in /workspace/files byte for byte, follows no link the agent planted, and the
# sandbox user can read the copy but not change, replace, rename or delete it,
# nor add files beside it. Needs Docker and Node. Usage: files.sh
set -euo pipefail

sandbox=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
image=preprocess-sandbox-files-test
id=
cleanup() {
  if [[ -n $id ]]; then docker rm -f "$id" >/dev/null 2>&1 || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
fail() {
  echo "files: $*" >&2
  exit 1
}

docker build -q --build-arg PRESET=standard -t "$image" "$sandbox" >/dev/null
id=$(docker run -d "$image")
as_root() { docker exec -i "$id" "$@"; }
as_agent() { docker exec -i -u sandbox -w /workspace "$id" "$@"; }
copy() { node "$(dirname "$0")/tar.mjs" "$@" | as_root /opt/preprocess/files/copy.sh; }
denied() {
  if as_agent bash -c "$1" 2>/dev/null; then fail "the sandbox user could: $1"; fi
}

# Before any file arrives, the agent points /workspace/files somewhere it owns.
as_agent bash -c 'mkdir /workspace/mine && ln -s /workspace/mine /workspace/files'

head -c 300000 /dev/urandom >"$work/scan.pdf"
printf 'Total: 42 EUR\n' >"$work/note.txt"
long="$(printf 'Prüfbericht %.0s' {1..12}).txt"
copy scan.pdf "$work/scan.pdf" "note 2.txt" "$work/note.txt" "$long" "$work/note.txt"

[[ -z $(as_root ls -A /workspace/mine) ]] || fail "a copy followed the planted link"
[[ $(as_agent sha256sum /workspace/files/scan.pdf | cut -d' ' -f1) == $(sha256sum "$work/scan.pdf" | cut -d' ' -f1) ]] ||
  fail "scan.pdf changed on the way in"
[[ $(as_agent cat "/workspace/files/note 2.txt") == "Total: 42 EUR" ]] || fail "the sandbox user cannot read note 2.txt"
[[ $(as_agent cat "/workspace/files/$long") == "Total: 42 EUR" ]] || fail "a long non-ASCII name did not survive"
[[ $(as_root stat -c '%U %a' /workspace/files/scan.pdf) == "root 444" ]] || fail "a copy is not read-only"

denied 'echo changed >/workspace/files/scan.pdf'
denied 'echo more >>"/workspace/files/note 2.txt"'
denied 'rm -f /workspace/files/scan.pdf'
denied 'mv /workspace/files/scan.pdf /workspace/files/moved.pdf'
denied 'mv /workspace/files/scan.pdf /workspace/scan.pdf'
denied 'chmod u+w /workspace/files/scan.pdf'
denied 'touch /workspace/files/new.txt'
denied 'ln -s /etc/passwd /workspace/files/link'

# The agent still writes its own files in /workspace.
as_agent bash -c 'cp /workspace/files/scan.pdf /workspace/out.pdf && echo ok >/workspace/out.txt' ||
  fail "the sandbox user cannot write its own files"

# A second copy of the same file, as after a wake, replaces it.
copy "note 2.txt" "$work/note.txt"
[[ $(as_root stat -c '%U %a' "/workspace/files/note 2.txt") == "root 444" ]] || fail "a repeated copy is not read-only"

# Nothing lands outside /workspace/files.
copy ../x "$work/note.txt" 2>/dev/null || true
copy /etc/x "$work/note.txt" 2>/dev/null || true
as_root test ! -e /workspace/x || fail "copy.sh followed .. out of /workspace/files"
as_root test ! -e /etc/x || fail "copy.sh wrote outside /workspace/files"
as_root test ! -e /workspace/files/etc || fail "a name with a slash made a directory"

echo "files: ok"
