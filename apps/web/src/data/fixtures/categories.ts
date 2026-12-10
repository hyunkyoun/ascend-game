/**
 * Copy of the hand-made categories in tests/fixtures/puzzles.ts, so the app never imports
 * from tests/. Keep the two in sync when the test fixtures change (e2e runs rely on them).
 * Not real category-bank data.
 */
import type { Category, Item } from '@ascend/engine';

const it = (id: string, name: string, extra: Partial<Item> = {}): Item => ({ id, name, aliases: [], ...extra });

function category(meta: Omit<Category, 'item_count'>): Category {
  return { ...meta, item_count: meta.items.length };
}

export const animals: Category = category({
  id: 'test-animals',
  name: 'Animals',
  available_fields: [],
  tags: ['nature'],
  items: [
    it('a1', 'Aardvark'), it('a2', 'Alligator'), it('a3', 'Bear'), it('a4', 'Beaver'),
    it('a5', 'Camel'), it('a6', 'Cat'), it('a7', 'Cougar', { aliases: ['Puma', 'Mountain lion'] }),
    it('a8', 'Dog'), it('a9', 'Dolphin'), it('a10', 'Eagle'), it('a11', 'Elephant'),
    it('a12', 'Fox', { plurals: ['Foxes'] }), it('a13', 'Giraffe'), it('a14', 'Goose', { plurals: ['Geese'] }),
    it('a15', 'Hippopotamus', { aliases: ['Hippo'], plurals: ['Hippopotami', 'Hippopotamuses'] }),
    it('a16', 'Ibis'), it('a17', 'Jaguar'), it('a18', 'Kangaroo'), it('a19', 'Lion'),
    it('a20', 'Mouse', { plurals: ['Mice'] }), it('a21', 'Newt'), it('a22', 'Octopus'),
    it('a23', 'Penguin'), it('a24', 'Quail'), it('a25', 'Rhinoceros', { aliases: ['Rhino'] }),
    it('a26', 'Shark'), it('a27', 'Tiger'), it('a28', 'Wolf', { plurals: ['Wolves'] }),
    it('a29', 'Yak'), it('a30', 'Zebra'), it('a31', 'Ox', { plurals: ['Oxen'] }),
    it('a32', 'Crocodile'), it('a33', 'Chimpanzee'), it('a34', 'Butterfly'),
  ],
});

export const films: Category = category({
  id: 'test-films',
  name: 'Films',
  available_fields: ['year'],
  tags: ['film'],
  items: [
    it('f1', 'Metropolis', { year: 1927 }), it('f2', 'Casablanca', { year: 1942 }),
    it('f3', 'Vertigo', { year: 1958 }), it('f4', 'Psycho', { year: 1960 }),
    it('f5', 'Jaws', { year: 1975 }), it('f6', 'Alien', { year: 1979 }),
    it('f7', 'E.T. the Extra-Terrestrial', { aliases: ['E.T.'], year: 1982 }),
    it('f8', 'Back to the Future', { year: 1985 }), it('f9', 'Titanic', { year: 1997 }),
    it('f10', 'The Matrix', { year: 1999 }), it('f11', 'Amélie', { year: 2001 }),
    it('f12', 'Up', { year: 2009 }), it('f13', 'Inception', { year: 2010 }),
    it('f14', 'Parasite', { year: 2019 }),
  ],
});
