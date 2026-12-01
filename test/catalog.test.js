'use strict';

/*
 * Bundled ship list (src/data/ship-catalog.json): with the wiki unreachable,
 * prices still resolve from the snapshot shipped in the extension.
 * Run: `npm test`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SNAPSHOT = path.join(__dirname, '../src/data/ship-catalog.json');

global.window = globalThis;
global.chrome = {
  storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
  runtime: { getURL: (p) => 'ext://' + p, getManifest: () => ({ version: '0.0.0' }) },
};
global.fetch = async (url) => {
  if (String(url).endsWith('src/data/ship-catalog.json')) {
    const body = fs.readFileSync(SNAPSHOT, 'utf8');
    return { ok: true, json: async () => JSON.parse(body) };
  }
  throw new Error('offline'); // the wiki (and everything else) is unreachable
};
require('../src/lib.js');
const OH = globalThis.OH;

test('the bundled snapshot is well-formed', () => {
  const snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  assert.ok(snap.list.length >= 200);
  assert.ok(snap.list.every((v) => v.lname && v.slug));
  assert.ok(snap.list.filter((v) => v.msrp).length >= 150);
});

test('prices resolve offline from the bundled snapshot', async () => {
  const priceOf = await OH.getPriceIndex();
  assert.equal(priceOf('Carrack').msrp, 600);
  assert.ok(priceOf('Cutlass Black').msrp > 0);
});

test('mergeCatalogs adds concept ships and fills gaps, but no flight-ready dupes', () => {
  const list = [{ lname: 'cutlass black', slug: 'cutlass-black', msrp: null, status: null }];
  const matrix = [
    { lname: 'cutlass black', slug: 'cutlass-black', msrp: 110, status: 'flight-ready' },
    { lname: 'pioneer', slug: 'pioneer', msrp: 925, status: 'in-concept' },
    { lname: 'hornet tracker mk i', slug: 'x', msrp: 90, status: 'flight-ready' },
  ];
  const out = OH.mergeCatalogs(list, matrix);
  assert.equal(out.length, 2);
  assert.equal(out[0].msrp, 110);
  assert.equal(out[0].status, 'flight-ready');
  assert.equal(out[1].slug, 'pioneer');
  assert.equal(list[0].msrp, null); // input untouched
});

test('the ship-list script: storeName drops the game files\' "HM6" (RSI says Ballista)', async () => {
  const { storeName } = await import('../scripts/update-ship-catalog.mjs');
  const hm6 = { name: 'HM6 Ballista Snowblind', lname: 'hm6 ballista snowblind', slug: 's' };
  assert.deepEqual(storeName(hm6), {
    name: 'Ballista Snowblind',
    lname: 'ballista snowblind',
    slug: 's',
  });
  const cutlass = { name: 'Cutlass Black', lname: 'cutlass black', slug: 'c' };
  assert.equal(storeName(cutlass), cutlass);
});

// The two ships the 2026-11-30 refresh would have dropped (#954): their own classes left
// the game-file list, and RSI's Ship Matrix still lists them under its own spelling.
test('the ship-list script: keepMatrixShips keeps a ship only the Ship Matrix still lists', async () => {
  const { keepMatrixShips } = await import('../scripts/update-ship-catalog.mjs');
  const row = (name, slug, msrp, mfr, status = 'flight-ready') => ({
    name,
    lname: name.toLowerCase(),
    slug,
    msrp,
    status,
    mfr,
  });
  const RSI = 'Roberts Space Industries';
  const AEGIS = 'Aegis Dynamics';
  const prev = [
    row('Constellation Mk IV Phoenix Emerald', 'rsi-constellation-phoenix-emerald', 350, RSI),
    row('Hammerhead 2949 Best In Show Edition', 'aegs-hammerhead-showdown', 725, AEGIS),
    row('Hammerhead', 'aegs-hammerhead', 725, AEGIS),
  ];
  const merged = [row('Hammerhead', 'aegs-hammerhead-gs', 725, AEGIS)];
  const matrix = [
    row('Constellation Phoenix Emerald', 'constellation-phoenix-emerald', 350, RSI),
    row('Hammerhead Best In Show Edition 2949', 'hammerhead-best-in-show-edition-2949', 750, AEGIS),
    row('Hammerhead', 'hammerhead', 725, AEGIS),
  ];
  const out = keepMatrixShips(prev, merged, matrix);
  assert.deepEqual(
    out.map((v) => [v.name, v.slug, v.msrp]),
    [
      ['Hammerhead', 'aegs-hammerhead-gs', 725], // still listed: as the refresh has it
      ['Constellation Mk IV Phoenix Emerald', 'rsi-constellation-phoenix-emerald', 350],
      ['Hammerhead 2949 Best In Show Edition', 'aegs-hammerhead-showdown', 750], // matrix price
    ],
  );
  assert.equal(merged.length, 1); // input untouched

  // Gone from the matrix too: gone (the weekly PR then waits for a person).
  assert.equal(keepMatrixShips(prev, merged, [matrix[2]]).length, 1);
});

test('the ship-list script: keepMatrixShips never takes one ship for another', async () => {
  const { keepMatrixShips } = await import('../scripts/update-ship-catalog.mjs');
  const row = (name, msrp, status = 'flight-ready') => ({
    name,
    lname: name.toLowerCase(),
    slug: name.toLowerCase().replace(/\s+/g, '-'),
    msrp,
    status,
    mfr: 'Maker',
  });
  const kept = (prev, matrix) => keepMatrixShips([prev], [], matrix).map((v) => v.name);
  // A mark more on our side counts only at the same price, and never against another mark.
  assert.deepEqual(kept(row('Comet Mk II', 90), [row('Comet', 60)]), []);
  assert.deepEqual(kept(row('Comet Mk II', 90), [row('Comet Mk I', 90)]), []);
  assert.deepEqual(kept(row('Comet Mk II', 90), [row('Comet', 90)]), ['Comet Mk II']);
  // Other words differ: not the same ship.
  assert.deepEqual(kept(row('Comet Rescue', 90), [row('Comet', 90)]), []);
  // Two rows could be it: neither is picked.
  assert.deepEqual(
    kept(row('Comet 2950 Edition', 90), [
      row('Comet Edition 2950', 90),
      row('Edition Comet 2950', 90),
    ]),
    [],
  );
  // Only flight-ready matrix rows; a concept is already in the list by itself.
  assert.deepEqual(
    kept(row('Comet Edition 2950', 90), [row('Comet 2950 Edition', 90, 'in-concept')]),
    [],
  );
  // The maker in front and accents don't matter.
  assert.deepEqual(kept(row('Comet Kaiju', 90), [row('Maker Comet Kaijū', 90)]), ['Comet Kaiju']);
});

test('collectionStats: insurance mix, gift/melt split, makers owned of total', () => {
  const cat = [
    { lname: 'carrack', name: 'Carrack', mfr: 'Anvil Aerospace', msrp: 600 },
    { lname: 'arrow', name: 'Arrow', mfr: 'Anvil Aerospace', msrp: 75 },
    { lname: 'cutlass black', name: 'Cutlass Black', mfr: 'Drake Interplanetary', msrp: 110 },
  ];
  const shipOf = (n) => cat.find((v) => v.lname === String(n).toLowerCase()) || null;
  const items = [
    {
      insurance: 'LTI',
      giftable: true,
      meltable: true,
      contents: [{ kind: 'Ship', label: 'Carrack' }],
    },
    {
      insurance: '120M',
      giftable: false,
      meltable: true,
      contents: [{ kind: 'Ship', label: 'Cutlass Black' }],
    },
  ];
  const c = OH.collectionStats(items, shipOf, cat);
  assert.deepEqual(c.insurance, { LTI: 1, '120M': 1 });
  assert.equal(c.giftable, 1);
  assert.equal(c.notGiftable, 1);
  const anvil = c.makers.find((m) => m.name === 'Anvil Aerospace');
  assert.equal(anvil.own, 1);
  assert.equal(anvil.total, 2);
});

test('slimVehicle: the wiki\'s "undefined" size becomes Vehicle for ground vehicles, null otherwise', () => {
  const base = { name: 'Storm', slug: 'tmbl-storm', size: { en_EN: 'undefined' } };
  assert.equal(OH.slimVehicle({ ...base, is_vehicle: true }).size, 'Vehicle');
  assert.equal(OH.slimVehicle({ ...base, is_vehicle: false }).size, null);
  assert.equal(OH.slimVehicle({ ...base, size: { en_EN: 'Large' } }).size, 'Large');
});

test("fillCatalogSizes: special editions take their base ship's size", () => {
  const list = [
    { lname: 'f8c lightning', size: 'Small' },
    { lname: 'f8c lightning wikelo war special', size: 'undefined' },
    { lname: 'corsair', size: 'Large' },
    { lname: 'corsair pyam exec', size: null },
    { lname: 'geotack planetary beacon', size: null },
  ];
  OH.fillCatalogSizes(list);
  assert.deepEqual(
    list.map((v) => v.size),
    ['Small', 'Small', 'Large', 'Large', null],
  );
});

test('ship lookups: "Aurora MR" finds the renamed "Aurora Mk I MR", not the Mk II', () => {
  const list = [
    { name: 'Aurora Mk I MR', lname: 'aurora mk i mr', slug: 'rsi-aurora-gs-mr', msrp: 25 },
    { name: 'Aurora Mk I LN', lname: 'aurora mk i ln', slug: 'rsi-aurora-gs-ln', msrp: 40 },
    { name: 'Aurora Mk II', lname: 'aurora mk ii', slug: 'rsi-aurora-mk2', msrp: 50 },
  ];
  const { shipOf } = OH.makeShipIndex(list);
  assert.equal(shipOf('Aurora MR')?.slug, 'rsi-aurora-gs-mr');
  assert.equal(shipOf('Aurora Mk II')?.slug, 'rsi-aurora-mk2');
});

test('Ship Matrix sizes and careers: one spelling each', () => {
  assert.equal(OH.matrixSize('small'), 'Small');
  assert.equal(OH.matrixSize(' Capital '), 'Capital');
  assert.equal(OH.matrixSize('undefined'), null);
  assert.equal(OH.matrixCareer('multi'), 'Multi-Role');
  assert.equal(OH.matrixCareer('Multi-Role'), 'Multi-Role');
  assert.equal(OH.matrixCareer('transport'), 'Transporter');
  assert.equal(OH.matrixCareer('combat'), 'Combat');
  assert.equal(OH.matrixCareer(''), null);
  const base = { name: 'Cutter', slug: 'cutter' };
  const v = OH.slimVehicle({ ...base, type: { en_EN: 'multi' }, size: { en_EN: 'small' } });
  assert.deepEqual([v.career, v.size], ['Multi-Role', 'Small']);
  // A kept list from before is cleaned when it's read.
  const kept = [{ lname: 'cutter', size: 'small', career: 'transport' }];
  OH.fillCatalogSizes(kept);
  assert.deepEqual([kept[0].size, kept[0].career], ['Small', 'Transporter']);
});
