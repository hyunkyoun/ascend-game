"""Build the Ascend category bank from Wikidata and WordNet.

Usage (from the repo root):

    data/build/.venv/Scripts/python data/build/build_bank.py            # full build
    data/build/.venv/Scripts/python data/build/build_bank.py --only countries,us-states
    data/build/.venv/Scripts/python data/build/build_bank.py --offline  # cache only
    data/build/.venv/Scripts/python data/build/build_bank.py --only fruits --refresh fruits

Reads ``data/build/categories.yaml``, ``data/build/overrides.yaml``, ``data/build/musts.yaml``
(and optional ``data/candidates/<id>.txt``) and writes:

* ``data/out/categories.json``   CategoryMeta[] (sorted by id), plus ``musts`` ("pass"/"fail")
                                 and ``active: false`` for categories that miss > 2 musts
* ``data/out/lists/<id>.json``   Item[] for each category (sorted by name, one item per line)
* ``data/out/report.md``         counts, dropped/inactive categories, musts, alias collisions

The build is resumable: every SPARQL response is cached in ``data/build/.cache/sparql``, so an
interrupted run picks up where it stopped (``--refresh <ids|all>`` refetches those categories).
With ``--only`` the other categories' previous outputs are kept and the index/report are
regenerated from all list files on disk.

At the end, ``scripts/bank-postbuild.ts`` runs the game engine itself over the output: it drops
explicit plurals the engine already derives by rule (only irregular plurals ship) and checks
every category's musts with the engine matcher.

Popularity (absolute)
---------------------
Every item stores its raw Wikidata ``sitelinks`` count. Popularity uses fixed global anchors,
so it means the same thing in every category::

    popularity = clamp01((ln(1+s) - ln(1+POP_LO)) / (ln(1+POP_HI) - ln(1+POP_LO)))

with ``POP_LO = 10`` and ``POP_HI = 200`` sitelinks. The engine's "well-known" threshold
(popularity >= 0.5) is therefore about 46 sitelinks everywhere: a big list of obscure items is no
longer "easy" just because its own top 5% are well known within the list. WordNet-only items
take ``s`` from the Wikidata item that carries their WordNet 3.1 synset id (P8814); failing
that, from a same-label item, but only when that synset is the label's primary WordNet sense
(so the "Empire" apple doesn't inherit the sitelinks of the political empire); failing that
``s = 0`` (popularity 0).

Everyday words are well known regardless of Wikipedia coverage: a WordNet-only item whose name
is a lowercase headword in its first or second concrete sense and that SemCor has seen in that
sense ("herring", "chisel", "tulip") gets ``s = max(s, 50)`` (popularity about 0.52), and no
category ``min_sitelinks`` floor drops it. Secondary lemmas are never promoted this way.
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import subprocess
import sys
import tempfile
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
    surname_variants,
)

BUILD_DIR = Path(__file__).resolve().parent
DATA_DIR = BUILD_DIR.parent
REPO_ROOT = DATA_DIR.parent
OUT_DIR = DATA_DIR / "out"
LISTS_DIR = OUT_DIR / "lists"
CANDIDATES_DIR = DATA_DIR / "candidates"
CACHE_DIR = BUILD_DIR / ".cache"

MIN_ITEMS = 40
FIELD_COVERAGE = 0.9
MAX_ALIASES = 15
MAX_PERSON_ALIASES = 8
MAX_MUSTS_MISSED = 2
POP_LO = 10  # sitelinks at popularity 0
POP_HI = 200  # sitelinks at popularity 1
WORDNET_COUNT_SITELINKS = 50  # stand-in sitelinks for unmapped WordNet words seen in SemCor (count >= 2)
# and for everyday words (see CategoryBuild.lookup_wordnet_popularity)
WELL_KNOWN_SITELINKS = 46  # popularity 0.5 with POP_LO/POP_HI
# Taxon ranks (P105) too broad to be an answer: class, subclass, superclass, phylum, subphylum,
# kingdom, superorder, magnorder. Dropped from taxon categories unless `keep_high_ranks: true`.
HIGH_TAXON_RANKS = {"Q37517", "Q5867051", "Q3504061", "Q38348", "Q1153785", "Q36732", "Q5868144", "Q6054237"}
CURRENT_YEAR = datetime.date.today().year
# Categories that collect subclasses (`kinds: subclasses|both`) can pull in whole class trees, so
# they keep at most this many items (most sitelinks first) unless they set `max_items`.
KINDS_MAX_ITEMS = 300
MIN_YEAR = -3500  # older years are removed (item kept) unless the category is `prehistory: true`
CORE_KEYS = ("id", "name", "aliases", "plurals", "popularity", "qid", "sitelinks")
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


# --------------------------------------------------------------------------- overrides

class Overrides:
    """Curated per-item fixes from overrides.yaml, applied at the end of each category build.

    ``items: {<QID or wn:synset>: {name, add_aliases, drop_aliases, drop, categories}}`` and
    ``allow_codes: [...]`` (abbreviations allowed through the code filter wherever they occur).
    An entry applies to every category containing the item unless ``categories`` restricts it.
    """

    def __init__(self, data: dict[str, Any] | None):
        data = data or {}
        self.items: dict[str, dict[str, Any]] = {str(k): v or {} for k, v in (data.get("items") or {}).items()}
        self.allow_codes = frozenset(normalize_key(c) for c in data.get("allow_codes") or [])
        self.used: set[str] = set()

    def get(self, item_id: str | None, category: str) -> dict[str, Any] | None:
        entry = self.items.get(item_id or "")
        if entry is None:
            return None
        cats = entry.get("categories")
        if cats and category not in cats:
            return None
        self.used.add(item_id or "")
        return entry

    @classmethod
    def load(cls, path: Path) -> "Overrides":
        if not path.exists():
            return cls(None)
        return cls(yaml.safe_load(path.read_text(encoding="utf-8")))


# --------------------------------------------------------------------------- per-category build

class CategoryBuild:
    """Accumulates the records, counters and notes of one category build."""

    def __init__(self, cat: dict[str, Any], defaults: dict[str, Any], overrides: Overrides | None = None):
        self.cat = cat
        self.id: str = cat["id"]
        self.defaults = defaults
        self.overrides = overrides or Overrides(None)
        self.records: list[dict[str, Any]] = []
        self.drops: Counter[str] = Counter()
        self.counts: Counter[str] = Counter()
        self.rejected_candidates: list[str] = []
        self.collisions: list[tuple[str, str, str]] = []  # (alias, wanted by, owned by)
        self.notes: list[str] = []
        # Set to a list to record every dropped record/alias (data/build/trace_musts.py uses it):
        # (reason, record id, text, sitelinks, other names of the record).
        self.trace_log: list[tuple[str, str, str, int, list[str]]] | None = None

    def _log(self, reason: str, rec: dict[str, Any] | None = None, text: str | None = None,
             sitelinks: int | None = None) -> None:
        if self.trace_log is None:
            return
        rid = (rec or {}).get("id") or ""
        label = text if text is not None else (rec or {}).get("label", "")
        sl = sitelinks if sitelinks is not None else int((rec or {}).get("sitelinks") or 0)
        names = [(rec or {}).get("label", ""), *((rec or {}).get("aliases_raw") or [])]
        self.trace_log.append((reason, rid, label, sl, names))

    # -- sources

    def add_wikidata(self, client: wd.SparqlClient, src: dict[str, Any], min_sl: int,
                     origin: str = "wikidata") -> None:
        members = wd.fetch_members(client, src, min_sl)
        self.counts[f"{origin}_raw"] += len(members)
        if not members:
            return
        fields = collect_fields(client, src, min_sl, self.cat.get("fields", {}))
        if self.cat.get("office"):
            # Office holders are ordered by when they took office, not by birth.
            fields["year"] = wd.fetch_term_starts(client, src, min_sl, list(self.cat["office"]))
        surnames: dict[str, list[str]] = {}
        if self.cat.get("person"):
            surnames = wd.fetch_label_values(client, src, min_sl, "P734")
        wn31: dict[str, list[str]] = {}
        if self.cat.get("wordnet"):
            wn31 = wd.fetch_values(client, src, min_sl, ["P8814"], literal=True)
        ranks: dict[str, list[str]] = {}
        if "taxon" in src and not self.cat.get("keep_high_ranks"):
            ranks = wd.fetch_values(client, src, min_sl, ["P105"])
        existing = {r.get("qid") for r in self.records}
        for qid in sorted(members, key=_qid_sort):
            if qid in existing:
                continue
            if set(ranks.get(qid, [])) & HIGH_TAXON_RANKS:
                self.drops["taxon rank class or above"] += 1  # "Bird" (Aves), "Mammal" (Mammalia)
                self._log("taxon rank class or above", {"id": qid, **members[qid]})
                continue
            m = members[qid]
            taxon_names = set(m.get("taxon_names", []))
            rec = {
                "id": qid,
                "qid": qid,
                "label": m["label"],
                "aliases_raw": list(m["aliases"]) + (
                    self._person_aliases(m["label"], surnames.get(qid, [])) if self.cat.get("person") else []),
                "sitelinks": m["sitelinks"],
                "common": m["label"] == m["label"].lower(),
                "taxon_names": taxon_names,
                # Label is only the scientific name; WordNet or a candidate may supply a common name.
                # Genus names that are ordinary English nouns ("Gorilla", "Triceratops") are fine,
                # as are all taxon names in `keep_taxon_names` categories (dinosaurs).
                "scientific_label": (bool(taxon_names) and m["label"].lower() in taxon_names
                                     and not self.cat.get("keep_taxon_names")
                                     and not (" " not in m["label"].strip()
                                              and wnet.is_common_noun(m["label"]))),
                "fields": {f: vals[qid] for f, vals in fields.items() if qid in vals},
                "origin": origin,
                "wn31": set(wn31.get(qid, [])),
            }
            if rec["scientific_label"]:
                common = _common_name(m["aliases"], taxon_names)
                if common:
                    # "Felidae" (aliases: cat, cat family, felid) is the answer "Cat".
                    rec["aliases_raw"].append(rec["label"])
                    rec["label"] = common
                    rec["common"] = common == common.lower()
                    rec["scientific_label"] = False
                    self.counts["taxon renamed to common name"] += 1
            self.records.append(rec)

    def _person_aliases(self, label: str, surnames: list[str]) -> list[str]:
        """Surname aliases for people: "Picasso" for "Pablo Picasso", and "Beethoven" as well as
        "van Beethoven" for "Ludwig van Beethoven" (P734 family names, particles stripped)."""
        lower = label.lower()
        out: list[str] = []
        for surname in surnames:
            if surname and surname.lower() in lower:
                out.extend(v for v in surname_variants(surname) if v.lower() in lower)
        words = clean_label(label).split()
        if len(words) >= 2 and not out:
            last = words[-1]
            # Skip ordinary nouns, so fictional names don't yield "Woman" (Wonder Woman) or "Mouse";
            # only lowercase WordNet lemmas count, so "Beethoven" or "Haydn" are still surnames.
            if (last[:1].isupper() and len(last) > 3 and last.lower() not in {"jr.", "sr.", "iii", "ii"}
                    and not wnet.is_common_noun(last.lower())):
                out.append(last)
        return list(dict.fromkeys(out))

    def _wordnet_aliases(self, member: wnet.WordNetMember) -> list[str]:
        """The synset's lemmas, minus secondary lemmas that head another synset (a different
        concept: "hedgehog" in the porcupine synset, "gold" in the amber colour synset)."""
        out = []
        keep_first = bool((self.cat.get("wordnet") or {}).get("keep_first_lemma"))
        # add_synsets are hand-picked for this category: their headword is the meaning here
        curated = set((self.cat.get("wordnet") or {}).get("add_synsets") or [])
        for i, name in enumerate(member.names):
            # Even the first lemma goes when its everyday sense is something else: kettle.n.04 is
            # "kettle, kettledrum, timpani", but a "kettle" is a pot, so the item is "Kettledrum"
            # (unless the category says its headwords are the point: orange, violet as colours).
            if i == 0 and (keep_first or member.synset in curated):
                out.append(name)
                continue
            if wnet.names_other_concept(name, member.synset) and (
                    i > 0 or not wnet.is_primary_sense(name, member.synset, max_rank=1)):
                self.drops["wordnet lemma naming another concept"] += 1
                self._log("wordnet lemma naming another concept", {"id": f"wn:{member.synset}", "label": name})
                continue
            out.append(name)
        return out

    def add_wordnet(self, src: dict[str, Any]) -> None:
        """Merge WordNet synsets into matching records; add unmatched synsets as members if configured.

        A synset merges into the record whose Wikidata item carries its WordNet 3.1 id (P8814);
        otherwise into the record whose name (or alias) equals the synset's FIRST lemma, unless
        that record is mapped to a different synset. Secondary lemmas never decide a merge.
        """
        mode = src.get("mode", "members")
        wn_members = wnet.members(src["synset"], exclude=src.get("exclude"), max_depth=src.get("max_depth"),
                                  include_root=src.get("include_root", False),
                                  leaves_only=src.get("leaves_only", False),
                                  instances=src.get("instances", True))
        # Synsets that belong to the category but sit elsewhere in WordNet (garlic is a
        # "flavorer", not a vegetable; the tomato is filed as a vegetable, not a fruit).
        seen = {m.synset for m in wn_members}
        for extra in src.get("add_synsets", []):
            for m in wnet.members(extra, include_root=True, max_depth=0):
                if m.synset not in seen:
                    wn_members.append(m)
                    seen.add(m.synset)
        self.counts["wordnet_raw"] += len(wn_members)
        index = self._key_index()
        by_wn31: dict[str, int] = {}
        for i, rec in enumerate(self.records):
            for w in rec.get("wn31", ()):
                by_wn31.setdefault(w, i)
        keep_first = bool(src.get("keep_first_lemma"))
        for member in wn_members:
            wid = wnet.wn31_id(member.synset)
            names = self._wordnet_aliases(member)
            hit = by_wn31.get(wid) if wid else None
            if hit is not None:
                self.counts["wordnet_merged_p8814"] += 1
            elif names and names[0] == member.names[0]:
                cand = index.get(normalize_key(names[0]))
                if cand is not None and not self.records[cand].get("wn31"):
                    hit = cand
                    self.counts["wordnet_merged_label"] += 1
            if hit is not None:
                rec = self.records[hit]
                if rec.get("scientific_label") and names:
                    # A taxon labelled "Erinaceus europaeus" is shown under WordNet's common name.
                    rec["aliases_raw"].append(rec["label"])
                    rec["label"] = names[0]
                    rec["common"] = member.common
                    rec["scientific_label"] = False
                rec["aliases_raw"].extend(names)
                rec.setdefault("synsets", []).append(member.synset)
                self.counts["wordnet_merged"] += 1
                continue
            if names and not keep_first:
                # Show the plain common name, not an ambiguous headword ("Okra", not "Gumbo").
                k = wnet.display_index(names, member.synset)
                if k:
                    names = [names[k]] + names[:k] + names[k + 1:]
            if mode != "members" or not names:
                self._log("wordnet synset not added (aliases-only mode)" if names
                          else "wordnet synset with no usable lemma",
                          {"id": f"wn:{member.synset}", "label": member.names[0], "aliases_raw": member.names[1:]})
                continue
            rec = {
                "id": f"wn:{member.synset}",
                "qid": None,
                "label": names[0],
                "aliases_raw": names[1:],
                "sitelinks": 0,
                "common": member.common,
                "taxon_names": set(),
                "scientific_label": False,
                "fields": {},
                "origin": "wordnet",
                "wn_count": member.count,
                "synsets": [member.synset],
                "wn31": {wid} if wid else set(),
            }
            idx = len(self.records)
            self.records.append(rec)
            index.setdefault(normalize_key(names[0]), idx)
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
        if src and not (src.get("class") or src.get("taxon") or src.get("where")):
            src = None  # only curated `add_items`: no membership pattern to verify against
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
                if name and (rec["scientific_label"] or rec["label"].lower() in rec["taxon_names"]):
                    rec["aliases_raw"].append(rec["label"])
                    rec["label"] = name
                    rec["common"] = name == name.lower()
                    rec["scientific_label"] = False
            self.counts["candidates_verified_wikidata"] = len(self.records) - before
        wn_src = self.cat.get("wordnet")
        lexnames = set(self.cat.get("candidate_lexnames") or [])
        for name in still:
            synset = wnet.in_closure(wn_src["synset"], name) if wn_src else None
            if synset is None and lexnames:
                # WordNet files many everyday members elsewhere (the rose is a shrub, not a
                # flower.n.01): a curated candidate also verifies if one of the word's first two
                # concrete senses has an allowed lexname ("noun.plant" for flowers).
                synset = wnet.concrete_sense_in(name, lexnames)
            owner = next((r for r in self.records if synset and synset in r.get("synsets", [])), None)
            if owner is not None:
                owner["aliases_raw"].append(name)  # same WordNet sense as an existing item
                self.counts["candidates_verified_wordnet"] += 1
            elif synset:
                wid = wnet.wn31_id(synset)
                self.records.append({
                    "id": f"wn:{synset}", "qid": None, "label": name, "aliases_raw": [],
                    "sitelinks": 0, "common": wnet.headword_is_lowercase(synset), "taxon_names": set(),
                    "scientific_label": False, "fields": {}, "origin": "candidate-wordnet",
                    "synsets": [synset], "wn31": {wid} if wid else set(),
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
        """Give WordNet-only records the sitelinks of their Wikidata item: the one carrying their
        WordNet 3.1 id (P8814), else a same-label item if the synset is the label's primary sense."""
        targets = [r for r in self.records if r["qid"] is None]
        if not targets:
            return
        for rec in targets:
            # Own synset first; then the plant/food/animal senses of the same headword
            # (garlic the food -> garlic the plant), which is where Wikidata puts P8814.
            rec["wn31_lookup"] = list(rec.get("wn31", ())) + [
                w for s in rec.get("synsets", []) for w in wnet.sibling_wn31_ids(s)]
        by_wid = wd.lookup_wordnet_ids(client, sorted({w for r in targets for w in r["wn31_lookup"]}))
        unresolved = []
        for rec in targets:
            found = [hit for w in rec["wn31_lookup"] for hit in by_wid.get(w, [])]
            if found:
                best = max(found, key=lambda kv: kv[1])
                rec["sitelinks"], rec["lookup_qid"] = best[1], best[0]
                self.counts["wordnet_popularity_p8814"] += 1
            label = clean_label(rec["label"])
            synsets = rec.get("synsets", [])
            # Everyday words ("herring", "tulip", "chisel": a lowercase headword in its first
            # sense, seen in SemCor or in WordNet compounds) are well known whatever Wikipedia
            # says. Opt-in per category (`everyday_words: true`): in broad WordNet trees
            # (container, fabric, herb) the same rule admits wagons, sails and lawn grasses.
            rec["everyday"] = bool(self.cat.get("everyday_words") and rec["common"] and synsets
                                   and wnet.is_everyday_word(label, synsets[0]))
            if rec["sitelinks"] >= WELL_KNOWN_SITELINKS:
                continue
            # Same-label lookup only for ordinary lowercase words in their first sense (or one that
            # is the same thing, birch the wood/tree): the busiest same-label item is that sense,
            # so a later sense would borrow another thing's fame ("Kiss" the cookie, "Aster" the
            # cell part, "Pin" the leg). Capitalized cultivar names ("Empire", "Delicious") would
            # hit unrelated items. P8814 often points at a stub (birch.n.02 -> a 12-sitelink item)
            # while the same-label item is the familiar one.
            if not rec["common"]:
                continue
            # The strict first-sense rule goes with `everyday_words` (the broad trees recovered in
            # fix3); other categories keep the original rule: the primary concrete sense, or any
            # plant, food or animal ("Anjou" the pear, "Ewe", "Tobacco", "Surgery" the room).
            if self.cat.get("everyday_words"):
                lookup = any(wnet.is_first_sense(label, s) for s in synsets)
            else:
                lookup = any(wnet.is_primary_sense(label, s) or wnet.is_natural(s) for s in synsets)
            if lookup:
                unresolved.append(rec)
        if unresolved:
            names = sorted({clean_label(r["label"]) for r in unresolved})
            hits = wd.lookup_labels(client, names, None, min_sitelinks=1)
            for rec in unresolved:
                found = hits.get(clean_label(rec["label"]))
                if found and found[0][1] > rec["sitelinks"]:
                    rec["sitelinks"], rec["lookup_qid"] = found[0][1], found[0][0]
                    self.counts["wordnet_popularity_label"] += 1
        wn_src = self.cat.get("wordnet") or {}
        floor = int(wn_src.get("min_sitelinks", 0))
        if floor:
            before = len(self.records)

            def below(r: dict[str, Any]) -> bool:
                # overrides.yaml `keep: true`: a curated member the floor must not drop
                entry = self.overrides.get(r["id"], self.id) or {}
                keep = entry.get("keep") or entry.get("sitelinks")
                return r["origin"] == "wordnet" and _effective_sitelinks(r) < floor and not keep
            for r in self.records:
                if below(r):
                    self._log(f"wordnet below min_sitelinks {floor}", r, sitelinks=_effective_sitelinks(r))
            self.records = [r for r in self.records if not below(r)]
            self.drops["wordnet below min_sitelinks"] += before - len(self.records)

    # -- finishing

    def _apply_overrides(self) -> None:
        kept = []
        for rec in self.records:
            entry = self.overrides.get(rec["id"], self.id) or self.overrides.get(rec.get("qid"), self.id)
            if entry is None:
                kept.append(rec)
                continue
            if entry.get("drop"):
                self.drops["dropped by overrides.yaml"] += 1
                self._log("dropped by overrides.yaml", rec)
                continue
            if entry.get("name") and entry["name"] != rec["label"]:
                rec["aliases_raw"].append(rec["label"])
                rec["label"] = entry["name"]
                rec["scientific_label"] = False
            if entry.get("sitelinks"):
                # A staple whose Wikidata item is a stub or missing (Turmeric, Spine, Kiss).
                rec["sitelinks"] = max(int(rec.get("sitelinks") or 0), int(entry["sitelinks"]))
            rec["forced_aliases"] = list(entry.get("add_aliases") or [])
            rec["dropped_alias_keys"] = {normalize_key(a) for a in entry.get("drop_aliases") or []}
            kept.append(rec)
        self.records = kept

    def max_items(self) -> int | None:
        """The category's item cap: `max_items`, or KINDS_MAX_ITEMS for subclass collections."""
        if self.cat.get("max_items"):
            return int(self.cat["max_items"])
        if (self.cat.get("wikidata") or {}).get("kinds", "instances") != "instances":
            return KINDS_MAX_ITEMS
        return None

    def _year_ok(self, rec: dict[str, Any]) -> bool:
        year = rec["fields"].get("year")
        if year is None:
            return True
        if year > CURRENT_YEAR:
            self.drops["future year"] += 1
            self._log("future year", rec)
            return False
        if year < MIN_YEAR and not self.cat.get("prehistory"):
            # An absurd/prehistoric date (copper, gold, the wheel) only spoils the Newer
            # axis: keep the item, drop its year. Items that need a year are dropped.
            if "year" in (self.cat.get("require") or []):
                self.drops["year before -3500"] += 1
                self._log("year before -3500", rec)
                return False
            del rec["fields"]["year"]
            self.drops["year before -3500 (year removed)"] += 1
        return True

    def finish(self) -> list[dict[str, Any]]:
        """Filter, dedupe, alias-clean, pluralize and score popularity. Returns Item dicts."""
        self._apply_overrides()
        plural_mode = self.cat.get("plurals", "auto")
        irregular = wnet.irregular_plurals()
        keep_taxon = bool(self.cat.get("keep_taxon_names"))
        prepared = []
        for rec in self.records:
            if rec.get("scientific_label") and not keep_taxon:
                self.drops["scientific name only"] += 1
                self._log("scientific name only", rec)
                continue
            name = display_case(clean_label(rec["label"]))
            if not name or not is_typeable(name):
                self.drops["untypeable name"] += 1
                self._log("untypeable name", rec)
                continue
            if len(name) > MAX_NAME_LEN:
                self.drops["name too long"] += 1
                self._log("name too long", rec)
                continue
            if self.cat.get("require"):
                if any(f not in rec["fields"] for f in self.cat["require"]):
                    self.drops["missing required field"] += 1
                    self._log("missing required field", rec)
                    continue
            if not self._year_ok(rec):
                continue
            rec["name"] = name
            prepared.append(rec)

        # Popular items claim names first, so collisions drop the obscure duplicate.
        prepared.sort(key=lambda r: (-_effective_sitelinks(r), r["origin"] != "wikidata", _qid_sort(r["id"])))
        claimed: dict[str, int] = {}
        names_by_owner: dict[int, str] = {}
        kept = []
        for rec in prepared:
            key = normalize_key(rec["name"])
            if not key or key in claimed:
                self.drops["duplicate name"] += 1
                self._log(f"duplicate name (kept {names_by_owner.get(claimed.get(key), '?')})", rec, rec["name"])
                continue
            claimed[key] = id(rec)
            names_by_owner[id(rec)] = rec["name"]
            kept.append(rec)
        # Hard cap (kept is already sorted by sitelinks): a widened query can't flood the bank.
        cap = self.max_items()
        if cap and len(kept) > cap:
            for rec in kept[cap:]:
                del claimed[normalize_key(rec["name"])]
                self._log(f"over max_items {cap}", rec, sitelinks=_effective_sitelinks(rec))
            self.drops[f"over max_items {cap}"] += len(kept) - cap
            kept = kept[:cap]
        affixes = self.cat.get("affix_aliases") or {}
        if affixes:
            # The short form must not be some other word: "Blue cheese" -> "Blue", "Quarter horse"
            # -> "Quarter", "Dundee cake" -> "Dundee" are refused; a short form WordNet knows only
            # as a member of the category ("Gouda", "Fuji", "Arabian") is fine.
            roots = list(affixes.get("synsets") or [])
            wn_root = (self.cat.get("wordnet") or {}).get("synset")
            roots += [wn_root] if isinstance(wn_root, str) else list(wn_root or [])
            for rec in kept:
                for short in affix_alias(rec["name"], affixes.get("prefixes", []), affixes.get("suffixes", [])):
                    if len(short.split()) < int(affixes.get("min_words", 1)):
                        self._log("affix alias too short for this category", rec, short)
                        continue
                    if not wnet.affix_short_form_ok(short, roots):
                        self._log("affix alias is another word", rec, short)
                        continue
                    rec["aliases_raw"].append(short)
                    self.counts["affix aliases"] += 1
        if self.cat.get("fictional"):
            # A family name shared by several characters ("Simpson") credits none of them.
            # A one-word alias that is an ordinary English word ("West" for Wally West, "Crazy",
            # "Incredible") is not a name players would type for the character.
            for rec in kept:
                bare = re.sub(r"^the\s+", "", rec["name"], flags=re.IGNORECASE).lower()
                # A surname stays even when it is a word too (Moody, Fudge, Black, Solo, Grievous).
                surname = rec["name"].split()[-1].lower() if len(rec["name"].split()) >= 2 else ""
                drop = [a for a in rec["aliases_raw"]
                        if " " not in a.strip() and a.strip().lower() not in (bare, surname)
                        and wnet.is_ordinary_word(a)]
                for alias in drop:
                    self._log("alias is an ordinary word", rec, alias)
                rec["aliases_raw"] = [a for a in rec["aliases_raw"] if a not in drop]
            shared = shared_family_names(kept)
            for rec in kept:
                drop = [a for a in rec["aliases_raw"] if normalize_key(a) in shared and shared[normalize_key(a)] is not rec]
                for alias in drop:
                    self._log("family name shared by several characters", rec, alias)
                rec["aliases_raw"] = [a for a in rec["aliases_raw"] if a not in drop]
            for key, owner in shared.items():
                if owner is not None and key not in {normalize_key(a) for a in owner["aliases_raw"]}:
                    owner["aliases_raw"].append(owner["name"].split()[-1])
                    self.counts["family-name aliases"] += 1
            for rec, given in given_name_aliases(kept):
                rec["aliases_raw"].append(given)
                self.counts["given-name aliases"] += 1
        # Curated aliases claim their keys before any harvested alias can.
        for rec in kept:
            for alias in rec.get("forced_aliases", []):
                key = normalize_key(alias)
                if key and key not in claimed:
                    claimed[key] = id(rec)
        person = bool(self.cat.get("person"))
        max_aliases = MAX_PERSON_ALIASES if person else MAX_ALIASES
        # The items that offer each one-word alias: a word of several names goes to the best known
        # of these, never to an item that doesn't take it ("Folk" stays on folk music).
        word_bearers: dict[str, list[dict[str, Any]]] = {}
        for r in kept:
            dropped = r.get("dropped_alias_keys", set())
            offered = {display_case(clean_label(a)).strip().lower() for a in r["aliases_raw"]}
            for w in offered:
                if w and " " not in w and normalize_key(w) not in dropped:
                    word_bearers.setdefault(w, []).append(r)
        all_taxa = set().union(*(r["taxon_names"] for r in kept)) if kept else set()
        for rec in kept:
            aliases: list[str] = []
            rec["plural_aliases"] = []
            dropped_keys = rec.get("dropped_alias_keys", set())
            raw = [display_case(clean_label(a)) for a in rec["aliases_raw"]]
            for a in raw:
                if a and normalize_key(a) in dropped_keys:
                    self._log("alias dropped by overrides.yaml", rec, a)
            raw = list(dict.fromkeys(a for a in raw if a and normalize_key(a) not in dropped_keys))
            own_keys = {normalize_key(rec["name"])} | {normalize_key(a) for a in raw}
            forced = [a for a in rec.get("forced_aliases", []) if claimed.get(normalize_key(a)) == id(rec)]
            candidates = []
            for alias in raw:
                if not person and own_name_word(alias, rec, word_bearers):
                    self._log("alias is an ordinary word of the item's own name", rec, alias)
                    continue
                if not alias_ok(alias, rec["name"], raw, all_taxa, self.overrides.allow_codes):
                    self._log(f"alias rejected by alias_ok (item {rec['name']})", rec, alias)
                    continue
                if person and not person_alias_ok(alias, rec["name"]):
                    self._log(f"alias rejected by person_alias_ok (item {rec['name']})", rec, alias)
                    continue
                singular = singular_of(alias)
                if singular and normalize_key(singular) in own_keys and normalize_key(singular) != normalize_key(alias):
                    rec["plural_aliases"].append(alias)  # "Mutts" next to "Mutt": a plural, not an alias
                    continue
                candidates.append(alias)
            # Rank by usefulness BEFORE applying the cap.
            name_words = {w.lower() for w in rec["name"].split()}
            candidates.sort(key=lambda a: _alias_rank(a, name_words, person))
            for alias in [*forced, *candidates]:
                key = normalize_key(alias)
                if not key or key == normalize_key(rec["name"]):
                    continue
                owner = claimed.get(key)
                if owner is not None and owner != id(rec):
                    self.collisions.append((alias, rec["name"], names_by_owner.get(owner, "?")))
                    self._log(f"alias collision (item {rec['name']}, kept by {names_by_owner.get(owner, '?')})",
                              rec, alias)
                    continue
                if owner is None:
                    claimed[key] = id(rec)
                if alias not in aliases:
                    aliases.append(alias)
                if len(aliases) >= max_aliases + len(forced):
                    if self.trace_log is not None:
                        rest = [*forced, *candidates]
                        for later in rest[rest.index(alias) + 1:]:
                            self._log(f"alias over cap (item {rec['name']})", rec, later)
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

        for rec in kept:
            rec["popularity"] = popularity_for(_effective_sitelinks(rec))
        items = [_to_item(rec) for rec in kept]
        items.sort(key=lambda it: (normalize_key(it["name"]), it["name"], it["id"]))
        return items


