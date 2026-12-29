'use strict';

/*
 * Hangar value (OH.makePriceIndex / OH.hangarValue in src/lib.js), against a
 * slim snapshot of the star-citizen.wiki vehicle list (test/fixtures) and the
 * bundled ship-code table. Run: `npm test`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const codes = require('../src/data/ship-codes.json');
const catalog = require('./fixtures/wiki-catalog.json');

global.window = globalThis;
global.chrome = global.chrome || {
  storage: { local: { get: async () => ({}), set: async () => {} } },
};
require('../src/lib.js');
const OH = globalThis.OH;
const priceOf = OH.makePriceIndex(catalog, codes);

test('prices ships by code, name, and reordered names', () => {
  assert.equal(priceOf('Carrack').msrp, 600);
  assert.equal(priceOf('Anvil Carrack').msrp, 600); // manufacturer prefix
  assert.equal(priceOf('Cutlass Black').msrp, 110);
  assert.equal(priceOf('Hercules Starlifter C2').msrp, 400); // reordered
  assert.equal(priceOf('Aurora MR').msrp, 30); // "Aurora Mk I MR"
  assert.equal(priceOf('890 Jump').msrp, 950);
});

test('never guesses a price from a loose match', () => {
  assert.equal(priceOf('Totally Unknown Ship'), null);
  assert.equal(priceOf(''), null);
});

test('hangarValue totals ships and flags pledges paid below store price', () => {
  const items = [
    {
      id: 1,
      name: 'Standalone Ship - Carrack Warbond',
      value: 500,
      contents: [
        { kind: 'Ship', label: 'Carrack' },
        { kind: 'Insurance', label: 'Lifetime Insurance' },
      ],
    },
    {
      id: 2,
      name: 'Standalone Ship - Cutlass Black',
      value: 110,
      contents: [{ kind: 'Ship', label: 'Cutlass Black' }],
    },
    {
      id: 3,
      name: 'Mystery pack',
      value: 50,
      contents: [
        { kind: 'Ship', label: 'Totally Unknown Ship' },
        { kind: 'Ship', label: 'Aurora MR' },
      ],
    },
    { id: 4, name: 'Paint', value: 10, contents: [{ kind: 'Skin', label: 'Some paint' }] },
  ];
  const v = OH.hangarValue(items, priceOf);
  assert.equal(v.ships, 4);
  assert.equal(v.priced, 3);
  assert.equal(v.store, 600 + 110 + 30);
  assert.equal(v.pledges[1].below, true); // paid 500 for a $600 ship
  assert.equal(v.pledges[2].below, false); // paid full price
  assert.equal(v.pledges[3].below, false); // partly unpriced → no verdict
  assert.equal(v.pledges[4], undefined); // no ships
  assert.equal(v.paidPriced, 610);
  assert.equal(v.storePriced, 710);
  assert.deepEqual(v.unpriced, [{ name: 'Totally Unknown Ship', n: 1 }]);
});

test('CCUs are priced as the gap between their ships', () => {
  const items = [
    {
      id: 10,
      name: 'Upgrade - Cutlass Black to Carrack Warbond Edition',
      value: 400,
      isCCU: true,
      ccu: { from: 'Cutlass Black', to: 'Carrack Warbond Edition' },
      contents: [],
    },
  ];
  const v = OH.hangarValue(items, priceOf);
  assert.equal(v.pledges[10].store, 490); // 600 - 110
  assert.equal(v.pledges[10].below, true);
  assert.deepEqual(v.ccu, { n: 1, priced: 1, store: 490, paid: 400 });
  assert.equal(v.store, 0); // CCUs aren't ships
});

test('fleetStats sums cargo and groups by size', () => {
  const { shipOf } = OH.makeShipIndex(catalog, codes);
  const f = OH.fleetStats(
    [
      { contents: [{ kind: 'Ship', label: 'Carrack' }] },
      {
        contents: [
          { kind: 'Ship', label: 'Cutlass Black' },
          { kind: 'Paint', label: 'x' },
        ],
      },
    ],
    shipOf,
  );
  assert.equal(f.ships, 2);
  assert.equal(f.known, 2);
  assert.equal(f.cargo, shipOf('Carrack').cargo + shipOf('Cutlass Black').cargo);
  assert.ok(f.cargo > 0);
  assert.equal(
    Object.values(f.bySize).reduce((a, b) => a + b, 0),
    2,
  );
});

test('diffSnapshots finds new, gone and upgraded pledges', () => {
  const a = OH.snapshotOf(
    [
      { id: 1, name: 'Cutlass Black', value: 110 },
      { id: 2, name: 'Aurora MR', value: 30 },
    ],
    1,
  );
  const b = OH.snapshotOf(
    [
      { id: 1, name: 'Cutlass Black - upgraded', value: 150 },
      { id: 3, name: 'Carrack', value: 600 },
    ],
    2,
  );
  const d = OH.diffSnapshots(a, b);
  assert.deepEqual(
    d.added.map((x) => x.id),
    ['3'],
  );
  assert.deepEqual(
    d.removed.map((x) => x.id),
    ['2'],
  );
  assert.equal(d.changed.length, 1);
  assert.equal(d.melt, 750 - 140);
});

test('mergeHistory unions by time, collapses repeats, drops junk', () => {
  const s = (at, items) => OH.snapshotOf(items, at);
  const one = [{ id: 1, name: 'A', value: 10 }];
  const two = [...one, { id: 2, name: 'B', value: 20 }];
  const mine = [s(100, one), s(300, two)];
  const backup = [s(100, one), s(200, one), { at: 'bad' }, null];
  const m = OH.mergeHistory(mine, backup);
  assert.deepEqual(
    m.map((x) => x.at),
    [100, 300],
  ); // 200 was identical to 100 → folded in
  assert.equal('checkedAt' in m[0], false, 'no confirm time is kept');
  const many = Array.from({ length: 150 }, (_, i) => s(i, [{ id: i, name: 'x', value: i }]));
  assert.equal(OH.mergeHistory(many, []).length, 100);
});

test('mergeHistory: same moment in both keeps this browser’s copy; order never matters (#199)', () => {
  const s = (at, items) => OH.snapshotOf(items, at);
  const a = [{ id: 1, name: 'A', value: 10 }];
  const b = [{ id: 1, name: 'A', value: 99 }];
  const mine = [s(300, b), s(100, a)]; // out of order on purpose
  const backup = [s(200, b), s(100, b)]; // same moment as mine, different contents
  const m = OH.mergeHistory(mine, backup);
  assert.deepEqual(
    m.map((x) => [x.at, x.items[0][2]]),
    [
      [100, 10],
      [200, 99],
    ],
  ); // 100 is mine; 300 matched 200 and folded in
  assert.equal('checkedAt' in m[1], false);
  // Trimming keeps the newest, wherever they came from.
  const old = Array.from({ length: 120 }, (_, i) => s(i, [{ id: i, name: 'x', value: i }]));
  const kept = OH.mergeHistory([], old.slice().reverse());
  assert.equal(kept.length, 100);
  assert.equal(kept[0].at, 20);
  assert.equal(kept[99].at, 119);
});

// Our rates file (openhangar.space/rates.json, #243): USD based, every offered currency.
const ratesFile = (over = {}) => ({
  base: 'USD',
  date: '2026-09-30',
  source: 'ECB',
  rates: {
    USD: 1,
    EUR: 0.88,
    GBP: 0.75,
    CAD: 1.42,
    AUD: 1.44,
    NZD: 1.77,
    CHF: 0.83,
    SEK: 9.98,
    PLN: 3.85,
    CZK: 21.5,
    BRL: 5.2,
    CNY: 6.7,
    JPY: 157,
    KRW: 1355,
    HUF: 322,
    ...over,
  },
});
const fxStore = (store) => {
  global.chrome.storage.local.get = async (k) => ({ [k]: store[k] });
  global.chrome.storage.local.set = async (o) => Object.assign(store, o);
};

test('getFxRates reads our rates file once and caches the offered currencies', async () => {
  fxStore({});
  let calls = 0;
  const fetchFn = async (url) => {
    calls++;
    assert.equal(url, 'https://openhangar.space/rates.json');
    return { ok: true, json: async () => ratesFile() };
  };
  const r1 = await OH.getFxRates(fetchFn);
  const r2 = await OH.getFxRates(fetchFn);
  assert.equal(r1.rates.EUR, 0.88);
  assert.equal(r1.rates.USD, 1);
  assert.equal(r1.date, '2026-09-30');
  assert.equal(r2.rates.KRW, 1355);
  assert.equal(r1.rates.HUF, undefined); // not offered, not kept
  assert.equal(calls, 1);
});

test('getFxRates refetches a cache saved before a currency was added', async () => {
  fxStore({
    fxRates: { at: Date.now(), date: '2026-09-27', rates: { USD: 1, EUR: 0.9 } }, // no `want`
  });
  let calls = 0;
  const fetchFn = async () => {
    calls++;
    return { ok: true, json: async () => ratesFile({ KRW: 1357 }) };
  };
  const r = await OH.getFxRates(fetchFn);
  assert.equal(calls, 1);
  assert.equal(r.rates.KRW, 1357);
});

test('getFxRates keeps the saved rates when the file is incomplete or unreachable', async () => {
  const old = { at: 0, want: 'stale', date: '2026-09-01', rates: { USD: 1, EUR: 0.9 } };
  for (const answer of [
    { ok: true, json: async () => ratesFile({ JPY: undefined }) }, // a currency missing
    { ok: true, json: async () => ({ ...ratesFile(), base: 'EUR' }) }, // wrong base
    { ok: false, status: 503, json: async () => ({}) },
  ]) {
    fxStore({ fxRates: { ...old } });
    const r = await OH.getFxRates(async () => answer);
    assert.equal(r.date, '2026-09-01');
    assert.equal(r.rates.EUR, 0.9);
  }
});

// The privacy policy: the rates at most once a day, a try that didn't bring them included.
test('getFxRates asks at most once a day, even after a try that failed', async () => {
  const store = {};
  fxStore(store);
  let calls = 0;
  const missing = async () => {
    calls++;
    return { ok: false, status: 404, json: async () => ({}) };
  };
  assert.equal(await OH.getFxRates(missing), null);
  assert.equal(await OH.getFxRates(missing), null);
  assert.equal(calls, 1, 'not again the same day');
  store.fxRates.triedAt -= 24 * 3600e3 + 1;
  const back = async () => {
    calls++;
    return { ok: true, json: async () => ratesFile() };
  };
  assert.equal((await OH.getFxRates(back)).rates.EUR, 0.88);
  assert.equal((await OH.getFxRates(back)).rates.EUR, 0.88);
  assert.equal(calls, 2);
  // Rates saved, then a day later a try that fails: the saved ones stand, for a day.
  store.fxRates.at -= 24 * 3600e3 + 1;
  assert.equal((await OH.getFxRates(missing)).rates.EUR, 0.88);
  assert.equal((await OH.getFxRates(missing)).rates.EUR, 0.88);
  assert.equal(calls, 3);
});

// The value split (#164, #165): everything owned, one rule set for today and history.
test('accountValue counts ships, CCUs, other pledges at melt; Store Credit is its own number', () => {
  const items = [
    {
      id: 'a',
      name: 'Standalone Ship - Carrack',
      value: 500,
      contents: [{ kind: 'Ship', label: 'Carrack' }],
    },
    {
      id: 'b',
      name: 'Upgrade - Cutlass Black to Carrack',
      value: 400,
      isCCU: true,
      kind: 'ccu',
      ccu: { from: 'Cutlass Black', to: 'Carrack' },
    },
    {
      id: 'c',
      name: 'Paint - Carrack Pathfinder',
      value: 12,
      contents: [{ kind: 'Skin', label: 'Pathfinder' }],
    },
    {
      id: 'd',
      name: 'Standalone Ship - Mystery One',
      value: 75,
      contents: [{ kind: 'Ship', label: 'Totally Unknown Ship' }],
    },
  ];
  const v = OH.accountValue(items, priceOf, 42.5);
  assert.equal(v.ships, 600 + 75); // Carrack at store, the unpriced ship at melt
  assert.equal(v.ccus, 600 - 110); // standard price, the gap between the ships
  assert.equal(v.other, 12); // paint at melt
  assert.equal(v.credit, 42.5);
  assert.equal(v.total, 675 + 490 + 12); // Store Credit is not in it
  assert.equal(v.byId.c, 12);
});

// Melt Value (owner, 2026-11-01; everywhere from 2026-11-02): a tester couldn't see how
// ships at store price and CCUs at standard price made one smaller melt total. At melt the
// parts add up to it.
test('meltValue: ships, CCUs and other at melt, adding up to the melt total', () => {
  const items = [
    {
      id: 'a',
      name: 'Standalone Ship - Carrack',
      value: 500,
      contents: [{ kind: 'Ship', label: 'Carrack' }],
    },
    {
      id: 'b',
      name: 'Upgrade - Cutlass Black to Carrack',
      value: 400,
      isCCU: true,
      kind: 'ccu',
      ccu: { from: 'Cutlass Black', to: 'Carrack' },
    },
    { id: 'c', name: 'Paint - Carrack Pathfinder', value: 12, contents: [] },
    { id: 'u', name: 'Some UEC Thing', value: 9000, currency: 'UEC' },
  ];
  const v = OH.meltValue(items, 42.5);
  assert.equal(v.ships, 500); // the Carrack's melt, never its 600 store price
  assert.equal(v.ccus, 400); // the CCU's melt, never the 490 gap
  assert.equal(v.other, 12);
  assert.equal(v.total, v.ships + v.ccus + v.other);
  assert.equal(v.total, OH.totalValue(items));
  assert.equal(v.credit, 42.5); // still its own number, never in the total
  // A snapshot with a pledge since melted counts the melt it had, never a store price.
  const snap = {
    items: [
      ['a', 'Standalone Ship - Carrack', 500],
      ['z', 'Standalone Ship - Carrack', 480],
    ],
  };
  assert.equal(OH.snapshotValue(snap, v, null), 980);
});

// Melt Value leaves out the pledges RSI won't melt (owner, 2026-12-29: what a pilot could
// actually get back, the website's rule): the scan's `meltable: false`, RSI showing no
// Exchange button. Only an explicit false: a pledge scanned before the field was read
// (no `meltable`) counts as before.
const LOCKED_HANGAR = [
  {
    id: 's',
    name: 'Package - Mustang Alpha Starter Pack',
    value: 45,
    meltable: false,
    contents: [{ kind: 'Ship', label: 'Mustang Alpha' }],
  },
  {
    id: 'a',
    name: 'Standalone Ship - Carrack',
    value: 500,
    meltable: true,
    contents: [{ kind: 'Ship', label: 'Carrack' }],
  },
  { id: 'c', name: 'Paint - Carrack Pathfinder', value: 12, contents: [] }, // older scan
  { id: 'g', name: 'Hangar Decoration - Plush', value: 8, meltable: false, contents: [] },
];

test('meltUsd, totalValue and meltValue leave out only an explicit meltable: false', () => {
  assert.equal(OH.meltUsd(LOCKED_HANGAR[0]), null);
  assert.equal(OH.meltUsd(LOCKED_HANGAR[1]), 500);
  assert.equal(OH.meltUsd(LOCKED_HANGAR[2]), 12); // no field: counts as before
  assert.equal(OH.meltUsd({ id: 'u', value: 9000, currency: 'UEC' }), null);
  assert.equal(OH.meltUsd(null), null);
  assert.equal(OH.totalValue(LOCKED_HANGAR), 512);
  const v = OH.meltValue(LOCKED_HANGAR, 0);
  assert.equal(v.total, 512);
  assert.equal(v.total, OH.totalValue(LOCKED_HANGAR));
  assert.equal(v.ships, 500); // the starter pack's ship isn't in Ships either
  assert.equal(v.other, 12);
  assert.equal(v.locked, 2);
  assert.equal(v.unpriced, 0); // left out, not "with no price"
  assert.equal(v.byId.s, 0);
  assert.equal(v.byId.g, 0);
  // With store prices too: a pledge RSI won't melt adds nothing.
  assert.equal(OH.accountValue(LOCKED_HANGAR, priceOf, 0).ships, 600);
});

// The popup's change since an earlier scan compares like with like: a scan snapshot keeps
// only [id, name, melt], never `meltable`, but a pledge still owned is valued from today's
// byId (0 when RSI won't melt it), so the first popup after this change shows no drop.
test("Melt Value since an earlier scan: no false drop for a pledge RSI won't melt", async () => {
  const { valueSince } = await import('../ui/popup/data.js');
  const NOW = Date.UTC(2026, 11, 29, 12);
  const DAY = 86400e3;
  const v = OH.meltValue(LOCKED_HANGAR, 0);
  const valueOf = (s) => OH.snapshotValue(s, v, null);
  const row = (p) => [p.id, p.name, p.value];
  // The same pledges a day ago, stored at their full listed value: no change.
  const same = [{ at: NOW - DAY, items: LOCKED_HANGAR.map(row) }];
  assert.equal(valueOf(same[0]), 512);
  assert.equal(valueSince(same, v.total, valueOf, NOW), null);
  // A real change still shows: a pledge melted since then counts what it had.
  const melted = [{ at: NOW - DAY, items: [...LOCKED_HANGAR.map(row), ['z', 'Paint - Old', 20]] }];
  assert.deepEqual(valueSince(melted, v.total, valueOf, NOW), { delta: -20, at: NOW - DAY });
  // A new pledge RSI won't melt adds nothing: no change from it.
  const before = [{ at: NOW - DAY, items: LOCKED_HANGAR.filter((p) => p.id !== 'g').map(row) }];
  assert.equal(valueSince(before, v.total, valueOf, NOW), null);
});

test('accountValue counts the pledges with no price at all, and adds nothing for them', () => {
  const items = [
    {
      id: 'a',
      name: 'Standalone Ship - Carrack',
      value: null, // no melt, but a store price: priced
      contents: [{ kind: 'Ship', label: 'Carrack' }],
    },
    { id: 'b', name: 'Paint - Some Livery', value: null, contents: [] }, // nothing: unpriced
    { id: 'c', name: 'Coupon - Gift', value: 0, contents: [] }, // a real $0
  ];
  const v = OH.accountValue(items, priceOf, 0);
  assert.equal(v.unpriced, 1);
  assert.equal(v.other, 0);
  assert.equal(OH.accountValue([], priceOf, 0).unpriced, 0);
});

test('the latest snapshot of the same hangar values exactly like today', () => {
  const items = [
    {
      id: 'a',
      name: 'Standalone Ship - Carrack',
      value: 500,
      contents: [{ kind: 'Ship', label: 'Carrack' }],
    },
    {
      id: 'c',
      name: 'Paint - Carrack Pathfinder',
      value: 12,
      contents: [{ kind: 'Skin', label: 'Pathfinder' }],
    },
  ];
  const v = OH.accountValue(items, priceOf, 10);
  const snap = OH.snapshotOf(items, 1, 10);
  assert.equal(OH.snapshotValue(snap, v, priceOf), v.total);
});

test('a snapshot keeps Store Credit and UEC when known, and neither when not', () => {
  const items = [{ id: 1, name: 'Gladius', value: 90 }];
  assert.deepEqual(OH.snapshotOf(items, 5, 12.5, 250000), {
    at: 5,
    items: [['1', 'Gladius', 90]],
    credit: 12.5,
    uec: 250000,
  });
  assert.deepEqual(OH.snapshotOf(items, 5), { at: 5, items: [['1', 'Gladius', 90]] });
});

test('gone pledges: ships from their name, anything else at melt; Store Credit is not in it', () => {
  const v = OH.accountValue([], priceOf, 0);
  const snap = {
    at: 1,
    items: [
      ['x', 'Standalone Ship - Cutlass Black - LTI', 90],
      ['y', 'Paint - Some Livery', 8],
      ['z', 'Upgrade - A to B', 20],
      ['w', 'Hangar Decoration - Plush', 5],
    ],
  };
  assert.equal(OH.snapshotValue(snap, v, priceOf), 110 + 8 + 20 + 5);
  assert.equal(OH.snapshotValue({ ...snap, credit: 30 }, v, priceOf), 110 + 8 + 20 + 5);
});

test('a scan that only changes Store Credit keeps a new snapshot', () => {
  const items = [{ id: 'a', name: 'Carrack', value: 500 }];
  const a = OH.snapshotOf(items, 1, 10);
  const b = OH.snapshotOf(items, 2, 25);
  const c = OH.snapshotOf(items, 3, 25);
  const merged = OH.mergeHistory([a, b], [c]);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].credit, 25);
});

// UEC is in-game money: a pledge priced in it never counts as dollars in any total.
const USD_AND_UEC = [
  {
    id: 'usd',
    name: 'Paint - Carrack Pathfinder',
    value: 100,
    currency: 'USD',
    contents: [{ kind: 'Skin', label: 'Pathfinder' }],
  },
  {
    id: 'uec',
    name: 'Hangar Decoration - Invented Plush',
    value: 5000,
    currency: 'UEC',
    contents: [],
  },
];

test('usdValue: dollars or no currency count; UEC, aUEC and other currencies do not', () => {
  assert.equal(OH.usdValue({ value: 35, currency: 'USD' }), 35);
  assert.equal(OH.usdValue({ value: 35 }), 35);
  assert.equal(OH.usdValue({ value: 5000, currency: 'UEC' }), null);
  assert.equal(OH.usdValue({ value: 5000, currency: 'aUEC' }), null);
  assert.equal(OH.usdValue({ value: 5000, currency: 'EUR' }), null);
  // Scanned before the parser marked it: RSI's own words still say UEC.
  assert.equal(OH.usdValue({ value: 5000, currency: null, raw: { rawValue: '5,000 aUEC' } }), null);
  assert.equal(OH.usdValue({ value: null, currency: 'USD' }), null);
  assert.equal(OH.isUEC({ currency: 'UEC' }), true);
  assert.equal(OH.isUEC({ currency: 'USD', raw: { rawValue: '$5.00 USD' } }), false);
  assert.equal(OH.uecText(5000), '5,000 UEC');
});

test('a UEC pledge adds nothing to totalValue, hangarValue paid or accountValue', () => {
  assert.equal(OH.totalValue(USD_AND_UEC), 100);
  const hv = OH.hangarValue(
    [
      {
        id: 's',
        name: 'Standalone Ship - Carrack',
        value: 100,
        currency: 'USD',
        contents: [{ kind: 'Ship', label: 'Carrack' }],
      },
      {
        id: 'u',
        name: 'Standalone Ship - Cutlass Black',
        value: 5000,
        currency: 'UEC',
        contents: [{ kind: 'Ship', label: 'Cutlass Black' }],
      },
    ],
    priceOf,
  );
  assert.equal(hv.paidPriced, 100);
  assert.equal(hv.store, 600); // the Carrack only
  assert.equal(hv.pledges.u, undefined);
  const v = OH.accountValue(USD_AND_UEC, priceOf, 0);
  assert.equal(v.total, 100);
  assert.equal(v.byId.uec, 0);
  assert.equal(v.unpriced, 0); // left out, not "with no price"
});

test('a snapshot keeps UEC as the 4th field; its totals count the USD pledge alone', () => {
  const snap = OH.snapshotOf(USD_AND_UEC, 1);
  assert.deepEqual(snap.items, [
    ['usd', 'Paint - Carrack Pathfinder', 100],
    ['uec', 'Hangar Decoration - Invented Plush', 5000, 'UEC'],
  ]);
  assert.equal(OH.snapshotMelt(snap), 100);
  assert.equal(OH.snapshotValue(snap, OH.accountValue([], priceOf, 0), priceOf), 100);
  assert.equal(OH.snapshotValue(snap, OH.accountValue(USD_AND_UEC, priceOf, 0), priceOf), 100);
  // A UEC pledge arriving adds no melt; its row says it's UEC.
  const d = OH.diffSnapshots({ at: 0, items: [snap.items[0]] }, snap);
  assert.equal(d.melt, 0);
  assert.deepEqual(d.added, [
    { id: 'uec', name: 'Hangar Decoration - Invented Plush', value: 5000, currency: 'UEC' },
  ]);
  // Survives the stored shape's clean-up; an old snapshot without it stays as it was.
  assert.deepEqual(OH.mergeHistory([snap], [])[0].items, snap.items);
  const old = { at: 2, items: [['uec', 'Hangar Decoration - Invented Plush', 5000]] };
  assert.equal(OH.snapshotMelt(OH.mergeHistory([old], [])[0]), 5000);
});

test('New Since Last Scan totals dollars only (ui/popup/data.js with OH.usdValue)', async () => {
  const { newSinceScan } = await import('../ui/popup/data.js');
  const history = [
    { at: 1, items: [] },
    { at: 2, items: [] },
  ];
  assert.equal(newSinceScan(history, USD_AND_UEC, 2, OH.usdValue).total, 100);
  // Without one passed, it uses the page's OH.usdValue.
  assert.equal(newSinceScan(history, USD_AND_UEC, 2).total, 100);
});

test('the basic rows total dollars only (ui/basic/rows.js)', async () => {
  const { pledgeRow, totals } = await import('../ui/basic/rows.js');
  assert.deepEqual(totals(USD_AND_UEC.map(pledgeRow)), { count: 2, value: 100, priced: 1 });
});
