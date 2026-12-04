#!/usr/bin/env bash
# Second batch: in-worker burst (sequential and concurrent), initial sync
# again (member and window snapshots now go through indexes), sizes and the
# audit batch.
set -euo pipefail
cd "$(dirname "$0")/.."
run() { echo "== $*" >&2; env "$@"; }
run node bench/burst-worker.mjs
run N=500 CONC=1,10 node bench/burst-worker.mjs
run SIZES=10000,50000,100000,1000000 node --max-old-space-size=12288 bench/sync.mjs
run node bench/sizes.mjs
run node bench/audit.mjs
