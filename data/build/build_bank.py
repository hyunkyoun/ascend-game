"""Build the Ascend category bank from Wikidata and WordNet.

Usage (from the repo root):

    data/build/.venv/Scripts/python data/build/build_bank.py            # full build
    data/build/.venv/Scripts/python data/build/build_bank.py --only countries,us-states
    data/build/.venv/Scripts/python data/build/build_bank.py --offline  # cache only

Reads ``data/build/categories.yaml`` (and optional ``data/candidates/<id>.txt``) and writes:

* ``data/out/categories.json``   CategoryMeta[] (sorted by id)
* ``data/out/lists/<id>.json``   Item[] for each category (sorted by name, one item per line)
* ``data/out/report.md``         counts, dropped categories, field coverage, rejected candidates

The build is resumable: every SPARQL response is cached in ``data/build/.cache/sparql``, so an
interrupted run picks up where it stopped. With ``--only`` the other categories' previous outputs
are kept and the index/report are regenerated from all list files on disk.

Popularity
----------
``popularity = clamp01((ln(1+s) - ln(1+lo)) / (ln(1+hi) - ln(1+lo)))`` where ``s`` is the item's
sitelink count, ``lo`` the smallest positive count in the category and ``hi`` its 95th percentile
(so one runaway outlier doesn't squash everyone else). WordNet-only items get the sitelinks of
the best non-misleading Wikidata item with the same English label, or 0.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))

from sources import wikidata as wd  # noqa: E402
from sources import wordnet as wnet  # noqa: E402
from textutil import (  # noqa: E402
    MAX_NAME_LEN,
    alias_ok,
    clean_label,
    display_case,
    is_typeable,
    normalize_key,
    person_alias_ok,
    plurals_for,
    singular_of,
)

BUILD_DIR = Path(__file__).resolve().parent
DATA_DIR = BUILD_DIR.parent
OUT_DIR = DATA_DIR / "out"
LISTS_DIR = OUT_DIR / "lists"
CANDIDATES_DIR = DATA_DIR / "candidates"
CACHE_DIR = BUILD_DIR / ".cache"

MIN_ITEMS = 40
FIELD_COVERAGE = 0.9
MAX_ALIASES = 15
CORE_KEYS = ("id", "name", "aliases", "plurals", "popularity", "qid")
NON_AXIS_FIELDS = set(CORE_KEYS)


# --------------------------------------------------------------------------- field helpers

def field_kind(name: str) -> tuple[str, str | None, float]:
    """(kind, dimension, target unit factor) for a field name, inferred from its suffix."""
    if name == "year" or name.endswith("_year"):
        return "year", None, 1.0
    if name.endswith("_km2"):
        return "quantity", "area", 1e6
    if name.endswith("_km"):
        return "quantity", "length", 1000.0
    if name.endswith("_m"):
        return "quantity", "length", 1.0
    return "number", None, 1.0


def tidy_number(value: float) -> float | int:
    """Ints stay ints; other values are rounded to 1 decimal (or 3 significant digits if small)."""
    if float(value).is_integer() and abs(value) < 1e15:
        return int(value)
    if abs(value) >= 10:
        return round(value, 1)
    return float(f"{value:.3g}")


def collect_fields(client: wd.SparqlClient, src: dict[str, Any], min_sl: int,
                   fields: dict[str, list[str]]) -> dict[str, dict[str, Any]]:
    """{field: {qid: value}} for every configured field of a Wikidata source."""
    out: dict[str, dict[str, Any]] = {}
    for fname, props in (fields or {}).items():
        props = props if isinstance(props, list) else [props]
        kind, dimension, factor = field_kind(fname)
        values: dict[str, Any] = {}
        if kind == "year":
            for qid, raw in wd.fetch_values(client, src, min_sl, props, literal=True).items():
                years = [y for y in (wd.parse_year(v) for v in raw) if y is not None]
                if years:
                    values[qid] = min(years)
        elif kind == "number":
            for qid, raw in wd.fetch_values(client, src, min_sl, props, literal=True).items():
                nums = []
                for v in raw:
                    try:
                        nums.append(float(v))
                    except ValueError:
                        pass
                if nums:
                    values[qid] = tidy_number(max(nums))
        else:
            for prop in props:
                for qid, quantities in wd.fetch_quantities(client, src, min_sl, prop).items():
                    if qid in values:
                        continue
                    converted = wd.convert_quantity(quantities, dimension or "", factor)
                    if converted is not None and converted > 0:
                        values[qid] = tidy_number(converted)
        out[fname] = values
    return out


# --------------------------------------------------------------------------- per-category build

class CategoryBuild:
    """Accumulates the records, counters and notes of one category build."""

    def __init__(self, cat: dict[str, Any], defaults: dict[str, Any]):
        self.cat = cat
        self.id: str = cat["id"]
        self.defaults = defaults
        self.records: list[dict[str, Any]] = []
        self.drops: Counter[str] = Counter()
        self.counts: Counter[str] = Counter()
        self.rejected_candidates: list[str] = []
        self.notes: list[str] = []

    # -- sources

    def add_wikidata(self, client: wd.SparqlClient, src: dict[str, Any], min_sl: int,
                     origin: str = "wikidata") -> None:
        members = wd.fetch_members(client, src, min_sl)
        self.counts[f"{origin}_raw"] += len(members)
        if not members:
            return
        fields = collect_fields(client, src, min_sl, self.cat.get("fields", {}))
        surnames: dict[str, list[str]] = {}
        if self.cat.get("person"):
            surnames = wd.fetch_label_values(client, src, min_sl, "P734")
        keep_taxon = bool(self.cat.get("keep_taxon_names"))
        existing = {r.get("qid") for r in self.records}
        for qid in sorted(members, key=_qid_sort):
            if qid in existing:
                continue
            m = members[qid]
            taxon_names = set(m.get("taxon_names", []))
            if taxon_names and not keep_taxon and origin != "candidate" and m["label"].lower() in taxon_names:
                self.drops["scientific name only"] += 1
                continue
            rec = {
                "id": qid,
                "qid": qid,
                "label": m["label"],
                "aliases_raw": list(m["aliases"]) + (
                    self._person_aliases(m["label"], surnames.get(qid, [])) if self.cat.get("person") else []),
                "sitelinks": m["sitelinks"],
                "common": m["label"] == m["label"].lower(),
                "taxon_names": taxon_names,
                "fields": {f: vals[qid] for f, vals in fields.items() if qid in vals},
                "origin": origin,
            }
            self.records.append(rec)

    def _person_aliases(self, label: str, surnames: list[str]) -> list[str]:
        """Surname aliases for people ("Picasso" for "Pablo Picasso")."""
        out = [s for s in surnames if s and s.lower() in label.lower()]
        words = clean_label(label).split()
        if len(words) >= 2 and not out:
            last = words[-1]
            # Skip ordinary nouns, so fictional names don't yield "Woman" (Wonder Woman) or "Mouse".
            if (last[:1].isupper() and len(last) > 3 and last.lower() not in {"jr.", "sr.", "iii", "ii"}
                    and not wnet.is_noun(last.lower())):
                out.append(last)
        return out

    def add_wordnet(self, src: dict[str, Any]) -> None:
        """Merge WordNet lemmas into matching records; add unmatched synsets as members if configured."""
        mode = src.get("mode", "members")
        wn_members = wnet.members(src["synset"], exclude=src.get("exclude"), max_depth=src.get("max_depth"),
                                  include_root=src.get("include_root", False),
                                  leaves_only=src.get("leaves_only", False))
        self.counts["wordnet_raw"] += len(wn_members)
        index = self._key_index()
        for member in wn_members:
            keys = [normalize_key(n) for n in member.names]
            hits = {index[k] for k in keys[:1] if k in index} or {index[k] for k in keys if k in index}
            if len(hits) == 1:
                rec = self.records[hits.pop()]
                rec["aliases_raw"].extend(member.names)
                rec.setdefault("synsets", []).append(member.synset)
                self.counts["wordnet_merged"] += 1
                continue
            if hits:
                self.drops["wordnet ambiguous merge"] += 1
                continue
            if mode != "members":
                continue
            rec = {
                "id": f"wn:{member.synset}",
                "qid": None,
                "label": member.names[0],
                "aliases_raw": member.names[1:],
                "sitelinks": 0,
                "common": member.common,
                "taxon_names": set(),
                "fields": {},
                "origin": "wordnet",
                "wn_count": member.count,
                "synsets": [member.synset],
            }
            idx = len(self.records)
            self.records.append(rec)
            for k in keys:
                index.setdefault(k, idx)
            self.counts["wordnet_added"] += 1

    def add_candidates(self, client: wd.SparqlClient) -> None:
        """Verify LLM-drafted candidates; only verified ones become (or enrich) items."""
        path = CANDIDATES_DIR / f"{self.id}.txt"
        if not path.exists():
            return
        names = []
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.split("#", 1)[0].strip()
            if line:
                names.append(line)
        names = list(dict.fromkeys(names))
        self.counts["candidates"] = len(names)
        index = self._key_index()
        pending = [n for n in names if normalize_key(n) not in index]
        self.counts["candidates_present"] = len(names) - len(pending)
        verified_qids: dict[str, str] = {}
        src = self.cat.get("wikidata")
        if pending and src:
            hits = wd.lookup_labels(client, pending, src, min_sitelinks=1, include_aliases=True)
            for name in pending:
                if hits.get(name):
                    verified_qids[name] = hits[name][0][0]
        still = [n for n in pending if n not in verified_qids]
        if verified_qids and src:
            qids = sorted(set(verified_qids.values()), key=_qid_sort)
            sub = {"where": "VALUES ?item { " + " ".join(f"wd:{q}" for q in qids) + " }",
                   "taxon_names": "taxon" in src}
            before = len(self.records)
            self.add_wikidata(client, sub, 1, origin="candidate")
            # A candidate that resolved to a taxon labelled with its scientific name ("Elephantidae")
            # is shown under the common name that was verified ("elephant").
            by_qid = {}
            for name, qid in verified_qids.items():
                by_qid.setdefault(qid, name)
            for rec in self.records[before:]:
                name = by_qid.get(rec["qid"])
                if name and rec["label"].lower() in rec["taxon_names"]:
                    rec["aliases_raw"].append(rec["label"])
                    rec["label"] = name
                    rec["common"] = name == name.lower()
            self.counts["candidates_verified_wikidata"] = len(self.records) - before
        wn_src = self.cat.get("wordnet")
        for name in still:
            synset = wnet.in_closure(wn_src["synset"], name) if wn_src else None
            owner = next((r for r in self.records if synset and synset in r.get("synsets", [])), None)
            if owner is not None:
                owner["aliases_raw"].append(name)  # same WordNet sense as an existing item
                self.counts["candidates_verified_wordnet"] += 1
            elif synset:
                self.records.append({
                    "id": f"wn:{synset}", "qid": None, "label": name, "aliases_raw": [],
                    "sitelinks": 0, "common": name == name.lower(), "taxon_names": set(),
                    "fields": {}, "origin": "candidate-wordnet", "synsets": [synset],
                })
                self.counts["candidates_verified_wordnet"] += 1
            else:
                self.rejected_candidates.append(name)

    def _key_index(self) -> dict[str, int]:
        index: dict[str, int] = {}
        for i, rec in enumerate(self.records):
            index.setdefault(normalize_key(rec["label"]), i)
        for i, rec in enumerate(self.records):
            for alias in rec["aliases_raw"]:
                index.setdefault(normalize_key(alias), i)
        return index

    def lookup_wordnet_popularity(self, client: wd.SparqlClient) -> None:
        """Give WordNet-only records the sitelinks of a same-label Wikidata item (best effort)."""
        targets = [r for r in self.records if r["qid"] is None]
        if not targets:
            return
        names = sorted({clean_label(r["label"]) for r in targets})
        hits = wd.lookup_labels(client, names, None, min_sitelinks=1)
        for rec in targets:
            found = hits.get(clean_label(rec["label"]))
            if found:
                rec["sitelinks"] = found[0][1]
                rec["lookup_qid"] = found[0][0]
        wn_src = self.cat.get("wordnet") or {}
        floor = int(wn_src.get("min_sitelinks", 0))
        if floor:
            before = len(self.records)
            self.records = [r for r in self.records if r["origin"] != "wordnet" or r["sitelinks"] >= floor]
            self.drops["wordnet below min_sitelinks"] += before - len(self.records)

    # -- finishing

    def finish(self) -> list[dict[str, Any]]:
        """Filter, dedupe, alias-clean, pluralize and score popularity. Returns Item dicts."""
        plural_mode = self.cat.get("plurals", "auto")
        irregular = wnet.irregular_plurals()
        prepared = []
        for rec in self.records:
            name = display_case(clean_label(rec["label"]))
            if not name or not is_typeable(name):
                self.drops["untypeable name"] += 1
                continue
            if len(name) > MAX_NAME_LEN:
                self.drops["name too long"] += 1
                continue
            if self.cat.get("require"):
                if any(f not in rec["fields"] for f in self.cat["require"]):
                    self.drops["missing required field"] += 1
                    continue
            rec["name"] = name
            prepared.append(rec)

        # Popular items claim names first, so collisions drop the obscure duplicate.
        prepared.sort(key=lambda r: (-r["sitelinks"], r["origin"] != "wikidata", _qid_sort(r["id"])))
        claimed: dict[str, int] = {}
        kept = []
        for rec in prepared:
            key = normalize_key(rec["name"])
            if not key or key in claimed:
                self.drops["duplicate name"] += 1
                continue
            claimed[key] = id(rec)
            kept.append(rec)
        person = bool(self.cat.get("person"))
        max_aliases = 8 if person else MAX_ALIASES
        all_taxa = set().union(*(r["taxon_names"] for r in kept)) if kept else set()
        for rec in kept:
            aliases: list[str] = []
            rec["plural_aliases"] = []
            raw = [display_case(clean_label(a)) for a in rec["aliases_raw"]]
            raw = list(dict.fromkeys(a for a in raw if a))
            own_keys = {normalize_key(rec["name"])} | {normalize_key(a) for a in raw}
            if person:
                # Most useful first: names sharing a word with the canonical name, then shorter ones.
                name_words = {w.lower() for w in rec["name"].split()}
                raw.sort(key=lambda a: (not (name_words & {w.lower() for w in a.split()}), len(a.split()), len(a)))
            for alias in raw:
                if not alias_ok(alias, rec["name"], raw, all_taxa):
                    continue
                if person and not person_alias_ok(alias, rec["name"]):
                    continue
                singular = singular_of(alias)
                if singular and normalize_key(singular) in own_keys and normalize_key(singular) != normalize_key(alias):
                    rec["plural_aliases"].append(alias)  # "Mutts" next to "Mutt": a plural, not an alias
                    continue
                key = normalize_key(alias)
                owner = claimed.get(key)
                if owner is not None and owner != id(rec):
                    continue
                if owner is None:
                    claimed[key] = id(rec)
                if alias not in aliases and normalize_key(alias) != normalize_key(rec["name"]):
                    aliases.append(alias)
                if len(aliases) >= max_aliases:
                    break
            # Keep only one spelling per matcher key.
            seen_keys = {normalize_key(rec["name"])}
            rec["aliases"] = []
            for alias in aliases:
                k = normalize_key(alias)
                if k not in seen_keys:
                    seen_keys.add(k)
                    rec["aliases"].append(alias)

        for rec in kept:
            pluralize = plural_mode == "always" or (plural_mode == "auto" and rec["common"])
            plurals: list[str] = []
            own = {normalize_key(rec["name"])} | {normalize_key(a) for a in rec["aliases"]}
            generated = []
            if pluralize:
                generated = [p for form in [rec["name"], *rec["aliases"]]
                             for p in plurals_for(form, irregular, known_word=wnet.is_noun)]
            for plural in [*rec["plural_aliases"], *generated]:
                key = normalize_key(plural)
                owner = claimed.get(key)
                if key in own or (owner is not None and owner != id(rec)):
                    continue
                if plural not in plurals and is_typeable(plural):
                    plurals.append(plural)
            rec["plurals"] = plurals

        _assign_popularity(kept)
        items = [_to_item(rec) for rec in kept]
        items.sort(key=lambda it: (normalize_key(it["name"]), it["name"], it["id"]))
        return items


def _qid_sort(value: str) -> tuple[int, str]:
    m = re.fullmatch(r"Q(\d+)", value or "")
    return (int(m.group(1)), "") if m else (sys.maxsize, value or "")


def _assign_popularity(records: list[dict[str, Any]]) -> None:
    positive = sorted(r["sitelinks"] for r in records if r["sitelinks"] > 0)
    if not positive:
        for r in records:
            r["popularity"] = 0.0
        return
    lo = positive[0]
    hi = positive[min(len(positive) - 1, int(math.floor(0.95 * (len(positive) - 1))))]
    span = math.log1p(hi) - math.log1p(lo)
    for r in records:
        s = r["sitelinks"]
        if s <= 0:
            r["popularity"] = 0.0
        elif span <= 0:
            r["popularity"] = 1.0
        else:
            r["popularity"] = round(min(1.0, max(0.0, (math.log1p(s) - math.log1p(lo)) / span)), 3)


def _to_item(rec: dict[str, Any]) -> dict[str, Any]:
    item: dict[str, Any] = {"id": rec["id"], "name": rec["name"], "aliases": rec["aliases"]}
    if rec["plurals"]:
        item["plurals"] = rec["plurals"]
    item["popularity"] = rec["popularity"]
    if rec["qid"]:
        item["qid"] = rec["qid"]
    for fname in sorted(rec["fields"]):
        item[fname] = rec["fields"][fname]
    return item


def build_category(cat: dict[str, Any], defaults: dict[str, Any], client: wd.SparqlClient) -> CategoryBuild:
    """Run every configured source for one category definition."""
    build = CategoryBuild(cat, defaults)
    src = cat.get("wikidata")
    if src:
        min_sl = int(src.get("min_sitelinks", defaults.get("min_sitelinks", 10)))
        build.add_wikidata(client, src, min_sl)
    if cat.get("wordnet"):
        build.add_wordnet(cat["wordnet"])
    build.add_candidates(client)
    build.lookup_wordnet_popularity(client)
    return build


# --------------------------------------------------------------------------- outputs

def write_list(path: Path, items: list[dict[str, Any]]) -> None:
    """One item per line: compact yet diff-friendly."""
    lines = [json.dumps(it, ensure_ascii=False, separators=(",", ":")) for it in items]
    path.write_text("[\n" + ",\n".join(lines) + "\n]\n", encoding="utf-8", newline="\n")


def field_coverage(items: list[dict[str, Any]]) -> dict[str, float]:
    counts: Counter[str] = Counter()
    for it in items:
        for key in it:
            if key not in NON_AXIS_FIELDS:
                counts[key] += 1
    return {k: counts[k] / len(items) for k in sorted(counts)} if items else {}


def category_meta(cat: dict[str, Any], items: list[dict[str, Any]]) -> dict[str, Any]:
    coverage = field_coverage(items)
    return {
        "id": cat["id"],
        "name": cat["name"],
        "item_count": len(items),
        "available_fields": sorted(f for f, c in coverage.items() if c >= FIELD_COVERAGE),
        "tags": list(cat.get("tags", [])),
    }


def write_report(path: Path, rows: list[dict[str, Any]], dropped: list[dict[str, Any]],
                 failed: list[dict[str, Any]], client_stats: dict[str, Any], metas: list[dict[str, Any]]) -> None:
    total_items = sum(m["item_count"] for m in metas)
    lines = [
        "# Category bank build report",
        "",
        "Generated by `data/build/build_bank.py`. Do not edit by hand.",
        "",
        f"- Categories in output: **{len(metas)}**",
        f"- Items in output: **{total_items}**",
        f"- Categories with `year` (Newer axis): **{sum('year' in m['available_fields'] for m in metas)}**",
        f"- Dropped (< {MIN_ITEMS} items after filtering): {len(dropped)}",
        f"- Failed to build this run: {len(failed)}",
        f"- SPARQL endpoints used this run: {', '.join(sorted(client_stats.get('endpoints_used', []))) or 'cache only'}",
        "",
        "## Categories",
        "",
        "| id | items | fields (>=90%) | other field coverage | wikidata raw | wordnet raw / merged / added | drops |",
        "|---|---:|---|---|---:|---|---|",
    ]
    by_id = {r["id"]: r for r in rows}
    for meta in metas:
        r = by_id.get(meta["id"], {})
        cov = r.get("coverage", {})
        others = ", ".join(f"{k} {v:.0%}" for k, v in cov.items() if k not in meta["available_fields"]) or ""
        counts = r.get("counts", {})
        drops = ", ".join(f"{k}: {v}" for k, v in sorted(r.get("drops", {}).items())) or ""
        wn_info = ""
        if counts.get("wordnet_raw"):
            wn_info = f"{counts.get('wordnet_raw', 0)} / {counts.get('wordnet_merged', 0)} / {counts.get('wordnet_added', 0)}"
        lines.append(
            f"| {meta['id']} | {meta['item_count']} | {', '.join(meta['available_fields'])} | {others} | "
            f"{counts.get('wikidata_raw', '')} | {wn_info} | {drops} |"
        )
    lines += ["", "## Dropped categories", ""]
    if dropped:
        lines += [f"- `{d['id']}`: {d['count']} items after filtering" for d in dropped]
    else:
        lines.append("None.")
    lines += ["", "## Failed categories", ""]
    lines += [f"- `{f['id']}`: {f['error']}" for f in failed] or ["None."]
    lines += ["", "## Candidate lists (data/candidates)", ""]
    any_candidates = False
    for r in rows:
        counts = r.get("counts", {})
        if not counts.get("candidates"):
            continue
        any_candidates = True
        lines.append(
            f"- `{r['id']}`: {counts['candidates']} candidates, {counts.get('candidates_present', 0)} already present, "
            f"{counts.get('candidates_verified_wikidata', 0)} verified via Wikidata, "
            f"{counts.get('candidates_verified_wordnet', 0)} via WordNet, {len(r['rejected'])} rejected"
        )
        if r["rejected"]:
            lines.append(f"  - rejected (not added): {', '.join(sorted(r['rejected']))}")
    if not any_candidates:
        lines.append("None.")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")


# --------------------------------------------------------------------------- main

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", default=str(BUILD_DIR / "categories.yaml"))
    parser.add_argument("--only", help="comma-separated category ids to (re)build")
    parser.add_argument("--endpoint", default="auto", help="auto | wdqs | qlever | <url> (default auto)")
    parser.add_argument("--offline", action="store_true", help="use cached responses only")
    parser.add_argument("--min-interval", type=float, default=1.5, help="seconds between requests")
    args = parser.parse_args(argv)

    config = yaml.safe_load(Path(args.config).read_text(encoding="utf-8"))
    defaults = config.get("defaults", {})
    categories = config["categories"]
    ids = [c["id"] for c in categories]
    dupes = [i for i, n in Counter(ids).items() if n > 1]
    if dupes:
        raise SystemExit(f"duplicate category ids: {dupes}")

    wnet.init(CACHE_DIR / "nltk_data")
    client = wd.SparqlClient(CACHE_DIR / "sparql", mode=args.endpoint, offline=args.offline,
                             min_interval=args.min_interval)
    LISTS_DIR.mkdir(parents=True, exist_ok=True)

    only = set(args.only.split(",")) if args.only else None
    rows_path = OUT_DIR / ".build_rows.json"
    previous_rows = {}
    if rows_path.exists():
        previous_rows = {r["id"]: r for r in json.loads(rows_path.read_text(encoding="utf-8"))}

    rows: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []
    for n, cat in enumerate(categories, 1):
        if only and cat["id"] not in only:
            if cat["id"] in previous_rows:
                rows.append(previous_rows[cat["id"]])
            continue
        started = time.monotonic()
        try:
            build = build_category(cat, defaults, client)
            items = build.finish()
        except Exception as err:  # one broken definition must not stop the whole build
            if isinstance(err, KeyboardInterrupt):
                raise
            print(f"[{n}/{len(categories)}] {cat['id']}: FAILED {err}", file=sys.stderr)
            failed.append({"id": cat["id"], "error": str(err)[:200]})
            if cat["id"] in previous_rows:
                rows.append(previous_rows[cat["id"]])
            continue
        list_path = LISTS_DIR / f"{cat['id']}.json"
        row = {
            "id": cat["id"],
            "count": len(items),
            "counts": dict(build.counts),
            "drops": dict(build.drops),
            "coverage": field_coverage(items),
            "rejected": build.rejected_candidates,
        }
        rows.append(row)
        if len(items) >= MIN_ITEMS:
            write_list(list_path, items)
        elif list_path.exists():
            list_path.unlink()
        print(f"[{n}/{len(categories)}] {cat['id']}: {len(items)} items "
              f"({time.monotonic() - started:.1f}s)", file=sys.stderr)

    # Index and report from what is on disk, so partial (--only) runs stay consistent.
    metas, dropped = [], []
    row_by_id = {r["id"]: r for r in rows}
    for cat in sorted(categories, key=lambda c: c["id"]):
        list_path = LISTS_DIR / f"{cat['id']}.json"
        row = row_by_id.get(cat["id"])
        if row and row["count"] < MIN_ITEMS:
            dropped.append(row)
            continue
        if not list_path.exists():
            continue
        items = json.loads(list_path.read_text(encoding="utf-8"))
        metas.append(category_meta(cat, items))
    known = {c["id"] for c in categories}
    for stray in LISTS_DIR.glob("*.json"):
        if stray.stem not in known:
            stray.unlink()

    (OUT_DIR / "categories.json").write_text(
        json.dumps(metas, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    rows_path.write_text(json.dumps(sorted(rows, key=lambda r: r["id"]), ensure_ascii=False, indent=1) + "\n",
                         encoding="utf-8", newline="\n")
    write_report(OUT_DIR / "report.md", sorted(rows, key=lambda r: r["id"]), dropped, failed,
                 client.stats, metas)
    print(f"done: {len(metas)} categories, {sum(m['item_count'] for m in metas)} items, "
          f"{len(dropped)} dropped, {len(failed)} failed; requests={client.stats['requests']} "
          f"cache_hits={client.stats['cache_hits']}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
