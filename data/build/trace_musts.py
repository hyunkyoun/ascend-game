"""Trace every missed must: where it was lost and why.

Usage (from the repo root):

    data/build/.venv/Scripts/python data/build/trace_musts.py                 # inactive categories
    data/build/.venv/Scripts/python data/build/trace_musts.py --only fish,trees
    data/build/.venv/Scripts/python data/build/trace_musts.py --all           # every category with musts

Rebuilds each category from the SPARQL cache with drop tracing on, matches each missed must
(taken from ``data/out/report.md``, i.e. the engine matcher's verdict) against

1. the trace log (a record or alias that was dropped, and by which filter),
2. the raw records before filtering,
3. Wikidata (items labelled with the must, whether they match the category's membership
   pattern without the sitelinks floor, their sitelinks and P31/P279 classes), and
4. WordNet (the must's noun senses, whether one sits under the category's synsets).

Writes ``data/out/musts-trace.md``: one row per missed must with a cause.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from typing import Any

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_bank as bb  # noqa: E402
from sources import wikidata as wd  # noqa: E402
from sources import wordnet as wnet  # noqa: E402
from textutil import normalize_key, singular_of  # noqa: E402

ROW_RE = re.compile(r"^\| ([a-z0-9-]+)( \*\*\(inactive\)\*\*)? \| (\d+) \| (.*) \|$")


def missed_from_report(path: Path) -> dict[str, tuple[bool, list[str]]]:
    """{category: (inactive, [missed musts])} from the report's musts table."""
    out: dict[str, tuple[bool, list[str]]] = {}
    in_table = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("## Musts"):
            in_table = True
            continue
        if in_table and line.startswith("## "):
            break
        m = ROW_RE.match(line) if in_table else None
        if m:
            missed = [x.strip() for x in m.group(4).split(",") if x.strip()]
            out[m.group(1)] = (bool(m.group(2)), missed)
    return out


def keys_for(text: str) -> set[str]:
    keys = {normalize_key(text)}
    singular = singular_of(text)
    if singular:
        keys.add(normalize_key(singular))
    return {k for k in keys if k}


def lookup_any(client: wd.SparqlClient, names: list[str], min_sitelinks: int = 3
               ) -> dict[str, list[tuple[str, int]]]:
    """Items whose en/mul label or alias equals a name, any class (brands and chains included)."""
    by_literal: dict[str, set[str]] = {}
    for name in names:
        for variant in wd._literal_variants(name):
            by_literal.setdefault(variant, set()).add(name)
    found: dict[str, dict[str, int]] = {}
    literals = sorted(by_literal)
    for pred in ("rdfs:label", "skos:altLabel"):
        for start in range(0, len(literals), 150):
            values = " ".join(wd._sparql_string(v, lang) for v in literals[start:start + 150]
                              for lang in wd.LABEL_LANGS)
            rows = client.query(f"""
SELECT ?s ?item ?sl WHERE {{
  VALUES ?s {{ {values} }}
  ?item {pred} ?s .
  ?item wikibase:sitelinks ?sl . FILTER(?sl >= {min_sitelinks})
}}""")
            for r in rows:
                for name in by_literal.get(r["s"], ()):
                    found.setdefault(name, {})[wd.qid_of(r["item"])] = int(float(r["sl"]))
    return {n: sorted(h.items(), key=lambda kv: (-kv[1], kv[0])) for n, h in found.items()}


def wikidata_facts(client: wd.SparqlClient, names: list[str]
                   ) -> tuple[dict[str, list[tuple[str, int]]], dict[str, str], dict[str, str]]:
    """(label hits, qid -> classes text, qid -> en label) for all names at once."""
    hits = lookup_any(client, names)
    qids = sorted({q for h in hits.values() for q, _ in h[:3]}, key=bb._qid_sort)
    classes: dict[str, str] = {}
    labels: dict[str, str] = {}
    acc: dict[str, list[str]] = {}
    for start in range(0, len(qids), 200):
        values = " ".join(f"wd:{q}" for q in qids[start:start + 200])
        rows = client.query(f"""
SELECT ?item ?p ?c ?cl ?il WHERE {{
  VALUES ?item {{ {values} }}
  OPTIONAL {{ ?item rdfs:label ?il FILTER(lang(?il) = "en") }}
  OPTIONAL {{ VALUES ?p {{ wdt:P31 wdt:P279 }} ?item ?p ?c .
             OPTIONAL {{ ?c rdfs:label ?cl FILTER(lang(?cl) = "en") }} }}
}}""")
        for r in rows:
            q = wd.qid_of(r["item"])
            if r.get("il"):
                labels[q] = r["il"]
            if r.get("c"):
                prop = "P31" if r.get("p", "").endswith("P31") else "P279"
                acc.setdefault(q, []).append(f"{prop}:{r.get('cl') or wd.qid_of(r['c'])}")
    classes = {q: ", ".join(sorted(set(v))[:6]) for q, v in acc.items()}
    return hits, classes, labels


