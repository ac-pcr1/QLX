#!/usr/bin/env python3
"""Compare a JSON route on two servers (a qlx-dev Node look server and this Rust one).
Usage: tools/diff-json.py <node-base-url> <rust-base-url> /api/look [more paths]
Prints every path that differs, one per line. Keys listed in IGNORE are skipped (clocks, ports)."""
import json, sys, urllib.request

IGNORE = {"version", "now", "started", "at", "uptime", "pid", "host", "ports"}

def get(base, path):
    try:
        with urllib.request.urlopen(base + path) as r:
            return json.load(r)
    except Exception as e:
        return {"__error__": str(e)}

def diff(a, b, p, out):
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(a.keys() | b.keys()):
            if k in IGNORE:
                continue
            if k not in b: out.append(f"MISSING {p}/{k}")
            elif k not in a: out.append(f"EXTRA   {p}/{k}")
            else: diff(a[k], b[k], f"{p}/{k}", out)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b): out.append(f"LEN     {p} node={len(a)} rust={len(b)}")
        for i, (x, y) in enumerate(zip(a, b)): diff(x, y, f"{p}[{i}]", out)
    elif a != b and not (isinstance(a, (int, float)) and isinstance(b, (int, float)) and abs(a - b) < 1e-9):
        out.append(f"DIFF    {p} node={json.dumps(a)[:50]} rust={json.dumps(b)[:50]}")

node, rust, *paths = sys.argv[1:]
bad = 0
for path in paths:
    out = []
    diff(get(node, path), get(rust, path), path, out)
    print(f"{path}: {'same' if not out else str(len(out)) + ' differences'}")
    for l in out[:60]: print("  " + l)
    bad += bool(out)
sys.exit(1 if bad else 0)
