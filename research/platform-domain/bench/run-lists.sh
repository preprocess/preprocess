#!/bin/bash
set -e
cd /workspace/preprocess/research/platform-domain
R=/workspace/preprocess/research/platform-domain/results/lists; mkdir -p $R
curl -s "http://localhost:1337/admin/seed?org=org_list&n=10000&from=0" > $R/seed-10k.json
bun bench/lists.ts org_list 30 > $R/lists-10k.json
for F in 10000 30000 50000 70000; do curl -s "http://localhost:1337/admin/seed?org=org_list&n=20000&from=$F" >> $R/seed-100k.json; echo >> $R/seed-100k.json; done
curl -s "http://localhost:1337/admin/seed?org=org_list&n=10000&from=90000" >> $R/seed-100k.json
curl -s "http://localhost:1337/admin/count?org=org_list" > $R/count-100k.json
bun bench/lists.ts org_list 30 > $R/lists-100k.json
echo done
