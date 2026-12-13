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
import re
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
            include_root: bool = False, leaves_only: bool = False,
            instances: bool = True) -> list[WordNetMember]:
    """Hyponym closure of `root`, skipping the subtrees rooted at `exclude`. With
    `instances=False`, named individuals (instance hyponyms: "USS Cole", "Nautilus") are left out."""
    wn = _wn()
    roots = [root] if isinstance(root, str) else list(root)
    excluded = {wn.synset(e) for e in (exclude or [])}
    seen: dict[str, WordNetMember] = {}
    stack: list[tuple[Any, int]] = [(wn.synset(r), 0) for r in roots]
    while stack:
        synset, depth = stack.pop()
        if synset in excluded or synset.name() in seen:
            continue
        children = synset.hyponyms() + (synset.instance_hyponyms() if instances else [])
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
        # The plant and the food (garlic.n.01 / garlic.n.02), or the fish and its meat
        # (tuna.n.01 / tuna.n.03), are the same thing to players.
        if same_thing(own_lex, synset.lexname()):
            continue
        if synset.lemma_names()[0].lower() == key:
            return True
    return False


_NATURAL_LEXNAMES = {"noun.plant", "noun.food", "noun.animal"}
_ABSTRACT_LEXNAMES = {"noun.cognition", "noun.attribute", "noun.feeling", "noun.act", "noun.state",
                      "noun.communication", "noun.event", "noun.process", "noun.relation",
                      "noun.time", "noun.quantity", "noun.motive", "noun.phenomenon", "noun.Tops"}
_PLANT_FOOD = {"noun.plant", "noun.food"}


def same_thing(lex_a: str, lex_b: str) -> bool:
    """Senses players treat as one thing: plant/food (garlic), animal/food (tuna, herring).
    Two animal senses are not (the peacock bird and the peacock butterfly)."""
    pair = {lex_a, lex_b}
    return pair <= _PLANT_FOOD or pair == {"noun.animal", "noun.food"}


def is_first_sense(lemma: str, synset_name: str) -> bool:
    """True if `synset_name` is the lemma's first noun sense, passing over only earlier senses that
    are the same thing (tuna the food before tuna the fish). Stricter than is_primary_sense: used
    where a same-label Wikidata item stands in for the synset, since that item is the label's
    first sense ("Kiss" the act, not the cookie; "Aster" the flower, not the cell part)."""
    try:
        own = _wn().synset(synset_name)
    except Exception:
        return False
    key = lemma.strip().lower().replace(" ", "_")
    own_form = next((n for n in own.lemma_names() if n.lower() == key), key)
    for s in _wn().synsets(key, pos="n"):
        if s == own:
            return True
        if same_thing(s.lexname(), own.lexname()):
            continue
        # A sense where the word is only a secondary lemma ("kale" = money, under boodle.n.01)
        # isn't what a same-label item means; nor is the music when this is the dance (both
        # abstract: "conga", "rumba"); nor an acronym (WASP before wasp), whose Wikidata item has
        # another label. A capitalized sense still counts: "Surrey" the county and "Medusa" the
        # Gorgon are what a same-label item for the carriage or the jellyfish would really be.
        first = s.lemma_names()[0]
        if first.lower() != key or (first.isupper() and not own_form.isupper()):
            continue
        if s.lexname() in _ABSTRACT_LEXNAMES and own.lexname() in _ABSTRACT_LEXNAMES:
            continue
        return False
    return False


def affix_short_form_ok(short: str, roots: list[str]) -> bool:
    """A name with its generic affix removed ("Gouda" from "Gouda cheese") may be an alias unless it
    is an ordinary word: a lowercase WordNet lemma ("Blue", "Fresh", "Quarter", "Shire", "Carrot")
    in a sense outside `roots`, or a phrase with a lowercase word ("Puffed rice", "Sheep milk").
    Proper names are fine ("Fuji", "Arabian", "Lancashire", "Black Forest"): in the category they
    can only mean the member."""
    words = short.split()
    if any(w[:1].islower() for w in words[1:]):
        return False
    key = short.replace(" ", "_").lower()
    common = [s for s in _wn().synsets(key)
              if any(l.name().lower() == key and l.name()[:1].islower() for l in s.lemmas())]
    return all(roots and in_closure_synset(roots, s) for s in common)