# Words that open a character's name without being a given name ("Principal Skinner").
_TITLE_WORDS = {"moff", "darth", "jedi", "emperor", "empress", "supreme", "grand", "admiral", "commander",
                "lieutenant", "colonel", "sergeant", "major", "senator", "chancellor", "governor", "nurse",
                "mr", "mrs", "ms", "miss", "dr", "doctor", "professor", "prof", "captain", "general",
                "lord", "lady", "sir", "dame", "king", "queen", "prince", "princess", "uncle", "aunt",
                "grampa", "grandpa", "grandma", "principal", "chief", "superintendent", "reverend",
                "father", "mother", "sister", "brother", "baby", "little", "big", "old", "young",
                "officer", "detective", "agent", "count", "baron", "duke", "master", "madame", "madam", "saint",
                "mister", "missus", "auntie", "nanny", "granny", "sheriff", "bishop", "pope", "deputy",
                "the", "st", "mayor", "judge", "nurse", "coach", "commander", "admiral", "colonel", "major"}


def affix_alias(name: str, prefixes: list[str], suffixes: list[str]) -> list[str]:
    """The name without a category-generic prefix or suffix ("Mount Fuji" -> "Fuji",
    "Wensleydale cheese" -> "Wensleydale"), if at least 3 letters remain. Case-insensitive."""
    out = []
    lower = name.lower()
    for prefix in prefixes:
        if lower.startswith(prefix.lower()) and len(name) - len(prefix) >= 3:
            out.append(name[len(prefix):].strip())
    for suffix in suffixes:
        if lower.endswith(suffix.lower()) and len(name) - len(suffix) >= 3:
            out.append(name[:len(name) - len(suffix)].strip())
    return [o for o in out if o]


