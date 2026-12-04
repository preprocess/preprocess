import json, sys
# What one run added: new objects and grown ones, labelled by the keys they hold.
a, b = json.load(open(sys.argv[1])), json.load(open(sys.argv[2]))
def role(p):
    if "event" in p: return "aggregate"
    if "intake" in p: return "projection"
    if "from" in p and "entry" in p: return "stream"
    if "entry" in p or "in" in p: return "view"
    if "path" in p or "c" in p or "i" in p: return "directory"
    if "prog" in p or "run" in p: return "backfill"
    return "other"
out = {"newObjects": 0, "byRole": {}, "objects": []}
for k, v in b.items():
    before = a.get(k, {"bytes": 0, "prefixes": {}})
    delta = v["bytes"] - before["bytes"]
    if k not in a: out["newObjects"] += 1
    if delta == 0 and k in a: continue
    r = role(v["prefixes"])
    s = out["byRole"].setdefault(r, {"objects": 0, "newObjects": 0, "bytes": 0})
    s["objects"] += 1; s["bytes"] += delta; s["newObjects"] += 0 if k in a else 1
    if delta > 2000:
        out["objects"].append({"role": r, "bytes": delta, "prefixes": {p: c for p, c in v["prefixes"].items() if c[0] > 200}})
out["totalBytes"] = sum(s["bytes"] for s in out["byRole"].values())
print(json.dumps(out))