def in_closure_synset(roots: list[str], synset) -> bool:
    wn = _wn()
    root_set = {wn.synset(r) for r in roots}
    paths = synset.hypernym_paths()
    for inst in synset.instance_hypernyms():
        paths.extend(inst.hypernym_paths())
    return any(r in path for path in paths for r in root_set)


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
    Also the fish and its meat (tuna). Never another animal sense
    (the peacock bird and the peacock butterfly are different animals)."""
    wn = _wn()
    try:
        synset = wn.synset(synset_name)
    except Exception:
        return ()
    if synset.lexname() not in _NATURAL_LEXNAMES:
        return ()
    head = synset.lemma_names()[0]
    out = []
    for other in wn.synsets(head, pos="n"):
        if other == synset or not same_thing(synset.lexname(), other.lexname()):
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
    try:
        own_lex = wn.synset(synset_name).lexname()
    except Exception:
        return False
    concrete_before = 0
    for synset in synsets:
        if synset.name() == synset_name:
            if concrete_before <= max_rank:
                return True
            break
        # Abstract senses don't compete, nor does the same thing as food (tuna the fish/the meat).
        if synset.lexname() not in _ABSTRACT_LEXNAMES and not same_thing(own_lex, synset.lexname()):
            concrete_before += 1
    # Primary sense is the plant and this is the food, or the food and this is the fish: same thing.
    return same_thing(own_lex, synsets[0].lexname())


def concrete_sense_in(lemma: str, lexnames: set[str]) -> str | None:
    """The first of `lemma`'s first two concrete noun senses whose lexname is allowed, else None."""
    concrete = [s for s in _wn().synsets(lemma.strip().replace(" ", "_"), pos="n")
                if s.lexname() not in _ABSTRACT_LEXNAMES][:2]
    return next((s.name() for s in concrete if s.lexname() in lexnames), None)


def headword_is_lowercase(synset_name: str) -> bool:
    try:
        return _wn().synset(synset_name).lemma_names()[0][:1].islower()
    except Exception:
        return False


@lru_cache(maxsize=None)
def headword_count(synset_name: str) -> int:
    """SemCor frequency of the synset's first lemma in this sense (0 if unseen)."""
    try:
        return _wn().synset(synset_name).lemmas()[0].count()
    except Exception:
        return 0


@lru_cache(maxsize=1)
def _compound_tokens() -> dict[str, int]:
    """How many multiword noun lemmas contain each word ("white birch", "birch bark" -> birch)."""
    counts: dict[str, int] = {}
    for name in _wn().all_lemma_names(pos="n"):
        if "_" in name:
            for token in set(name.lower().split("_")):
                counts[token] = counts.get(token, 0) + 1
    return counts


def is_everyday_word(lemma: str, synset_name: str) -> bool:
    """An ordinary English word for this concept: a lowercase headword in its first concrete sense
    (earlier senses that are the same thing, the wood before the tree, don't count) that is in
    real use: seen in SemCor, or the stem of at least 3 WordNet compounds ("birch", "yew",
    "herring", "saw"). SemCor alone is too sparse (it never saw "birch" or "saw"). A second
    sense would borrow the word's fame: "aster" the cell part, "pin" the leg. "hacksaw" (no
    compounds, unseen) and "kettle" as the kettledrum are not everyday words."""
    key = lemma.strip().lower().replace(" ", "_")
    try:
        synset = _wn().synset(synset_name)
    except Exception:
        return False
    first = synset.lemma_names()[0]
    if first != key or not first[:1].islower():
        return False
    if not is_primary_sense(lemma, synset_name, max_rank=0):
        return False
    seen = sum(l.count() for s in _wn().synsets(key, pos="n") for l in s.lemmas() if l.name().lower() == key)
    return seen >= 1 or ("_" not in key and _compound_tokens().get(key, 0) >= 3)