def own_name_word(alias: str, rec: dict[str, Any], bearers: dict[str, list[dict[str, Any]]] | None = None) -> bool:
    """True if `alias` is one ordinary word lifted out of the item's own longer name: "Cake" for
    "Sponge cake", "Sweet" for "Sweet bread", "Breed" for "Kladruber breed", "Tree" for "Bodhi
    tree") when a better-known item also offers it. Such a
    word is the category, or a modifier, not this item. Kept: the name without its
    article ("Beatles"), the title before a colon ("Halo"), and a word that is a lemma of the
    item's own WordNet synset ("Organ" for the pipe organ, "Horn" for the French horn)."""
    word = alias.strip()
    if not word or " " in word:
        return False
    low = word.lower()
    name = rec["name"]
    head = re.split(r":| – | — | - ", name)[0].strip()
    if low == head.lower():
        return False
    words = [w.strip(".,'()\"") for w in re.sub(r"^(the|a|an)\s+", "", name, flags=re.IGNORECASE).split()]
    if len(words) < 2 or low not in {w.lower() for w in words}:
        return False
    if any(low in wnet.synset_lemmas(s) for s in rec.get("synsets", [])):
        return False
    if bearers is not None:
        # `bearers` maps the word to the items offering it as an alias. The word means this item
        # when no other item offers it ("Real" for the Brazilian real, "Folk" for folk music) or
        # this one is the best known of them ("Rat" the brown rat, "Dollar" the US dollar); the
        # others lose it.
        others = [r for r in bearers.get(low, []) if r is not rec]
        top = max((int(r.get("sitelinks") or 0) for r in others), default=-1)
        mine = int(rec.get("sitelinks") or 0)
        if mine >= top:
            return False
    return wnet.is_ordinary_word(word)


