import sqlite3, glob, os, sys, json
# Logical bytes (key + value) of every Durable Object of the model, by object and key prefix.
d, out = sys.argv[1], sys.argv[2]
snap = {}
for f in glob.glob(d + "/*.sqlite"):
    name = os.path.basename(f)
    if name == "metadata.sqlite": continue
    try:
        c = sqlite3.connect(f"file:{f}?mode=ro", uri=True)
        rows = c.execute("select key, length(key) + length(value) from _cf_KV").fetchall()
    except Exception as e:
        continue
    prefixes = {}
    for k, n in rows:
        p = k.split(":")[0] if ":" in k else k
        b = prefixes.setdefault(p, [0, 0]); b[0] += n; b[1] += 1
    size = os.path.getsize(f) + (os.path.getsize(f + "-wal") if os.path.exists(f + "-wal") else 0)
    snap[name] = {"bytes": sum(v[0] for v in prefixes.values()), "file": size, "prefixes": prefixes}
json.dump(snap, open(out, "w"))
print(len(snap), sum(v["bytes"] for v in snap.values()))
