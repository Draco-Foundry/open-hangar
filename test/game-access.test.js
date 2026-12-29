'use strict';

/*
 * RSI's game-access locks (the Game Library, since October 2026): the pledge that grants
 * a pilot's game carries one lock per game on its title row ("SC Game Access", "SQ42 Game
 * Access", test/fixtures/game-library.html). The parser keeps their labels as the
 * pledge's `gameAccess`, and OpenHangar.gameAccessGames says which game each names, the
 * way the website reads them: both repos read test/fixtures/game-access-cases.json (the
 * website keeps a pinned copy). Run: `npm test`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { cases } = require('./fixtures/game-access-cases.json');

const dom = new JSDOM('');
global.window = globalThis;
global.document = dom.window.document;
global.DOMParser = dom.window.DOMParser;
require('../src/scraper/parser.js');
const P = globalThis.OpenHangar;

const LIBRARY = fs.readFileSync(path.join(__dirname, 'fixtures', 'game-library.html'), 'utf8');
const byId = (list, id) => list.find((p) => p.id === id);

// One pledge card in RSI's markup, its title row carrying `locks` (HTML).
const card = (id, locks) => `<ul class="list-items"><li><div class="row">
  <div class="pledge-title-row has-entitlement-lock"><h3>Package ${id}</h3>${locks}</div>
  <input type="hidden" class="js-pledge-id" value="${id}" />
  <input type="hidden" class="js-pledge-name" value="Package ${id}" />
  <input type="hidden" class="js-pledge-value" value="$45.00 USD" />
</div></li></ul>`;
const lock = (label) =>
  `<a class="entitlement-lock" href="/account/settings/games-library">` +
  `<span class="entitlement-lock-icon"></span>` +
  `<span class="entitlement-lock-label">${label}</span></a>`;

test('every shared case reads as the website reads it', () => {
  for (const c of cases) assert.deepEqual(P.gameAccessGames(c.labels), c.want, c.why);
});

test('the Game Library pledge carries both labels; the other pledges carry none', () => {
  const pledges = P.parsePledges(LIBRARY);
  const p = byId(pledges, '701');
  assert.deepEqual(p.gameAccess, ['SC Game Access', 'SQ42 Game Access']);
  assert.deepEqual(P.gameAccessGames(p.gameAccess), ['sc', 'sq42']);
  // Still neither giftable nor meltable: those come from RSI's buttons, as before.
  assert.equal(p.giftable, false);
  assert.equal(p.meltable, false);
  for (const id of ['702', '703', '704']) {
    assert.equal('gameAccess' in byId(pledges, id), false, `pledge ${id}`);
  }
});

test("RSI's words are kept as written, collapsed, short and few", () => {
  const long = 'SC Game Access '.repeat(10);
  const html = card(
    '801',
    lock('  SC\n   Game Access ') +
      lock('SC Game Access') +
      lock(long) +
      lock('') +
      '<a class="entitlement-lock" href="#">SQ42 Game Access</a>' +
      lock('A') +
      lock('B'),
  );
  const [p] = P.parsePledges(html);
  assert.deepEqual(p.gameAccess, [
    'SC Game Access',
    long.trim().slice(0, 60).trim(), // cut at 60 characters
    'SQ42 Game Access', // a lock without its label span: its own text
    'A',
  ]);
});

test('a card without locks has no gameAccess key, and a lock never reaches a neighbour', () => {
  const html =
    card('901', lock('SC Game Access')) + card('902', '').replace('has-entitlement-lock', '');
  const pledges = P.parsePledges(html);
  assert.deepEqual(byId(pledges, '901').gameAccess, ['SC Game Access']);
  assert.equal('gameAccess' in byId(pledges, '902'), false);
});

test('normalizePledge keeps only label text', () => {
  const base = { id: '1', name: 'Package - Aurora MR Starter Pack' };
  assert.equal('gameAccess' in P.normalizePledge(base), false);
  assert.equal('gameAccess' in P.normalizePledge({ ...base, gameAccess: [] }), false);
  assert.equal('gameAccess' in P.normalizePledge({ ...base, gameAccess: 'SC' }), false);
  assert.deepEqual(
    P.normalizePledge({ ...base, gameAccess: ['SC Game Access', 3, '', null] }).gameAccess,
    ['SC Game Access'],
  );
});

test('gameAccessGames reads nothing from what is not a label', () => {
  assert.deepEqual(P.gameAccessGames(undefined), []);
  assert.deepEqual(P.gameAccessGames('SC Game Access'), []);
  assert.deepEqual(P.gameAccessGames([null, 4, '  ']), []);
});