def shared_family_names(records: list[dict[str, Any]]) -> dict[str, dict[str, Any] | None]:
    """Last words that end two or more character names ("Simpson", "Flanders"), each mapped to
    the character the family name means on its own: one with at least 1.5 times the sitelinks of
    every other bearer (Ned Flanders 34 vs Maude 16; Boba Fett over Jango), else None (Homer 89, Marge 59, Lisa 56
    Simpson: nobody). A shared name credits only that character."""
    bearers: dict[str, list[dict[str, Any]]] = {}
    for rec in records:
        words = rec["name"].split()
        if len(words) >= 2:
            bearers.setdefault(normalize_key(words[-1]), []).append(rec)
    names = {normalize_key(r["name"]) for r in records}
    out: dict[str, dict[str, Any] | None] = {}
    for key, recs in bearers.items():
        if len(recs) < 2 or key in names:
            continue
        ranked = sorted(recs, key=lambda r: -int(r.get("sitelinks") or 0))
        top, second = ranked[0], ranked[1]
        dominant = int(top.get("sitelinks") or 0) >= 1.5 * max(1, int(second.get("sitelinks") or 0))
        out[key] = top if dominant else None
    return out


def given_name_aliases(records: list[dict[str, Any]]) -> list[tuple[dict[str, Any], str]]:
    """Given-name aliases for a category of fictional characters (`fictional: true`).

    "Homer" for "Homer Simpson" when no other character's name starts with "Homer"; a shared
    first word ("Simpson" is a surname anyway, but also two "Abe"s) gives nobody the alias.
    Titles ("Principal Skinner", "Mr. Burns") are not given names. Returned as (record, alias);
    the usual alias filters and the category's collision rules still apply.
    """
    firsts: dict[str, list[dict[str, Any]]] = {}
    for rec in records:
        words = rec["name"].split()
        if len(words) < 2:
            continue
        # A hyphenated first name is one name ("Qui-Gon", "Obi-Wan"), never its fragment ("Qui").
        first = words[0].strip(".,'")
        parts = first.split("-")
        if (len(first) < 3 or not all(p[:1].isupper() and p.isalpha() for p in parts)
                or first.lower() in _TITLE_WORDS or parts[0].lower() in _TITLE_WORDS):
            continue
        # Not an adjective ("Crazy Cat Lady", "Fat Tony", "Mad-Eye") or a verb form ("Moaning
        # Myrtle", "Sorting Hat", "Whomping Willow"); a noun that is also a name is fine (Rose Tico).
        def describes(w: str) -> bool:
            return wnet.is_adjective_word(w) or wnet.is_verb_form(w)
        if describes(first) or (len(parts) > 1 and all(describes(p) for p in parts)):
            continue  # also a hyphenated description ("Squeaky-Voiced Teen"; "Mad-Eye" is a name)
        firsts.setdefault(normalize_key(first), [])
        firsts[normalize_key(first)].append(rec)
    out: list[tuple[dict[str, Any], str]] = []
    for key, recs in firsts.items():
        if len(recs) == 1:
            rec = recs[0]
            # Unique as a first word, and not another character's whole name ("Lisa" vs "Lisa Simpson").
            owners = [r for r in records if r is not rec and (normalize_key(r["name"]) == key or any(
                normalize_key(a) == key for a in r["aliases_raw"]))]
            if not owners:
                out.append((rec, rec["name"].split()[0].strip(".,'")))
    return out


