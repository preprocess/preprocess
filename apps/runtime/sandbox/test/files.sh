#!/usr/bin/env bash
# Case files (../files, PRE-211): copy.sh puts a case's file in
# /workspace/files byte for byte, follows no link the agent planted, and the
# sandbox user can read the copy but not change, replace, rename or delete it,
# nor add files beside it. Needs Docker. Usage: files.sh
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
copy() { as_root /opt/preprocess/files/copy.sh "$1" <"$2"; }
denied() {
  if as_agent bash -c "$1" 2>/dev/null; then fail "the sandbox user could: $1"; fi
}

# Before any file arrives, the agent points /workspace/files somewhere it owns.
as_agent bash -c 'mkdir /workspace/mine && ln -s /workspace/mine /workspace/files'

head -c 300000 /dev/urandom >"$work/scan.pdf"
printf 'Total: 42 EUR\n' >"$work/note.txt"
copy "/workspace/files/scan.pdf" "$work/scan.pdf"
copy "/workspace/files/note 2.txt" "$work/note.txt"

[[ -z $(as_root ls -A /workspace/mine) ]] || fail "a copy followed the planted link"
[[ $(as_agent sha256sum /workspace/files/scan.pdf | cut -d' ' -f1) == $(sha256sum "$work/scan.pdf" | cut -d' ' -f1) ]] ||
  fail "scan.pdf changed on the way in"
[[ $(as_agent cat "/workspace/files/note 2.txt") == "Total: 42 EUR" ]] || fail "the sandbox user cannot read note 2.txt"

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
copy "/workspace/files/note 2.txt" "$work/note.txt"
[[ $(as_root stat -c '%U %a' "/workspace/files/note 2.txt") == "root 444" ]] || fail "a repeated copy is not read-only"

# Nothing lands outside /workspace/files.
if copy /etc/passwd "$work/note.txt" 2>/dev/null; then fail "copy.sh wrote outside /workspace/files"; fi
if copy /workspace/files/../x "$work/note.txt" 2>/dev/null; then fail "copy.sh followed .. out of /workspace/files"; fi

echo "files: ok"
