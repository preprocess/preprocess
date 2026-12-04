#!/bin/bash
set -e
cd /workspace/preprocess/research/platform-domain
R=/workspace/preprocess/research/platform-domain/results/burst; mkdir -p $R
T=$(date +%s)
bun bench/burst.ts org_burst_d_$T 2000 50 > $R/domain-2000.json; cat $R/domain-2000.json
BASELINE=http://localhost:1338 bun bench/burst.ts org_burst_b_$T 2000 50 > $R/baseline-2000.json; cat $R/baseline-2000.json
BASELINE=http://localhost:1338 bun bench/burst.ts org_burst_b10k_$T 10000 50 > $R/baseline-10000.json; cat $R/baseline-10000.json
bun bench/burst.ts org_burst_d10k_$T 10000 50 > $R/domain-10000.json; cat $R/domain-10000.json
echo done