_GROUP_WORDS = {"family", "order", "genus", "subfamily", "suborder", "superfamily", "tribe", "clade", "group"}


def _common_name(aliases: list[str], taxon_names: set[str]) -> str | None:
    """Best common name among a taxon's aliases: not scientific, not plural, no "family"/"order",
    at most 3 words; ordinary English nouns and fewer words first, then shorter."""
    options = []
    for alias in aliases:
        text = clean_label(alias)
        words = text.split()
        if not words or len(words) > 3 or not is_typeable(text):
            continue
        if text.lower() in taxon_names or words[-1].lower() in _GROUP_WORDS:
            continue
        if any(ch.isdigit() for ch in text) or (len(words) == 1 and singular_of(text)):
            continue
        if len(words) == 2 and words[1][:1].islower() and words[0][:1].isupper() and words[0].lower() in {
                t.split()[0] for t in taxon_names}:
            continue  # binomial
        options.append(((not wnet.is_common_noun(words[-1].lower())), len(words), len(text), text.lower(), text))
    return min(options)[-1] if options else None


def _alias_rank(alias: str, name_words: set[str], person: bool) -> tuple:
    """Sort key: most useful aliases first. For people, names sharing a word with the canonical
    name; for everything, fewer words, then shorter, then alphabetical (stable)."""
    words = alias.split()
    shares = bool(name_words & {w.lower() for w in words})
    return ((not shares) if person else False, len(words), len(alias), alias.lower())


