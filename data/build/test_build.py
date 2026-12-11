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

    def test_not_applied_without_the_flag(self):
        items = build_items({"person": True}, [rec("Homer Simpson", 90), rec("Ned Flanders", 70)])
        self.assertNotIn("Homer", items[0]["aliases"] + items[1]["aliases"])


class TextTest(unittest.TestCase):
    def test_parenthetical_disambiguators_are_stripped(self):
        self.assertEqual(clean_label("Thor (Marvel Comics)"), "Thor")
        self.assertEqual(clean_label("Mercury [planet]"), "Mercury")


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


if __name__ == "__main__":
    unittest.main()
