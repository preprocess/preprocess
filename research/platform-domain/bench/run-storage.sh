#!/bin/bash
set -e
cd /workspace/preprocess/research/platform-domain
R=~/.capy/work/pd/results; mkdir -p $R
ORG=org_store_$(date +%s)
for N in 50 300 2000; do
  python3 -I bench/snap.py /workspace/preprocess/research/platform-domain/.alchemy/local/platformdomain-platformworker-ytpxbbe35vcwdfl46ckuzse6-Platform.Domain $R/before-$N.json
  bun bench/storage.ts $ORG $N > $R/storage-$N.json
  sleep 5
  python3 -I bench/snap.py /workspace/preprocess/research/platform-domain/.alchemy/local/platformdomain-platformworker-ytpxbbe35vcwdfl46ckuzse6-Platform.Domain $R/mid-$N.json
  sleep 5
  python3 -I bench/snap.py /workspace/preprocess/research/platform-domain/.alchemy/local/platformdomain-platformworker-ytpxbbe35vcwdfl46ckuzse6-Platform.Domain $R/after-$N.json
  python3 -I bench/diff.py $R/before-$N.json $R/after-$N.json > $R/diff-$N.json
  python3 -I bench/diff.py $R/mid-$N.json $R/after-$N.json > $R/settle-$N.json
done
echo done