def display_index(names: list[str], synset_name: str) -> int:
    """Which of a synset's lemmas (display strings, headword first) to show as the item's name.
    Conservative: the headword, unless the headword is itself a bad name for this thing and the
    replacement is at least as well attested:
    * a lemma that SemCor attests for this sense more often than the headword ("Index finger"
      4 vs "index" 0), when the headword is ambiguous (an earlier sense is another thing);
    * a longer lemma spelling out an adjective headword ("Nasal bone", "Electric automobile"),
      when the word is mainly an adjective (adjective uses at least 2 and twice the noun uses;
      "Cardinal" 3 vs 2 stays Cardinal).
    Never a scientific or capitalized lemma, an "atomic number N" or a lemma naming another
    concept. World-knowledge choices (Okra, Emperor moth) are overrides.yaml entries."""
    if len(names) < 2:
        return 0
    try:
        own = _wn().synset(synset_name)
    except Exception:
        return 0
    counts = {l.name().replace("_", " ").lower(): l.count() for l in own.lemmas()
              if l.name()[:1].islower()}
    head = names[0].lower()
    key = head.replace(" ", "_")
    if head not in counts:
        return 0
    rivals = []
    for s in _wn().synsets(key, pos="n"):
        if s == own:
            break
        first = s.lemma_names()[0]
        if (first.lower() != key or first[:1].isupper() or same_thing(s.lexname(), own.lexname())
                or (s.lexname() in _ABSTRACT_LEXNAMES and own.lexname() in _ABSTRACT_LEXNAMES)):
            continue
        rivals.append(s)

    def usable(name: str) -> bool:
        low = name.lower()
        return (low in counts and not _ATOMIC_NUMBER_RE.match(low)
                and not names_other_concept(name, synset_name))

    if rivals:
        best, best_count = 0, counts[head]
        for i, name in enumerate(names[1:], 1):
            if usable(name) and counts[name.lower()] > best_count:
                best, best_count = i, counts[name.lower()]
        if best:
            return best
    uses = {"n": 0, "a": 0}
    for s in _wn().synsets(key):
        pos = "a" if s.pos() in ("a", "s") else s.pos()
        if pos in uses:
            uses[pos] += sum(l.count() for l in s.lemmas() if l.name().lower() == key)
    if uses["a"] >= 2 and uses["a"] >= 2 * uses["n"]:
        for i, name in enumerate(names[1:], 1):
            if usable(name) and head in name.lower().split():
                return i
    return 0


_ATOMIC_NUMBER_RE = re.compile(r"^atomic number \d+$")


def synset_lemmas(synset_name: str) -> set[str]:
    """The synset's lemmas, lowercased with spaces ("pipe organ", "organ")."""
    try:
        return {n.lower().replace("_", " ") for n in _wn().synset(synset_name).lemma_names()}
    except Exception:
        return set()


def is_adjective_word(word: str) -> bool:
    """True if WordNet knows `word` as an adjective or adverb ("Crazy", "Fat", "Grievous")."""
    key = word.strip().lower().replace(" ", "_")
    return any(s.pos() in ("a", "s", "r") for s in _wn().synsets(key))


def is_verb_form(word: str) -> bool:
    """True for an -ing or -ed form of an English verb ("Moaning", "Sorting", "Whomping")."""
    low = word.strip().lower()
    if not (low.endswith("ing") or low.endswith("ed")) or " " in low:
        return False
    base = _wn().morphy(low, "v")
    return bool(base) and base != low or (low.endswith("ing") and bool(_wn().synsets(low[:-3], pos="v")))


def is_ordinary_word(word: str) -> bool:
    """True if `word` reads as an ordinary English word rather than a name: an adjective or
    adverb ("Crazy", "Fat", "Comic", "West"), or a common noun in real use with no capitalized
    (proper-name) sense ("Disco", "Bumblebee", "Snowball"). "Homer" (also the poet), "Marge"
    and "Lisa" are names."""
    key = word.strip().lower().replace(" ", "_")
    synsets = _wn().synsets(key)
    if not synsets:
        return False
    if any(s.pos() in ("a", "s", "r") for s in synsets):
        return True
    nouns = [s for s in synsets if s.pos() == "n"]
    lemma_names = [l.name() for s in nouns for l in s.lemmas() if l.name().lower() == key]
    if not lemma_names or any(n[:1].isupper() for n in lemma_names):
        return False
    seen = sum(l.count() for s in nouns for l in s.lemmas() if l.name().lower() == key)
    return seen >= 1 or _compound_tokens().get(key, 0) >= 3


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
