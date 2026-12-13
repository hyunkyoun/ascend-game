"""Unit tests for the bank build's generic rules (no network; WordNet from the local cache).

Run from the repo root:

    data/build/.venv/Scripts/python -m unittest discover -s data/build -p "test_*.py"
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_bank as bb  # noqa: E402
from sources import wikidata as wd  # noqa: E402
from sources import wordnet as wnet  # noqa: E402
from textutil import clean_label  # noqa: E402

wnet.init(bb.CACHE_DIR / "nltk_data")


def rec(name: str, sitelinks: int = 50, aliases: list[str] | None = None, **extra) -> dict:
    base = {"id": f"Q{abs(hash(name)) % 10**7}", "qid": None, "label": name, "aliases_raw": list(aliases or []),
            "sitelinks": sitelinks, "common": name == name.lower(), "taxon_names": set(),
            "scientific_label": False, "fields": {}, "origin": "wikidata", "wn31": set()}
    base.update(extra)
    return base


def build_items(cat: dict, records: list[dict]) -> list[dict]:
    b = bb.CategoryBuild({"id": "t", "name": "T", **cat}, {})
    b.records = records
    return b.finish()


class MembershipPatternTest(unittest.TestCase):
    def test_instances_default_is_unchanged(self):
        self.assertEqual(wd.membership_pattern({"class": "Q1"}), "?item wdt:P31/wdt:P279* wd:Q1 .")
        self.assertEqual(wd.membership_pattern({"class": ["Q1", "Q2"], "path": "wdt:P31"}),
                         "VALUES ?cls { wd:Q1 wd:Q2 } ?item wdt:P31 ?cls .")

    def test_subclasses_and_both(self):
        self.assertEqual(wd.membership_pattern({"class": "Q147538", "kinds": "subclasses"}),
                         "?item wdt:P279+ wd:Q147538 .")
        both = wd.membership_pattern({"class": ["Q1", "Q2"], "kinds": "both"})
        self.assertIn("{ ?item wdt:P279+ ?cls . } UNION { ?item wdt:P31/wdt:P279* ?cls . }", both)
        self.assertTrue(both.startswith("VALUES ?cls { wd:Q1 wd:Q2 }"))
        with self.assertRaises(ValueError):
            wd.membership_pattern({"class": "Q1", "kinds": "kind"})

    def test_include_unions_listed_items_and_keeps_filters(self):
        pat = wd.membership_pattern({"class": "Q1", "include": ["Q7", "Q8"], "extra": "FILTER(true)",
                                     "exclude": ["Q9"]})
        self.assertTrue(pat.startswith("{ ?item wdt:P31/wdt:P279* wd:Q1 . } UNION { VALUES ?item { wd:Q7 wd:Q8 } }"))
        self.assertIn("FILTER(true)", pat)
        self.assertIn("FILTER(?item NOT IN (wd:Q9))", pat)
        with self.assertRaises(ValueError):
            wd.membership_pattern({"include": ["Q7"]})


class MaxItemsTest(unittest.TestCase):
    def test_cap_keeps_most_sitelinks(self):
        records = [rec(f"Thing {i}", sitelinks=i + 1) for i in range(10)]
        items = build_items({"max_items": 3}, records)
        self.assertEqual(sorted(it["name"] for it in items), ["Thing 7", "Thing 8", "Thing 9"])

    def test_subclass_collections_have_a_default_cap(self):
        b = bb.CategoryBuild({"id": "t", "name": "T", "wikidata": {"class": "Q1", "kinds": "subclasses"}}, {})
        self.assertEqual(b.max_items(), bb.KINDS_MAX_ITEMS)
        self.assertIsNone(bb.CategoryBuild({"id": "t", "name": "T", "wikidata": {"class": "Q1"}}, {}).max_items())


class FictionalNamesTest(unittest.TestCase):
    def test_unique_given_names_and_shared_family_names(self):
        records = [rec("Homer Simpson", 90, ["Simpson"]), rec("Marge Simpson", 80, ["Simpson"]),
                   rec("Ned Flanders", 70, ["Flanders"]), rec("Principal Skinner", 60),
                   rec("Abe Simpson", 50), rec("Abe Lincoln (character)", 10)]
        items = {it["name"]: it for it in build_items({"person": True, "fictional": True}, records)}
        self.assertIn("Homer", items["Homer Simpson"]["aliases"])
        self.assertIn("Marge", items["Marge Simpson"]["aliases"])
        self.assertIn("Ned", items["Ned Flanders"]["aliases"])
        self.assertIn("Flanders", items["Ned Flanders"]["aliases"])  # unique family name stays
        # "Simpson" is shared, "Abe" is not unique, "Principal" is a title.
        for it in items.values():
            self.assertNotIn("Simpson", it["aliases"])
            self.assertNotIn("Abe", it["aliases"])
            self.assertNotIn("Principal", it["aliases"])
        self.assertIn("Abe Lincoln", items)  # parenthetical disambiguator stripped from the name

    def test_dominant_bearer_keeps_a_shared_family_name(self):
        records = [rec("Ned Flanders", 34), rec("Maude Flanders", 16), rec("Crazy Cat Lady", 5),
                   rec("Fat Tony", 21), rec("Wally West", 18, ["West", "Kid Flash"]), rec("The Flash", 40, ["Flash"])]
        items = {it["name"]: it for it in build_items({"person": True, "fictional": True}, records)}
        self.assertIn("Flanders", items["Ned Flanders"]["aliases"])
        self.assertNotIn("Flanders", items["Maude Flanders"]["aliases"])
        self.assertNotIn("Crazy", items["Crazy Cat Lady"]["aliases"])  # ordinary words aren't names
        self.assertNotIn("Fat", items["Fat Tony"]["aliases"])
        self.assertIn("West", items["Wally West"]["aliases"])  # a surname stays even if it is a word
        self.assertIn("Kid Flash", items["Wally West"]["aliases"])

    def test_given_names_are_whole_names_not_titles_or_verbs(self):
        records = [rec("Qui-Gon Jinn", 40), rec("Moff Gideon", 20), rec("Moaning Myrtle", 30),
                   rec("Sorting Hat", 25), rec("Mad-Eye Moody", 35, ["Moody"]), rec("Bill Weasley", 30),
                   rec("Darth Bane", 20), rec("Cad Bane", 18), rec("Squeaky-Voiced Teen", 8),
                   rec("Madam Rosmerta", 14)]
        items = {it["name"]: it for it in build_items({"person": True, "fictional": True}, records)}
        self.assertNotIn("Squeaky-Voiced", items["Squeaky-Voiced Teen"]["aliases"])
        self.assertNotIn("Madam", items["Madam Rosmerta"]["aliases"])
        self.assertIn("Qui-Gon", items["Qui-Gon Jinn"]["aliases"])
        self.assertNotIn("Qui", items["Qui-Gon Jinn"]["aliases"])
        self.assertNotIn("Moff", items["Moff Gideon"]["aliases"])
        self.assertNotIn("Moaning", items["Moaning Myrtle"]["aliases"])
        self.assertNotIn("Sorting", items["Sorting Hat"]["aliases"])
        self.assertIn("Mad-Eye", items["Mad-Eye Moody"]["aliases"])  # a whole nickname, not a fragment
        self.assertIn("Moody", items["Mad-Eye Moody"]["aliases"])
        self.assertIn("Bill", items["Bill Weasley"]["aliases"])

    def test_not_applied_without_the_flag(self):
        items = build_items({"person": True}, [rec("Homer Simpson", 90), rec("Ned Flanders", 70)])
        self.assertNotIn("Homer", items[0]["aliases"] + items[1]["aliases"])


class TextTest(unittest.TestCase):
    def test_parenthetical_disambiguators_are_stripped(self):
        self.assertEqual(clean_label("Thor (Marvel Comics)"), "Thor")
        self.assertEqual(clean_label("Mercury [planet]"), "Mercury")

    def test_website_aliases(self):
        from textutil import alias_ok
        # A site's own domain is a fair guess (main kept these: "Amazon.com", "FT.com"); a
        # domain with its dot lost is a merged-in item, not a name.
        self.assertTrue(alias_ok("Amazon.com", "Amazon", [], set()))
        self.assertFalse(alias_ok("IGN com", "IGN", [], set()))
        self.assertTrue(alias_ok("Dr. Pepper", "Dr Pepper", [], set()))


class LabelSenseTest(unittest.TestCase):
    def test_first_sense_for_label_popularity(self):
        self.assertTrue(wnet.is_first_sense("birch", "birch.n.02"))  # wood/tree are the same thing
        self.assertTrue(wnet.is_first_sense("tulip", "tulip.n.01"))
        self.assertFalse(wnet.is_first_sense("kiss", "kiss.n.02"))  # the cookie borrows the act's fame
        self.assertFalse(wnet.is_first_sense("aster", "aster.n.02"))  # cell part vs flower
        self.assertFalse(wnet.is_first_sense("pin", "pin.n.05"))  # slang for leg
        self.assertFalse(wnet.is_first_sense("admiral", "admiral.n.02"))  # butterfly vs naval officer
        # an acronym is another word (WASP); a capitalized sense is not (Surrey the county)
        self.assertTrue(wnet.is_first_sense("wasp", "wasp.n.02"))
        self.assertFalse(wnet.is_first_sense("surrey", "surrey.n.02"))
        self.assertFalse(wnet.is_first_sense("medusa", "medusa.n.02"))


class DisplayNameTest(unittest.TestCase):
    def test_plain_common_name_is_shown(self):
        def shown(synset):
            from nltk.corpus import wordnet as wn
            names = [n.replace("_", " ").capitalize() for n in wn.synset(synset).lemma_names()]
            return names[wnet.display_index(names, synset)]
        self.assertEqual(shown("index.n.05"), "Index finger")  # attested 4 times vs 0
        self.assertEqual(shown("nasal.n.02"), "Nasal bone")  # mainly an adjective
        self.assertEqual(shown("electric.n.01"), "Electric automobile")
        self.assertEqual(shown("bongo.n.02"), "Bongo")  # never the binomial
        self.assertEqual(shown("dalmatian.n.02"), "Dalmatian")
        self.assertEqual(shown("tuna.n.03"), "Tuna")
        self.assertEqual(shown("heart.n.02"), "Heart")
        self.assertEqual(shown("bicycle.n.01"), "Bicycle")

    def test_headword_kept_unless_it_is_itself_bad(self):
        def shown(synset):
            from nltk.corpus import wordnet as wn
            names = [n.replace("_", " ").capitalize() for n in wn.synset(synset).lemma_names()]
            return names[wnet.display_index(names, synset)]
        for synset, name in [("gold.n.03", "Gold"), ("diamond.n.02", "Diamond"),
                             ("arrowroot.n.02", "Arrowroot"), ("skullcap.n.02", "Skullcap"),
                             ("dock.n.02", "Dock"), ("trench.n.02", "Trench"),
                             ("chiton.n.02", "Chiton"), ("bullpen.n.02", "Bullpen"),
                             ("avocado.n.01", "Avocado"), ("cardinal.n.04", "Cardinal"),
                             ("poker.n.02", "Poker"), ("pitcher.n.02", "Pitcher"),
                             ("washbasin.n.02", "Washbasin"), ("conservatory.n.02", "Conservatory"),
                             ("sex.n.03", "Sex"), ("soul.n.03", "Soul"), ("crampon.n.02", "Crampon"),
                             ("golf_club.n.02", "Golf club"), ("putter.n.02", "Putter"),
                             ("kauri.n.02", "Kauri"), ("quassia.n.02", "Quassia"),
                             ("trawler.n.02", "Trawler"), ("hydrofoil.n.02", "Hydrofoil"),
                             ("submersible.n.02", "Submersible"), ("ginger.n.02", "Ginger"),
                             ("gumbo.n.03", "Gumbo"), ("emperor.n.03", "Emperor")]:
            self.assertEqual(shown(synset), name, synset)  # Okra, Emperor moth: overrides.yaml

    def test_own_name_words_are_not_aliases(self):
        self.assertTrue(bb.own_name_word("Cake", {"name": "Sponge cake"}))
        self.assertTrue(bb.own_name_word("Sweet", {"name": "Sweet bread"}))
        self.assertFalse(bb.own_name_word("Beatles", {"name": "The Beatles"}))
        self.assertFalse(bb.own_name_word("Halo", {"name": "Halo: Combat Evolved"}))
        self.assertFalse(bb.own_name_word("Organ", {"name": "Pipe organ", "synsets": ["pipe_organ.n.01"]}))
        self.assertFalse(bb.own_name_word("Korea", {"name": "South Korea"}))  # a name, not a word
        dollar = {"name": "United States dollar", "sitelinks": 200}
        bearers = {"dollar": [dollar, {"name": "Canadian dollar", "sitelinks": 80}]}
        self.assertFalse(bb.own_name_word("Dollar", dollar, bearers))  # clearly the dollar
        sponge = {"name": "Sponge cake", "sitelinks": 50}
        bearers = {"cake": [sponge, {"name": "Chocolate cake", "sitelinks": 60}]}
        self.assertTrue(bb.own_name_word("Cake", sponge, bearers))
        # Only items offering the word compete: folk rock is better known but doesn't take "Folk".
        folk = {"name": "Folk music", "sitelinks": 90}
        self.assertFalse(bb.own_name_word("Folk", folk, {"folk": [folk]}))


class PersonAliasTest(unittest.TestCase):
    def test_surname_first_aliases_are_refused(self):
        from textutil import person_alias_ok
        self.assertFalse(person_alias_ok("Dickens Charles", "Charles Dickens"))
        self.assertFalse(person_alias_ok("Hamilton Mathematics Institute", "William Rowan Hamilton"))
        self.assertFalse(person_alias_ok("Federer Express", "Roger Federer"))
        self.assertTrue(person_alias_ok("Boz", "Charles Dickens"))


class AffixShortFormTest(unittest.TestCase):
    def test_ordinary_words_are_refused(self):
        ok = wnet.affix_short_form_ok
        self.assertTrue(ok("Gouda", ["cheese.n.01"]))
        self.assertTrue(ok("Cheddar", ["cheese.n.01"]))  # the village is a proper name
        self.assertTrue(ok("Black Forest", ["cake.n.03"]))
        self.assertTrue(ok("Kilimanjaro", []))
        self.assertFalse(ok("Blue", ["cheese.n.01"]))
        self.assertFalse(ok("Quarter", ["horse.n.01"]))
        self.assertFalse(ok("Puffed rice", ["cake.n.03"]))
        self.assertFalse(ok("Wedding", ["cake.n.03"]))


class WordNetInstancesTest(unittest.TestCase):
    def test_named_individuals_can_be_left_out(self):
        def names(**kw):
            return {n for m in wnet.members("vessel.n.02", **kw) for n in m.names}
        self.assertIn("USS Cole", names())
        self.assertNotIn("USS Cole", names(instances=False))
        self.assertIn("Canoe", {x.capitalize() for x in names(instances=False)})


class YearTest(unittest.TestCase):
    def test_ancient_year_removed_but_item_kept(self):
        items = build_items({}, [rec("Gold", fields={"year": -6000}), rec("Neon", fields={"year": 1898})])
        by_name = {it["name"]: it for it in items}
        self.assertNotIn("year", by_name["Gold"])
        self.assertEqual(by_name["Neon"]["year"], 1898)

    def test_future_year_drops_the_item(self):
        items = build_items({}, [rec("Sequel", fields={"year": bb.CURRENT_YEAR + 2})])
        self.assertEqual(items, [])


class SenseTest(unittest.TestCase):
    def test_primary_concrete_sense(self):
        self.assertTrue(wnet.is_primary_sense("heart", "heart.n.02"))  # heart.n.01 is abstract
        self.assertTrue(wnet.is_primary_sense("table", "table.n.02", max_rank=1))
        self.assertFalse(wnet.is_primary_sense("kettle", "kettle.n.04", max_rank=1))


class AffixAliasTest(unittest.TestCase):
    def test_prefix_and_suffix(self):
        self.assertEqual(bb.affix_alias("Mount Fuji", ["Mount "], []), ["Fuji"])
        self.assertEqual(bb.affix_alias("Wensleydale cheese", [], [" cheese"]), ["Wensleydale"])
        self.assertEqual(bb.affix_alias("Mount", ["Mount "], []), [])
        self.assertEqual(bb.affix_alias("Feta", [], [" cheese"]), [])

    def test_affix_alias_in_build(self):
        items = build_items({"affix_aliases": {"suffixes": [" horse"]}}, [rec("Friesian horse")])
        self.assertIn("Friesian", items[0]["aliases"])


class EverydayWordTest(unittest.TestCase):
    def test_same_thing(self):
        self.assertTrue(wnet.same_thing("noun.plant", "noun.food"))
        self.assertTrue(wnet.same_thing("noun.animal", "noun.food"))
        self.assertFalse(wnet.same_thing("noun.animal", "noun.animal"))
        self.assertFalse(wnet.same_thing("noun.animal", "noun.artifact"))

    def test_fish_and_its_meat(self):
        # tuna.n.01 is the food; the fish (tuna.n.03) is the same thing to players.
        self.assertTrue(wnet.is_primary_sense("tuna", "tuna.n.03", max_rank=1))

    def test_everyday_words(self):
        self.assertTrue(wnet.is_everyday_word("chisel", "chisel.n.01"))
        self.assertTrue(wnet.is_everyday_word("tulip", "tulip.n.01"))
        self.assertFalse(wnet.is_everyday_word("hacksaw", "hacksaw.n.01"))  # never seen in SemCor
        self.assertFalse(wnet.is_everyday_word("kettle", "kettle.n.04"))  # kettledrum: 4th sense
        self.assertFalse(wnet.is_everyday_word("tunny", "tuna.n.03"))  # secondary lemma
        self.assertTrue(wnet.is_everyday_word("birch", "birch.n.02"))  # unseen in SemCor, many compounds
        self.assertTrue(wnet.is_everyday_word("saw", "saw.n.02"))  # the proverb sense is abstract
        self.assertFalse(wnet.is_everyday_word("aster", "aster.n.02"))  # cell part: 2nd concrete sense

    def test_everyday_words_beat_the_floor(self):
        everyday = rec("chisel", 3, origin="wordnet", everyday=True)
        obscure = rec("spokeshave", 3, origin="wordnet")
        self.assertEqual(bb._effective_sitelinks(everyday), bb.WORDNET_COUNT_SITELINKS)
        self.assertEqual(bb._effective_sitelinks(obscure), 3)

    def test_candidate_lexnames(self):
        self.assertEqual(wnet.concrete_sense_in("rose", {"noun.plant"}), "rose.n.01")
        self.assertIsNone(wnet.concrete_sense_in("tango", {"noun.plant"}))


if __name__ == "__main__":
    unittest.main()