def _effective_sitelinks(rec: dict[str, Any]) -> int:
    """Sitelinks, or a fixed stand-in for WordNet words that SemCor shows in real use. Everyday
    words (`everyday`) count as at least well known, so no sitelinks floor drops them."""
    if rec.get("everyday"):
        return max(rec["sitelinks"], WORDNET_COUNT_SITELINKS)
    if rec["sitelinks"] > 0:
        return rec["sitelinks"]
    if rec.get("wn_count", 0) >= 2:
        return WORDNET_COUNT_SITELINKS
    return 0


def popularity_for(sitelinks: int) -> float:
    """Absolute popularity from sitelinks (see module docstring)."""
    if sitelinks <= 0:
        return 0.0
    span = math.log1p(POP_HI) - math.log1p(POP_LO)
    value = (math.log1p(sitelinks) - math.log1p(POP_LO)) / span
    return round(min(1.0, max(0.0, value)), 3)


def _qid_sort(value: str) -> tuple[int, str]:
    m = re.fullmatch(r"Q(\d+)", value or "")
    return (int(m.group(1)), "") if m else (sys.maxsize, value or "")


def _to_item(rec: dict[str, Any]) -> dict[str, Any]:
    item: dict[str, Any] = {"id": rec["id"], "name": rec["name"], "aliases": rec["aliases"]}
    if rec["plurals"]:
        item["plurals"] = rec["plurals"]
    item["popularity"] = rec["popularity"]
    item["sitelinks"] = rec["sitelinks"]
    if rec["qid"]:
        item["qid"] = rec["qid"]
    for fname in sorted(rec["fields"]):
        item[fname] = rec["fields"][fname]
    return item


