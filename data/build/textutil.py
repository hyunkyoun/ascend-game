"""Text helpers shared by the bank build: normalization, typeability, alias filtering, plurals.

`normalize_key` mirrors the engine's matcher normalization (NFKD, strip accents, lowercase,
drop punctuation and spaces, drop a leading "the") so that the build dedupes names exactly the
way the game will match them.
"""

from __future__ import annotations

import re
import unicodedata

import inflect

_INFLECT = inflect.engine()

# Letters that NFKD does not decompose into ASCII.
_SPECIAL_FOLDS = {
    "ß": "ss", "æ": "ae", "Æ": "AE", "ø": "o", "Ø": "O", "œ": "oe", "Œ": "OE",
    "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ð": "d", "Ð": "D", "þ": "th", "Þ": "Th",
    "ı": "i", "ħ": "h", "Ħ": "H", "ŋ": "ng",
    "‘": "'", "’": "'", "ʼ": "'", "ʻ": "'", "“": '"', "”": '"',
    "–": "-", "—": "-", "‐": "-", "‑": "-", " ": " ",
}

# Characters allowed in a typeable name after accent folding.
_TYPEABLE_RE = re.compile(r"^[A-Za-z0-9 '\-.,&!?:/+]+$")
_PAREN_RE = re.compile(r"\s*[\(\[].*?[\)\]]\s*")
_SPACE_RE = re.compile(r"\s+")
_WIKI_QUOTES_RE = re.compile(r"'{2,}")
_DOMAIN_RE = re.compile(r"\.(com|org|net|co|io|gov|edu|info|uk|de|fr)\b", re.IGNORECASE)

MAX_NAME_LEN = 40
MAX_ALIAS_WORDS = 6


def fold_accents(text: str) -> str:
    """Return `text` with accents removed and special letters folded to ASCII where possible."""
    text = "".join(_SPECIAL_FOLDS.get(ch, ch) for ch in text)
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def normalize_key(text: str) -> str:
    """Matcher key: folded, lowercase, letters and digits only, leading "the" removed."""
    folded = fold_accents(text).lower().strip()
    if folded.startswith("the "):
        folded = folded[4:]
    return "".join(ch for ch in folded if ch.isalnum())


def is_typeable(text: str) -> bool:
    """True if a player can type `text` on a Latin keyboard (after accent folding)."""
    folded = fold_accents(text)
    return bool(folded) and bool(_TYPEABLE_RE.match(folded)) and any(c.isalpha() for c in folded)


_QUOTE_FIXES = {"‘": "'", "’": "'", "ʼ": "'", "“": '"', "”": '"',
                "–": "-", "—": "-", "‐": "-", "‑": "-", " ": " "}


_ORIGIN_TAG_RE = re.compile(r"\s+(?:PDO|PGI|PAT|DOP|AOP|AOC|IGP|TSG|DOC|DOCG)$")


def clean_label(label: str) -> str:
    """Strip disambiguation suffixes like " (planet)", straighten quotes and collapse whitespace."""
    label = "".join(_QUOTE_FIXES.get(ch, ch) for ch in label)
    label = _WIKI_QUOTES_RE.sub("", label)  # "'' The Wild Bunch ''" (wiki italics markup)
    label = _PAREN_RE.sub(" ", label)
    label = _SPACE_RE.sub(" ", label).strip(" ,;")
    # EU / Italian protected-name tags are not part of the name: "Taleggio PDO", "Buccellato PAT"
    label = _ORIGIN_TAG_RE.sub("", label)
    return label


def display_case(label: str) -> str:
    """Capitalize the first letter of an all-lowercase label ("domestic cat" -> "Domestic cat").

    Labels with any capital letter ("iPhone", "Golden Retriever") are left alone.
    """
    if label and label == label.lower():
        return label[0].upper() + label[1:]
    return label


def is_common_noun_label(label: str) -> bool:
    """Heuristic: a label written entirely in lowercase is a common noun (pluralizable)."""
    return label == label.lower()


