#!/usr/bin/env bash
# Readies a directory's own changes for a save and prints the directory to back
# up. Under a layer, /<dir> is an overlay and the case's changes are its upper
# dir, which a backup can't read through the merged view. They are hardlinked
# into $ROOT/scratch/save/<dir>, with each whiteout as an empty .wh.<name> file
# and each opaque directory marked by a .wh..wh..opq file, since a backup keeps
# neither devices nor overlay xattrs; mount.sh turns them back. Without an
# overlay of /<dir> it prints /<dir>. Usage: save.sh <dir>
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"

dir=$1
upper=$ROOT/scratch/upper/$dir
if [[ ! -d $upper ]]; then
  echo "/$dir"
  exit 0
fi
out=$ROOT/scratch/save/$dir
rm -rf "$ROOT/scratch/save"
mkdir -p "$ROOT/scratch/save"
cp -al "$upper" "$out"
cd "$out"
while IFS= read -r -d '' path; do
  [[ $(stat -c %t:%T "$path") == 0:0 ]] || continue
  rm "$path"
  touch "${path%/*}/.wh.${path##*/}"
done < <(find . -type c -print0)
getfattr -R -h -d -e text \
  -m '^(trusted\.overlay|user\.overlay|user\.fuseoverlayfs)\.opaque$' . \
  2>/dev/null | awk '
    /^# file: / { path = substr($0, 9) }
    /\.opaque="y"$/ { print path }
  ' | while IFS= read -r path; do touch "$path/.wh..wh..opq"; done
echo "$out"
