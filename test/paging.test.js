'use strict';

/*
 * Paging at any page size (src/lib.js scanHtmlSource, src/scraper/parser.js
 * parsePager). RSI's buy-back list has a page-size picker (10, 25, 50 or 100 per
 * page); it is a link (?page=1&pagesize=N) and the pager's links carry the size, the
 * same markup as a saved real page. The scan asks for 100, but whatever size RSI
 * serves, every buy-back must come back exactly once. Pages here are built in RSI's
 * markup and read by the real parser. Run: `npm test`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

const dom = new JSDOM('');
global.window = globalThis;
global.document = dom.window.document;
global.DOMParser = dom.window.DOMParser;
const store = {};
global.chrome = {
  storage: {
    local: {
      get: async (k) => {
        const keys = k == null ? Object.keys(store) : [].concat(k);
        return Object.fromEntries(keys.filter((x) => x in store).map((x) => [x, store[x]]));
      },
      set: async (o) => Object.assign(store, JSON.parse(JSON.stringify(o))),
      remove: async (k) => [].concat(k).forEach((x) => delete store[x]),
    },
  },
};
// The scan's pauses between pages run at once.
global.setTimeout = (fn) => (queueMicrotask(fn), 0);

require('../src/scraper/parser.js');
require('../src/lib.js');
const OH = globalThis.OH;
const P = globalThis.OpenHangar;

// --- RSI's buy-back list, as it renders it -----------------------------------
const PATH = '/account/buy-back-pledges';
const card = (b) => `<article class="pledge">
<h1>${b.name}</h1>
<dl><dt>Last Modified</dt><dd>October 1, 2026</dd><dt>Contained</dt><dd>${b.name}</dd></dl>
<a class="holosmallbtn" href="/pledge/buyback/${b.id ?? 'x'}"${b.id ? ` data-pledgeid="${b.id}"` : ''}>Exchange</a>
</article>`;
// The pager as on a saved real page: the size picker, numbered links around the
// page shown, then next (gt) and last (raquo) while there is a page after it.
function pager(page, last, size) {
  const at = (n) => `?page=${n}&amp;pagesize=${size}`;
  const sizes = [10, 25, 50, 100]
    .map(
      (s) =>
        `<li class="js-option option ${s === size ? 'selected' : ''}" rel="${PATH}?page=1&amp;pagesize=${s}">${s} per page</li>`,
    )
    .join('');
  const near = [];
  for (let n = Math.max(1, page - 2); n <= Math.min(last, page + 2); n++)
    near.push(
      `<a class="trans-02s trans-color ${n === page ? 'active' : ''}" href="${at(n)}">${n}</a>`,
    );
  const back = page > 1 ? `<a class="lt btn" href="${at(page - 1)}"><span></span></a>` : '';
  const ahead =
    page < last
      ? `<span class="spacer"></span><a class="gt btn" href="${at(page + 1)}"><span></span></a><a class="raquo btn" href="${at(last)}"><span></span></a>`
      : '';
  return `<div class="pager clearfix  js-pager-ajax ">
<div class="left"><a class="js-selectlist selectlist " href="#"><span>${size} per page</span><ul class="body">${sizes}</ul></a></div>
<div class="right">${back}${near.join('')}${ahead}</div>
</div>`;
}
const page = (items, n, last, size) =>
  `<html><body><div class="list-items">${items.map(card).join('')}</div>${pager(n, last, size)}</body></html>`;
const EMPTY = '<html><body><p>You have no pledges available for buy-back.</p></body></html>';

const buybacks = (n, { ids = true } = {}) =>
  Array.from({ length: n }, (_, i) => ({ id: ids ? `bb${i}` : null, name: `Buy-Back ${i}` }));

// RSI serving `list` at `size` per page, whatever size was asked for (`honour`: the
// asked-for size instead). Past the end it serves the last page again (`past:
// 'clamp'`, what the hangar does) or an empty one (`past: 'empty'`).
let served;
function serve(list, size, { honour = false, past = 'clamp' } = {}) {
  served = [];
  global.fetch = async (url) => {
    const u = new URL(String(url));
    if (!u.pathname.endsWith(PATH)) return new Response('', { status: 404 });
    const asked = Number(u.searchParams.get('page'));
    const per = honour ? Number(u.searchParams.get('pagesize')) : size;
    served.push({ page: asked, pagesize: u.searchParams.get('pagesize') });
    if (!list.length) return new Response(EMPTY);
    const last = Math.ceil(list.length / per);
    if (asked > last && past === 'empty') return new Response(page([], asked, last, per));
    const n = Math.min(asked, last);
    return new Response(page(list.slice((n - 1) * per, n * per), n, last, per));
  };
}

async function scan() {
  for (const k of Object.keys(store)) delete store[k];
  return OH.scanSource('buybacks');
}
// Every buy-back exactly once, in RSI's order.
function exactlyOnce(r, list) {
  assert.equal(r.ok, true, r.error);
  assert.equal(r.partial, undefined);
  assert.equal(r.items.length, list.length);
  assert.deepEqual(
    r.items.map((b) => b.name),
    list.map((b) => b.name),
  );
}

// --- The pager ------------------------------------------------------------------
test('parsePager reads the page shown and the highest page linked', () => {
  assert.deepEqual(P.parsePager(page(buybacks(1), 1, 11, 100)), { current: 1, max: 11 });
  assert.deepEqual(P.parsePager(page(buybacks(1), 5, 11, 25)), { current: 5, max: 11 });
  // The last page has no next or last arrow: nothing after it.
  assert.deepEqual(P.parsePager(page(buybacks(1), 11, 11, 10)), { current: 11, max: 11 });
  // The size picker's links (?page=1&pagesize=N) aren't pages.
  assert.equal(P.parsePager(page(buybacks(1), 4, 4, 50)).max, 4);
  assert.equal(P.parsePager('<html><body><article></article></body></html>'), null);
});

test("parsePager reads the hangar's pager, which has no page size in its links", () => {
  const html = `<div class="pager clearfix"><div class="right">
<a class="trans-02s trans-color active" href="?page=1">1</a>
<a class="trans-02s trans-color " href="?page=2">2</a>
<a class="trans-02s trans-color " href="?page=3">3</a>
<span class="spacer"></span>
<a class="gt btn" href="?page=2"><span></span></a>
<a class="raquo btn" href="?page=23"><span></span></a>
</div></div>`;
  assert.deepEqual(P.parsePager(html), { current: 1, max: 23 });
});

// --- Every size, every shape --------------------------------------------------------
for (const size of [10, 25, 50, 100]) {
  const shapes = [
    ['no buy-backs', 0],
    ['one short page', size - 3],
    ['exactly one full page', size],
    ['one full page plus 1', size + 1],
    ['two full pages', size * 2],
    ['three pages ending on a short one', size * 2 + 1],
    ['several pages ending on a full one', size * 3],
  ];
  for (const [what, n] of shapes) {
    for (const past of ['clamp', 'empty']) {
      test(`${size} per page, ${what}, past the end RSI ${past === 'clamp' ? 'repeats the last page' : 'is empty'}`, async () => {
        const list = buybacks(n);
        serve(list, size, { past });
        exactlyOnce(await scan(), list);
        // Stopped on the pager: never asked past the last page.
        assert.equal(served.at(-1).page, Math.max(1, Math.ceil(n / size)));
      });
    }
  }
}

test('the scan asks RSI for 100 per page, and gets them when RSI honours it', async () => {
  const list = buybacks(250);
  serve(list, 10, { honour: true });
  exactlyOnce(await scan(), list);
  assert.deepEqual(
    served.map((s) => s.pagesize),
    ['100', '100', '100'],
  );
});

test('buy-backs without an id are read once, not again from a repeated page', async () => {
  // fillIds names them by position, so a repeated last page would look new.
  const list = buybacks(12, { ids: false });
  serve(list, 10);
  exactlyOnce(await scan(), list);
  assert.equal(served.length, 2);
});

test("progress says how many pages RSI's pager shows (the popup's scan bar)", async () => {
  const list = buybacks(25);
  serve(list, 10);
  for (const k of Object.keys(store)) delete store[k];
  const said = [];
  const r = await OH.scanSource('buybacks', (...a) => said.push(a));
  exactlyOnce(r, list);
  assert.deepEqual(said, [
    [1, 10, null, 3],
    [2, 20, null, 3],
    [3, 25, null, 3],
  ]);
});

test('without a pager, the scan still ends when a page brings nothing new', async () => {
  const list = buybacks(15);
  served = [];
  global.fetch = async (url) => {
    const u = new URL(String(url));
    if (!u.pathname.endsWith(PATH)) return new Response('', { status: 404 });
    const asked = Number(u.searchParams.get('page'));
    served.push({ page: asked });
    const n = Math.min(asked, 2);
    const items = list
      .slice((n - 1) * 10, n * 10)
      .map(card)
      .join('');
    return new Response(`<html><body>${items}</body></html>`);
  };
  for (const k of Object.keys(store)) delete store[k];
  const said = [];
  exactlyOnce(await OH.scanSource('buybacks', (...a) => said.push(a)), list);
  assert.deepEqual(
    served.map((s) => s.page),
    [1, 2, 3],
  );
  assert.ok(
    said.every((a) => a[3] === null),
    'no page count without a pager',
  );
});

// --- Saved real pages (test/fixtures/corpus, scrubbed) ------------------------------
// The same stops on RSI's own markup: the hangar (10 pledges a page, no size picker)
// and the buy-back list (its picker offers 10, 25, 50 and 100). A list of N pages is
// the saved pages 1 to N with every pager link past N taken out, which is what RSI
// shows on a list that ends there.
const fs = require('node:fs');
const path = require('node:path');
const saved = (name) =>
  fs.readFileSync(path.join(__dirname, 'fixtures', 'corpus', `${name}.html`), 'utf8');
const endAt = (html, last) =>
  html.replace(/<a [^>]*href="[^"]*[?&]page=(\d+)[^"]*"[^>]*>[\s\S]*?<\/a>/g, (a, n) =>
    Number(n) > last ? '' : a,
  );

test('the saved pages read as RSI showed them', () => {
  for (const n of [1, 2, 3])
    assert.deepEqual(P.parsePager(saved(`hangar-page-${n}`)), { current: n, max: 23 });
  assert.deepEqual(P.parsePager(saved('buybacks-page-1')), { current: 1, max: 11 });
  assert.deepEqual(P.parsePager(endAt(saved('hangar-page-3'), 3)), { current: 3, max: 3 });
});

for (const last of [1, 2, 3]) {
  test(`a saved hangar of ${last} page${last > 1 ? 's' : ''}: every pledge once, stops on page ${last}`, async () => {
    // The scrub numbers each page's pledges from 9000001, so a page's own number goes in
    // front to keep them apart, as on RSI.
    const pages = [1, 2, 3]
      .slice(0, last)
      .map((n) =>
        endAt(saved(`hangar-page-${n}`), last).replace(
          /js-pledge-id" value="(\d+)"/g,
          `js-pledge-id" value="${n}$1"`,
        ),
      );
    const asked = [];
    global.fetch = async (url) => {
      const u = new URL(String(url));
      if (!u.pathname.endsWith('/account/pledges')) return new Response('', { status: 404 });
      const n = Number(u.searchParams.get('page'));
      asked.push(n);
      return new Response(pages[Math.min(n, last) - 1]); // past the end: the last page again
    };
    for (const k of Object.keys(store)) delete store[k];
    const r = await OH.scanSource('hangar');
    assert.equal(r.ok, true, r.error);
    const want = pages.flatMap((h) => P.parsePledges(h).map((x) => x.id));
    assert.equal(want.length, last * 10); // RSI's hangar shows 10 a page
    assert.equal(new Set(want).size, want.length, 'the saved pages share no pledge');
    assert.deepEqual(
      r.items.map((x) => x.id),
      want,
    );
    assert.deepEqual(
      asked,
      Array.from({ length: last }, (_, i) => i + 1),
    );
  });
}

// A pledge card RSI served without its js-pledge-id input can't be read, so it would drop
// out silently (page 2 on) or trip the #729 count check on every scan (page 1). It's a
// page change (#914): the approved hold words, and the last scan kept as it was.
for (const at of [1, 3]) {
  test(`a saved hangar whose page ${at} has a card without its id: held, the last scan kept`, async () => {
    const pages = [1, 2, 3].map((n) =>
      endAt(saved(`hangar-page-${n}`), 3).replace(
        /js-pledge-id" value="(\d+)"/g,
        `js-pledge-id" value="${n}$1"`,
      ),
    );
    const whole = pages.flatMap((h) => P.parsePledges(h));
    pages[at - 1] = pages[at - 1].replace(/<input type="hidden" class="js-pledge-id"[^>]*>/, '');
    assert.equal(P.parsePledges(pages[at - 1]).length, 9, 'one card no longer reads');
    const asked = [];
    global.fetch = async (url) => {
      const u = new URL(String(url));
      if (!u.pathname.endsWith('/account/pledges')) return new Response('', { status: 404 });
      const n = Number(u.searchParams.get('page'));
      asked.push(n);
      return new Response(pages[Math.min(n, 3) - 1]);
    };
    for (const auto of [false, true]) {
      for (const k of Object.keys(store)) delete store[k];
      store.db = { sources: { hangar: { scannedAt: 1, items: whole } } };
      asked.length = 0;
      const r = await OH.scanSource('hangar', null, { auto });
      assert.equal(r.ok, false);
      assert.equal(r.pageChanged, true);
      if (!auto) assert.equal(r.error, OH.PAGE_CHANGED);
      assert.deepEqual(
        asked,
        Array.from({ length: at }, (_, i) => i + 1),
      );
      assert.equal(store.db.sources.hangar.scannedAt, 1);
      assert.equal(store.db.sources.hangar.items.length, 30);
      assert.equal(store.pledgeArchive, undefined, 'nothing filed as gone');
    }
  });
}

test('a saved buy-back page that is the only one: 100 buy-backs, one request', async () => {
  const html = endAt(saved('buybacks-page-1'), 1);
  const asked = [];
  global.fetch = async (url) => {
    const u = new URL(String(url));
    if (!u.pathname.endsWith(PATH)) return new Response('', { status: 404 });
    asked.push(Number(u.searchParams.get('page')));
    return new Response(html);
  };
  const r = await scan();
  assert.equal(r.ok, true, r.error);
  assert.equal(r.items.length, P.parseBuybacks(html).length);
  assert.equal(r.items.length, 100);
  assert.deepEqual(asked, [1]);
});

// #729: after a full read, the count must fit the pager's last page: (last - 1) × size <
// count ≤ last × size. Otherwise pages were missed (or read twice) and it's a partial read.
function serveParts(parts, last, size) {
  global.fetch = async (url) => {
    const u = new URL(String(url));
    if (!u.pathname.endsWith(PATH)) return new Response('', { status: 404 });
    const n = Math.min(Number(u.searchParams.get('page')), parts.length);
    return new Response(page(parts[n - 1], n, last, size));
  };
}
test("a count that fits the pager's last page is a whole read", async () => {
  const list = buybacks(25);
  // The pager's page 3 holds items 21 to 25: 20 < 25 ≤ 30.
  serveParts([list.slice(0, 10), list.slice(10, 20), list.slice(20)], 3, 10);
  exactlyOnce(await scan(), list);
});

test("a count the pager's last page can't hold is never saved, and keeps the previous scan", async () => {
  const list = buybacks(14);
  // Pages of 10, 2 and 2: three pages can't hold 14.
  serveParts([list.slice(0, 10), list.slice(10, 12), list.slice(12)], 3, 10);
  const r = await scan();
  assert.equal(r.ok, false, 'nothing earlier to keep: still not saved');
  assert.match(r.error, /don't fit RSI's page count, so nothing from this read was saved/);
  assert.equal(store.db?.sources?.buybacks?.scannedAt ?? null, null);
  // With an earlier, bigger scan: kept, and the error says why.
  const before = buybacks(40);
  store.db = { sources: { buybacks: { scannedAt: 1, items: before } } };
  const again = await OH.scanSource('buybacks');
  assert.equal(again.ok, false);
  assert.match(again.error, /don't fit RSI's page count.*previous scan of 40/);
  assert.equal(store.db.sources.buybacks.items.length, 40);
  // Auto Scan Daily never saves it.
  const auto = await OH.scanSource('buybacks', null, { auto: true });
  assert.equal(auto.unfinished, true);
  assert.equal(store.db.sources.buybacks.items.length, 40);
});

// --- An empty page partway (#914) ---------------------------------------------------
// RSI's pager linked a page, and that page came back with no cards (an error page, or
// the list rendered empty): the read is cut short, so it's stopped partway like RSI not
// answering. Nothing is saved over the previous scan, nothing goes to the pledge archive
// and no cached buy-back details are pruned, for the Scan button and Auto Scan Daily.
const ERROR_PAGE = '<html><body><h1>Something went wrong</h1></body></html>';
const noCards = {
  hangar: (html) =>
    html.replace(/<ul class="list-items">[\s\S]*?<\/ul>/, '<ul class="list-items"></ul>'),
  buybacks: (html) => html.replace(/<article[\s\S]*?<\/article>/g, ''),
};
// The saved pages as a list of 3: each page's own number goes in front of its ids (the
// scrub numbers every page from 9000001), and the buy-back page, saved as page 1, shows
// as page n in its pager.
const listOf3 = {
  hangar: [1, 2, 3].map((n) =>
    endAt(saved(`hangar-page-${n}`), 3).replace(
      /js-pledge-id" value="(\d+)"/g,
      `js-pledge-id" value="${n}$1"`,
    ),
  ),
  buybacks: [1, 2, 3].map((n) =>
    endAt(saved('buybacks-page-1'), 3)
      .replace(/(buyback\/|data-pledgeid=")(9\d{6})/g, `$1${n}$2`)
      .replace('trans-color active" href', 'trans-color " href')
      .replace(
        `trans-color " href="?page=${n}&amp;pagesize=100">${n}<`,
        `trans-color active" href="?page=${n}&amp;pagesize=100">${n}<`,
      ),
  ),
};
const listPath = { hangar: '/account/pledges', buybacks: PATH };
const parseOf = { hangar: P.parsePledges, buybacks: P.parseBuybacks };

test('the saved pages make a list of 3 whose ids are all different', () => {
  for (const id of ['hangar', 'buybacks']) {
    const pages = listOf3[id];
    pages.forEach((h, i) => assert.deepEqual(P.parsePager(h), { current: i + 1, max: 3 }));
    const ids = pages.flatMap((h) => parseOf[id](h).map((x) => x.id));
    assert.equal(new Set(ids).size, ids.length, id);
    assert.deepEqual(parseOf[id](noCards[id](pages[0])), [], `${id} with no cards`);
  }
});

for (const id of ['hangar', 'buybacks']) {
  for (const k of [2, 3]) {
    for (const [what, empty] of [
      ['an error page', () => ERROR_PAGE],
      ['the page with no cards on it', (html) => noCards[id](html)],
    ]) {
      test(`${id}: page ${k} of 3 is ${what}: stopped partway, the previous scan kept whole`, async () => {
        const pages = listOf3[id].slice();
        const whole = pages.flatMap((h) => parseOf[id](h));
        pages[k - 1] = empty(pages[k - 1]);
        const asked = [];
        global.fetch = async (url) => {
          const u = new URL(String(url));
          if (!u.pathname.endsWith(listPath[id])) return new Response('', { status: 404 });
          const n = Number(u.searchParams.get('page'));
          asked.push(n);
          return new Response(pages[Math.min(n, 3) - 1]);
        };
        const details = Object.fromEntries(whole.map((b) => [String(b.id), { id: b.id }]));
        const reset = () => {
          for (const x of Object.keys(store)) delete store[x];
          store.db = { sources: { [id]: { scannedAt: 1, items: whole } } };
          if (id === 'buybacks') store.bbDetails = details;
        };
        const unchanged = () => {
          assert.equal(store.db.sources[id].scannedAt, 1);
          assert.equal(store.db.sources[id].items.length, whole.length);
          assert.equal(store.pledgeArchive, undefined, 'nothing filed as gone');
          if (id === 'buybacks')
            assert.equal(Object.keys(store.bbDetails).length, whole.length, 'details kept');
        };

        reset();
        const r = await OH.scanSource(id);
        assert.equal(r.ok, false);
        assert.match(r.error, new RegExp(`page ${k}\\b.*previous scan of ${whole.length}`));
        assert.deepEqual(
          asked,
          Array.from({ length: k }, (_, i) => i + 1),
        );
        unchanged();

        reset();
        const auto = await OH.scanSource(id, null, { auto: true });
        assert.equal(auto.ok, false);
        assert.equal(auto.unfinished, true);
        unchanged();
      });
    }
  }
}

// --- Page 1 with no cards: an empty list, or a page that isn't the list -------------
// A list is empty only on RSI's own sign of it: the buy-back list's sentence, or the
// list's frame (as on the saved pages) there with nothing in it and no pager linking
// more pages. Any other page 1 with no cards (an error or challenge page, a page sent
// without its list, a list rendered empty under a pager that says 3 pages) is an error:
// nothing saved over the previous scan, nothing filed as gone, no buy-back details
// pruned, for the Scan button and Auto Scan Daily.
const noPager = (html) => html.replace(/<div class="pager[\s\S]*<\/body>/, '</body>');
const frame = { hangar: 'ul class="list-items"', buybacks: 'ul class="pledges"' };
// The list's whole frame: up to the last </ul> before the pager (cards hold lists too).
const noList = {
  hangar: (html) =>
    html.replace(/<ul class="list-items">[\s\S]*<\/ul>(?=\s*<div class="pager)/, ''),
  buybacks: (html) => html.replace(/<ul class="pledges">[\s\S]*<\/ul>(?=\s*<div class="pager)/, ''),
};
const emptyFrame = (id) => (html) =>
  noList[id](html).replace('<body>', `<body><${frame[id]}></ul>`);
const realEmpty = {
  hangar: [
    [
      'its list, with nothing in it',
      () => '<html><body><ul class="list-items"></ul></body></html>',
    ],
    ['the saved page, its list emptied and no pager', (h) => noPager(emptyFrame('hangar')(h))],
  ],
  buybacks: [
    ["RSI's no buy-backs sentence", () => EMPTY],
    ['its list, with nothing in it', () => '<html><body><ul class="pledges"></ul></body></html>'],
    ['the saved page, its list emptied and no pager', (h) => noPager(emptyFrame('buybacks')(h))],
  ],
};
const oddPages = (id) => [
  ['an error page', () => ERROR_PAGE],
  ['a blank page', () => '<html><body></body></html>'],
  [
    'a challenge page',
    () =>
      '<html><head><title>Just a moment...</title></head><body><div id="cf"></div></body></html>',
  ],
  ['the saved page without its list', (h) => noList[id](h)],
  ['the saved page without its list or pager', (h) => noPager(noList[id](h))],
  ['its list emptied under a pager of 3 pages', (h) => emptyFrame(id)(h)],
  ['the saved page with its cards removed', (h) => noCards[id](h)],
  [
    'its list holding something unreadable',
    () =>
      `<html><body><${frame[id]}><li><div class="row"><h3>New</h3></div></li></ul></body></html>`,
  ],
  ...(id === 'buybacks'
    ? [['the no buy-backs sentence under a pager of 3 pages', (h) => noCards.buybacks(h) + EMPTY]]
    : []),
];

test('the saved pages carry each list in its own frame, the parser rules say which', () => {
  for (const id of ['hangar', 'buybacks']) {
    const html = listOf3[id][0];
    const doc = new JSDOM(html).window.document;
    const rule = id === 'hangar' ? 'ul.list-items' : 'ul.pledges';
    assert.equal(doc.querySelectorAll(rule).length, 1, `${id}: one list`);
    assert.equal(P.emptyList(html, id), false, `${id}: a list with cards isn't empty`);
    assert.equal(P.emptyList(noList[id](html), id), false, `${id}: no list isn't empty`);
    assert.equal(P.emptyList(emptyFrame(id)(html), id), true, `${id}: its list emptied`);
  }
});

for (const id of ['hangar', 'buybacks']) {
  const seed = () => listOf3[id][0];
  for (const [what, make] of realEmpty[id]) {
    test(`${id}: page 1 is ${what}: a real empty list, saved as empty`, async () => {
      const html = make(seed());
      assert.deepEqual(parseOf[id](html), []);
      global.fetch = async () => new Response(html);
      for (const x of Object.keys(store)) delete store[x];
      const r = await OH.scanSource(id);
      assert.equal(r.ok, true, r.error);
      assert.deepEqual(r.items, []);
      assert.ok(store.db.sources[id].scannedAt > 1);
      assert.deepEqual(store.db.sources[id].items, []);
    });
  }
  for (const [what, make] of oddPages(id)) {
    test(`${id}: page 1 is ${what}: an error, the previous scan kept whole`, async () => {
      const whole = listOf3[id].flatMap((h) => parseOf[id](h));
      const html = make(seed());
      assert.deepEqual(parseOf[id](html), [], 'no cards read');
      global.fetch = async () => new Response(html);
      const details = Object.fromEntries(whole.map((b) => [String(b.id), { id: b.id }]));
      const reset = () => {
        for (const x of Object.keys(store)) delete store[x];
        store.db = { sources: { [id]: { scannedAt: 1, items: whole } } };
        if (id === 'buybacks') store.bbDetails = details;
      };
      const unchanged = () => {
        assert.equal(store.db.sources[id].scannedAt, 1);
        assert.equal(store.db.sources[id].items.length, whole.length);
        assert.equal(store.pledgeArchive, undefined, 'nothing filed as gone');
        if (id === 'buybacks')
          assert.equal(Object.keys(store.bbDetails).length, whole.length, 'details kept');
      };

      reset();
      const r = await OH.scanSource(id);
      assert.equal(r.ok, false);
      assert.match(r.error, /RSI sent back an empty page|couldn't read any|RSI changed/);
      unchanged();

      reset();
      const auto = await OH.scanSource(id, null, { auto: true });
      assert.equal(auto.ok, false);
      assert.equal(auto.unfinished, true);
      unchanged();

      // A first scan saves nothing either.
      for (const x of Object.keys(store)) delete store[x];
      assert.equal((await OH.scanSource(id)).ok, false);
      assert.equal(store.db?.sources?.[id]?.scannedAt ?? null, null);
    });
  }
}