def initials(text: str) -> str:
    """Initial letters of the significant words, uppercased ("United States of America" -> "USA")."""
    words = re.findall(r"[A-Za-z]+", fold_accents(text))
    return "".join(w[0] for w in words).upper()


def initials_with_minor(text: str) -> str:
    """Initials skipping minor words ("United States of America" -> "USA" and "Republic of Korea" -> "RK")."""
    minor = {"of", "the", "and", "de", "du", "la", "le", "da", "di", "del", "for", "in", "on"}
    words = [w for w in re.findall(r"[A-Za-z]+", fold_accents(text)) if w.lower() not in minor]
    return "".join(w[0] for w in words).upper()


def looks_like_code(alias: str) -> bool:
    """Short all-caps or mixed letter-digit tokens such as "GAB", "ga", "US-NY", "F-16"."""
    compact = alias.replace(".", "").replace("-", "").replace(" ", "")
    if len(compact) <= 2:
        return True
    if compact.isupper() and len(compact) <= 5:
        return True
    if re.fullmatch(r"[A-Za-z]{1,3}\d+[A-Za-z]?", compact):
        return True
    return False


_NOT_A_NAME_RE = re.compile(r"^Mint of |\s(?:com|org|net)$", re.IGNORECASE)


def alias_ok(alias: str, name: str, other_names: list[str], taxon_names: set[str],
             allowed_codes: frozenset[str] | set[str] = frozenset()) -> bool:
    """Decide whether a Wikidata/WordNet alias is worth keeping.

    Drops: parentheses, overly long or wordy strings, untypeable text, scientific binomials
    (when known from P225), codes, and short all-caps strings unless they are the acronym of
    the name or another alias ("USA" for "United States of America" is kept; "GAB" is dropped).
    `allowed_codes` (matcher keys, from overrides.yaml) lets known abbreviations such as "PS4",
    "N64" or "GTA V" through the code filter.
    """
    if not alias or alias == name:
        return False
    if normalize_key(alias) in allowed_codes and is_typeable(alias):
        return True
    if any(ch in alias for ch in "()[]{};|\"=_@#"):
        return False
    # Merged-in Wikidata items that aren't the thing: coin mints ("Mint of Carthage") and website
    # names with the dot lost ("IGN com").
    if _NOT_A_NAME_RE.search(alias):
        return False
    if len(alias) > MAX_NAME_LEN or len(alias.split()) > MAX_ALIAS_WORDS:
        return False
    if not is_typeable(alias):
        return False
    if ":" in alias or ("," in alias and "," not in name):
        return False
    if _DOMAIN_RE.search(alias) and not _DOMAIN_RE.search(name):
        return False  # "7up.com", "Python.org": a website, not a name
    if any(ch.isdigit() for ch in alias) and not any(ch.isdigit() for ch in name):
        return False
    if is_scientific_alias(alias, taxon_names):
        return False
    if looks_like_code(alias):
        compact = alias.replace(".", "").replace(" ", "")
        if compact.isalpha() and compact.isupper() and 2 <= len(compact) <= 5:
            for full in [name, *other_names]:
                if compact in (initials(full), initials_with_minor(full)) and len(full) > len(compact) + 2:
                    return True
        return False
    if len(normalize_key(alias)) < 2:
        return False
    return True


_LATIN_SUFFIX_RE = re.compile(r"(idae|inae|iformes|oidea|ini|aceae|ales|opsida|phyta|morpha)$")
_PARTICLES = {"de", "da", "di", "del", "della", "van", "von", "der", "den", "ten", "ter", "la", "le", "du",
              "y", "bin", "al", "el", "dos", "das", "do", "of", "the", "and", "zu", "af", "e"}


def is_scientific_alias(alias: str, taxon_names: set[str]) -> bool:
    """Taxon names (P225 values seen in the category), their genera, and Latin family-style words."""
    lower = alias.lower()
    if lower in taxon_names:
        return True
    words = alias.split()
    if len(words) == 1 and alias[:1].isupper() and _LATIN_SUFFIX_RE.search(lower):
        return True
    if len(words) == 2 and words[1].islower() and taxon_names:
        genera = {t.split()[0] for t in taxon_names}
        if words[0].lower() in genera:
            return True
    return False


