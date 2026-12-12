"""Wikidata access for the bank build: a cached, rate-limited SPARQL client and query builders.

Endpoints
---------
The canonical endpoint is the Wikidata Query Service (WDQS). When WDQS rate-limits hard (it
answers 429 with a long Retry-After during outages), the client can fall back to the QLever
Wikidata endpoint, which serves the same Wikidata RDF graph. Every response is cached on disk by
the SHA-1 of the query text, so rebuilds are offline and endpoint-independent.

Membership patterns
-------------------
Each category's Wikidata source compiles into a SPARQL group pattern that binds ``?item``:

* ``class: Q5`` with ``path`` (default ``wdt:P31/wdt:P279*``)  ->  ``?item <path> wd:Q5 .``
* ``taxon: Q5113``  ->  ``?item wdt:P171+ wd:Q5113 .`` (descendants in the parent-taxon tree)
* ``where: "..."``   ->  a raw pattern (may use ``?item``), for anything else
* ``extra: "..."``   ->  appended constraints (filters, occupations, countries, ...)
"""

from __future__ import annotations

import hashlib
import json
import sys
import time
import urllib.error
from pathlib import Path
from typing import Any

from SPARQLWrapper import JSON, POST, SPARQLWrapper
from SPARQLWrapper.SPARQLExceptions import (EndPointInternalError, EndPointNotFound, QueryBadFormed,
                                            Unauthorized, URITooLong)

USER_AGENT = "AscendBankBuilder/0.1 (category bank build script)"
ENDPOINTS = {
    "wdqs": "https://query.wikidata.org/sparql",
    "qlever": "https://qlever.dev/api/wikidata",
}
PREFIXES = """PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX p: <http://www.wikidata.org/prop/>
PREFIX ps: <http://www.wikidata.org/prop/statement/>
PREFIX psv: <http://www.wikidata.org/prop/statement/value/>
PREFIX pq: <http://www.wikidata.org/prop/qualifier/>
PREFIX wikibase: <http://wikiba.se/ontology#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
PREFIX schema: <http://schema.org/>
"""
ALIAS_SEP = " ||| "

# Items of these classes are never the intended sense when we look a bare word up by label.
LOOKUP_EXCLUDED_CLASSES = [
    "Q4167410",  # Wikimedia disambiguation page
    "Q4167836",  # Wikimedia category
    "Q13406463",  # Wikimedia list article
    "Q101352",  # family name
    "Q202444",  # given name
    "Q5",  # human
    "Q11424",  # film
    "Q482994",  # album
    "Q7366",  # song
    "Q134556",  # single
    "Q5398426",  # television series
    "Q21191270",  # television series episode
    "Q7725634",  # literary work
    "Q13442814",  # scholarly article
    "Q215380",  # musical group
    "Q4830453",  # business
]

# Wikidata unit QIDs -> (dimension, factor to the base unit). Base units: metre, square metre.
UNITS = {
    "Q11573": ("length", 1.0),  # metre
    "Q828224": ("length", 1000.0),  # kilometre
    "Q174728": ("length", 0.01),  # centimetre
    "Q3710": ("length", 0.3048),  # foot
    "Q253276": ("length", 1609.344),  # mile
    "Q218593": ("length", 0.0254),  # inch
    "Q712226": ("area", 1e6),  # square kilometre
    "Q25343": ("area", 1.0),  # square metre
    "Q232291": ("area", 2589988.110336),  # square mile
    "Q35852": ("area", 1e4),  # hectare
    "Q81292": ("area", 4046.8564224),  # acre
}


class SparqlError(RuntimeError):
    """Raised when a query keeps failing after all retries."""


