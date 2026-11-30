'use strict';

/*
 * Property tests for the RSI parsers (src/scraper/parser.js): many generated inputs,
 * each checked against rules that hold for any page RSI could send.
 *   - Nothing throws, whatever the markup.
 *   - Nothing is made up: a pledge's id is in the page, its value's digits are in the
 *     page, a currency is a three-letter code or 'UEC', dates are real calendar days.
 *   - Saved pages from test/fixtures/corpus/, cut up (cards dropped, doubled,
 *     shuffled, text swapped for hostile or odd strings), still read only what's left.
 * The fixed corpus (test/parser-corpus.test.js) checks pages RSI really sent; this
 * checks the pages it might send next.
 *
 * Every run prints its seed. Replay a failure: OH_FUZZ_SEED=<seed> npm test.
 * A longer run: OH_FUZZ_RUNS=2000 node --test test/parser-fuzz.test.js.
 * No dependency: a small seeded generator (mulberry32) below.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { corpus, load } = require('./parser-report.js');

const { P } = load();
const PAGES = corpus();
const RUNS = Number(process.env.OH_FUZZ_RUNS) || 40;
const SEED = Number(process.env.OH_FUZZ_SEED) || (Date.now() % 2 ** 31) >>> 0;

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const int = (n) => Math.floor(rand() * n);
const pick = (a) => a[int(a.length)];
const say = (what) => `${what} (replay: OH_FUZZ_SEED=${SEED})`;

test(`fuzz seed ${SEED}, ${RUNS} runs a property`, () => {});

// Odd strings RSI's pages could carry: hostile markup, other currencies, big and
// broken amounts, impossible dates, control and wide characters.
const ODD = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  '$1,234.50 USD',
  '$12,345,678.99 USD',
  '€1.234,50 EUR',
  '£35.00 GBP',
  '¤ 5,000 UEC',
  '5,000 aUEC',
  '$ USD',
  '$1.2.3 USD',
  '$-35.00 USD',
  'NaN',
  'Infinity',
  '1e309',
  'Created: February 31, 2020',
  'Created: Smarch 12, 2020',
  'Created: December 00, 2016',
  '2020-13-45',
  'Oct 30, 2026, 13:12 pm',
  'Feb 30, 2026, 10:12 pm',
  '\u0000\u0007‮',
  'Hyūn – Chui’ā',
  '船 ',
  '',
  ' ',
  'x'.repeat(5000),
];

// Class names and tags seen in the corpus, so random markup hits the parsers'
// selectors instead of missing them all.
const CLASSES = [
  ...new Set(
    PAGES.flatMap((p) =>
      [...p.html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)),
    ),
  ),
].filter(Boolean);
const TAGS = ['div', 'span', 'li', 'ul', 'article', 'h1', 'h3', 'dd', 'dt', 'a', 'input', 'img'];

function randomText() {
  if (rand() < 0.5) return pick(ODD);
  let s = '';
  for (let i = int(30); i > 0; i--) s += String.fromCharCode(32 + int(0x3000));
  return s;
}
function randomNode(depth) {
  const tag = pick(TAGS);
  const cls = Array.from({ length: int(3) }, () => pick(CLASSES)).join(' ');
  const attrs = [
    cls && `class="${cls}"`,
    tag === 'input' && `value="${randomText().replace(/"/g, '&quot;')}"`,
    rand() < 0.2 && `data-pledgeid="${int(1e7)}"`,
    rand() < 0.1 && `href="/pledge/${randomText().slice(0, 20)}"`,
  ]
    .filter(Boolean)
    .join(' ');
  if (tag === 'input' || tag === 'img') return `<${tag} ${attrs}>`;
  let inner = '';
  for (let i = depth > 0 ? int(5) : 0; i > 0; i--)
    inner += rand() < 0.3 ? randomText() : randomNode(depth - 1);
  return `<${tag} ${attrs}>${inner || randomText()}</${tag}>`;
}
const randomPage = () => `<!doctype html><body>${randomNode(4)}${randomNode(3)}</body>`;

// A saved page cut up: whole cards dropped, doubled or shuffled, and text nodes swapped.
function mutate(html) {
  const dom = new JSDOM(html);
  const d = dom.window.document;
  const cards = [...d.querySelectorAll('li, article')];
  for (let i = int(4); i > 0 && cards.length; i--) {
    const c = pick(cards);
    const r = rand();
    if (r < 0.4) c.remove();
    else if (r < 0.7) c.parentNode?.insertBefore(c.cloneNode(true), c);
    else c.parentNode?.appendChild(c);
  }
  const walker = d.createTreeWalker(d.body, dom.window.NodeFilter.SHOW_TEXT);
  const texts = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n);
  for (let i = int(8); i > 0 && texts.length; i--) pick(texts).textContent = randomText();
  const inputs = [...d.querySelectorAll('input')];
  for (let i = int(4); i > 0 && inputs.length; i--) pick(inputs).value = randomText();
  for (const el of inputs) el.setAttribute('value', el.value);
  return dom.serialize();
}

// Rules that hold for anything the parsers return.
const digitsOf = (s) => String(s).replace(/[^0-9]/g, '');
function realDay(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
function checkPledges(pledges, html) {
  assert.ok(Array.isArray(pledges), say('parsePledges returns a list'));
  const pageDigits = digitsOf(html);
  // Ids are compared with what the page holds once parsed (markup escapes them).
  const d = new JSDOM(html).window.document;
  const held = [...d.querySelectorAll('*')].flatMap((el) => [
    el.textContent,
    ...[...el.attributes].map((a) => a.value),
  ]);
  for (const p of pledges) {
    assert.equal(typeof p.name, 'string', say('a name is text'));
    if (p.id != null)
      assert.ok(
        held.some((h) => h.includes(String(p.id))),
        say(`id ${p.id} is in the page`),
      );
    if (p.value != null) {
      assert.ok(Number.isFinite(p.value) && p.value >= 0, say(`value ${p.value} is a real amount`));
      const whole = digitsOf(Math.trunc(p.value));
      assert.ok(pageDigits.includes(whole), say(`value ${p.value}'s digits are in the page`));
    }
    if (p.currency != null)
      assert.match(p.currency, /^([A-Z]{3}|UEC)$/, say(`currency ${p.currency}`));
    if (p.date != null) assert.ok(realDay(p.date), say(`date ${p.date} is a real day`));
    assert.ok(Array.isArray(p.contents), say('contents is a list'));
  }
}
function checkBuybacks(list) {
  assert.ok(Array.isArray(list), say('parseBuybacks returns a list'));
  for (const b of list) {
    assert.ok(b.name, say('a buy-back has a name'));
    // A buy-back's date stays RSI's own words (the card's cell), not a worked-out day.
    if (b.date != null) assert.equal(typeof b.date, 'string', say('a buy-back date is text'));
  }
}
function checkLog(out, key) {
  assert.ok(Array.isArray(out[key]), say(`${key} is a list`));
  assert.ok(Number.isInteger(out.unread) && out.unread >= 0, say('unread is a count'));
  for (const e of out[key]) {
    assert.match(e.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, say(`log time ${e.at}`));
    for (const k of ['value', 'amount'])
      if (e[k] != null)
        assert.ok(Number.isInteger(e[k]) && e[k] >= 0, say(`${k} ${e[k]} is whole cents`));
  }
}

test('random markup never throws and never makes anything up', () => {
  for (let i = 0; i < RUNS; i++) {
    const html = randomPage();
    checkPledges(P.parsePledges(html), html);
    checkBuybacks(P.parseBuybacks(html));
    checkLog(P.parsePledgeLog(html), 'events');
    checkLog(P.parseCreditLog(html), 'lines');
    for (const o of P.parseOrders(html))
      for (const k of Object.keys(o))
        if (typeof o[k] === 'number')
          assert.ok(Number.isFinite(o[k]) && o[k] >= 0, say(`order ${k} ${o[k]}`));
    P.parsePager(html);
    P.parseBuybackTokens(html);
    P.parseBuybackDetail(html);
  }
});

test('saved pages, cut up, still read only what is on them', () => {
  const pages = PAGES.filter((p) => p.kind === 'hangar');
  assert.ok(pages.length > 0, 'a hangar page in the corpus');
  for (let i = 0; i < RUNS; i++) {
    const page = pick(pages);
    const html = mutate(page.html);
    checkPledges(P.parsePledges(html), html);
  }
  for (const page of PAGES.filter((p) => p.kind === 'buybacks'))
    for (let i = 0; i < Math.ceil(RUNS / 4); i++) checkBuybacks(P.parseBuybacks(mutate(page.html)));
});

test('dates: random text gives a real day or nothing', () => {
  const months = ['January', 'Feb', 'march', 'Smarch', 'Dec', 'December'];
  for (let i = 0; i < RUNS * 10; i++) {
    const text =
      rand() < 0.5
        ? `Created: ${pick(months)} ${int(40)}, ${1990 + int(60)}`
        : `${1990 + int(60)}-${String(int(15)).padStart(2, '0')}-${String(int(40)).padStart(2, '0')}`;
    const day = P.parseRsiDate(text);
    if (day != null) assert.ok(realDay(day), say(`"${text}" read as ${day}, not a real day`));
    const time = P.parseLogTime(`${pick(months)} ${int(40)}, 2026, ${int(26)}:${int(70)} pm`);
    if (time != null) assert.ok(realDay(time.slice(0, 10)), say(`log time ${time}`));
  }
  assert.equal(P.parseRsiDate('Created: February 31, 2020'), null);
  assert.equal(P.parseRsiDate('2020-13-45'), null);
  assert.equal(P.parseRsiDate('Created: February 29, 2024'), '2024-02-29');
  assert.equal(P.parseRsiDate('Created: December 08, 2016'), '2016-12-08');
});