def surname_variants(surname: str) -> list[str]:
    """The surname plus its form without leading particles: "van Beethoven" -> ["van Beethoven",
    "Beethoven"], "da Vinci" -> ["da Vinci", "Vinci"], "de la Fontaine" -> [..., "Fontaine"]."""
    out = [surname]
    words = surname.split()
    while len(words) > 1 and words[0].lower().rstrip("'") in _PARTICLES:
        words = words[1:]
        out.append(" ".join(words))
    if len(words) == 1 and re.match(r"^(d'|D'|l'|L')\w", words[0]):
        out.append(words[0][2:])
    return list(dict.fromkeys(out))


def person_alias_ok(alias: str, name: str = "") -> bool:
    """Extra filter for people: no initials, no "Surname given" inversions, at most 4 words."""
    words = alias.replace("-", " ").split()
    if len(words) > 4:
        return False
    name_words = name.replace("-", " ").split()
    # "Dickens Charles" for "Charles Dickens", "Sagan CE", and also catalogue junk that starts with
    # the surname ("Hamilton Mathematics Institute", "Federer Express"); the rare real alias of this
    # shape ("Leia Organa" for "Princess Leia") goes in overrides.yaml
    if len(words) >= 2 and len(name_words) >= 2 and words[0].lower() == name_words[-1].lower():
        return False
    for i, word in enumerate(words):
        bare = word.strip(".'")
        if len(bare) <= 1 or word.endswith("."):
            return False
        if i > 0 and word[:1].islower() and word.lower() not in _PARTICLES:
            return False
    return True


def _transfer_case(template: str, text: str) -> str:
    """Copy the first-letter capitalization of each word of `template` onto `text`."""
    t_words, words = template.split(" "), text.split(" ")
    if len(t_words) != len(words):
        return text[:1].upper() + text[1:] if template[:1].isupper() else text
    return " ".join(
        (w[:1].upper() + w[1:]) if tw[:1].isupper() else w for tw, w in zip(t_words, words)
    )


def is_plural_form(form: str) -> bool:
    """True if inflect thinks the last word is already plural ("Mutts", "Bourbonnais")."""
    last = form.split(" ")[-1].lower()
    try:
        return bool(_INFLECT.singular_noun(last)) and not last.endswith("ss")
    except Exception:
        return False


def singular_of(form: str) -> str | None:
    """Singular of a plural phrase, or None."""
    try:
        singular = _INFLECT.singular_noun(form.lower())
    except Exception:
        return None
    return _transfer_case(form, singular) if singular else None


def plurals_for(form: str, irregular: dict[str, list[str]] | None = None,
                known_word=None) -> list[str]:
    """Candidate plural forms of a singular noun phrase, plus WordNet irregular plurals of the
    last word.

    inflect is run on the lowercased phrase (it treats capitalized words as proper nouns and
    would give "Berrys"); capitalization is copied back afterwards. When the last word is not a
    known English noun (`known_word` callback), nothing rule-based is offered: the engine already
    pluralizes every name by rule, and guessing here gave forms like "Caddisflys". The build
    later drops every candidate the engine's own rules produce, so only irregular plurals ship.
    """
    out: list[str] = []
    if is_plural_form(form):
        return out
    lower = form.lower()
    last = lower.split(" ")[-1]
    plural = None
    if known_word is None or known_word(last):
        try:
            plural = _INFLECT.plural_noun(lower)
        except Exception:  # inflect raises on some odd inputs
            plural = None
        if plural and re.search(r"[^aeiouz]zzes$", plural):
            plural = plural[:-4] + "zes"
    if plural and plural != lower:
        out.append(_transfer_case(form, plural))
    if irregular:
        head, _, last = form.rpartition(" ")
        for irr in irregular.get(last.lower(), []):
            if last[:1].isupper():
                irr = irr[:1].upper() + irr[1:]
            candidate = f"{head} {irr}" if head else irr
            if candidate != form and candidate not in out:
                out.append(candidate)
    return out
