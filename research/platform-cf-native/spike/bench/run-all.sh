#!/usr/bin/env bash
# Runs every benchmark one after another against `wrangler dev` on :8799.
set -euo pipefail
cd "$(dirname "$0")/.."
run() { echo "== $*" >&2; env "$@"; }
run node bench/apply-bench.mjs
run ROWS=30000 SOCKETS=20 node bench/latency.mjs
run ROWS=10000 SOCKETS=200 node bench/latency.mjs
run N=10000 CONC=50 node bench/burst.mjs
run SIZES=10000,50000,100000 node --max-old-space-size=12288 bench/sync.mjs
run SIZES=1000000 node --max-old-space-size=12288 bench/sync.mjs
