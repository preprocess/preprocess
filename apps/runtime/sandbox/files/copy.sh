#!/usr/bin/env bash
# Copies one of the case's uploaded files into the sandbox, read-only (PRE-211).
# The runtime runs it as root with the file's bytes on stdin and its path in
# /workspace/files as the only argument, before any agent command and again
# after each wake. The sandbox user can read the copy but not change, replace,
# rename or delete it, nor add files beside it.
set -euo pipefail

dir=/workspace/files
path=$1
[[ $(dirname "$path") == "$dir" ]] || { echo "files: $path is not in $dir" >&2; exit 2; }

# Whatever the agent left at these paths goes, and no link is followed.
if [[ -L $dir || (-e $dir && ! -d $dir) ]]; then rm -f "$dir"; fi
mkdir -p "$dir"
chown root:root "$dir"
chmod 0755 "$dir"
rm -rf "$path"
cat >"$path"
chmod 0444 "$path"
