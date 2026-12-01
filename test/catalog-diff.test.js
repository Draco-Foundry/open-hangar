'use strict';

/*
 * scripts/catalog-diff.mjs: the weekly ship catalog PR's summary of what players would
 * see change. Run: `npm test`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const lib = () => import('../scripts/catalog-diff.mjs');
const ship = (slug, name, msrp, status = 'flight-ready') => ({ slug, name, msrp, status });

test('no change a player sees: empty', async () => {
  const { catalogDiff } = await lib();
  const cat = { list: [ship('a', 'Arrow', 75)] };
  assert.deepEqual(catalogDiff(cat, structuredClone(cat)), { md: '', removed: [] });
});

test('added, removed, renamed, price and status moves each get a list', async () => {
  const { catalogDiff } = await lib();
  const before = {
    list: [ship('a', 'Arrow', 75), ship('b', 'Buccaneer', 110), ship('c', 'Cutter', 45)],
  };
  const after = {
    list: [
      ship('a', 'Arrow', 80),
      ship('c', 'Cutter Rambler', 45, 'in-concept'),
      ship('h', 'Hyun', null, null),
    ],
  };
  const { md, removed } = catalogDiff(before, after);
  assert.deepEqual(removed, ['Buccaneer']);
  assert.match(md, /\*\*Added \(1\)\*\*\n- Hyun \(no price, no status\)/);
  assert.match(md, /\*\*Removed \(1\)\*\*\n- Buccaneer/);
  assert.match(md, /\*\*Renamed \(1\)\*\*\n- Cutter → Cutter Rambler/);
  assert.match(md, /\*\*Price changed \(1\)\*\*\n- Arrow: \$75 → \$80/);
  assert.match(
    md,
    /\*\*Flight status changed \(1\)\*\*\n- Cutter Rambler: flight-ready → in-concept/,
  );
});

test('a slug moved under the same name changes nothing; a display row is not a second ship', async () => {
  const { catalogDiff } = await lib();
  const before = { list: [ship('aegs-hammerhead', 'Hammerhead', 725)] };
  const after = {
    list: [ship('aegs-hammerhead-gs', 'Hammerhead', 725), ship('x-display', 'Hammerhead', 1)],
  };
  assert.deepEqual(catalogDiff(before, after), { md: '', removed: [] });
});

// The 2026-11-30 refresh (#954): the Hammerhead's new row came with other numbers.
test('fleet stat moves get a list, one line per ship', async () => {
  const { catalogDiff } = await lib();
  const stats = (slug, name, crew, cargo, size = 'Large') => ({
    ...ship(slug, name, 725),
    size,
    crew,
    cargo,
    career: 'Combat',
    role: 'Heavy Gunship',
  });
  const before = {
    list: [stats('aegs-hammerhead', 'Hammerhead', 11, 40), stats('l', 'Liberator', 2, 0)],
  };
  const after = {
    list: [
      stats('aegs-hammerhead-gs', 'Hammerhead', 8, 64),
      stats('l', 'Liberator', 3, null, 'Capital'),
    ],
  };
  const { md, removed } = catalogDiff(before, after);
  assert.deepEqual(removed, []);
  assert.equal(
    md,
    '**Stats changed (2)**\n' +
      '- Hammerhead: crew 11 → 8, cargo 40 → 64\n' +
      '- Liberator: size Large → Capital, crew 2 → 3, cargo 0 → none',
  );
});

test('a long list stops at 50 and says how many more', async () => {
  const { catalogDiff } = await lib();
  const after = { list: Array.from({ length: 60 }, (_, i) => ship(`s${i}`, `Ship ${i}`, 10)) };
  const { md } = catalogDiff({ list: [] }, after);
  assert.match(md, /\*\*Added \(60\)\*\*/);
  assert.match(md, /…and 10 more$/);
});

test('the bundled catalog against itself: nothing changed', async () => {
  const { catalogDiff } = await lib();
  const cat = require('../src/data/ship-catalog.json');
  assert.equal(catalogDiff(cat, cat).md, '');
});
