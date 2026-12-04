#!/bin/bash
set -e
cd /workspace/preprocess/research/platform-domain
R=/workspace/preprocess/research/platform-domain/results/baseline; mkdir -p $R
ORG=org_cmp_$(date +%s)
for N in 50 300 2000; do
  bun bench/baseline.ts $ORG $N > $R/baseline-$N.json
done
# The Domain path again, same session, for a side-by-side.
bun bench/storage.ts ${ORG}_d 300 > $R/domain-300.json
bun bench/storage.ts ${ORG}_d 2000 > $R/domain-2000.json
echo done
