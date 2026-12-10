"""WordNet access for the bank build (nltk).

A category's `wordnet` source names a root synset; its hyponym closure (instance hyponyms
included) supplies members and/or alias synonyms. Lemmas are turned into display strings
("golden_retriever" -> "Golden retriever") and scientific names are filtered out using the set of
genus names WordNet itself knows ("Malus pumila" is dropped because "Malus" is a genus).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any

import nltk

_DATA_DIR: Path | None = None


def init(data_dir: Path) -> None:
    """Point nltk at `data_dir` and download wordnet + omw-1.4 there if missing."""
    global _DATA_DIR
    _DATA_DIR = data_dir
    data_dir.mkdir(parents=True, exist_ok=True)
    if str(data_dir) not in nltk.data.path:
        nltk.data.path.insert(0, str(data_dir))
    for corpus in ("wordnet", "omw-1.4"):
        try:
            nltk.data.find(f"corpora/{corpus}.zip")
        except LookupError:
            nltk.download(corpus, download_dir=str(data_dir), quiet=True)


def _wn():
    from nltk.corpus import wordnet as wn  # imported lazily so init() can set the path first
    return wn


@dataclass
class WordNetMember:
    """One synset of a category closure."""

    synset: str
    names: list[str] = field(default_factory=list)  # display lemmas, best first
    common: bool = True  # lemma written in lowercase in WordNet (pluralizable)
    count: int = 0  # SemCor frequency of the synset's lemmas
    depth: int = 0


@lru_cache(maxsize=1)
def genus_names() -> frozenset[str]:
    """Lowercase lemmas that name a taxonomic genus, family or order (e.g. "malus", "felis")."""
    wn = _wn()
    roots = ["genus.n.02", "family.n.06", "order.n.07", "class.n.07", "phylum.n.01"]
    names: set[str] = set()
    for root in roots:
        try:
            synset = wn.synset(root)
        except Exception:
            continue
        for s in synset.closure(lambda x: x.hyponyms() + x.instance_hyponyms()):
            for lemma in s.lemma_names():
                for token in lemma.lower().split("_"):
                    if token not in {"genus", "family", "order", "class", "phylum"}:
                        names.add(token)
    return frozenset(names)


def is_scientific(lemma: str) -> bool:
    """True for binomials and taxon names ("Felis_concolor", "genus_Felis", "Malus_pumila")."""
    tokens = lemma.split("_")
    lower = [t.lower() for t in tokens]
    if lower[0] in {"genus", "family", "order", "suborder", "class", "subclass", "phylum", "subfamily"}:
        return True
    if len(tokens) >= 2 and tokens[0][:1].isupper() and tokens[1][:1].islower() and lower[0] in genus_names():
        return True
    return False


def display(lemma: str) -> str:
    """'golden_retriever' -> 'Golden retriever'; 'Granny_Smith' -> 'Granny Smith'."""
    text = lemma.replace("_", " ")
    return text[:1].upper() + text[1:]


def members(root: str, exclude: list[str] | None = None, max_depth: int | None = None,
            include_root: bool = False, leaves_only: bool = False) -> list[WordNetMember]:
    """Hyponym closure of `root`, skipping the subtrees rooted at `exclude`."""
    wn = _wn()
    roots = [root] if isinstance(root, str) else list(root)
    excluded = {wn.synset(e) for e in (exclude or [])}
    seen: dict[str, WordNetMember] = {}
    stack: list[tuple[Any, int]] = [(wn.synset(r), 0) for r in roots]
    while stack:
        synset, depth = stack.pop()
        if synset in excluded or synset.name() in seen:
            continue
        children = synset.hyponyms() + synset.instance_hyponyms()
        if depth > 0 or include_root:
            if not (leaves_only and children):
                names = [display(l) for l in synset.lemma_names() if not is_scientific(l)]
                if names:
                    seen[synset.name()] = WordNetMember(
                        synset=synset.name(),
                        names=list(dict.fromkeys(names)),
                        common=synset.lemma_names()[0][:1].islower(),
                        count=sum(l.count() for l in synset.lemmas()),
                        depth=depth,
                    )
        if max_depth is None or depth < max_depth:
            for child in children:
                stack.append((child, depth + 1))
    return [seen[k] for k in sorted(seen)]


def in_closure(root: str, lemma: str) -> str | None:
    """Return the synset name if `lemma` names a hyponym of `root`, else None (candidate check)."""
    wn = _wn()
    roots = {wn.synset(r) for r in ([root] if isinstance(root, str) else root)}
    for synset in wn.synsets(lemma.replace(" ", "_"), pos="n"):
        paths = synset.hypernym_paths()
        inst = [h for h in synset.instance_hypernyms()]
        for extra in inst:
            paths.extend(extra.hypernym_paths())
        if any(r in path and r != synset for path in paths for r in roots):
            return synset.name()
    return None


@lru_cache(maxsize=None)
def is_noun(word: str) -> bool:
    """True if WordNet knows `word` as a noun (used to decide whether inflect can be trusted)."""
    return bool(_wn().synsets(word.replace(" ", "_"), pos="n"))


@lru_cache(maxsize=1)
def irregular_plurals() -> dict[str, list[str]]:
    """Singular -> irregular plurals, from WordNet's noun exception list (mice -> mouse, ...)."""
    wn = _wn()
    wn.ensure_loaded()
    exc = getattr(wn, "_exception_map", {}).get("n", {})
    out: dict[str, list[str]] = {}
    for plural, bases in exc.items():
        for base in bases:
            if plural != base and "_" not in plural:
                out.setdefault(base, []).append(plural)
    return {k: sorted(v) for k, v in out.items()}