class SparqlClient:
    """A polite, cached SPARQL client.

    mode: "auto" (WDQS, switching to QLever for the rest of the run if WDQS rate-limits with a
    long Retry-After), "wdqs", "qlever", or a full endpoint URL. offline=True serves only from cache.
    """

    # In auto mode, a query that fails this many times on WDQS is retried on QLever, and after
    # this many consecutive such queries the rest of the run stays on QLever.
    WDQS_FAILS_PER_QUERY = 2
    WDQS_FAILED_QUERIES_TO_SWITCH = 3

    def __init__(self, cache_dir: Path, mode: str = "auto", offline: bool = False,
                 min_interval: float = 1.5, max_retries: int = 6, timeout: int = 300):
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.mode = mode
        self.offline = offline
        self.min_interval = min_interval
        self.max_retries = max_retries
        self.timeout = timeout
        self.current = "qlever" if mode == "qlever" else ("wdqs" if mode in ("auto", "wdqs") else mode)
        # When True, cached responses are ignored (and overwritten). The build toggles this per
        # category for `--refresh`; queries already refreshed in this run are served from cache.
        self.refresh = False
        self._refreshed: set[Path] = set()
        self._wdqs_failed_queries = 0
        self._last_request = 0.0
        self.stats = {"cache_hits": 0, "requests": 0, "endpoints_used": set()}

    def _url(self, endpoint: str) -> str:
        return ENDPOINTS.get(endpoint, endpoint)

    def _cache_path(self, query: str) -> Path:
        digest = hashlib.sha1(query.encode("utf-8")).hexdigest()
        return self.cache_dir / digest[:2] / f"{digest}.json"

    def query(self, body: str) -> list[dict[str, Any]]:
        """Run a SELECT query (PREFIXes are added) and return simplified bindings: {var: value}."""
        query = PREFIXES + body.strip() + "\n"
        path = self._cache_path(query)
        if path.exists() and (not self.refresh or path in self._refreshed):
            self.stats["cache_hits"] += 1
            cached = json.loads(path.read_text(encoding="utf-8"))
            # Cache entries are {"endpoint", "fetched", "rows"}; older entries are bare row lists.
            return cached["rows"] if isinstance(cached, dict) else cached
        if self.offline:
            raise SparqlError("query not in cache and --offline is set")
        rows, endpoint = self._fetch(query)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        entry = {"endpoint": self._url(endpoint), "fetched": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                 "rows": rows}
        tmp.write_text(json.dumps(entry, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
        self._refreshed.add(path)
        return rows

    def _request(self, endpoint: str, query: str) -> list[dict[str, Any]]:
        wait = self.min_interval - (time.monotonic() - self._last_request)
        if wait > 0:
            time.sleep(wait)
        self._last_request = time.monotonic()
        client = SPARQLWrapper(self._url(endpoint), agent=USER_AGENT)
        client.setReturnFormat(JSON)
        client.setTimeout(self.timeout)
        if len(query) > 1500:
            client.setMethod(POST)
        client.setQuery(query)
        self.stats["requests"] += 1
        self.stats["endpoints_used"].add(endpoint)
        result = client.query().convert()
        if not isinstance(result, dict) or "results" not in result:
            raise ValueError("response is not SPARQL JSON")
        return [
            {var: cell["value"] for var, cell in binding.items()}
            for binding in result["results"]["bindings"]
        ]

    def _fetch(self, query: str) -> tuple[list[dict[str, Any]], str]:
        """Fetch with retries. Returns (rows, endpoint used).

        Errors that cannot succeed on retry (400 bad query, 401, 404, 414) raise immediately.
        Transient errors (429, 5xx, timeouts, connection resets, truncated JSON) back off and retry.
        In auto mode a query only moves to QLever after repeated WDQS failures (or a long 429),
        so a single WDQS timeout does not change the endpoint for the whole run.
        """
        delay = 5.0
        endpoint = self.current
        wdqs_fails = 0
        for attempt in range(1, self.max_retries + 1):
            try:
                rows = self._request(endpoint, query)
                if endpoint == "wdqs":
                    self._wdqs_failed_queries = 0
                return rows, endpoint
            except (QueryBadFormed, Unauthorized, EndPointNotFound, URITooLong) as err:
                message = (str(err).splitlines() or [""])[0][:300]
                raise SparqlError(f"{type(err).__name__} from {endpoint}: {message}") from err
            except urllib.error.HTTPError as err:
                retry_after = _retry_after(err)
                if err.code not in (429, 502, 503, 504):
                    body = err.read()[:500].decode("utf-8", "replace") if hasattr(err, "read") else ""
                    raise SparqlError(f"HTTP {err.code} from {endpoint}: {body}") from err
                if err.code == 429 and self._may_switch(endpoint) and retry_after > 90:
                    print(f"  WDQS rate-limited (Retry-After {retry_after:.0f}s); switching to QLever",
                          file=sys.stderr)
                    self.current = endpoint = "qlever"
                    continue
                sleep_for = max(delay, min(retry_after, 600))
                failure = f"HTTP {err.code}"
            except (EndPointInternalError, urllib.error.URLError, TimeoutError, ConnectionError,
                    OSError, ValueError, KeyError) as err:
                # WDQS reports query timeouts as HTTP 500 (EndPointInternalError); socket timeouts,
                # resets and truncated/invalid JSON land here as well.
                sleep_for = delay
                failure = f"{type(err).__name__}: {(str(err).splitlines() or [''])[0][:160]}"
            if self._may_switch(endpoint):
                wdqs_fails += 1
                if wdqs_fails >= self.WDQS_FAILS_PER_QUERY:
                    self._wdqs_failed_queries += 1
                    if self._wdqs_failed_queries >= self.WDQS_FAILED_QUERIES_TO_SWITCH:
                        print(f"  WDQS failed {self._wdqs_failed_queries} queries in a row; "
                              "using QLever for the rest of the run", file=sys.stderr)
                        self.current = "qlever"
                    else:
                        print(f"  WDQS failed this query twice ({failure}); trying QLever for it",
                              file=sys.stderr)
                    endpoint = "qlever"
                    continue
            print(f"  {failure} ({endpoint}); retry {attempt}/{self.max_retries} in {sleep_for:.0f}s",
                  file=sys.stderr)
            time.sleep(sleep_for)
            delay *= 2
        raise SparqlError(f"query failed after {self.max_retries} attempts")

    def _may_switch(self, endpoint: str) -> bool:
        return self.mode == "auto" and endpoint == "wdqs"


def _retry_after(err: urllib.error.HTTPError) -> float:
    try:
        return float(err.headers.get("Retry-After", "0"))
    except (TypeError, ValueError):
        return 0.0


def qid_of(uri: str) -> str:
    """'http://www.wikidata.org/entity/Q42' -> 'Q42'."""
    return uri.rsplit("/", 1)[-1]


def membership_pattern(src: dict[str, Any]) -> str:
    """Compile a category's `wikidata` config into a group pattern binding ?item."""
    parts: list[str] = []
    if "class" in src:
        classes = src["class"] if isinstance(src["class"], list) else [src["class"]]
        target = f"wd:{classes[0]}" if len(classes) == 1 else "?cls"
        values = "" if len(classes) == 1 else "VALUES ?cls { " + " ".join(f"wd:{c}" for c in classes) + " } "
        kinds = src.get("kinds", "instances")
        if kinds == "instances":
            parts.append(f"{values}?item {src.get('path', 'wdt:P31/wdt:P279*')} {target} .")
        elif kinds == "subclasses":
            # Kinds of the thing (soft drink -> Coca-Cola, cola, lemonade) are subclasses, not instances.
            parts.append(f"{values}?item wdt:P279+ {target} .")
        elif kinds == "both":
            parts.append(f"{values}{{ ?item wdt:P279+ {target} . }} UNION "
                         f"{{ ?item wdt:P31/wdt:P279* {target} . }}")
        else:
            raise ValueError(f"unknown kinds: {kinds!r} (instances | subclasses | both)")
    if "taxon" in src:
        parts.append(f"?item wdt:P171+ wd:{src['taxon']} .")
        if src.get("rank"):
            parts.append(f"?item wdt:P105 wd:{src['rank']} .")
    if "where" in src:
        parts.append(src["where"].strip())
    if src.get("include"):
        # Hand-listed members that Wikidata files under another class (troll is "mythical people");
        # they still pass `extra`, the exclusions and the sitelinks floor like any other item.
        if not parts:
            raise ValueError("wikidata include needs class, taxon or where")
        values = " ".join(f"wd:{q}" for q in src["include"])
        parts = [f"{{ {' '.join(parts)} }} UNION {{ VALUES ?item {{ {values} }} }}"]
    if "extra" in src:
        parts.append(src["extra"].strip())
    if not parts:
        raise ValueError("wikidata source needs class, taxon or where")
    if src.get("exclude"):
        parts.append("FILTER(?item NOT IN (" + ", ".join(f"wd:{q}" for q in src["exclude"]) + "))")
    if src.get("exclude_class"):
        # Drop items that are instances of these classes (people, companies, ...); in a subclass
        # collection also whole subtrees (Wikidata files "fermented milk product" under soft drink).
        values = " ".join(f"wd:{q}" for q in src["exclude_class"])
        parts.append(f"FILTER NOT EXISTS {{ VALUES ?xcls {{ {values} }} ?item wdt:P31/wdt:P279* ?xcls . }}")
        if src.get("kinds", "instances") != "instances":
            parts.append(f"FILTER NOT EXISTS {{ VALUES ?xcls {{ {values} }} ?item wdt:P279+ ?xcls . }}")
            parts.append(f"FILTER(?item NOT IN ({', '.join(f'wd:{q}' for q in src['exclude_class'])}))")
    return "\n  ".join(parts)


LABEL_LANGS = ("en", "mul")  # English first; "mul" (default for all languages) when en is missing


def fetch_members(client: SparqlClient, src: dict[str, Any], min_sitelinks: int) -> dict[str, dict[str, Any]]:
    """Members with label (English, else the language-neutral ``mul`` label), sitelink count,
    en+mul aliases and taxon name (P225).

    Many items now carry only a ``mul`` label (e.g. Titanic Q44578, The Matrix Q83495), so an
    English-only label filter silently drops them.
    """
    pattern = membership_pattern(src)
    body = f"""
SELECT ?item ?sl (SAMPLE(?en) AS ?enl) (SAMPLE(?mul) AS ?mull)
       (GROUP_CONCAT(DISTINCT ?alt; separator="{ALIAS_SEP}") AS ?alts) WHERE {{
  {{ SELECT DISTINCT ?item WHERE {{
  {pattern}
  }} }}
  ?item wikibase:sitelinks ?sl . FILTER(?sl >= {int(min_sitelinks)})
  OPTIONAL {{ ?item rdfs:label ?en . FILTER(LANG(?en) = "en") }}
  OPTIONAL {{ ?item rdfs:label ?mul . FILTER(LANG(?mul) = "mul") }}
  OPTIONAL {{ ?item skos:altLabel ?alt . FILTER(LANG(?alt) = "en" || LANG(?alt) = "mul") }}
}} GROUP BY ?item ?sl
"""
    members: dict[str, dict[str, Any]] = {}
    for row in client.query(body):
        label = row.get("enl") or row.get("mull")
        if not label:
            continue
        qid = qid_of(row["item"])
        alts = [a for a in row.get("alts", "").split(ALIAS_SEP) if a]
        # When en exists, a differing mul label (often the scientific or native name) is an alias.
        if row.get("enl") and row.get("mull") and row["mull"] != row["enl"]:
            alts.append(row["mull"])
        members[qid] = {"label": label, "sitelinks": int(float(row["sl"])),
                        "aliases": sorted(set(a for a in alts if a != label))}
    if members and ("taxon" in src or src.get("taxon_names")):
        for qid, names in fetch_values(client, src, min_sitelinks, ["P225"], literal=True).items():
            if qid in members:
                members[qid]["taxon_names"] = sorted({n.lower() for n in names})
    return members


def fetch_values(client: SparqlClient, src: dict[str, Any], min_sitelinks: int, props: list[str],
                 literal: bool = False) -> dict[str, list[str]]:
    """Raw direct-claim values of `props` for every member: {qid: [value, ...]}.

    With several props, only the first prop (in the given order) that has values is used per item.
    """
    pattern = membership_pattern(src)
    values = " ".join(f"(wdt:{p} {i})" for i, p in enumerate(props))
    body = f"""
SELECT ?item ?v ?rank WHERE {{
  {{ SELECT DISTINCT ?item WHERE {{
  {pattern}
  }} }}
  ?item wikibase:sitelinks ?sl . FILTER(?sl >= {int(min_sitelinks)})
  VALUES (?prop ?rank) {{ {values} }}
  ?item ?prop ?v .
}}
"""
    best: dict[str, tuple[int, list[str]]] = {}
    for row in client.query(body):
        qid = qid_of(row["item"])
        rank = int(row["rank"])
        value = row["v"]
        if not literal and value.startswith("http://www.wikidata.org/entity/"):
            value = qid_of(value)
        cur = best.get(qid)
        if cur is None or rank < cur[0]:
            best[qid] = (rank, [value])
        elif rank == cur[0]:
            cur[1].append(value)
    return {qid: sorted(set(vals)) for qid, (_, vals) in best.items()}


def fetch_quantities(client: SparqlClient, src: dict[str, Any], min_sitelinks: int,
                     prop: str) -> dict[str, list[tuple[float, str]]]:
    """Quantity values with units, preferred-rank statements only when an item has any:
    {qid: [(amount, unit_qid), ...]}."""
    pattern = membership_pattern(src)
    body = f"""
SELECT ?item ?amount ?unit ?r WHERE {{
  {{ SELECT DISTINCT ?item WHERE {{
  {pattern}
  }} }}
  ?item wikibase:sitelinks ?sl . FILTER(?sl >= {int(min_sitelinks)})
  ?item p:{prop} ?st .
  ?st wikibase:rank ?r . FILTER(?r != wikibase:DeprecatedRank)
  ?st psv:{prop} ?node .
  ?node wikibase:quantityAmount ?amount .
  OPTIONAL {{ ?node wikibase:quantityUnit ?unit . }}
}}
"""
    preferred: dict[str, list[tuple[float, str]]] = {}
    normal: dict[str, list[tuple[float, str]]] = {}
    for row in client.query(body):
        try:
            amount = float(row["amount"])
        except (KeyError, ValueError):
            continue
        bucket = preferred if row.get("r", "").endswith("PreferredRank") else normal
        bucket.setdefault(qid_of(row["item"]), []).append((amount, qid_of(row.get("unit", ""))))
    out = {qid: sorted(vals, reverse=True) for qid, vals in normal.items()}
    out.update({qid: sorted(vals, reverse=True) for qid, vals in preferred.items()})
    return out


def fetch_label_values(client: SparqlClient, src: dict[str, Any], min_sitelinks: int,
                       prop: str) -> dict[str, list[str]]:
    """English or mul labels of the items linked by `prop` (e.g. P734 family name): {qid: [label, ...]}."""
    pattern = membership_pattern(src)
    body = f"""
SELECT ?item ?vl WHERE {{
  {{ SELECT DISTINCT ?item WHERE {{
  {pattern}
  }} }}
  ?item wikibase:sitelinks ?sl . FILTER(?sl >= {int(min_sitelinks)})
  ?item wdt:{prop} ?v .
  ?v rdfs:label ?vl . FILTER(LANG(?vl) = "en" || LANG(?vl) = "mul")
}}
"""
    out: dict[str, set[str]] = {}
    for row in client.query(body):
        out.setdefault(qid_of(row["item"]), set()).add(row["vl"])
    return {k: sorted(v) for k, v in out.items()}


def parse_year(value: str) -> int | None:
    """Year from an xsd:dateTime literal such as '1969-07-20T00:00:00Z' or '-0500-01-01T00:00:00Z'."""
    value = value.strip()
    if not value:
        return None
    negative = value.startswith("-")
    digits = value.lstrip("+-").split("-", 1)[0]
    if not digits.isdigit():
        return None
    year = int(digits)
    return -year if negative else year


def convert_quantity(values: list[tuple[float, str]], dimension: str, target_factor: float) -> float | None:
    """Largest value with a known unit of `dimension`, converted into the target unit."""
    converted = [
        amount * UNITS[unit][1] / target_factor
        for amount, unit in values
        if unit in UNITS and UNITS[unit][0] == dimension
    ]
    return max(converted) if converted else None


def _literal_variants(text: str) -> list[str]:
    variants = {text, text.lower(), text[:1].upper() + text[1:], text.title()}
    return sorted(v for v in variants if v)


def _sparql_string(text: str, lang: str = "en") -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"@' + lang


def lookup_labels(client: SparqlClient, names: list[str], src: dict[str, Any] | None,
                  min_sitelinks: int = 1, include_aliases: bool = False,
                  chunk: int = 250) -> dict[str, list[tuple[str, int]]]:
    """Find Wikidata items whose English or mul label (optionally alias) equals a name.

    With `src`, only category members match (candidate verification); without it, any item
    except disambiguation pages, people, works and other misleading senses (popularity lookup).
    Returns {name: [(qid, sitelinks), ...]} sorted by sitelinks descending.
    """
    by_literal: dict[str, set[str]] = {}
    for name in names:
        for variant in _literal_variants(name):
            by_literal.setdefault(variant, set()).add(name)
    literals = sorted(by_literal)
    results: dict[str, dict[str, int]] = {}
    if src is not None:
        constraint = "{ SELECT DISTINCT ?item WHERE {\n  " + membership_pattern(src) + "\n  } }"
    else:
        excluded = " ".join(f"wd:{c}" for c in LOOKUP_EXCLUDED_CLASSES)
        constraint = f"FILTER NOT EXISTS {{ VALUES ?bad {{ {excluded} }} ?item wdt:P31 ?bad . }}"
    label_pattern = "?item rdfs:label ?s ."
    if include_aliases:
        label_pattern = "{ ?item rdfs:label ?s . } UNION { ?item skos:altLabel ?s . }"
    for start in range(0, len(literals), chunk):
        part = literals[start:start + chunk]
        values = " ".join(_sparql_string(s, lang) for s in part for lang in LABEL_LANGS)
        body = f"""
SELECT ?s ?item ?sl WHERE {{
  VALUES ?s {{ {values} }}
  {label_pattern}
  ?item wikibase:sitelinks ?sl . FILTER(?sl >= {int(min_sitelinks)})
  {constraint}
}}
"""
        for row in client.query(body):
            for name in by_literal.get(row["s"], ()):
                results.setdefault(name, {})[qid_of(row["item"])] = int(float(row["sl"]))
    return {
        name: sorted(hits.items(), key=lambda kv: (-kv[1], kv[0]))
        for name, hits in sorted(results.items())
    }


def fetch_term_starts(client: SparqlClient, src: dict[str, Any], min_sitelinks: int,
                      offices: list[str]) -> dict[str, int]:
    """Earliest term start (P39 position held, P580 start time qualifier) for any of `offices`:
    {qid: year}. Used as the Newer year of office holders (presidents, PMs, monarchs, popes)."""
    pattern = membership_pattern(src)
    values = " ".join(f"wd:{o}" for o in offices)
    body = f"""
SELECT ?item ?start WHERE {{
  {{ SELECT DISTINCT ?item WHERE {{
  {pattern}
  }} }}
  ?item wikibase:sitelinks ?sl . FILTER(?sl >= {int(min_sitelinks)})
  VALUES ?office {{ {values} }}
  ?item p:P39 ?st .
  ?st ps:P39 ?office ; pq:P580 ?start .
}}
"""
    out: dict[str, int] = {}
    for row in client.query(body):
        year = parse_year(row.get("start", ""))
        if year is None:
            continue
        qid = qid_of(row["item"])
        out[qid] = min(year, out.get(qid, year))
    return out


def lookup_wordnet_ids(client: SparqlClient, wn31_ids: list[str],
                       chunk: int = 400) -> dict[str, list[tuple[str, int]]]:
    """Wikidata items carrying a WordNet 3.1 synset id (P8814): {id: [(qid, sitelinks), ...]}
    sorted by sitelinks descending."""
    out: dict[str, dict[str, int]] = {}
    ids = sorted(set(wn31_ids))
    for start in range(0, len(ids), chunk):
        part = ids[start:start + chunk]
        values = " ".join(f'"{i}"' for i in part)
        body = f"""
SELECT ?w ?item ?sl WHERE {{
  VALUES ?w {{ {values} }}
  ?item wdt:P8814 ?w ; wikibase:sitelinks ?sl .
}}
"""
        for row in client.query(body):
            out.setdefault(row["w"], {})[qid_of(row["item"])] = int(float(row["sl"]))
    return {w: sorted(h.items(), key=lambda kv: (-kv[1], kv[0])) for w, h in out.items()}
