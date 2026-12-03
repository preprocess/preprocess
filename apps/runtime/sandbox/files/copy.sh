#!/usr/bin/env bash
# Copies the case's uploaded files into the sandbox, read-only (PRE-211). The
# runtime runs it as root before the first agent command, again after each
# wake and when files are added, with the files as one tar on stdin
# (case-files.ts tarStream). The sandbox user can read the copies but not
# change, replace, rename or delete them, nor add files beside them.
set -euo pipefail

dir=/workspace/files

# Whatever the agent left at the directory's path goes, and no link is
# followed.
if [[ -L $dir || (-e $dir && ! -d $dir) ]]; then rm -f "$dir"; fi
mkdir -p "$dir"
chown root:root "$dir"
chmod 0755 "$dir"

# Work inside the directory itself, so a rename or link the agent makes from
# here on can't redirect a write.
cd -P "$dir"
[[ $(pwd -P) == "$dir" && $(stat -c %u .) == 0 ]] ||
  { echo "files: $dir moved while it was being prepared" >&2; exit 2; }
umask 0222
tar -x --no-same-owner --no-same-permissions --unlink-first -f -
