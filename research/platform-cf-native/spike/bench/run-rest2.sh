#!/usr/bin/env bash
# Resume of run-rest.sh after the in-worker 10k burst and the 10k sync.
set -euo pipefail
cd "$(dirname "$0")/.."
run() { echo "== $*" >&2; env "$@"; }
run N=500 CONC=1,10 node bench/burst-worker.mjs
run SIZES=50000,100000,1000000 node --max-old-space-size=12288 bench/sync.mjs
run node bench/sizes.mjs
run node bench/audit.mjs