def build_category(cat: dict[str, Any], defaults: dict[str, Any], client: wd.SparqlClient,
                   overrides: Overrides | None = None, trace: bool = False) -> CategoryBuild:
    """Run every configured source for one category definition (``trace`` records every drop)."""
    build = CategoryBuild(cat, defaults, overrides)
    if trace:
        build.trace_log = []
    src = cat.get("wikidata")
    if src:
        min_sl = int(src.get("min_sitelinks", defaults.get("min_sitelinks", 10)))
        if src.get("class") or src.get("taxon") or src.get("where"):
            build.add_wikidata(client, src, min_sl)
        if src.get("add_items"):
            # Curated staples below the floor or outside the class (Unguja, the selkie, the
            # snowdrop): hand-listed, so no floor and no class test.
            values = " ".join(f"wd:{q}" for q in src["add_items"])
            build.add_wikidata(client, {"where": f"VALUES ?item {{ {values} }}", "taxon_names": True}, 1)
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


def category_tags(cat: dict[str, Any]) -> list[str]:
    """Configured tags plus `people` for real-person categories and `office-holders` for
    categories whose year is a term start (the engine words Newer as "born later" /
    "took office later" from these)."""
    tags = list(cat.get("tags", []))
    if cat.get("person") and "myth" not in tags and "people" not in tags:
        tags.append("people")
    if cat.get("office") and "office-holders" not in tags:
        tags.append("office-holders")
    return tags


def category_meta(cat: dict[str, Any], items: list[dict[str, Any]]) -> dict[str, Any]:
    coverage = field_coverage(items)
    return {
        "id": cat["id"],
        "name": cat["name"],
        "item_count": len(items),
        "available_fields": sorted(f for f, c in coverage.items() if c >= FIELD_COVERAGE),
        "tags": category_tags(cat),
    }


def run_postbuild(musts: dict[str, list[str]]) -> dict[str, Any] | None:
    """Run scripts/bank-postbuild.ts (engine plural pruning + musts check). Returns its result,
    or None if node/tsx is unavailable."""
    with tempfile.TemporaryDirectory() as tmp:
        musts_path = Path(tmp) / "musts.json"
        result_path = Path(tmp) / "result.json"
        musts_path.write_text(json.dumps(musts, ensure_ascii=False), encoding="utf-8")
        cmd = ["npx", "tsx", "scripts/bank-postbuild.ts", "--dir", str(OUT_DIR),
               "--musts", str(musts_path), "--out", str(result_path)]
        try:
            proc = subprocess.run(cmd, cwd=REPO_ROOT, shell=os.name == "nt", capture_output=True, text=True,
                                  encoding="utf-8", timeout=900)
        except (OSError, subprocess.TimeoutExpired) as err:
            print(f"postbuild: could not run ({err}); plurals not pruned, musts not checked", file=sys.stderr)
            return None
        if proc.returncode != 0 or not result_path.exists():
            print(f"postbuild failed ({proc.returncode}):\n{proc.stdout[-2000:]}\n{proc.stderr[-2000:]}",
                  file=sys.stderr)
            return None
        return json.loads(result_path.read_text(encoding="utf-8"))


def write_report(path: Path, rows: list[dict[str, Any]], dropped: list[dict[str, Any]],
                 failed: list[dict[str, Any]], client_stats: dict[str, Any], metas: list[dict[str, Any]],
                 musts_result: dict[str, Any] | None, musts: dict[str, list[str]],
                 retired: dict[str, str] | None = None) -> None:
    total_items = sum(m["item_count"] for m in metas)
    inactive = [m for m in metas if m.get("active") is False]
    lines = [
        "# Category bank build report",
        "",
        "Generated by `data/build/build_bank.py`. Do not edit by hand.",
        "",
        f"- Categories in output: **{len(metas)}** ({len(inactive)} inactive: missed > {MAX_MUSTS_MISSED} musts)",
        f"- Items in output: **{total_items}**",
        f"- Categories with `year` (Newer axis): **{sum('year' in m['available_fields'] for m in metas)}**",
        f"- Well-known items (popularity >= 0.5, about {_sitelinks_at(0.5)}+ sitelinks): "
        f"**{sum(r.get('common', 0) for r in rows if r['id'] in {m['id'] for m in metas})}**",
        f"- Dropped (< {MIN_ITEMS} items after filtering, or the category's `min_items`): {len(dropped)}",
        f"- Failed to build this run: {len(failed)}",
        f"- SPARQL endpoints used this run: {', '.join(sorted(client_stats.get('endpoints_used', []))) or 'cache only'}",
        "",
        "## Categories",
        "",
        "| id | items | well-known | fields (>=90%) | other field coverage | wikidata raw | wordnet raw / merged / added | drops |",
        "|---|---:|---:|---|---|---:|---|---|",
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
            f"| {meta['id']} | {meta['item_count']} | {r.get('common', '')} | {', '.join(meta['available_fields'])} | "
            f"{others} | {counts.get('wikidata_raw', '')} | {wn_info} | {drops} |"
        )

    lines += ["", "## Musts (data/build/musts.yaml, checked with the engine matcher)", ""]
    if musts_result is None:
        lines.append("Not checked this run (postbuild step unavailable).")
    else:
        results = musts_result.get("musts", {})
        passed = sorted(c for c, r in results.items() if len(r["missed"]) <= MAX_MUSTS_MISSED)
        lines.append(f"{len(results)} categories have musts; {len(passed)} pass (missed <= {MAX_MUSTS_MISSED}).")
        lines.append("")
        lines.append("| category | musts | missed |")
        lines.append("|---|---:|---|")
        for cat_id in sorted(results):
            r = results[cat_id]
            flag = " **(inactive)**" if len(r["missed"]) > MAX_MUSTS_MISSED else ""
            lines.append(f"| {cat_id}{flag} | {r['total']} | {', '.join(r['missed'])} |")
        missing_lists = sorted(set(musts) - set(results))
        if missing_lists:
            lines += ["", f"Musts for categories not in the output: {', '.join(missing_lists)}"]
        pruned = musts_result.get("pluralsPruned", 0)
        lines += ["", f"Explicit plurals dropped because the engine derives them by rule: {pruned}."]

    lines += ["", "## Top alias collisions", "",
              "An alias wanted by one item but already taken by another item's name or alias in the "
              "same category (the more popular item keeps it). Most frequent alias texts first.", ""]
    collision_counts: Counter[str] = Counter()
    examples: dict[str, list[str]] = {}
    for r in rows:
        for alias, wanted, owner in r.get("collisions", []):
            k = normalize_key(alias)
            collision_counts[k] += 1
            ex = examples.setdefault(k, [])
            if len(ex) < 3:
                ex.append(f"{r['id']}: {wanted} -> kept by {owner}")
    if collision_counts:
        lines.append(f"Total: {sum(collision_counts.values())} collisions, {len(collision_counts)} distinct alias keys.")
        lines.append("")
        lines.append("| alias key | collisions | examples |")
        lines.append("|---|---:|---|")
        for k, n in collision_counts.most_common(40):
            lines.append(f"| {k} | {n} | {'; '.join(examples[k])} |")
    else:
        lines.append("None.")

    lines += ["", "## Retired categories (built, kept inactive)", ""]
    lines += [f"- `{cid}`: {why}" for cid, why in sorted((retired or {}).items())] or ["None."]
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