def membership(client: wd.SparqlClient, src: dict[str, Any] | None, qids: list[str]) -> dict[str, bool]:
    """Which of these items match the category's pattern (ignoring its sitelinks floor)."""
    if not src or not qids:
        return {}
    values = " ".join(f"wd:{q}" for q in qids)
    rows = client.query(f"SELECT DISTINCT ?item WHERE {{ VALUES ?item {{ {values} }}\n  "
                        f"{wd.membership_pattern(src)}\n}}")
    ok = {wd.qid_of(r["item"]) for r in rows}
    return {q: q in ok for q in qids}


def wordnet_facts(cat: dict[str, Any], must: str) -> str:
    src = cat.get("wordnet")
    wn = wnet._wn()
    senses = wn.synsets(must.replace(" ", "_"), pos="n")
    if not senses:
        return "WordNet: no noun sense"
    parts = []
    in_cl = wnet.in_closure(src["synset"], must) if src else None
    for i, s in enumerate(senses[:4]):
        mark = "*" if s.name() == in_cl else ""
        parts.append(f"{s.name()}{mark} ({s.lexname()[5:]}, first lemma {s.lemma_names()[0]})")
    head = f"WordNet in closure: {in_cl}" if src else "WordNet (not a source)"
    return f"{head}; senses: " + "; ".join(parts)


def classify(found_log: list[tuple], raw_hit: dict | None, item_hit: dict | None, top: list[tuple[str, int]],
             member: dict[str, bool], wn_line: str, cat: dict[str, Any]) -> str:
    if item_hit:
        return f"present as {item_hit['name']} ({item_hit['id']}): engine/normalize mismatch"
    if found_log:
        return "dropped: " + found_log[0][0]
    if raw_hit:
        return f"in raw as {raw_hit['label']} ({raw_hit['id']}) but lost without a logged reason"
    src = cat.get("wikidata")
    if top and src:
        main_q = top[0][0]
        if member.get(main_q):
            return "Wikidata member, but below the category's min_sitelinks"
        if any(member.get(q) for q, _ in top):
            return "Wikidata: main item not a member (only a minor same-name item is)"
        return "Wikidata item exists but is not a member of the query"
    if cat.get("wordnet"):
        if "WordNet in closure: None" in wn_line:
            return "WordNet sense not under the category's synsets" + (" (Wikidata item exists, not a source)"
                                                                       if top else "")
        if "no noun sense" in wn_line:
            return "not in WordNet" + (" (Wikidata item exists, not a source)" if top else "")
        return "in WordNet closure but no record"
    return "not found in the category's sources" + (" (Wikidata item exists)" if top else "")


def trace_local(cat: dict[str, Any], defaults: dict[str, Any], client: wd.SparqlClient,
                overrides: bb.Overrides, missed: list[str]) -> dict[str, dict[str, Any]]:
    """Rebuild the category with tracing (cached queries) and locate each missed must locally."""
    build = bb.build_category(cat, defaults, client, overrides, trace=True)
    raw = [{"id": r["id"], "label": r["label"], "names": [r["label"], *r["aliases_raw"]],
            "sitelinks": r["sitelinks"]} for r in build.records]
    items = build.finish()
    per_must: dict[str, dict[str, Any]] = {}
    for must in missed:
        keys = keys_for(must)
        log = [e for e in build.trace_log or [] if normalize_key(e[2]) in keys]
        raw_hit = next((r for r in raw if any(normalize_key(n) in keys for n in r["names"])), None)
        item_hit = next((it for it in items
                         if normalize_key(it["name"]) in keys or any(normalize_key(a) in keys for a in it["aliases"])),
                        None)
        near = [it["name"] for it in items
                if any(k and re.search(rf"\b{re.escape(k)}\b", normalize_key(it["name"])) for k in keys)][:4]
        per_must[must] = {"log": log, "raw": raw_hit, "item": item_hit, "near": near,
                          "unresolved": not log and not raw_hit and not item_hit}
    return per_must


