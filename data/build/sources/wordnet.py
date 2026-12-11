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
    for corpus in ("wordnet", "wordnet31", "omw-1.4"):
        try:
            nltk.data.find(f"corpora/{corpus}.zip")
        except LookupError:
            nltk.download(corpus, download_dir=str(data_dir), quiet=True)


def _wn():
    from nltk.corpus import wordnet as wn  # imported lazily so init() can set the path first
    return wn


def _wn31():
    from nltk.corpus import wordnet31  # WordNet 3.1, only used to map synsets to Wikidata P8814
    return wordnet31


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


@lru_cache(maxsize=None)
def is_common_noun(word: str) -> bool:
    """True if WordNet has `word` as a lowercase noun lemma ("woman", "mouse"), so "Beethoven" or
    "Haydn", which WordNet only knows capitalized, are not mistaken for ordinary words."""
    target = word.strip().lower().replace(" ", "_")
    return any(lemma.name() == target
               for synset in _wn().synsets(target, pos="n") for lemma in synset.lemmas())


@lru_cache(maxsize=None)
def wn31_id(synset_name: str) -> str | None:
    """WordNet 3.1 id of a (3.0) synset in Wikidata's P8814 format, e.g. "02086723-n".

    NLTK's default WordNet is 3.0; synset names are mostly stable in 3.1, so the same name is
    tried first and accepted when the lemma sets overlap; otherwise the 3.1 synset of the first
    lemma with the largest lemma overlap is used.
    """
    wn, wn31 = _wn(), _wn31()
    try:
        s30 = wn.synset(synset_name)
    except Exception:
        return None
    lemmas = {l.lower() for l in s30.lemma_names()}
    best = None
    try:
        same = wn31.synset(synset_name)
        if lemmas & {l.lower() for l in same.lemma_names()}:
            best = same
    except Exception:
        pass
    if best is None:
        scored = []
        for cand in wn31.synsets(s30.lemma_names()[0], pos=s30.pos()):
            overlap = len(lemmas & {l.lower() for l in cand.lemma_names()})
            if overlap:
                scored.append((overlap, -len(scored), cand))
        if scored:
            best = max(scored, key=lambda t: (t[0], t[1]))[2]
    if best is None:
        return None
    return f"{best.offset():08d}-{best.pos() if best.pos() != 's' else 'a'}"


@lru_cache(maxsize=None)
def names_other_concept(lemma: str, synset_name: str) -> bool:
    """True if `lemma` is the headword (first lemma) of another noun synset. Such a secondary
    lemma ("hedgehog" in the porcupine synset, "painter" in the cougar synset, "gold" in the
    amber-colour synset) means a different thing to players and must not become an alias here."""
    wn = _wn()
    key = lemma.strip().lower().replace(" ", "_")
    try:
        own_lex = wn.synset(synset_name).lexname()
    except Exception:
        own_lex = ""
    for synset in wn.synsets(key, pos="n"):
        if synset.name() == synset_name:
            continue
        # The plant and the food (garlic.n.01 / garlic.n.02) are the same thing to players.
        if {own_lex, synset.lexname()} <= {"noun.plant", "noun.food"}:
            continue
        if synset.lemma_names()[0].lower() == key:
            return True
    return False


_NATURAL_LEXNAMES = {"noun.plant", "noun.food", "noun.animal"}
_ABSTRACT_LEXNAMES = {"noun.cognition", "noun.attribute", "noun.feeling", "noun.act", "noun.state",
                      "noun.communication", "noun.event", "noun.process", "noun.relation",
                      "noun.time", "noun.quantity", "noun.motive", "noun.phenomenon", "noun.Tops"}
_PLANT_FOOD = {"noun.plant", "noun.food"}


def is_natural(synset_name: str) -> bool:
    """True for plant, food and animal senses."""
    try:
        return _wn().synset(synset_name).lexname() in _NATURAL_LEXNAMES
    except Exception:
        return False


@lru_cache(maxsize=None)
def sibling_wn31_ids(synset_name: str) -> tuple[str, ...]:
    """WordNet 3.1 ids of the other plant/food senses headed by the same word: garlic as
    food (garlic.n.02) -> garlic the plant (garlic.n.01), whose Wikidata item carries P8814.
    Empty unless `synset_name` is itself a plant/food sense (animal senses of one word are often
    different animals: the peacock bird and the peacock butterfly)."""
    wn = _wn()
    try:
        synset = wn.synset(synset_name)
    except Exception:
        return ()
    if synset.lexname() not in _PLANT_FOOD:
        return ()
    head = synset.lemma_names()[0]
    out = []
    for other in wn.synsets(head, pos="n"):
        if other == synset or other.lexname() not in _PLANT_FOOD:
            continue
        if other.lemma_names()[0].lower() != head.lower():
            continue
        wid = wn31_id(other.name())
        if wid:
            out.append(wid)
    return tuple(out)


@lru_cache(maxsize=None)
def is_primary_sense(lemma: str, synset_name: str, max_rank: int = 0) -> bool:
    """True if `synset_name` is the most frequent noun sense of `lemma` (WordNet sense order),
    ignoring abstract senses ranked above it: the organ is the primary concrete "heart"
    (heart.n.01 is "the locus of feelings"), so it is still the heart players mean.
    `max_rank=1` also accepts the second concrete sense (table.n.02 the furniture after
    table.n.01 the data table; skirt.n.02 the garment), but not kettle.n.04 "kettledrum"."""
    wn = _wn()
    synsets = wn.synsets(lemma.strip().replace(" ", "_"), pos="n")
    if not synsets:
        return False
    concrete_before = 0
    for synset in synsets:
        if synset.name() == synset_name:
            if concrete_before <= max_rank:
                return True
            break
        if synset.lexname() not in _ABSTRACT_LEXNAMES:
            concrete_before += 1
    # Primary sense is the plant and this is the food (or vice versa): same thing.
    try:
        own_lex = wn.synset(synset_name).lexname()
    except Exception:
        return False
    return {own_lex, synsets[0].lexname()} <= {"noun.plant", "noun.food"}


@lru_cache(maxsize=None)
def headword_count(synset_name: str) -> int:
    """SemCor frequency of the synset's first lemma in this sense (0 if unseen)."""
    try:
        return _wn().synset(synset_name).lemmas()[0].count()
    except Exception:
        return 0


def is_everyday_word(lemma: str, synset_name: str) -> bool:
    """An ordinary English word for this concept: a lowercase headword whose first or second
    concrete sense this is, seen in real text (SemCor count >= 1). "herring", "tulip", "yew"
    are; "hacksaw" (never in SemCor) and "kettle" as the kettledrum (4th sense) are not."""
    key = lemma.strip().lower().replace(" ", "_")
    try:
        synset = _wn().synset(synset_name)
    except Exception:
        return False
    first = synset.lemma_names()[0]
    if first != key or not first[:1].islower():
        return False
    return headword_count(synset_name) >= 1 and is_primary_sense(lemma, synset_name, max_rank=1)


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