def _sitelinks_at(popularity: float) -> int:
    lo, hi = math.log1p(POP_LO), math.log1p(POP_HI)
    return round(math.expm1(lo + popularity * (hi - lo)))


# --------------------------------------------------------------------------- main

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", default=str(BUILD_DIR / "categories.yaml"))
    parser.add_argument("--overrides", default=str(BUILD_DIR / "overrides.yaml"))
    parser.add_argument("--musts", default=str(BUILD_DIR / "musts.yaml"))
    parser.add_argument("--only", help="comma-separated category ids to (re)build")
    parser.add_argument("--refresh", help="comma-separated category ids (or 'all') whose cached SPARQL "
                                          "responses are ignored and refetched")
    parser.add_argument("--endpoint", default="auto", help="auto | wdqs | qlever | <url> (default auto)")
    parser.add_argument("--offline", action="store_true", help="use cached responses only")
    parser.add_argument("--min-interval", type=float, default=1.5, help="seconds between requests")
    parser.add_argument("--skip-postbuild", action="store_true", help="don't run scripts/bank-postbuild.ts")
    args = parser.parse_args(argv)

    config = yaml.safe_load(Path(args.config).read_text(encoding="utf-8"))
    defaults = config.get("defaults", {})
    categories = config["categories"]
    ids = [c["id"] for c in categories]
    dupes = [i for i, n in Counter(ids).items() if n > 1]
    if dupes:
        raise SystemExit(f"duplicate category ids: {dupes}")
    overrides = Overrides.load(Path(args.overrides))
    musts_path = Path(args.musts)
    musts: dict[str, list[str]] = {}
    if musts_path.exists():
        musts = {k: [str(x) for x in v] for k, v in (yaml.safe_load(musts_path.read_text(encoding="utf-8")) or {}).items()}

    wnet.init(CACHE_DIR / "nltk_data")
    client = wd.SparqlClient(CACHE_DIR / "sparql", mode=args.endpoint, offline=args.offline,
                             min_interval=args.min_interval)
    LISTS_DIR.mkdir(parents=True, exist_ok=True)

    only = set(args.only.split(",")) if args.only else None
    refresh = set(args.refresh.split(",")) if args.refresh else set()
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
        client.refresh = "all" in refresh or cat["id"] in refresh
        try:
            build = build_category(cat, defaults, client, overrides)
            items = build.finish()
        except Exception as err:  # one broken definition must not stop the whole build
            if isinstance(err, KeyboardInterrupt):
                raise
            print(f"[{n}/{len(categories)}] {cat['id']}: FAILED {err}", file=sys.stderr)
            failed.append({"id": cat["id"], "error": str(err)[:200]})
            if cat["id"] in previous_rows:
                rows.append(previous_rows[cat["id"]])
            continue
        finally:
            client.refresh = False
        list_path = LISTS_DIR / f"{cat['id']}.json"
        row = {
            "id": cat["id"],
            "count": len(items),
            "common": sum(1 for it in items if it["popularity"] >= 0.5),
            "counts": dict(build.counts),
            "drops": dict(build.drops),
            "coverage": field_coverage(items),
            "rejected": build.rejected_candidates,
            "collisions": [list(c) for c in build.collisions[:100]],
        }
        rows.append(row)
        if len(items) >= int(cat.get("min_items", MIN_ITEMS)):
            write_list(list_path, items)
        elif list_path.exists():
            list_path.unlink()
        print(f"[{n}/{len(categories)}] {cat['id']}: {len(items)} items, {row['common']} well-known "
              f"({time.monotonic() - started:.1f}s)", file=sys.stderr)

    known = {c["id"] for c in categories}
    for stray in LISTS_DIR.glob("*.json"):
        if stray.stem not in known:
            stray.unlink()

    # Engine-side checks over everything on disk (plural pruning rewrites list files).
    musts_result = None if args.skip_postbuild else run_postbuild(musts)
    musts_status = {}
    if musts_result is not None:
        for cat_id, r in musts_result.get("musts", {}).items():
            musts_status[cat_id] = "fail" if len(r["missed"]) > MAX_MUSTS_MISSED else "pass"

    # Index and report from what is on disk, so partial (--only) runs stay consistent.
    metas, dropped = [], []
    row_by_id = {r["id"]: r for r in rows}
    for cat in sorted(categories, key=lambda c: c["id"]):
        list_path = LISTS_DIR / f"{cat['id']}.json"
        row = row_by_id.get(cat["id"])
        if row and row["count"] < int(cat.get("min_items", MIN_ITEMS)):
            dropped.append(row)
            continue
        if not list_path.exists():
            continue
        items = json.loads(list_path.read_text(encoding="utf-8"))
        meta = category_meta(cat, items)
        if cat["id"] in musts_status:
            meta["musts"] = musts_status[cat["id"]]
            if musts_status[cat["id"]] == "fail":
                meta["active"] = False
        if cat.get("retired"):
            meta["active"] = False  # built for the record, never scheduled (see `retired` in categories.yaml)
        metas.append(meta)

    (OUT_DIR / "categories.json").write_text(
        json.dumps(metas, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    rows_path.write_text(json.dumps(sorted(rows, key=lambda r: r["id"]), ensure_ascii=False, indent=1) + "\n",
                         encoding="utf-8", newline="\n")
    write_report(OUT_DIR / "report.md", sorted(rows, key=lambda r: r["id"]), dropped, failed,
                 client.stats, metas, musts_result, musts,
                 {c["id"]: str(c["retired"]) for c in categories if c.get("retired")})
    unused = sorted(set(overrides.items) - overrides.used)
    if unused and not only:
        print(f"overrides.yaml entries that matched no item: {', '.join(unused)}", file=sys.stderr)
    print(f"done: {len(metas)} categories ({sum(1 for m in metas if m.get('active') is False)} inactive), "
          f"{sum(m['item_count'] for m in metas)} items, {len(dropped)} dropped, {len(failed)} failed; "
          f"requests={client.stats['requests']} cache_hits={client.stats['cache_hits']}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