def trace_rows(cat: dict[str, Any], per_must: dict[str, dict[str, Any]], hits, classes, labels,
               member: dict[str, bool]) -> list[dict[str, str]]:
    src = cat.get("wikidata")
    rows = []
    for must, info in per_must.items():
        wd_line, wd_member = "", None
        if info["unresolved"]:
            top = hits.get(must, [])[:3]
            if top:
                bits = []
                for q, sl in top:
                    m = member.get(q)
                    tag = "" if m is None else (" member" if m else " not-member")
                    bits.append(f"{q} {labels.get(q, '')!s} sl={sl}{tag} [{classes.get(q, '')}]")
                wd_line = "; ".join(bits)
                if src:
                    wd_member = any(member.get(q) for q, _ in top)
            else:
                wd_line = "no Wikidata label/alias match with >= 3 sitelinks"
        wn_line = wordnet_facts(cat, must) if info["unresolved"] else ""
        log_text = "; ".join(f"{e[0]} [{e[1]} {e[2]!r} sl={e[3]}]" for e in info["log"][:3])
        rows.append({
            "category": cat["id"],
            "must": must,
            "cause": classify(info["log"], info["raw"], info["item"], hits.get(must, [])[:3] if info["unresolved"] else [],
                              member, wn_line, cat),
            "detail": " | ".join(x for x in [
                log_text,
                f"raw: {info['raw']['id']} {info['raw']['label']!r} sl={info['raw']['sitelinks']}" if info["raw"] else "",
                f"near: {', '.join(info['near'])}" if info["near"] else "",
                f"WD: {wd_line}" if wd_line else "",
                wn_line,
            ] if x),
        })
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--report", default=str(bb.OUT_DIR / "report.md"))
    parser.add_argument("--out", default=str(bb.OUT_DIR / "musts-trace.md"))
    parser.add_argument("--only", help="comma-separated category ids")
    parser.add_argument("--all", action="store_true", help="every category with a miss, not only inactive ones")
    parser.add_argument("--endpoint", default="qlever")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args(argv)

    config = yaml.safe_load((bb.BUILD_DIR / "categories.yaml").read_text(encoding="utf-8"))
    cats = {c["id"]: c for c in config["categories"]}
    overrides = bb.Overrides.load(bb.BUILD_DIR / "overrides.yaml")
    missed = missed_from_report(Path(args.report))
    wanted = [c for c, (inactive, m) in sorted(missed.items()) if m and (args.all or inactive)]
    if args.only:
        wanted = [c for c in args.only.split(",") if c in missed]
    wnet.init(bb.CACHE_DIR / "nltk_data")
    client = wd.SparqlClient(bb.CACHE_DIR / "sparql", mode=args.endpoint, offline=args.offline, min_interval=2.0)
    local: dict[str, dict[str, dict[str, Any]]] = {}
    for n, cid in enumerate(wanted, 1):
        print(f"[{n}/{len(wanted)}] {cid}: {len(missed[cid][1])} missed", file=sys.stderr)
        local[cid] = trace_local(cats[cid], config.get("defaults", {}), client, overrides, missed[cid][1])
    names = sorted({m for per in local.values() for m, info in per.items() if info["unresolved"]})
    print(f"looking up {len(names)} unresolved musts in Wikidata", file=sys.stderr)
    hits, classes, labels = wikidata_facts(client, names)
    rows: list[dict[str, str]] = []
    for cid in wanted:
        qids = sorted({q for m, info in local[cid].items() if info["unresolved"] for q, _ in hits.get(m, [])[:3]},
                      key=bb._qid_sort)
        member = membership(client, cats[cid].get("wikidata"), qids)
        rows.extend(trace_rows(cats[cid], local[cid], hits, classes, labels, member))

    lines = ["# Musts trace", "",
             "Generated by `data/build/trace_musts.py` from the musts table in `data/out/report.md`. "
             "One row per missed must: the first filter that dropped it, or where it is in Wikidata/WordNet.",
             "", f"{len(rows)} missed musts in {len(wanted)} categories.", "", "## Causes", ""]
    summary: dict[str, int] = {}
    for r in rows:
        bucket = re.sub(r" \(.*|\d+$| \[.*", "", r["cause"]).strip()
        summary[bucket] = summary.get(bucket, 0) + 1
    lines += ["| cause | misses |", "|---|---:|"]
    lines += [f"| {k} | {v} |" for k, v in sorted(summary.items(), key=lambda kv: -kv[1])]
    lines += ["", "## Misses", "", "| category | must | cause | detail |", "|---|---|---|---|"]
    for r in rows:
        detail = r["detail"].replace("|", "/")
        lines.append(f"| {r['category']} | {r['must']} | {r['cause'].replace('|', '/')} | {detail} |")
    Path(args.out).write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {args.out}: {len(rows)} rows", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
