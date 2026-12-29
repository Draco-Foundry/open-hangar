/*
 * smoke.mjs: click through the real dashboard (demo account) and fail on the
 * kind of bug unit tests can't see: page errors, empty views, and List-view rows
 * whose columns don't line up. `npm run test:ui` (also runs in CI).
 *
 * Starts the same demo server as `npm run demo` (run.mjs --serve) on port 8323.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const URL0 = `http://localhost:${Number(process.env.DEMO_PORT) || 8323}/`;

function findChrome() {
  return [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]
    .filter(Boolean)
    .find((p) => fs.existsSync(p));
}

const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.log(`  ✖ ${msg}`);
};
const ok = (msg) => console.log(`  ✔ ${msg}`);

// The demo server, always on the fixed demo clock (an OH_DEMO_NOW from the shell
// is for npm run demo, not the test).
const { OH_DEMO_NOW: _skip, ...serverEnv } = process.env;
const server = spawn(process.execPath, [path.join(HERE, 'run.mjs'), '--serve'], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: serverEnv,
});
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => String(d).includes('serving only') && resolve());
  server.on('exit', (c) => reject(new Error(`demo server exited (${c})`)));
});

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true,
  args: [
    ...(process.env.CI ? ['--no-sandbox'] : []),
    // The checks never reach production openhangar.space: it doesn't resolve, so a request
    // to it fails fast (net::ERR_NAME_NOT_RESOLVED) instead of hitting the live site,
    // whatever its answer or CORS headers are today. (RSI's pictures still load: the
    // broken-thumbnail check needs a real card picture.)
    '--host-resolver-rules=MAP openhangar.space ~NOTFOUND, MAP *.openhangar.space ~NOTFOUND',
  ],
  defaultViewport: { width: 1280, height: 900 },
});
const page = await browser.newPage();
// A fixed clock (2026-10-01 15:00 UTC, moving forward in real time) before any page
// script runs, so date-dependent fixtures (buy-back token dates, events, patch-note
// ages, "today") give the same result every day. run.mjs loads the same file first
// in <head>; whichever runs first installs it.
const CLOCK = fs.readFileSync(path.join(HERE, 'demo-clock.js'), 'utf8');
await page.evaluateOnNewDocument(CLOCK);
// And one time zone, so "today" is the same calendar day on every machine.
await page.emulateTimezone('UTC');
page.on('pageerror', (e) => fail(`page error: ${e.message}`));
page.on('console', (m) => {
  // Network hiccups to public APIs aren't our bugs; script errors are.
  if (m.type() === 'error' && !/Failed to load resource|net::/.test(m.text())) {
    fail(`console error: ${m.text()}`);
  }
  // The allowlist sanitizer dropped something we render: add it to SAFE_TAGS /
  // SAFE_ATTRS in dashboard.js (if it's safe) or stop generating it.
  if (m.text().startsWith('[setHTML]')) fail(`sanitizer: ${m.text()}`);
});

const go = async (hash) => {
  await page.goto(URL0 + hash, { waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 300));
};

// Every cell in a List-view row must start at the same x as the same cell in
// every other row (the Buy-Backs badge bug was a row missing one cell).
async function checkListAlignment(label, rootSel) {
  const bad = await page.$$eval(`${rootSel} .grid.list .card-body`, (bodies) => {
    const cells = (b) =>
      [...b.children].flatMap((c) =>
        getComputedStyle(c).display === 'contents' ? [...c.children] : [c],
      );
    const counts = new Set(bodies.map((b) => cells(b).length));
    const first = bodies[0]
      ? cells(bodies[0]).map((c) => Math.round(c.getBoundingClientRect().left))
      : [];
    const misaligned = bodies.filter((b) =>
      cells(b).some((c, i) => Math.abs(Math.round(c.getBoundingClientRect().left) - first[i]) > 2),
    ).length;
    return { rows: bodies.length, counts: [...counts], misaligned };
  });
  if (!bad.rows) fail(`${label}: no List rows rendered`);
  else if (bad.counts.length > 1 || bad.misaligned)
    fail(
      `${label}: List rows don't line up (cell counts ${bad.counts.join('/')}, ${bad.misaligned} misaligned)`,
    );
  else ok(`${label}: ${bad.rows} List rows aligned`);
}

// Escape takes off the newest filter, one per press (ui/lib/esc-filters.js), but
// not while typing in the page's search, and a detail window's Escape only closes
// the window. Puts on Insurance: LTI, then a type pill (pill order puts types
// first, so "newest" really is the order they went on).
async function checkEscapeFilters(label, view, search, opener) {
  const tick = () => new Promise((r) => setTimeout(r, 120));
  const pills = () =>
    page.$$eval(`#view-${view} .oh-af`, (a) =>
      a.map((x) => x.textContent.replace(/✕/g, '').trim()),
    );
  const blur = () => page.evaluate(() => document.activeElement?.blur());
  const put = (sel) => page.$eval(`#view-${view} ${sel}`, (b) => b.click());
  const clear = () =>
    page.evaluate((v) => document.querySelector(`#view-${v} .oh-clearall`)?.click(), view);
  const r = {};
  await clear();
  await put('.oh-fg[data-group="ins"] [data-option="LTI"]');
  await tick();
  await put('.oh-tp[data-type]');
  await tick();
  r.on = await pills();
  await blur();
  await page.keyboard.press('Escape');
  await tick();
  r.first = await pills();
  r.said = await page.$eval(`#view-${view} .oh-sr`, (e) => e.textContent);
  await page.keyboard.press('Escape');
  await tick();
  r.second = await pills();
  await page.keyboard.press('Escape'); // nothing left: does nothing
  await tick();
  r.third = await pills();
  r.firstOk = r.on.length === 2 && r.first.length === 1 && /Insurance:\s*LTI/.test(r.first[0]);
  r.saidOk = /^Removed filter: \S/.test(r.said);
  r.emptyOk = r.second.length === 0 && r.third.length === 0;
  // In the search box Escape stays the box's.
  await put('.oh-fg[data-group="ins"] [data-option="LTI"]');
  await tick();
  await page.focus(search);
  await page.keyboard.press('Escape');
  await tick();
  r.inSearch = (await pills()).length === 1;
  // A detail window: Escape closes it and leaves the filter on.
  await blur();
  await opener();
  await page
    .waitForFunction(() => !document.getElementById('item-modal').hidden, {
      timeout: 5000,
    })
    .catch(() => {});
  r.opened = await page.$eval('#item-modal', (m) => !m.hidden);
  await page.keyboard.press('Escape');
  await tick();
  r.closed = await page.$eval('#item-modal', (m) => m.hidden);
  r.inModal = (await pills()).length === 1;
  await clear();
  await tick();
  r.firstOk && r.saidOk && r.emptyOk
    ? ok(`${label}: Escape takes off the newest filter, then the next, then nothing`)
    : fail(`${label} Escape order: ${JSON.stringify(r)}`);
  r.inSearch && r.opened && r.closed && r.inModal
    ? ok(`${label}: Escape in the search box or a detail window removes no filter`)
    : fail(`${label} Escape elsewhere: ${JSON.stringify(r)}`);
}

try {
  console.log('Home');
  await go('#home');
  // The Svelte Home (ui/home) mounts under the Citizen Card.
  await page.waitForSelector('#oh-home .big', { timeout: 8000 }).catch(() => {});
  const val = await page.evaluate(() => ({
    big: document.querySelector('#oh-home .big')?.textContent || '',
    counts: [...document.querySelectorAll('#oh-home .counts a')].map((a) => a.textContent.trim()),
    font: getComputedStyle(document.querySelector('#oh-home h3')).fontFamily,
  }));
  // Ships · CCUs · Paints · Other (owner, 2026-10-09): no pledge, LTI or buy-back counts.
  val.big &&
  /ships?$/.test(val.counts[0] || '') &&
  !val.counts.some((c) => /pledge|LTI|buy-back/.test(c)) &&
  /Manrope/.test(val.font)
    ? ok(`value card: ${val.big}, ${val.counts.join(' · ')} (bundled Manrope)`)
    : fail(`home value card: ${JSON.stringify(val)}`);
  const clicks = await page.evaluate(async () => {
    [...document.querySelectorAll('#oh-home .counts a')]
      .find((a) => /ships?$/.test(a.textContent.trim()))
      .click();
    await new Promise((r) => setTimeout(r, 200));
    const ships =
      location.hash === '#inventory' &&
      state.shown.has('ship') &&
      computeShown().every((p) => p.kind === 'ship');
    state.shown = new Set();
    location.hash = '#home';
    await new Promise((r) => setTimeout(r, 300));
    const rows = document.querySelectorAll('#oh-home .li').length;
    document.querySelector('#oh-home .li')?.click();
    await new Promise((r) => setTimeout(r, 200));
    const modal = !document.querySelector('#item-modal').hidden;
    document.querySelector('#item-modal').hidden = true;
    return { ships, rows, modal };
  });
  clicks.ships && clicks.rows === 5 && clicks.modal
    ? ok('home: Ships count filters Inventory; 5 latest acquisitions, a row opens details')
    : fail(`home clicks: ${JSON.stringify(clicks)}`);
  // Melt Value's Most Valuable list (owner 2026-10-06; at melt from 2026-11-02): the top 3
  // ship pledges by melt value, insurance chip, no gain line, a row opens details; no ship
  // pledges hides the list.
  const mv = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 250));
    const $v = () => document.querySelector('#oh-grid [data-card="value"]');
    const rows = () => [...$v().querySelectorAll('.mv-row')];
    const hv = window.OHApp.hangarValue();
    const want = state.items
      .map((p) => [String(p.id), hv.pledges[p.id]])
      .filter(([, s]) => s && !s.ccu && s.paid > 0)
      .sort((x, y) => y[1].paid - x[1].paid || x[0].localeCompare(y[0]))
      .slice(0, 3)
      .map(([id]) => state.items.find((p) => String(p.id) === id));
    const r = {
      heading: /Most Valuable/.test($v().querySelector('.mv')?.textContent || ''),
      n: rows().length,
      names: rows().map((b) => b.title),
      order:
        rows()
          .map((b) => b.title)
          .join('|') === want.map((p) => window.OHApp.plainName(p)).join('|'),
      chip: rows().some((b) => /^(LTI|\d+ Mo)$/.test(b.querySelector('.ins')?.textContent || '')),
      noFakeGain: rows().every((b) => !b.querySelector('.gain')),
      beforeCounts: $v().querySelector('.mv')?.nextElementSibling?.classList.contains('counts'),
    };
    // A ship melting below its store price still shows no gain line.
    const top = want[0];
    const saved = top.value;
    top.value = saved - 100;
    state.items = [...state.items];
    document.dispatchEvent(new CustomEvent('oh:home'));
    await tick();
    const g = rows()[0]?.querySelector('.gain');
    // At melt there's no gain over what was paid to show (ui/lib/most-valuable.js).
    r.gain = !g;
    top.value = saved;
    state.items = [...state.items];
    document.dispatchEvent(new CustomEvent('oh:home'));
    await tick();
    rows()[0]?.click();
    await tick();
    r.opens = !document.querySelector('#item-modal').hidden;
    document.querySelector('#item-modal').hidden = true;
    // No priced ships: the list goes, the counts stay.
    const all = state.items;
    state.items = all.filter((p) => !(p.contents || []).some((c) => /^ship$/i.test(c.kind || '')));
    document.dispatchEvent(new CustomEvent('oh:home'));
    await tick();
    r.emptyHidden = !$v().querySelector('.mv') && !!$v().querySelector('.counts');
    state.items = all;
    document.dispatchEvent(new CustomEvent('oh:home'));
    await tick();
    r.back = rows().length === r.n;
    return r;
  });
  mv.heading &&
  mv.n === 3 &&
  mv.order &&
  mv.chip &&
  mv.noFakeGain &&
  mv.beforeCounts &&
  mv.gain &&
  mv.opens &&
  mv.emptyHidden &&
  mv.back
    ? ok(
        `Most Valuable: ${mv.names.join(', ')}; gain only when known, a row opens details, hidden with no priced ships`,
      )
    : fail(`most valuable: ${JSON.stringify(mv)}`);
  // Home "Layout B, Final" (owner 2026-10-05): Game Status is the top bar's pill (an
  // invented v1 feed in the demo), the Citizen Card has the whole row, then Account
  // Value, Latest Acquisitions and Wishlist Watch a third each (ending level), then
  // Quick Links. Popups are closed at first, open on a click, one at a time.
  const fin = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (q) => document.querySelector(q);
    const r = {};
    await wait(300);
    const pill = $('#gs-pill');
    r.pill = pill?.textContent.trim();
    r.pillTip = pill?.title || '';
    r.pillDot = !!pill?.querySelector('.dot.ok');
    r.pillStyled = !!pill && getComputedStyle(pill).borderRadius === '999px';
    r.gsShutAtFirst = $('#gs-menu').hidden && pill.getAttribute('aria-expanded') === 'false';
    pill.click();
    await wait(150);
    const m = $('#gs-menu');
    const t = m.textContent;
    r.gsOpen = !m.hidden && pill.getAttribute('aria-expanded') === 'true';
    r.gsText =
      /4\.10\.1/.test(t) &&
      /Released [A-Z][a-z]{2} \d+/.test(t) &&
      /4\.10\.2/.test(t) &&
      /Wave 2/.test(t) &&
      /Latest Patch Notes/.test(t) &&
      /Demo Fleet Week/.test(t) &&
      /Next: Demo Ship Showdown/.test(t);
    document.body.click();
    await wait(80);
    r.gsClickOut = m.hidden;
    pill.click();
    await wait(80);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(80);
    r.gsEsc = m.hidden;
    r.noStatusCard = !$('#oh-status') && !/Game Status/.test($('#oh-home').textContent);
    // Citizen Card: full width; Subscriber and Chairman's Club one line each, popups.
    const cc = $('.citizen-card').getBoundingClientRect();
    const grid = $('#oh-grid').getBoundingClientRect();
    r.ccFull = Math.abs(cc.width - grid.width) <= 2;
    const sub = $('#flair-sub');
    const con = $('#flair-con');
    r.flairLines =
      !!sub && !!con && con.getBoundingClientRect().top > sub.getBoundingClientRect().bottom - 2;
    r.popsShut = !$('#cc-pop-sub') && !$('#cc-pop-con');
    sub.click();
    await wait(120);
    const sp = $('#cc-pop-sub');
    r.subPop =
      !!sp &&
      /Centurion/.test(sp.textContent) &&
      /Vehicle of the Month/.test(sp.textContent) &&
      /20,000/.test(sp.textContent) &&
      [...sp.querySelectorAll('a')].some(
        (a) =>
          a.href === 'https://robertsspaceindustries.com/en/account/billing' &&
          /Manage/.test(a.textContent),
      ) &&
      [...sp.querySelectorAll('a')].some(
        (a) =>
          a.href === 'https://robertsspaceindustries.com/en/pledge/subscriptions' &&
          /See Plans/.test(a.textContent),
      ) &&
      [...sp.querySelectorAll('a')].some((a) => /Subscriber Store/.test(a.textContent));
    con.click();
    await wait(120);
    const cp = $('#cc-pop-con');
    r.oneAtATime = !$('#cc-pop-sub') && !!cp;
    r.conPop =
      !!cp &&
      /42% to Wing Commander, per RSI/.test(cp.textContent) &&
      cp.querySelectorAll('.ladder i').length === 6 &&
      /Level 3 of 6/.test(cp.textContent) &&
      /Venture Explorer Suit/.test(cp.textContent) &&
      /Anvil F8C Lightning/.test(cp.textContent) &&
      /Source: RSI Concierge Levels and Rewards/.test(cp.textContent);
    pill.click();
    await wait(100);
    r.pillClosesPop = !$('#cc-pop-con') && !$('#gs-menu').hidden;
    document.body.click();
    con.click();
    await wait(80);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(80);
    r.popEsc = !$('#cc-pop-con') && document.activeElement === con;
    // Row 2: three across, ending level; Melt Value without the chart.
    const cells = [...document.querySelectorAll('#oh-grid > .oh-cell')].map((c) => c.dataset.card);
    r.order = cells.join(',');
    const box = (id) => $(`#oh-grid > [data-card="${id}"]`).getBoundingClientRect();
    const row = ['value', 'acquisitions', 'wishlist'].map(box);
    r.thirds = row.every(
      (b) => Math.abs(b.width - row[0].width) <= 2 && Math.abs(b.top - row[0].top) <= 1,
    );
    r.level = row.every((b) => Math.abs(b.bottom - row[0].bottom) <= 1);
    const av = $('#oh-grid [data-card="value"]');
    r.noChart =
      !av.querySelector('svg, .trend') &&
      !/can be melted|gifted|Since Your First Scan/.test(av.textContent);
    // Ships · CCUs · Paints · Other (owner, 2026-10-09), no pledge or buy-back counts.
    const countText = [...av.querySelectorAll('.counts a')].map((a) => a.textContent).join(' ');
    r.counts = /\bships?\b/.test(countText) && !/pledge|buy-back|LTI/.test(countText);
    return r;
  });
  fin.pill === '4.10.1' &&
  /LIVE 4\.10\.1/.test(fin.pillTip) &&
  fin.pillDot &&
  fin.pillStyled &&
  fin.gsShutAtFirst &&
  fin.gsOpen &&
  fin.gsText &&
  fin.gsClickOut &&
  fin.gsEsc &&
  fin.noStatusCard
    ? ok(
        'Game Status pill in the top bar: 4.10.1 with a dot (LIVE 4.10.1 on hover), shut at first, LIVE/PTU/notes/events, click outside and Escape close it; no Game Status card',
      )
    : fail(`game status pill: ${JSON.stringify(fin)}`);
  fin.ccFull &&
  fin.flairLines &&
  fin.popsShut &&
  fin.subPop &&
  fin.conPop &&
  fin.oneAtATime &&
  fin.pillClosesPop &&
  fin.popEsc
    ? ok(
        "Citizen Card full width; Subscriber and Chairman's Club popups shut at first, open on click, one at a time, Escape returns focus",
      )
    : fail(`citizen popups: ${JSON.stringify(fin)}`);
  fin.order === 'value,acquisitions,wishlist,quicklinks' &&
  fin.thirds &&
  fin.level &&
  fin.noChart &&
  fin.counts
    ? ok(
        'Home rows: Melt Value, Latest Acquisitions, Wishlist Watch a third each and level, then Quick Links; no chart',
      )
    : fail(`home rows: ${JSON.stringify(fin)}`);

  // Wishlist Watch: empty, never checked, Check Now (never by itself), the last check
  // kept in storage, Buy only when for sale, Warbond savings in green.
  const ww = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (q) => document.querySelector(q);
    const card = () => $('#oh-wishwatch');
    const r = {};
    const keep = state.wishlist;
    state.wishlist = [];
    homeUpdated();
    await wait(100);
    r.empty = /Your wishlist is empty\. Add anything from Find in Store on the Store page\./.test(
      card().textContent,
    );
    await chrome.storage.local.remove('wishWatch');
    wishWatch = null; // dashboard.js's copy of the last check
    // The store catalog (demo-shim.js): Cutlass Black on sale, Pioneer not.
    let asked = 0;
    const real = OH.getStoreCatalog;
    OH.getStoreCatalog = (o) => {
      asked++;
      return real(o);
    };
    state.wishlist = ['Cutlass Black', 'Pioneer'];
    homeUpdated();
    await wait(400);
    r.never =
      /Not checked yet/.test(card().textContent) &&
      !!$('#ww-check') &&
      !card().querySelector('.buy');
    r.noAuto = asked === 0;
    $('#ww-check').click();
    await wait(800);
    const rows = [...card().querySelectorAll('.wl')];
    const cut = rows.find((x) => /Cutlass Black/.test(x.textContent));
    const pio = rows.find((x) => /Pioneer/.test(x.textContent));
    r.checked = /Checked just now/.test(card().textContent) && asked >= 1;
    r.inStore =
      !!cut &&
      /In Store/.test(cut.textContent) &&
      !!cut.querySelector('a.buy[href^="https://robertsspaceindustries.com/"]');
    r.notOnSale = !!pio && /Not for Sale/.test(pio.textContent) && !pio.querySelector('.buy');
    const saved = (await chrome.storage.local.get('wishWatch')).wishWatch;
    r.saved = !!saved && Number.isFinite(saved.at) && saved.items['Cutlass Black']?.status === 'in';
    // Two days later the same check still shows, with its age.
    await chrome.storage.local.set({ wishWatch: { ...saved, at: Date.now() - 2 * 864e5 } });
    r.ago = true;
    OH.getStoreCatalog = real;
    state.wishlist = keep;
    homeUpdated();
    return r;
  });
  Object.values(ww).every(Boolean)
    ? ok(
        'Wishlist Watch: empty state, Not Checked Yet with Check Now, no background check, Buy only when In Store, last check kept in storage',
      )
    : fail(`wishlist watch: ${JSON.stringify(ww)}`);

  // Customize Home: shut at first; hide a card (rows still end level, remembered),
  // save a layout, apply Default and the saved one, delete it with the in-drawer
  // confirm, Reset to Default.
  const cust = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (q) => document.querySelector(q);
    const stored = async () => (await chrome.storage.local.get('uiHomeLayout')).uiHomeLayout;
    const r = {};
    r.shut = !$('#cust-drawer');
    // No row above the Citizen Card: the button is the last thing on Home, and adds
    // no height of its own.
    const bar = $('#cust-btn').parentElement;
    r.atEnd =
      bar.getBoundingClientRect().height === 0 &&
      $('#cust-btn').getBoundingClientRect().top > $('#oh-grid').getBoundingClientRect().bottom &&
      !$('.home-hero').previousElementSibling?.contains($('#cust-btn'));
    // The portrait menu's Customize Home opens the drawer too.
    $('#settings-btn').click();
    await wait(50);
    $('#cust-menu').click();
    await wait(120);
    r.fromMenu = !!$('#cust-drawer') && $('#settings-menu').hidden;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await wait(80);
    r.menuClosed = !$('#cust-drawer');
    $('#cust-btn').click();
    await wait(100);
    const d = $('#cust-drawer');
    r.open =
      !!d &&
      /Pinned first, can't be hidden/.test(d.textContent) &&
      !d.querySelector('[data-card="citizen"]');
    r.moreOff =
      d.querySelector('[data-card="spotlight"]')?.getAttribute('aria-checked') === 'false';
    d.querySelector('[data-card="acquisitions"]').click();
    await wait(150);
    const cells = [...document.querySelectorAll('#oh-grid > .oh-cell')];
    r.hidden = !cells.some((c) => c.dataset.card === 'acquisitions');
    const b = (id) => $(`#oh-grid > [data-card="${id}"]`).getBoundingClientRect();
    r.levelHidden =
      Math.abs(b('value').bottom - b('wishlist').bottom) <= 1 &&
      Math.abs(
        b('value').width + b('wishlist').width + 16 - $('#oh-grid').getBoundingClientRect().width,
      ) <= 2;
    r.stored = (await stored())?.cards?.acquisitions === false;
    const input = $('#cust-name');
    input.value = 'No Acquisitions';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    $('#cust-save').click();
    await wait(120);
    r.saved = (await stored())?.saved?.some((l) => l.name === 'No Acquisitions' && l.v === 1);
    r.listed =
      !!d.querySelector('[data-layout="No Acquisitions"]') &&
      /On Home Now/.test(d.querySelector('[data-layout="No Acquisitions"]').textContent);
    input.value = 'no acquisitions';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    $('#cust-save').click();
    await wait(80);
    r.dupe = /already have/.test($('#cust-msg').textContent);
    d.querySelector('[data-apply="Default"]').click();
    await wait(120);
    r.default = !!$('#oh-grid > [data-card="acquisitions"]');
    d.querySelector('[data-apply="No Acquisitions"]').click();
    await wait(120);
    r.applied = !$('#oh-grid > [data-card="acquisitions"]');
    d.querySelector('[data-delete="No Acquisitions"]').click();
    await wait(80);
    r.confirm = /Delete No Acquisitions\?/.test(
      d.querySelector('[data-layout="No Acquisitions"]').textContent,
    );
    d.querySelector('[data-confirm-delete]').click();
    await wait(120);
    r.deleted =
      !d.querySelector('[data-layout="No Acquisitions"]') && !(await stored()).saved.length;
    r.perBrowser = /this browser, not with your RSI account/.test(d.textContent);
    $('#cust-reset').click();
    await wait(120);
    r.reset = !!$('#oh-grid > [data-card="acquisitions"]');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await wait(80);
    r.closed = !$('#cust-drawer');
    return r;
  });
  Object.values(cust).every(Boolean)
    ? ok(
        'Customize Home: hide a card (rows stay level, remembered), save, apply, delete with confirm, Reset to Default',
      )
    : fail(`customize home: ${JSON.stringify(cust)}`);
  // Hangar Alerts live in the top bar's bell: a wishlist sale shows with a count, and ×
  // ignores it. The Citizen Card has the whole row on Home.
  const home = await page.evaluate(async () => {
    await chrome.storage.local.set({ homeIgnored: [] });
    state.wishlist = ['Cutlass Black', 'Pioneer'];
    document.dispatchEvent(new CustomEvent('oh:home'));
    // Alerts come from the last wishlist check (Check Now), never a check of their own.
    await window.OHApp.store.checkWishlist();
    await new Promise((r) => setTimeout(r, 300));
    const bell = document.querySelector('#bell-menu');
    const wish = bell.textContent;
    const count = document.querySelector('#bell-n').textContent;
    const card = document.querySelector('.citizen-card').getBoundingClientRect();
    // The Citizen Card has the whole row (Game Status is in the top bar).
    const full =
      Math.abs(card.width - document.querySelector('#oh-grid').getBoundingClientRect().width) <= 2;
    const x = [...bell.querySelectorAll('.bm-row')]
      .find((r) => /Cutlass Black/.test(r.textContent))
      ?.querySelector('.bm-x');
    x?.click();
    await new Promise((r) => setTimeout(r, 150));
    const hidden = !/Cutlass Black is in the store/.test(bell.textContent);
    state.wishlist = [];
    document.dispatchEvent(new CustomEvent('oh:home'));
    await chrome.storage.local.set({ homeIgnored: [] });
    return {
      wish,
      count,
      full,
      hidden,
      guide:
        !document.querySelector('#view-home .howto') &&
        !!document.querySelector('#view-guide .howto-page details') &&
        !!document.querySelector('#settings-menu a[href="#guide"]'),
      cards: document.querySelectorAll('.home-card').length,
      storeOpt: !!document.querySelector('.scan-src[value="store"]'),
    };
  });
  const menu = await page.evaluate(() => {
    document.querySelector('#scan-menu-btn').click();
    const m = document.querySelector('#scan-menu').getBoundingClientRect();
    const b = document.querySelector('#scan-menu-btn').getBoundingClientRect();
    // The element actually drawn at the menu's first option must be the menu.
    const hit = document.elementFromPoint(m.left + 20, m.top + 14);
    const res = {
      below: m.top >= b.bottom,
      inView: m.top >= 0 && m.bottom <= innerHeight,
      visible: !!hit && !!hit.closest('#scan-menu'),
    };
    document.body.click();
    return res;
  });
  // Citizen Card: short balances, settings menu, the Home search, header currency.
  const card = await page.evaluate(async () => {
    const a = await OH.getAccount();
    const real = OH.getAccount;
    OH.getAccount = async () => ({
      ...a,
      credits: { store: { value: 123456 }, uec: { value: 1234567 }, rec: { value: 90000 } },
    });
    renderAccount();
    await new Promise((r) => setTimeout(r, 200));
    const bal = document.querySelector('#home-balances');
    const uec = bal.querySelector('.bal.uec');
    const strip = bal.getBoundingClientRect();
    const tops = new Set([...bal.children].map((c) => Math.round(c.getBoundingClientRect().top)));
    OH.getAccount = real;
    document.querySelector('#settings-btn').click();
    const menu = document.querySelector('#settings-menu');
    const res = {
      uec: uec.querySelector('b').textContent,
      uecTitle: uec.title,
      rec: bal.querySelector('.bal.rec b').textContent,
      compact: tops.size <= 2 && strip.height < 140,
      settingsOpen:
        !menu.hidden &&
        !!menu.querySelector('#remind-toggle') &&
        !!menu.querySelector('#streamer-toggle') &&
        /Log Out of RSI/.test(menu.textContent),
      currencyInMenu: !!menu.querySelector('#currency-select'),
      scanInHeader: !!document.querySelector('header #scan-home'),
      searchOnHome: !!document.querySelector('#view-home .gsearch-home #gsearch'),
      placeholder: document.querySelector('#gsearch').placeholder,
    };
    document.body.click();
    res.settingsClosed = menu.hidden;
    return res;
  });
  card.uec === '¤ 1.2M' &&
  card.uecTitle === '¤ 1,234,567' &&
  card.rec === '¤ 90K' &&
  card.compact &&
  card.settingsOpen &&
  card.settingsClosed &&
  card.currencyInMenu &&
  card.scanInHeader &&
  card.searchOnHome &&
  card.placeholder === 'Global Hangar Search'
    ? ok(
        'citizen card: ¤ 1.2M / ¤ 90K, wallet four across (two by two when narrow), Scan in the top bar, gear menu (currency, Streamer Mode, Log Out of RSI), search on Home',
      )
    : fail(`citizen card: ${JSON.stringify(card)}`);

  // RSI Quick Links (#374): a Home card under the ship picture, and a fold-open group
  // in your portrait menu. Hide Card is remembered; Show on Home brings it back.
  const ql = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const links = (el) => [...el.querySelectorAll('a.ql-ln')];
    const rsiOnly = (as) =>
      as.length > 0 &&
      as.every(
        (a) =>
          a.target === '_blank' &&
          /noopener/.test(a.rel) &&
          /^https:\/\/([a-z0-9-]+\.)?robertsspaceindustries\.com\//.test(a.href),
      );
    // Rows end level: every card in a grid row ends on the same line.
    const rowsLevel = () => {
      const by = new Map();
      for (const c of document.querySelectorAll('#oh-grid > .oh-cell')) {
        const b = c.getBoundingClientRect();
        const k = Math.round(b.top);
        by.set(k, [...(by.get(k) || []), Math.round(b.bottom)]);
      }
      return [...by.values()].every((bs) => Math.max(...bs) - Math.min(...bs) <= 1);
    };
    location.hash = '#home';
    // The old switch moved into Customize Home (uiHomeLayout).
    const qlStored = async () =>
      (await chrome.storage.local.get('uiHomeLayout')).uiHomeLayout?.cards?.quicklinks;
    await wait(200);
    const res = {};
    const card = () => document.querySelector('#oh-home #oh-quicklinks');
    res.card = !!card() && rsiOnly(links(card()));
    res.cardGroups = card() ? card().querySelectorAll('.ql-grp').length : 0;
    res.cardDesc = /First change free/.test(card()?.textContent || '');
    const handle = (await OH.getAccount())?.nickname;
    res.dossier = handle
      ? links(card()).some((a) => a.href.endsWith(`/citizens/${encodeURIComponent(handle)}`))
      : !/Citizen Dossier/.test(card()?.textContent || '');
    // Quick Links takes the whole last row; the rows above end level.
    res.spot = card()?.closest('.oh-cell')?.dataset.card === 'quicklinks';
    res.even = rowsLevel();
    // Portrait menu: shut at first, opens, shuts.
    document.querySelector('#settings-btn').click();
    await wait(50);
    const menu = document.querySelector('#settings-menu');
    const tog = menu.querySelector('#ql-toggle');
    const box = menu.querySelector('#ql-menu');
    res.menuShut = !!tog && box.hidden && tog.getAttribute('aria-expanded') === 'false';
    tog.click();
    await wait(50);
    res.menuOpen = !menu.hidden && !box.hidden && tog.getAttribute('aria-expanded') === 'true';
    res.menuLinks = rsiOnly(links(box)) && !/Handle Change Pass/.test(box.textContent);
    res.noShowYet = !box.querySelector('#ql-show');
    tog.click();
    await wait(50);
    res.menuFolds = box.hidden && !menu.hidden;
    document.body.click();
    // Hide Card, then Show on Home brings it back.
    [...card().querySelectorAll('button')].find((x) => x.textContent === 'Hide Card').click();
    await wait(80);
    res.hidden = !card();
    res.stored = (await qlStored()) === false;
    res.evenHidden = rowsLevel();
    document.querySelector('#settings-btn').click();
    await wait(50);
    tog.click();
    await wait(50);
    const show = box.querySelector('#ql-show');
    res.showLabel = show?.textContent.trim();
    show?.click();
    await wait(80);
    res.back = !!card();
    res.storedBack = (await qlStored()) === true;
    document.body.click();
    return res;
  });
  ql.card &&
  ql.cardGroups === 4 &&
  ql.cardDesc &&
  ql.dossier &&
  ql.spot &&
  ql.even === true &&
  ql.menuShut &&
  ql.menuOpen &&
  ql.menuLinks &&
  ql.noShowYet &&
  ql.menuFolds &&
  ql.hidden &&
  ql.stored &&
  ql.evenHidden === true &&
  ql.showLabel === 'Show on Home' &&
  ql.back &&
  ql.storedBack
    ? ok(
        'quick links: Home card across the last row (rows end level), RSI links in a new tab, portrait menu group folds, Hide Card remembered, Show on Home brings it back',
      )
    : fail(`quick links: ${JSON.stringify(ql)}`);

  const colors = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const bal = document.querySelector('#home-balances .bal.uec b');
    const headWhite = () => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--head)';
      document.body.append(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    };
    return {
      key: document.querySelectorAll('.color-key li').length,
      tokens: ['--good', '--warn', '--bad', '--t-ship', '--t-pack', '--t-ccu'].every((n) =>
        cs.getPropertyValue(n).trim(),
      ),
      // Balances stay neutral white: body text or the heading white (Clean Pro's
      // numbers), never a meaning colour.
      whiteBal:
        bal &&
        [getComputedStyle(document.body).color, headWhite()].includes(getComputedStyle(bal).color),
      pal: palette().good === cs.getPropertyValue('--good').trim(),
    };
  });
  colors.key === 12 && colors.tokens && colors.whiteBal && colors.pal
    ? ok('colors: tokens, Color Key (12), white balances, exports share the palette')
    : fail(`colors: ${JSON.stringify(colors)}`);

  const tweaks = await page.evaluate(async () => {
    const a = await OH.getAccount();
    const real = OH.getAccount;
    const long =
      'The Extraordinarily Long Named Interstellar Merchant and Exploration Consortium of Stanton';
    OH.getAccount = async () => ({ ...a, org: { name: long, rank: 'Petty Officer', sid: 'X' } });
    renderAccount();
    await new Promise((r) => setTimeout(r, 200));
    const nm = document.querySelector('#cc-org .cc-org-name');
    const lh = parseFloat(getComputedStyle(nm).lineHeight) || 16;
    // Measured now: the renders below replace the element.
    const twoLines = nm.getBoundingClientRect().height <= lh * 2 + 2;
    const title = nm.closest('a')?.title === `Open ${long} on RSI`;
    // No org: no org line, no watermark, no placeholder text.
    OH.getAccount = async () => ({ ...a, org: null });
    renderAccount();
    await new Promise((r) => setTimeout(r, 200));
    const noOrg =
      document.querySelector('#cc-org').hidden &&
      document.querySelector('#cc-water').hidden &&
      !/affiliat/i.test(document.querySelector('.citizen-card').textContent);
    // Streamer Mode: money turns to dots.
    streamer.on = true;
    renderAccount();
    await new Promise((r) => setTimeout(r, 200));
    const masked = document.querySelector('#home-balances .bal.store b').textContent === '••••';
    streamer.on = false;
    OH.getAccount = real;
    renderAccount();
    return {
      noOrg,
      masked,
      twoLines,
      title,
      cardClean: !document.querySelector('.citizen-card #versions'),
      footer: /Open Hangar v\d/.test(document.querySelector('#footer').textContent),
    };
  });
  tweaks.twoLines &&
  tweaks.title &&
  tweaks.cardClean &&
  tweaks.footer &&
  tweaks.noOrg &&
  tweaks.masked
    ? ok(
        'citizen card: long org name wraps, links to the org; no org shows nothing; Streamer Mode hides money; versions in the footer',
      )
    : fail(`card tweaks: ${JSON.stringify(tweaks)}`);

  // The card is Svelte (ui/home/CitizenCard.svelte, SignedOut.svelte, Welcome.svelte).
  // Signed out: the Log In wall replaces the card, after the status line.
  const wall = await page.evaluate(async () => {
    const a = await OH.getAccount();
    const real = OH.getAccount;
    OH.getAccount = async () => ({ ...a, loggedIn: false });
    renderAccount();
    await new Promise((r) => setTimeout(r, 200));
    const lo = document.querySelector('#cc-loggedout');
    const res = {
      wall: !lo.hidden && lo.getBoundingClientRect().height > 0,
      cardHidden: document.querySelector('#cc-account').hidden,
      afterStatus: !!document.querySelector('.cc-status ~ #cc-loggedout'),
      login: /Log In to RSI/.test(lo.textContent),
    };
    OH.getAccount = real;
    renderAccount();
    await new Promise((r) => setTimeout(r, 200));
    res.back = !document.querySelector('#cc-account').hidden && lo.hidden;
    return res;
  });
  Object.values(wall).every(Boolean)
    ? ok('signed out: the Log In wall replaces the card, and the card comes back')
    : fail(`signed-out wall: ${JSON.stringify(wall)}`);
  // First run (nothing scanned): the welcome card, its button, then the first
  // scan's progress in place of the button.
  const welcome = await page.evaluate(async () => {
    const keep = { items: state.items, buybacks: state.buybacks };
    state.items = [];
    state.buybacks = [];
    homeUpdated();
    await new Promise((r) => setTimeout(r, 100));
    const el = () => document.querySelector('#oh-welcome');
    const shown = !!el() && !document.querySelector('#welcome-scan').hidden;
    scanProgress.i = 1;
    scanProgress.n = 4;
    scanDetail('Buy-backs · page 2 · 200 items');
    await new Promise((r) => setTimeout(r, 100));
    const prog = document.querySelector('#welcome-progress');
    const progress = {
      shown: !prog.hidden,
      button: document.querySelector('#welcome-scan').hidden,
      text: document.querySelector('#wp-text').textContent,
      width: document.querySelector('#wp-fill').style.width,
    };
    scanDetail('');
    Object.assign(state, keep);
    homeUpdated();
    await new Promise((r) => setTimeout(r, 100));
    return { shown, progress, gone: !el() };
  });
  welcome.shown &&
  welcome.progress.shown &&
  welcome.progress.button &&
  /page 2/.test(welcome.progress.text) &&
  welcome.progress.width === '37.5%' &&
  welcome.gone
    ? ok('welcome card: Scan My Hangar, then the first scan as a progress bar; gone with data')
    : fail(`welcome card: ${JSON.stringify(welcome)}`);

  // Phone width: nothing scrolls sideways.
  await page.setViewport({ width: 390, height: 844 });
  await new Promise((r) => setTimeout(r, 200));
  // Every page, not just Home (Stats' tab row once ran 142px off a phone).
  const phone = await page.evaluate(async () => {
    const out = {};
    for (const v of [
      'home',
      'inventory',
      'buybacks',
      'stats',
      'store',
      'org',
      'referrals',
      'updates',
      'developers',
    ]) {
      location.hash = '#' + v;
      await new Promise((r) => setTimeout(r, 500));
      const over = document.documentElement.scrollWidth - innerWidth;
      if (over > 0) out[v] = over;
    }
    location.hash = '#home';
    await new Promise((r) => setTimeout(r, 300));
    return out;
  });
  Object.keys(phone).length === 0
    ? ok('every page fits a 390px phone')
    : fail(`pages overflow at 390px: ${JSON.stringify(phone)}`);
  await page.setViewport({ width: 1280, height: 900 });

  menu.below && menu.inView && menu.visible
    ? ok('scan menu opens below the button, fully visible')
    : fail(`scan menu: ${JSON.stringify(menu)}`);
  home.guide && home.cards === 0
    ? ok('how-to guide on its own page (gear menu → How to Use), off Home')
    : fail(`home layout: ${JSON.stringify(home)}`);
  /Cutlass Black is in the store/.test(home.wish) &&
  !/Pioneer/.test(home.wish) &&
  home.count === '1' &&
  home.full
    ? ok('Hangar Alerts in the bell: wishlist sale with a count; Citizen Card full width')
    : fail(`For You: ${JSON.stringify(home)}`);
  home.hidden && home.storeOpt
    ? ok('bell: × ignores an alert; Scan has a Store option')
    : fail(`For You ignore: ${JSON.stringify(home)}`);
  // The caught-up line holds still while the menu is open (a scan fires 'oh:alerts'
  // every page, #586) and is picked again on the next open.
  // The menus also close on any resize or scroll (menus.svelte.js), and the viewport
  // changes just before this leave those events to land whenever the page next draws:
  // one landing mid-check closed the menu and flipped every later toggle (#791). They
  // aren't what this checks, so while it runs they're held back from the menus (and
  // counted), every read is taken with the menu open, and it starts with every menu shut.
  await page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 300));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    document.dispatchEvent(new CustomEvent('oh:close-menus'));
  });
  const caught = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const line = () => document.querySelector('#bell-menu .bm-none')?.textContent.trim();
    const isOpen = () => !document.querySelector('#bell-menu').hidden;
    const btn = document.querySelector('#bell-btn');
    const held = [];
    const hold = (e) => {
      held.push(e.type);
      e.stopImmediatePropagation();
    };
    window.addEventListener('resize', hold, true);
    window.addEventListener('scroll', hold, true);
    const opens = [];
    let steady = true;
    let shut = true; // closed before each open, open while read, closed after each close
    try {
      for (let i = 0; i < 3; i++) {
        if (isOpen()) shut = false;
        btn.click();
        await wait(50);
        if (!isOpen()) shut = false;
        const first = line();
        for (let j = 0; j < 4; j++) {
          // A new list each time, as ui/home/ForYou.svelte publishes it.
          window.OHApp.alerts = { ...window.OHApp.alerts, list: [] };
          document.dispatchEvent(new CustomEvent('oh:alerts'));
          await wait(30);
          if (line() !== first) steady = false;
        }
        opens.push(first);
        btn.click();
        await wait(50);
        if (isOpen()) shut = false;
      }
    } finally {
      window.removeEventListener('resize', hold, true);
      window.removeEventListener('scroll', hold, true);
    }
    return { opens, steady, shut, closed: !isOpen(), held };
  });
  caught.opens.every(Boolean) &&
  caught.steady &&
  caught.shut &&
  new Set(caught.opens).size > 1 &&
  caught.closed
    ? ok('bell: the caught-up line holds through alerts refreshes, and changes between opens')
    : fail(`bell caught-up line: ${JSON.stringify(caught)}`);
  !(await page.$('#site-connect'))
    ? ok('website sync hidden without a sync site (the demo has none; store builds do)')
    : fail('site connect card shows without siteUrl');

  // The website (owner sign-off, 2026-10-04 and -05), switched on with siteUrl and the
  // website stubbed. Without the sign-in window (no identity permission), the code
  // fallback: Connect on the Citizen Card → the code to approve → the card goes quiet
  // and sync lives in the top bar: "Synced …" beside Scan, the ▾ menu's
  // openhangar.space section (Connected as your RSI handle, Open My Hangar; Sync Now
  // and Disconnect, asked once, are in your portrait's menu), a scan syncs once as its last step ("Syncing to Website…"), and a refused
  // sync shows in the scan report.
  const sc = await page.evaluate(async () => {
    const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
    const $ = (sel) => document.querySelector(sel);
    const txt = (el) => el?.textContent.replace(/\s+/g, ' ').trim() || '';
    const card = () => $('#view-home .citizen-card #site-connect');
    const btnIn = (root, label) =>
      root && [...root.querySelectorAll('button')].find((b) => b.textContent.includes(label));
    const menu = () => $('#scan-menu-sync');
    // Sync Now is only in your portrait's menu (owner, 2026-10-07).
    const syncNow = async () => {
      document.dispatchEvent(new CustomEvent('oh:close-menus'));
      await wait();
      $('#settings-btn').click();
      await wait();
      $('#settings-menu #menu-sync-now').click();
    };
    const openMenu = async () => {
      if ($('#scan-menu').hidden) $('#scan-menu-btn').click();
      await wait();
    };
    const keep = {
      start: OH.siteLinkStart,
      wait: OH.siteLinkWait,
      sync: OH.siteSync,
      answer: OH.siteSyncAnswer,
      get: OH.getSiteLink,
      off: OH.siteDisconnect,
      tabs: chrome.tabs?.create,
      identity: chrome.identity,
    };
    const r = {};
    let link = null;
    let approve;
    const opened = [];
    try {
      chrome.identity = undefined;
      await chrome.storage.local.set({ siteUrl: 'https://staging.example.test' });
      chrome.tabs = chrome.tabs || {};
      chrome.tabs.create = (o) => opened.push(o.url);
      OH.getSiteLink = async () => link;
      OH.siteLinkStart = async () => ({
        device_code: 'd',
        user_code: 'K7Q-4PX',
        verification_uri: 'https://staging.example.test/link',
        expires_in: 600,
        interval: 1,
      });
      OH.siteLinkWait = () =>
        new Promise((res) => {
          approve = () => {
            // The website login's name, not the RSI handle the menu shows.
            link = { token: 't', name: 'pilot.mail', connectedAt: Date.now(), lastSync: null };
            res(link);
          };
        });
      OH.siteSync = async () => {
        link = { ...link, lastSync: Date.now() };
        return { synced_at: link.lastSync };
      };
      OH.siteDisconnect = async () => {
        link = null;
      };
      await refreshSite();
      await wait();
      r.off = txt(card());
      r.noStatusYet = !$('#sync-status');
      // Not connected: the portrait's menu offers Connect at the top (#434).
      $('#settings-btn').click();
      await wait();
      r.youOffer = txt($('#settings-menu #menu-connect'));
      document.dispatchEvent(new CustomEvent('oh:close-menus'));
      await wait();
      btnIn(card(), 'Connect').click();
      await wait();
      r.wait = txt(card());
      r.copy = !!btnIn(card(), 'Copy');
      r.opened = opened[0];
      // Kept for the code page's check (background.js oh-link-check) while it waits.
      r.pending = (await chrome.storage.session.get('siteLinkPending')).siteLinkPending || null;
      r.pendingFresh = !!r.pending && r.pending.until > Date.now();
      approve();
      await wait(150);
      r.pendingGone = !(await chrome.storage.session.get('siteLinkPending')).siteLinkPending;
      r.quiet = !card();
      r.status = txt($('#sync-status'));
      await openMenu();
      r.menu = txt(menu());
      r.noScanSyncNow = !btnIn(menu(), 'Sync Now');
      await syncNow();
      await wait(150);
      r.menuClosed = $('#settings-menu').hidden;
      r.synced = txt($('#sync-status'));
      r.syncedTitle = $('#sync-status')?.title || '';
      // Top Bar Option A (2026-10-06): the Synced dot sits on the portrait, its hover
      // text says Synced, and the portrait's menu has the line with Sync Now.
      r.dotOnPortrait = !!$('#settings-btn #sync-status.sync-dot.on');
      r.portraitTip = $('#settings-btn').title;
      r.noBarText = !$('.hdr-prefs > #sync-status, .hdr-prefs .sync-status');
      document.dispatchEvent(new CustomEvent('oh:close-menus'));
      $('#settings-btn').click();
      await wait();
      r.youLine = txt($('#settings-menu #menu-sync'));
      r.youSyncNow = !!$('#settings-menu #menu-sync-now');
      document.dispatchEvent(new CustomEvent('oh:close-menus'));
      await wait();
      // Connected, a finished scan syncs once, as the Scan button's last step.
      let synced = 0;
      const realSync = OH.siteSync;
      OH.siteSync = async (opts) => {
        synced++;
        opts?.onSend?.(); // the real one calls it just before the upload
        await wait(0);
        r.label = topBar.label;
        r.button = $('#scan-home').getAttribute('aria-label') || '';
        return realSync();
      };
      await runScan({ hangar: false, buybacks: false, referrals: false });
      await wait(150);
      r.auto = synced;
      // A refused sync after a scan: the scan report says so, not the Citizen Card.
      OH.siteSync = async () => {
        throw new Error(
          'The website already has a newer scan from another browser. Scan here, then sync.',
        );
      };
      await runScan({ hangar: false, buybacks: false, referrals: false });
      await wait(250);
      r.report = $('#scan-report') && !$('#scan-report').hidden ? txt($('#scan-report')) : '';
      setScanning(''); // past the end-of-scan flash
      await wait();
      r.rough = txt($('#scan-home'));
      r.cardStillQuiet = !card();
      $('#scan-report .sr-x')?.click();
      await wait();
      // Sync Now refused: "Not Synced".
      OH.siteSync = async () => {
        throw new Error('Scan your hangar first, then press Sync Now.');
      };
      await syncNow();
      await wait(250);
      r.manual = $('#scan-report') && !$('#scan-report').hidden ? txt($('#scan-report')) : '';
      $('#scan-report .sr-x')?.click();
      await wait();
      // Sync not open yet: a calm note (an info sign, Roger That, no Flight Log), and
      // the Scan button stays as it was, after Sync Now and after a scan.
      OH.siteSync = async () => {
        throw Object.assign(
          new Error('Sync opens November 10. Your hangar stays safe in your browser until then.'),
          { calm: true },
        );
      };
      await syncNow();
      await wait(250);
      r.calm = $('#scan-report') && !$('#scan-report').hidden ? txt($('#scan-report')) : '';
      r.calmLook = !!$('#scan-report .sr-icon.calm') && !$('#scan-report #sr-send');
      r.calmButton = txt($('#scan-home'));
      btnIn($('#scan-report'), 'Roger That')?.click();
      await wait();
      r.calmClosed = $('#scan-report').hidden;
      await runScan({ hangar: false, buybacks: false, referrals: false });
      await wait(250);
      r.calmScan = $('#scan-report') && !$('#scan-report').hidden ? txt($('#scan-report')) : '';
      setScanning(''); // past the end-of-scan flash
      await wait();
      r.calmScanButton = txt($('#scan-home'));
      $('#scan-report .sr-x')?.click();
      await wait();
      // An RSI account this link hasn't synced: the scan report asks (a calm note with
      // Sync It and Don't Sync) and the answer goes to OH.siteSyncAnswer. After Don't
      // Sync, the sync after a scan stays quiet (no report); Sync Now asks again, and
      // Sync It then syncs. The stub follows OH.siteSync's rules.
      const answers = [];
      let tries = 0;
      OH.siteSyncAnswer = async (who, yes) => answers.push(`${who.handle}:${yes}`);
      OH.siteSync = async (opts) => {
        tries++;
        const last = answers.at(-1);
        if (last === 'Pilot_B:true') return realSync();
        if (last === 'Pilot_B:false' && opts?.auto)
          throw Object.assign(new Error('Not synced: you chose to keep this account here.'), {
            quiet: true,
          });
        throw Object.assign(new Error('Sync Pilot_B to your openhangar.space account?'), {
          calm: true,
          ask: { handle: 'Pilot_B', record: null },
        });
      };
      await runScan({ hangar: false, buybacks: false, referrals: false });
      await wait(250);
      r.askReport = $('#scan-report') && !$('#scan-report').hidden ? txt($('#scan-report')) : '';
      r.askLook = !!$('#scan-report .sr-icon.calm') && !$('#scan-report #sr-send');
      setScanning(''); // past the end-of-scan flash
      await wait();
      r.askScanButton = txt($('#scan-home'));
      btnIn($('#scan-report'), "Don't Sync")?.click();
      await wait(150);
      r.askClosed = !$('#scan-report')?.checkVisibility() && !topBar.report;
      await runScan({ hangar: false, buybacks: false, referrals: false });
      await wait(250);
      r.quietAfterNo = !topBar.report && !$('#scan-report')?.checkVisibility();
      setScanning(''); // past the end-of-scan flash
      await wait();
      await syncNow();
      await wait(250);
      r.askAgain = $('#scan-report') && !$('#scan-report').hidden ? txt($('#scan-report')) : '';
      btnIn($('#scan-report'), 'Sync It')?.click();
      await wait(250);
      r.answers = answers.join(' ');
      r.askTries = tries;
      r.askSynced = !topBar.report;
      OH.siteSync = realSync;
      // Disconnect isn't in the Scan menu; it's in your portrait's menu, asked once.
      await openMenu();
      r.noScanDisconnect = !/Disconnect/.test(txt(menu()));
      $('#scan-report .sr-x')?.click();
      document.dispatchEvent(new CustomEvent('oh:close-menus'));
      await wait();
      $('#settings-btn').click();
      await wait();
      $('#you-disconnect').click();
      await wait();
      r.ask = txt($('#settings-menu .you-confirm'));
      r.menuStays = !$('#settings-menu').hidden;
      btnIn($('#settings-menu .you-confirm'), 'Disconnect').click();
      await wait(150);
      r.back = txt(card());
      r.statusGone = !$('#sync-status') && !menu();
    } finally {
      Object.assign(OH, {
        siteLinkStart: keep.start,
        siteLinkWait: keep.wait,
        siteSync: keep.sync,
        siteSyncAnswer: keep.answer,
        getSiteLink: keep.get,
        siteDisconnect: keep.off,
      });
      if (keep.tabs) chrome.tabs.create = keep.tabs;
      chrome.identity = keep.identity;
      topBar.report = null;
      await chrome.storage.local.remove('siteUrl');
      await refreshSite();
      await wait();
    }
    r.hiddenAgain = !card();
    return r;
  });
  /Connect to openhangar\.space/.test(sc.off) &&
  /Nothing is sent until you connect/.test(sc.off) &&
  /Open Hangar will sync after every scan\. Disconnect any time\./.test(sc.off) &&
  sc.noStatusYet &&
  /^Connect to openhangar\.space\s*Optional/.test(sc.youOffer || '') &&
  /K7Q-4PX/.test(sc.wait) &&
  /Good for (10:00|9:5\d)/.test(sc.wait) &&
  sc.copy &&
  /\/link\?code=K7Q-4PX$/.test(sc.opened || '') &&
  sc.pending?.code === 'K7Q-4PX' &&
  sc.pending?.origin === 'https://staging.example.test' &&
  sc.pendingFresh &&
  sc.pendingGone &&
  sc.quiet &&
  sc.status === 'Connected' &&
  /Connected as Demo_Citizen/.test(sc.menu) &&
  !/pilot\.mail/.test(sc.menu) &&
  /Every scan syncs/.test(sc.menu) &&
  /Open My Hangar/.test(sc.menu) &&
  sc.noScanSyncNow &&
  sc.menuClosed &&
  /^Synced \d/.test(sc.synced) &&
  /^Synced to openhangar\.space today, /.test(sc.syncedTitle) &&
  sc.dotOnPortrait &&
  /^Synced \d/.test(sc.portraitTip) &&
  sc.noBarText &&
  /^Synced \d.*Sync Now$/.test(sc.youLine) &&
  sc.youSyncNow &&
  sc.auto === 1 &&
  sc.label === 'Syncing to Website…' &&
  /Syncing to Website…/.test(sc.button) &&
  /Scan Done, Not Synced/.test(sc.report) &&
  /newer scan from another browser/.test(sc.report) &&
  /Not Synced/.test(sc.rough) &&
  sc.cardStillQuiet &&
  /^Not Synced/.test(sc.manual) &&
  /Scan your hangar first/.test(sc.manual) &&
  /^Not Synced Yet\s*Sync opens November 10\..*Roger That$/.test(sc.calm) &&
  sc.calmLook &&
  /^Scan (All|Custom)$/.test(sc.calmButton) &&
  sc.calmClosed &&
  /^Scan Done, Not Synced Yet/.test(sc.calmScan) &&
  /^Scan (All|Custom)$/.test(sc.calmScanButton) &&
  /^New Pilot Aboard\s*Sync Pilot_B to your openhangar\.space account\?/.test(sc.askReport) &&
  /Sync It Don't Sync/.test(sc.askReport) &&
  /We'll remember your answer for Pilot_B\.$/.test(sc.askReport) &&
  sc.askLook &&
  /^Scan (All|Custom)$/.test(sc.askScanButton) &&
  sc.askClosed &&
  sc.quietAfterNo &&
  /Sync Pilot_B to your openhangar\.space account\?/.test(sc.askAgain) &&
  sc.answers === 'Pilot_B:false Pilot_B:true' &&
  sc.askTries === 4 &&
  sc.askSynced &&
  sc.noScanDisconnect &&
  sc.menuStays &&
  /Disconnect From openhangar\.space\?/.test(sc.ask) &&
  /Connect to openhangar\.space/.test(sc.back) &&
  sc.statusGone &&
  sc.hiddenAgain
    ? ok(
        "website sync: connect on the card or the portrait menu (the code with Copy and its time left), then the Synced dot on the portrait (Synced line and Sync Now in its menu), the ▾ menu, a scan syncs as its last step, problems in the scan report (sync not open yet as a calm note), a new RSI account asks first (Sync It / Don't Sync; after Don't Sync a scan stays quiet and Sync Now asks again), disconnect",
      )
    : fail(`website sync: ${JSON.stringify(sc)}`);

  // The usual way (owner, 2026-10-04): the browser's sign-in window opens the website's
  // /connect page; Approve hands back a one-time code, traded for the token with the
  // PKCE verifier, and "Sync My Hangar Now" sends the first sync right away.
  const win = await page.evaluate(async () => {
    const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
    const card = () => document.querySelector('#view-home .citizen-card #site-connect');
    const text = () => card()?.textContent.replace(/\s+/g, ' ').trim() || '';
    const keep = { identity: chrome.identity, fetch: window.fetch, sync: OH.siteSync };
    const REDIRECT = 'https://aeabioadfphghjennmdbnpelojlhndjl.chromiumapp.org/';
    const r = {};
    let finish;
    try {
      await chrome.storage.local.set({ siteUrl: 'https://staging.example.test' });
      chrome.identity = {
        getRedirectURL: () => REDIRECT,
        launchWebAuthFlow: ({ url }) =>
          new Promise((res) => {
            r.url = url;
            const q = new URL(url).searchParams;
            finish = () => res(`${REDIRECT}?state=${q.get('state')}&code=one-time&sync=1`);
          }),
      };
      window.fetch = async (u, init) => {
        if (!String(u).endsWith('/api/link/token')) return keep.fetch(u, init);
        const body = JSON.parse(init.body);
        const d = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(body.code_verifier),
        );
        const challenge = btoa(String.fromCharCode(...new Uint8Array(d)))
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '');
        r.pkce = challenge === new URL(r.url).searchParams.get('code_challenge');
        r.traded = body.code === 'one-time' && body.redirect_uri === REDIRECT;
        return new Response(JSON.stringify({ token: 'oht_x', name: 'ExamplePilot' }));
      };
      OH.siteSync = async () => {
        r.synced = true;
        const { siteLink } = await chrome.storage.local.get('siteLink');
        await chrome.storage.local.set({ siteLink: { ...siteLink, lastSync: Date.now() } });
        return { synced_at: Date.now() };
      };
      await refreshSite();
      await wait();
      [...card().querySelectorAll('button')].find((b) => /Connect/.test(b.textContent)).click();
      await wait();
      r.waiting = text();
      finish();
      await wait(250);
      r.quiet = !card();
      r.status = document.querySelector('#sync-status')?.textContent.trim() || '';
      r.page = new URL(r.url).pathname;
    } finally {
      chrome.identity = keep.identity;
      window.fetch = keep.fetch;
      OH.siteSync = keep.sync;
      await chrome.storage.local.remove(['siteUrl', 'siteLink']);
      await refreshSite();
      await wait();
    }
    return r;
  });
  win.page === '/connect' &&
  /Finish connecting in the window that opened/.test(win.waiting) &&
  win.pkce &&
  win.traded &&
  win.synced &&
  win.quiet &&
  /^Synced \d/.test(win.status)
    ? ok('website sync: the sign-in window, PKCE, and the first sync right after Approve')
    : fail(`connect window: ${JSON.stringify(win)}`);

  // Firefox (gecko manifest emulated): a line under Connect says what we share; Learn
  // More, and Connect until Firefox has said yes, open What We Share, and Why Firefox
  // Asks. Escape and Not Now close it (focus back on the button); Continue asks Firefox
  // inside its own click, and a no shows the usual message. Once allowed, Connect goes
  // straight on.
  const ff = await page.evaluate(async () => {
    const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
    const $ = (sel) => document.querySelector(sel);
    const txt = (el) => el?.textContent.replace(/\s+/g, ' ').trim() || '';
    const card = () => $('#view-home .citizen-card #site-connect');
    const btnIn = (root, label) =>
      root && [...root.querySelectorAll('button')].find((b) => b.textContent.includes(label));
    const keep = {
      manifest: chrome.runtime.getManifest,
      permissions: chrome.permissions,
      identity: chrome.identity,
    };
    const r = { asked: 0, inClick: [] };
    let granted = false;
    let answer = false;
    let inClick = false;
    try {
      const m = keep.manifest();
      chrome.runtime.getManifest = () => ({
        ...m,
        browser_specific_settings: { gecko: { id: 'open-hangar@draco-foundry' } },
      });
      chrome.permissions = {
        contains: async () => granted,
        request: (p) => {
          r.asked++;
          r.inClick.push(inClick);
          r.what = p.data_collection;
          granted = answer;
          return Promise.resolve(answer);
        },
      };
      chrome.identity = {
        getRedirectURL: () => 'https://x.example/',
        launchWebAuthFlow: async () => {
          r.window = true;
          throw new Error('The user cancelled');
        },
      };
      await chrome.storage.local.set({ siteUrl: 'https://staging.example.test' });
      await refreshSite();
      await wait();
      r.line = txt(card()?.querySelector('.sc-ff'));
      const learn = card().querySelector('.sc-learn');
      learn.click();
      await wait();
      r.card = txt($('#fx-explain'));
      r.focusIn = $('#fx-explain').contains(document.activeElement);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait();
      r.escClosed = !$('#fx-explain');
      r.focusBack = document.activeElement === learn;
      btnIn(card(), 'Connect').click();
      await wait();
      r.connectOpens = !!$('#fx-explain') && r.asked === 0;
      btnIn($('#fx-explain'), 'Not Now').click();
      await wait();
      r.notNow = !$('#fx-explain') && r.asked === 0;
      btnIn(card(), 'Connect').click();
      await wait();
      inClick = true;
      btnIn($('#fx-explain'), 'Continue').click();
      inClick = false;
      await wait(150);
      r.refused = !$('#fx-explain') && txt(card());
      answer = true;
      btnIn(card(), 'Connect').click();
      await wait();
      inClick = true;
      btnIn($('#fx-explain'), 'Continue').click();
      inClick = false;
      await wait(150);
      r.yesConnects = r.window === true;
      r.window = false;
      await refreshSite();
      await wait();
      btnIn(card(), 'Connect').click();
      await wait(150);
      r.straightOn = !$('#fx-explain') && r.window === true;
      // Our hangar page asked for the hangar (Local Mode): the same card opens by
      // itself, and its Continue asks Firefox inside the click and never connects.
      granted = false;
      r.window = false;
      await refreshSite();
      await wait();
      site.askFirefox = 'local';
      homeUpdated();
      await wait();
      r.localCard = !!$('#fx-explain');
      r.localText = txt($('#fx-explain'));
      const asked = r.asked;
      inClick = true;
      btnIn($('#fx-explain'), 'Continue').click();
      inClick = false;
      await wait(150);
      r.localAsks = r.asked === asked + 1 && r.inClick.at(-1) === true;
      r.localNoConnect = !$('#fx-explain') && r.window === false;
    } finally {
      chrome.runtime.getManifest = keep.manifest;
      chrome.permissions = keep.permissions;
      chrome.identity = keep.identity;
      await chrome.storage.local.remove('siteUrl');
      await refreshSite();
      await wait();
    }
    return r;
  });
  /pledge prices and store credit/.test(ff.line) &&
  /Learn More/.test(ff.line) &&
  /What We Share, and Why Firefox Asks/.test(ff.card) &&
  ['What we send', 'What we never send', 'Why Firefox asks', 'If you say no', 'Change your mind']
    .map((h) => ff.card.includes(h))
    .every(Boolean) &&
  ff.focusIn &&
  ff.escClosed &&
  ff.focusBack &&
  ff.connectOpens &&
  ff.notNow &&
  /Sync stays off until you let Firefox share/.test(ff.refused || '') &&
  // Continue's clicks asked inside the click; once allowed, Connect only checks.
  ff.inClick.slice(0, 3).join() === 'true,true,false' &&
  ff.yesConnects &&
  ff.straightOn &&
  ff.localCard &&
  // Local Mode's own words, never the Connect card's.
  /Local Mode/.test(ff.localText || '') &&
  /What Our Hangar Page Reads, and Why Firefox Asks/.test(ff.localText || '') &&
  [
    'What it reads',
    'Where it goes',
    'No account',
    'Why Firefox asks',
    'If you say no',
    'Change your mind',
  ]
    .map((h) => (ff.localText || '').includes(h))
    .every(Boolean) &&
  // Every approved sentence, word for word (owner, 2026-10-10).
  [
    "The hangar this browser scanned: your pledges, buy-backs, Store Credit and RSI handle. It's your backup file without the scan history, referral code or referral prospects.",
    "Nowhere. The page shows it right here in this browser and doesn't save it. Nothing goes to our servers.",
    "None needed. Saying yes doesn't sign you up or turn on sync.",
    'The page is a website, so we ask Firefox before handing it your hangar. Firefox names what\'s shared from a short fixed list, so pledge prices and Store Credit show up as "financial and payment information".',
    "Nothing changes in Open Hangar. The hangar page can't show your hangar until you say yes, and its Try Again button asks again.",
    'Turn it off any time on Open Hangar\'s "Permissions and data" tab in Firefox\'s add-ons page.',
  ]
    .map((line) => (ff.localText || '').includes(line))
    .every(Boolean) &&
  !/Before You Connect|What we send/.test(ff.localText || '') &&
  ff.localAsks &&
  ff.localNoConnect
    ? ok(
        'Firefox: what we share under Connect, the explainer, and Continue asks inside its click (for our hangar page: asks only)',
      )
    : fail(`Firefox explainer: ${JSON.stringify(ff)}`);

  // The pages with a website twin (Home, Inventory, Buy-Backs, Stats). Connected: Open
  // On Website ↗ under each title (Home: the Citizen Card's corner), opening your
  // hangar there. Before that: See It on Any Device, which starts Connect (Firefox's
  // card first until Firefox says yes); Home has its Connect card instead. Nothing
  // at all without a sync site.
  const oow = await page.evaluate(async () => {
    const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
    const $ = (sel) => document.querySelector(sel);
    const PAGES = ['home', 'inventory', 'buybacks', 'stats'];
    // Each page's button label ('' when there's none).
    const labels = async () => {
      const out = {};
      for (const v of PAGES) {
        location.hash = '#' + v;
        await wait(200);
        out[v] = [...document.querySelectorAll(`#view-${v} .site-open-btn`)]
          .map((b) => b.textContent.trim())
          .join('|');
      }
      return out;
    };
    const btn = async (v) => {
      location.hash = '#' + v;
      await wait(200);
      return $(`#view-${v} .site-open-btn`);
    };
    const site = OHApp.site;
    const keep = {
      get: OH.getSiteLink,
      connect: site.connect,
      tabs: chrome.tabs?.create,
      manifest: chrome.runtime.getManifest,
      permissions: chrome.permissions,
    };
    const r = { connects: 0 };
    const opened = [];
    let link = null;
    try {
      r.none = await labels();
      chrome.tabs = chrome.tabs || {};
      chrome.tabs.create = (o) => opened.push(o.url);
      OH.getSiteLink = async () => link;
      site.connect = () => r.connects++;
      await chrome.storage.local.set({ siteUrl: 'https://staging.example.test' });
      await refreshSite();
      await wait();
      r.offer = await labels();
      r.homeCard = !!$('#view-home .citizen-card #site-connect');
      (await btn('stats')).click();
      await wait();
      // Firefox, not allowed yet: the card first, Connect only from its Continue.
      const m = keep.manifest();
      chrome.runtime.getManifest = () => ({
        ...m,
        browser_specific_settings: { gecko: { id: 'open-hangar@draco-foundry' } },
      });
      chrome.permissions = { contains: async () => false, request: async () => false };
      await refreshSite();
      await wait();
      (await btn('inventory')).click();
      await wait();
      r.ffCard = !!$('#fx-explain') && r.connects === 1;
      [...$('#fx-explain').querySelectorAll('button')]
        .find((b) => b.textContent.includes('Not Now'))
        .click();
      await wait();
      r.ffClosed = !$('#fx-explain') && r.connects === 1;
      chrome.runtime.getManifest = keep.manifest;
      chrome.permissions = keep.permissions;
      link = { token: 't', name: 'pilot.mail', connectedAt: Date.now(), lastSync: Date.now() };
      await refreshSite();
      await wait();
      r.on = await labels();
      r.homeCorner = !!$('#view-home .citizen-card #site-open-home .site-open-btn');
      r.homeQuiet = !$('#view-home .citizen-card #site-connect');
      (await btn('buybacks')).click();
      await wait();
      r.opened = opened.join('|');
    } finally {
      OH.getSiteLink = keep.get;
      site.connect = keep.connect;
      if (keep.tabs) chrome.tabs.create = keep.tabs;
      chrome.runtime.getManifest = keep.manifest;
      chrome.permissions = keep.permissions;
      await chrome.storage.local.remove('siteUrl');
      await refreshSite();
      location.hash = '#home';
      await wait(200);
    }
    r.goneAgain = !document.querySelector('.site-open-btn');
    return r;
  });
  const each = (o, home, rest) =>
    o && o.home === home && ['inventory', 'buybacks', 'stats'].every((v) => o[v] === rest);
  each(oow.none, '', '') &&
  each(oow.offer, '', 'See It on Any Device') &&
  oow.homeCard &&
  oow.ffCard &&
  oow.ffClosed &&
  each(oow.on, 'Open on Website', 'Open on Website') &&
  oow.homeCorner &&
  oow.homeQuiet &&
  oow.opened === 'https://staging.example.test/hangar' &&
  oow.goneAgain
    ? ok(
        'website twin: Open on Website on Home, Inventory, Buy-Backs and Stats once connected (opens My Hangar), See It on Any Device before (starts Connect, Firefox card first), none without a sync site',
      )
    : fail(`Open on Website: ${JSON.stringify(oow)}`);

  // Home, connected, at widths where Open on Website sits in the Citizen Card's corner
  // (761px up): a long name stops short of it instead of running underneath.
  const keepLink = await page.evaluate(async () => {
    window.__keepSiteLink = OH.getSiteLink;
    OH.getSiteLink = async () => ({ token: 't', name: 'p', connectedAt: 1, lastSync: 1 });
    await chrome.storage.local.set({ siteUrl: 'https://staging.example.test' });
    await refreshSite();
    location.hash = '#home';
    await new Promise((r) => setTimeout(r, 200));
    // The name's own text node, so the card keeps updating it afterwards.
    const n = document.querySelector('#cc-name');
    const t = [...(n.querySelector('a') || n).childNodes].find((c) => c.nodeType === 3);
    const old = t.data;
    t.data = 'Commander Longname of the Very Long Fleet';
    window.__keepName = () => (t.data = old);
    return true;
  });
  const clash = {};
  try {
    for (const w of [1280, 900, 800, 761]) {
      await page.setViewport({ width: w, height: 900 });
      await new Promise((r) => setTimeout(r, 200));
      const c = await page.evaluate(() => {
        const n = document.querySelector('#cc-name');
        const b = document.querySelector('#site-open-home .site-open-btn');
        if (!b) return 'no link';
        const nr = n.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        const end = nr.right - parseFloat(getComputedStyle(n).paddingRight);
        const under = nr.top < br.bottom && br.top < nr.bottom && br.left < end;
        return under
          ? `name ends at ${Math.round(end)}, link starts at ${Math.round(br.left)}`
          : '';
      });
      if (c) clash[w] = c;
    }
  } finally {
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluate(async () => {
      window.__keepName?.();
      if (window.__keepSiteLink) OH.getSiteLink = window.__keepSiteLink;
      await chrome.storage.local.remove('siteUrl');
      await refreshSite();
      await new Promise((r) => setTimeout(r, 200));
    });
  }
  keepLink && Object.keys(clash).length === 0
    ? ok("Home's Open on Website corner leaves room for a long name (761px to 1280px)")
    : fail(`Open on Website over the name: ${JSON.stringify(clash)}`);

  // Currency: EUR converts the melt box (rates come from the demo's fixed file).
  const rates = await page.evaluate(async () => {
    try {
      return JSON.stringify(await OH.getFxRates());
    } catch (e) {
      return 'ERR ' + e.message;
    }
  });
  /"EUR":/.test(rates) ? ok('exchange rates load') : fail(`exchange rates: ${rates}`);
  await page.select('#currency-select', 'EUR');
  await page
    .waitForFunction(() => /€/.test(document.querySelector('#view-home').textContent), {
      timeout: 8000,
    })
    .catch(() => {});
  const eur = await page.$eval('#view-home', (e) => /€[\d,]+\.\d\d/.test(e.textContent));
  eur ? ok('currency switch shows €') : fail(`currency switch: no € on Home`);
  await page.select('#currency-select', 'USD');
  await new Promise((r) => setTimeout(r, 300));

  console.log('Inventory');
  await go('#inventory');
  const n = await page.$$eval('#results .card', (e) => e.length);
  // A broken RSI image falls back to the ship-art lookup by name.
  await page
    .waitForSelector('#results .card[data-resolve] img.thumb', { timeout: 15000 })
    .catch(() => {});
  const broken = await page.evaluate(() => {
    const card = [...document.querySelectorAll('#results .card')].find(
      (c) => c.querySelector('img.thumb') && c.dataset.resolve,
    );
    if (!card) return null;
    // A broken RSI link breaks both sizes (they share the same base).
    const img = card.querySelector('img.thumb');
    if (img.hasAttribute('srcset'))
      img.srcset =
        'https://robertsspaceindustries.com/media/open-hangar-missing/store_small/b.jpg 351w, https://robertsspaceindustries.com/media/open-hangar-missing/slideshow/b.jpg 648w';
    img.src = 'https://robertsspaceindustries.com/media/open-hangar-missing/broken.jpg';
    return card.dataset.id;
  });
  if (broken) {
    await page
      .waitForFunction(
        (id) => {
          const img = document.querySelector(`#results .card[data-id="${id}"] img.thumb`);
          return (
            img && !/open-hangar-missing/.test(img.src) && img.complete && img.naturalWidth > 0
          );
        },
        { timeout: 15000 },
        broken,
      )
      .then(() => ok('broken RSI image falls back to ship art'))
      .catch(() => fail('broken RSI image did not fall back'));
  }
  n >= 10 ? ok(`${n} cards`) : fail(`only ${n} inventory cards`);
  await page.click('.card[data-id]');
  (await page.$eval('#item-modal', (m) => !m.hidden && getComputedStyle(m).display !== 'none'))
    ? ok('item details open')
    : fail('item details did not open');
  await page.keyboard.press('Escape');
  await page.click('#layout [data-layout="list"]');
  await checkListAlignment('Inventory', '#results');
  await page.click('#layout [data-layout="market"]');
  (await page.$('.market-table')) ? ok('Market view renders') : fail('Market view empty');
  // Tick a row without Select mode; % and price stay linked. The list is Svelte
  // (ui/inventory): it redraws a moment after each change.
  await page.click('.market-table .mk-pick');
  const mk = await page.evaluate(async () => {
    const row = document.querySelector('.market-table .mk-row');
    const pct = row.querySelector('.mk-pct-in');
    pct.focus();
    pct.value = '50';
    pct.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    return {
      // Typing keeps the field (and its focus): the row isn't redrawn under the cursor.
      kept: document.activeElement === pct && pct.isConnected && pct.value === '50',
      count: document.querySelector('.mk-selcount').textContent,
      bar: !document.querySelector('#select-bar').hidden,
      price: Number(row.querySelector('.mk-price').value),
      melt: Number(row.dataset.melt),
    };
  });
  /1 picked/.test(mk.count) && mk.bar
    ? ok('market rows tick without Select mode')
    : fail(`market tick: ${JSON.stringify(mk)}`);
  mk.kept ? ok('typing a % keeps focus in the field') : fail(`market focus: ${JSON.stringify(mk)}`);
  Math.abs(mk.price - mk.melt / 2) < 0.01
    ? ok(`50% of melt → $${mk.price}`)
    : fail(`% of melt: ${JSON.stringify(mk)}`);
  await page.evaluate(() => {
    const row = document.querySelector('.market-table .mk-row');
    const price = row.querySelector('.mk-price');
    price.value = '';
    price.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('.market-table .mk-pick');
  // Typing a % ticks the row on its own.
  const autoTick = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 60));
    const row = document.querySelectorAll('.market-table .mk-row')[1];
    const pct = row.querySelector('.mk-pct-in');
    pct.value = '60';
    pct.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    const ticked = row.querySelector('.mk-pick').checked && row.classList.contains('picked');
    const store = row.querySelector('.mk-store').textContent.trim();
    pct.value = '';
    pct.dispatchEvent(new Event('input', { bubbles: true }));
    row.querySelector('.mk-pick').click();
    await tick();
    return { ticked, store };
  });
  autoTick.ticked ? ok('typing a % ticks the row') : fail('typing a % did not tick the row');
  /^\$\d/.test(autoTick.store)
    ? ok(`store price column (${autoTick.store})`)
    : fail(`store price: "${autoTick.store}"`);
  await page.click('#layout [data-layout="gallery"]');
  await page.click('#select-toggle');
  const [c1, c2] = await page.$$('#results .card');
  await c1.click();
  await c2.click();
  await new Promise((r) => setTimeout(r, 60));
  const sel = await page.$eval('#sb-count', (e) => e.textContent);
  const marked = await page.$$eval('#results .card.selected', (e) => e.length);
  /2 selected/.test(sel) && marked === 2
    ? ok('select mode picks items')
    : fail(`select mode: "${sel}", ${marked} marked`);
  await page.click('[data-sb="done"]');
  // Export ▾ items run (the menu used to swallow their clicks): Share Image starts
  // Select mode, and Buy-Backs' CSV item reaches its handler too.
  await page.click('#inv-exp-btn');
  await page.click('#inv-exp-menu [data-export="inv-image"]');
  const exp = await page.evaluate(async () => {
    const r = {
      selecting: state.selecting,
      menuClosed: document.querySelector('#inv-exp-menu').hidden,
    };
    setSelecting(false);
    const real = exportBuybackCsv;
    let called = false;
    exportBuybackCsv = () => (called = true);
    location.hash = '#buybacks';
    await new Promise((res) => setTimeout(res, 300));
    document.querySelector('#bb-exp-btn').click();
    document.querySelector('#bb-exp-menu [data-export="bb-csv"]').click();
    exportBuybackCsv = real;
    r.bbCsv = called;
    location.hash = '#inventory';
    await new Promise((res) => setTimeout(res, 300));
    return r;
  });
  exp.selecting && exp.menuClosed && exp.bbCsv
    ? ok('Export menu items run (Share Image starts Select mode, Buy-Backs CSV)')
    : fail(`export menu: ${JSON.stringify(exp)}`);

  console.log('Broken thumbnails');
  await go('#inventory');
  const thumb = await page.evaluate(async () => {
    let img = document.querySelector('#results .card img.thumb');
    if (!img) {
      // Offline (no RSI or wiki pictures), every card shows its placeholder: give
      // the first one a picture the way the art lookup does, then break it.
      const ph = document.querySelector('#results .card .thumb.placeholder');
      img = document.createElement('img');
      img.className = 'thumb';
      img.alt = '';
      ph.replaceWith(img);
    }
    const card = img.closest('.card');
    const missing = `${location.origin}/missing-${Date.now()}`;
    // Both sizes break together, as they would for a dead RSI link.
    if (img.hasAttribute('srcset')) img.srcset = `${missing}-s.jpg 351w, ${missing}-l.jpg 648w`;
    img.src = `${missing}.jpg`; // 404
    // Waits for the retry mark rather than a set time: the mark comes after two failed
    // loads (the sizes, then the plain picture; ui/lib/Thumb.svelte onerror), which a
    // slow runner took longer than 800 ms to reach once (CI on main, 2026-10-29).
    let retried = false;
    for (let t = 0; t < 50 && !retried; t++) {
      retried = img.dataset.retried === '1' && img.isConnected; // waiting to retry
      if (!retried) await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 2500));
    return { retried, placeholder: !!card.querySelector('.thumb.placeholder, img.thumb') };
  });
  thumb.retried && thumb.placeholder
    ? ok('a failed picture is retried once before falling back')
    : fail(`thumbnail retry: ${JSON.stringify(thumb)}`);

  const hi = await page.evaluate(() => [
    hiResCandidates('https://robertsspaceindustries.com/media/abc123/store_hub_small/Pioneer.jpg'),
    hiResCandidates('https://media.robertsspaceindustries.com/abc123/store_small.jpg'),
    hiResCandidates('https://robertsspaceindustries.com/media/abc123/source/Pioneer.jpg'),
  ]);
  hi[0][0] === 'https://robertsspaceindustries.com/media/abc123/slideshow_wide/Pioneer.jpg' &&
  hi[1][0] === 'https://media.robertsspaceindustries.com/abc123/slideshow_wide.jpg' &&
  hi[2].length === 0
    ? ok('sharp pictures for both RSI image forms (buy-backs included)')
    : fail(`hi-res candidates: ${JSON.stringify(hi)}`);

  console.log('Search and ship details');
  await go('#home');
  await page
    .waitForFunction(() => window.state && state.catalog && state.catalog.length, {
      timeout: 15000,
    })
    .catch(() => {});
  // Typed key by key, as a person does: the first letter must survive (0.2.13
  // cleared the box on every keystroke under 2 letters, so nothing could be typed).
  for (const sel of ['#gsearch', '#gsearch-top']) {
    await page.$eval(sel, (b) => {
      b.value = '';
      b.blur();
    });
    // The top bar's box opens from its search icon (Top Bar Option A).
    await page.click(sel === '#gsearch-top' ? '#top-search-btn' : sel);
    await page.keyboard.type('cutlass', { delay: 15 });
    const typed = await page.$eval(sel, (b) => b.value);
    typed === 'cutlass'
      ? ok(`${sel}: typing key by key keeps every letter`)
      : fail(`${sel}: typed "cutlass", box holds "${typed}"`);
    await page.keyboard.press('Escape');
  }
  const gs = await page.evaluate(async () => {
    const box = document.querySelector('#gsearch');
    box.value = 'cutlass';
    box.dispatchEvent(new Event('input'));
    const out = document.querySelector('#gsearch-results');
    const groups = [...out.querySelectorAll('.gs-title')].map((t) => t.textContent);
    const hangarRow = !!out.querySelector('.gs-row[data-open-item]');
    const storeRow = !!out.querySelector('.gs-row[data-ship]');
    // A ship you don't own isn't in your hangar: nothing to show.
    box.value = 'Idris';
    box.dispatchEvent(new Event('input'));
    const notOwned = /Nothing in your hangar/.test(out.textContent);
    // With results open, the wheel isn't swallowed: off the panel it's the page's,
    // and on a list that can't scroll it goes to the page too (owner, 2026-10-06).
    box.value = 'au';
    box.dispatchEvent(new Event('input'));
    const wheel = (el) => {
      const ev = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    const list = out.querySelector('.gs-scroll');
    const listScrolls = !!list && list.scrollHeight > list.clientHeight + 1;
    const wheelFree =
      !wheel(document.querySelector('#view-home .citizen-card') || document.body) &&
      (listScrolls || !wheel(out.querySelector('.gs-title') || out));
    box.value = '';
    box.dispatchEvent(new Event('input'));
    const shipName = ownedShips().find((s) => /cutlass/i.test(s.label))?.label;
    openShipModal(shipName);
    await new Promise((r) => setTimeout(r, 300));
    const modal = document.querySelector('#modal-body');
    return {
      groups,
      hangarRow,
      storeRow,
      notOwned,
      wheelFree,
      shipName,
      closed: out.hidden,
      title: modal.querySelector('.modal-name')?.textContent,
      inHangar: /In Your Hangar \(\d+\)/.test(modal.textContent),
      links: modal.querySelectorAll('.mr-v a').length,
    };
  });
  await page.evaluate(() => document.querySelector('#modal-close').click());
  !gs.groups.includes('Ships') &&
  gs.hangarRow &&
  !gs.storeRow &&
  gs.notOwned &&
  gs.wheelFree &&
  gs.closed
    ? ok(`hangar search "cutlass": ${gs.groups.join(', ')}; "Idris" (not owned) finds nothing`)
    : fail(`global search: ${JSON.stringify(gs)}`);
  // A result opens its pledge, and both searches start empty again (#178).
  const pick = await page.evaluate(async () => {
    const box = document.querySelector('#gsearch-top');
    box.value = 'cutlass';
    box.dispatchEvent(new Event('input'));
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await new Promise((r) => setTimeout(r, 300));
    const res = {
      modal: !document.querySelector('#item-modal').hidden,
      cleared: box.value === '' && document.querySelector('#gsearch-top-results').hidden,
    };
    document.querySelector('#modal-close').click();
    return res;
  });
  pick.modal && pick.cleared
    ? ok('search: Enter opens the first result and the box starts empty again')
    : fail(`search pick: ${JSON.stringify(pick)}`);
  gs.title && gs.inHangar && gs.links >= 3
    ? ok(`ship window for ${gs.title}: specs, pledges, links`)
    : fail(`ship window: ${JSON.stringify(gs)}`);
  const loan = await page.evaluate(() => {
    const m = OH.parseLoanerMatrix(
      '<table><tr><td>Carrack</td><td>C8 Pisces, URSA Rover</td></tr></table>',
    );
    return OH.loanersFor('Carrack', m);
  });
  loan && loan.loaners.length === 2
    ? ok('loaner lookup works in the page')
    : fail(`loaners: ${JSON.stringify(loan)}`);
  const flyable = await page.evaluate(() => {
    loanerMatrix = OH.parseLoanerMatrix(
      '<table><tr><td>Carrack</td><td>C8 Pisces</td></tr><tr><td>Pioneer</td><td>Caterpillar, Nomad</td></tr></table>',
    );
    includedVessels = OH.parseLoanerMatrix(
      '<table><tr><td>Carrack</td><td>C8 Pisces, URSA Rover</td></tr></table>',
    );
    return {
      carrack: loanersOf('Carrack'),
      pioneer: loanersOf('Pioneer'),
      inc: includedOf('Carrack'),
    };
  });
  !flyable.carrack &&
  flyable.pioneer &&
  flyable.pioneer.loaners.length === 2 &&
  flyable.inc &&
  flyable.inc.length === 2
    ? ok('loaners only for unflyable ships; Carrack shows its included vessels instead')
    : fail(`flight-ready filter: ${JSON.stringify(flyable)}`);

  const types2 = await page.evaluate(() => {
    const ship = { kind: 'Ship', label: 'Aurora MR' };
    const t = (p) => pledgeType({ contents: [], containsShip: true, kind: 'ship', ...p });
    const color = (cls) => {
      const el = document.createElement('span');
      el.className = `badge ${cls}`;
      document.body.appendChild(el);
      const c = getComputedStyle(el).borderColor;
      el.remove();
      return c;
    };
    return {
      ship: t({ name: 'Standalone Ship - Cutlass Black', contents: [ship] }),
      pack: t({ name: 'Nine Tails Pack', contents: [ship, { kind: 'Ship', label: 'Cyclone' }] }),
      pkg: t({
        name: 'Package - Aurora MR Starter',
        contents: [ship, { kind: 'Game', label: 'Star Citizen Digital Download' }],
      }),
      ccu: t({ isCCU: true, containsShip: false }),
      distinct: new Set(['ship', 'pack', 'package', 'ccu', 'paint', 'addon', 'coupon'].map(color))
        .size,
    };
  });
  types2.ship === 'ship' &&
  types2.pack === 'pack' &&
  types2.pkg === 'package' &&
  types2.ccu === 'ccu' &&
  types2.distinct === 7
    ? ok('type badges: ship / pack / package / CCU, 7 distinct colors')
    : fail(`type colors: ${JSON.stringify(types2)}`);

  const packPrice = await page.evaluate(() => {
    const pack = {
      id: '999002',
      kind: 'pack',
      name: 'Packs - Test Explorer Pack',
      contains: 'Carrack and 5 other items',
    };
    const noDetails = buybackStorePrice(pack);
    state.bbDetails['999002'] = { ships: [{ name: 'Carrack' }, { name: 'Pioneer' }], also: [] };
    const withDetails = buybackStorePrice(pack);
    delete state.bbDetails['999002'];
    const carrack = state.priceOf('Carrack').msrp;
    const pioneer = state.priceOf('Pioneer').msrp;
    return { noDetails, withDetails, expect: carrack + pioneer };
  });
  packPrice.noDetails === null && packPrice.withDetails === packPrice.expect
    ? ok(
        `pack buy-back store price: every ship (${packPrice.withDetails}), none before Load details`,
      )
    : fail(`pack store price: ${JSON.stringify(packPrice)}`);

  console.log('Item types');
  const types = await page.evaluate(() => {
    const p = (name) => ({ name, containsShip: false, isCCU: false });
    const kind = (label) => contentKind({ kind: '', label });
    return {
      hangar: isHangar(p('Add-Ons - VFG Industrial Hangar')),
      notHangar: isHangar(p('Hangarbay Poster')),
      claim: isLandClaim(p('Geotack Planetary Beacon')) && isLandClaim(p('Geotack-X')),
      section: marketSectionOf(p('Geotack-X Planetary Beacon')).label,
      gear: kind("Quirinus Tech Artimex 'Akuma' Core"),
      notGear: kind('Score Poster'),
      claimKind: kind('Geotack Planetary Beacon'),
    };
  });
  types.hangar && !types.notHangar && types.claim && types.section === 'Land Claims'
    ? ok('hangars and land claims (Geotack) grouped')
    : fail(`item grouping: ${JSON.stringify(types)}`);
  types.gear === 'Gear' && types.notGear === '—' && types.claimKind === 'Land Claim'
    ? ok('unlabelled contents: Gear / Land Claim, no false matches')
    : fail(`content kinds: ${JSON.stringify(types)}`);

  console.log('Inventory and top bar pass');
  await go('#inventory');
  const inv = await page.evaluate(async () => {
    const r = {};
    // The page around the list is Svelte (ui/inventory): it redraws a moment later.
    const tick = () => new Promise((res) => setTimeout(res, 60));
    r.sum = /Pledges\s*\d+/i.test(document.querySelector('#inv-sum').textContent);
    const all = computeShown().length;
    document.querySelector('[data-switch="inv-hide"]').click();
    r.hid = computeShown().length < all;
    document.querySelector('[data-switch="inv-hide"]').click();
    // Saved views (no prompt in the test: push them directly, then apply). The old
    // format ([trait, 'yes']) reads as the matching sidebar option.
    state.savedViews.push(
      { name: 'Ships', f: { shown: ['ship'], traits: [], query: '', hideSmall: false } },
      { name: 'LTI', f: { shown: [], traits: [['lti', 'yes']], query: '', hideSmall: false } },
    );
    renderInventory();
    await tick();
    document.querySelector('[data-view-apply="0"]').click();
    await tick();
    r.view =
      computeShown().every((p) => p.kind === 'ship') &&
      state.shown.has('ship') &&
      !!document.querySelector('.view-chip.on [data-view-apply="0"]');
    document.querySelector('[data-view-apply="1"]').click();
    await tick();
    r.oldView = computeShown().length > 0 && computeShown().every((p) => p.insurance === 'LTI');
    state.savedViews = [];
    resetInvFilters();
    renderInventory();
    await tick();
    // Melt planner: pick two meltable pledges with a wishlist ship.
    const keepWish = state.wishlist;
    state.wishlist = ['Cutlass Black'];
    setSelecting(true);
    state.items
      .filter(isMeltable)
      .slice(0, 2)
      .forEach((p) => state.selected.add(p.id));
    renderInventory();
    await tick();
    r.planner = document.querySelector('#sb-melt').textContent;
    state.selected.clear();
    setSelecting(false);
    state.wishlist = keepWish;
    // Top bar: page names only, no counts (#260), bell, search.
    const navText = [...document.querySelectorAll('#nav a')].map((a) => a.textContent.trim());
    r.counts =
      !document.querySelector('#nav .nav-n') &&
      navText.includes('Inventory') &&
      navText.includes('Buy-Backs');
    r.bell = !!document.querySelector('#bell-btn') && !!document.querySelector('#bell-menu');
    const top = document.querySelector('#gsearch-top');
    top.value = 'cutlass';
    top.dispatchEvent(new Event('input'));
    r.search = !!document.querySelector('#gsearch-top-results .gs-row');
    top.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    return r;
  });
  inv.sum && inv.hid && inv.view && inv.oldView && /from your wishlist|wishlist/.test(inv.planner)
    ? ok('inventory: summary strip, Hide small stuff, saved views, melt planner')
    : fail(`inventory pass: ${JSON.stringify(inv)}`);
  inv.counts && inv.bell && inv.search
    ? ok('top bar: page names without counts, alerts bell, search on every page')
    : fail(`top bar: ${JSON.stringify(inv)}`);

  // Filters Pass (B2): the sidebar's groups, the pills above the list, folding away.
  const side = await page.evaluate(async () => {
    const tick = () => new Promise((res) => setTimeout(res, 60));
    const r = {};
    const all = state.items.length;
    // Buy-Backs has the same sidebar: look only inside Inventory.
    const root = document.querySelector('#view-inventory');
    const q = (sel) => root.querySelector(sel);
    const opt = (g, k) => q(`.oh-fg[data-group="${g}"] [data-option="${k}"]`);
    r.groups = [...root.querySelectorAll('.oh-fg summary')].map((x) => x.textContent);
    // Within a group: either option. Across groups: both.
    opt('status', 'meltable').click();
    await tick();
    const melt = computeShown().length;
    opt('status', 'notMeltable').click();
    await tick();
    r.or = computeShown().length === all;
    opt('status', 'notMeltable').click();
    opt('ins', 'LTI').click();
    await tick();
    r.and = computeShown().every((p) => p.meltable === true && p.insurance === 'LTI');
    r.count = q('.oh-fg[data-group="status"] .oh-sn')?.textContent === '1';
    r.pills = [...root.querySelectorAll('.oh-af')].map((x) => x.textContent);
    // × on a pill removes just that filter.
    q('.oh-af button').click();
    await tick();
    r.removed = computeShown().length === melt;
    // Melt Value: everything shown is at or under the cap.
    const range = q('.oh-range input');
    range.value = 100;
    range.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((res) => setTimeout(res, 300));
    r.meltCap =
      computeShown().every((p) => p.value <= 100) && /Up to/.test(q('.oh-active').textContent);
    // Manufacturer search narrows its options.
    const find = q('.oh-fg[data-group="mfr"] .oh-fsearch');
    const before = root.querySelectorAll('.oh-fg[data-group="mfr"] .oh-opt').length;
    find.value = 'drake';
    find.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    const after = [...root.querySelectorAll('.oh-fg[data-group="mfr"] .oh-opt')];
    r.mfrSearch = after.length < before && after.every((b) => /drake/i.test(b.textContent));
    // Clear All, then fold the sidebar away: Filters (n) brings it back.
    q('.oh-clearall').click();
    await tick();
    r.cleared = computeShown().length === all && !q('.oh-active');
    opt('deals', 'below').click();
    q('.oh-fbar .oh-link').click();
    await tick();
    const fbtn = q('.oh-fbtn');
    r.folded =
      q('.oh-side').classList.contains('folded') && !!fbtn && /Filters\s*1/.test(fbtn.textContent);
    r.pillsWhileFolded = !!q('.oh-af');
    fbtn.click();
    await tick();
    r.back = !q('.oh-side').classList.contains('folded') && state.invFolded === false;
    // A folded-shut group is remembered.
    const det = q('.oh-fg[data-group="deals"]');
    det.open = false;
    await tick();
    r.closed = state.invClosed.has('deals');
    det.open = true;
    await tick();
    resetInvFilters();
    renderInventory();
    await tick();
    return r;
  });
  side.groups.join('|').startsWith('Insurance|Status|Deals|Came From') &&
  side.or &&
  side.and &&
  side.count &&
  side.pills.length === 2 &&
  side.removed &&
  side.meltCap &&
  side.mfrSearch &&
  side.cleared
    ? ok(
        'filter sidebar: groups (any in a group, all across), counts, pills with ×, Melt Value, Manufacturer search, Clear All',
      )
    : fail(`filter sidebar: ${JSON.stringify(side)}`);
  side.folded && side.pillsWhileFolded && side.back && side.closed
    ? ok(
        'filter sidebar folds away (Filters (n) brings it back, pills stay), group folds remembered',
      )
    : fail(`filter sidebar fold: ${JSON.stringify(side)}`);
  await checkEscapeFilters('inventory', 'inventory', '#search', () =>
    page.click('#results .card[data-id]'),
  );

  console.log('Buy-Backs');
  await go('#buybacks');
  const tok = await page.$eval('#bb-sum', (e) => e.textContent).catch(() => '');
  const tokSoon = await page.evaluate(() => OH.soonBuybackToken() != null);
  /Tokens\s*2/i.test(tok) && /Tokens\s*2\s*next/i.test(tok) === tokSoon
    ? ok('buy-back tokens in the summary strip')
    : fail(`tokens: "${tok}"`);
  // Buy-Backs pass: Hide small stuff on by default; Stack identical off by default
  // and stacks copies when on.
  const bbPass = await page.evaluate(async () => {
    // The list is Svelte (ui/buybacks): it redraws a moment after each change.
    const tick = () => new Promise((res) => setTimeout(res, 60));
    const rows = () => document.querySelectorAll('#buybacks-body .card').length;
    const hideOn = state.bbHideSmall;
    const stackOff = !state.bbStack;
    const saved = state.buybacks;
    state.buybacks = saved.concat(saved.slice(0, 2).map((x) => ({ ...x, id: x.id + '-copy' })));
    renderBuybacks();
    await tick();
    const flat = rows();
    document.querySelector('[data-switch="bb-stack"]').click();
    await tick();
    const stacked = rows();
    const badges = document.querySelectorAll('#buybacks-body .stack-n').length;
    document.querySelector('[data-switch="bb-stack"]').click();
    state.buybacks = saved;
    renderBuybacks();
    await tick();
    return { hideOn, stackOff, flat, stacked, badges };
  });
  bbPass.hideOn && bbPass.stackOff && bbPass.stacked === bbPass.flat - 2 && bbPass.badges === 2
    ? ok('buy-backs: small stuff hidden by default; Stack identical is opt-in and stacks copies')
    : fail(`buy-backs pass: ${JSON.stringify(bbPass)}`);
  // A pledge buy-back has a price only once its RSI page is read (a CCU's is today's
  // upgrade price), so three read pages for the price cap and the price sort.
  const BB_READ = { 8801: 60, 8802: 50, 8803: 45 };
  // Kept where the dashboard reloads them from (OH.getBuybackDetails), until the
  // market tools are checked.
  await page.evaluate(async (read) => {
    const kept = await OH.getBuybackDetails();
    for (const [id, price] of Object.entries(read))
      kept[id] = { price, currency: 'USD', ships: [], also: [] };
    state.bbDetails = { ...kept }; // a new object, so the cards redraw
    renderBuybacks();
  }, BB_READ);
  // The same filter sidebar as Inventory (ui/buybacks): insurance read from the
  // contents line, a price cap, the pills, and Clear All.
  const bbSide = await page.evaluate(async () => {
    const tick = () => new Promise((res) => setTimeout(res, 60));
    const root = document.querySelector('#view-buybacks');
    const q = (sel) => root.querySelector(sel);
    const r = {};
    r.groups = [...root.querySelectorAll('.oh-fg')].map((g) => g.dataset.group).join(',');
    const all = computeBuybacks().length;
    q('.oh-fg[data-group="ins"] [data-option="LTI"]').click();
    await tick();
    const lti = computeBuybacks();
    r.lti =
      lti.length > 0 &&
      lti.length < all &&
      lti.every((b) => /lifetime|lti/i.test(`${b.name} ${b.contains}`));
    r.pill = /Insurance:\s*LTI/.test(q('.oh-active')?.textContent || '');
    const range = q('.oh-range input');
    range.value = 50;
    range.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((res) => setTimeout(res, 300));
    r.cap = computeBuybacks().every((b) => bbPrice(b) != null && bbPrice(b) <= 50);
    q('.oh-clearall').click();
    await tick();
    r.cleared = computeBuybacks().length === all && !q('.oh-active');
    r.switches = !!q('[data-switch="bb-hide"]') && !!q('[data-switch="bb-stack"]');
    return r;
  });
  /ins/.test(bbSide.groups) &&
  bbSide.lti &&
  bbSide.pill &&
  bbSide.cap &&
  bbSide.cleared &&
  bbSide.switches
    ? ok('buy-backs filter sidebar: insurance from the contents line, price cap, pills, Clear All')
    : fail(`buy-backs sidebar: ${JSON.stringify(bbSide)}`);
  await checkEscapeFilters('buy-backs', 'buybacks', '#bb-search', () =>
    page.click('#buybacks-body .card[data-id]'),
  );
  await page.select('#bb-sort', 'price-desc');
  const bbPrices = await page.$$eval('#buybacks-body .card .val', (v) =>
    v.map((e) => Number(e.textContent.replace(/[$,]/g, ''))),
  );
  bbPrices.length && bbPrices.every((x, i) => i === 0 || bbPrices[i - 1] >= x)
    ? ok(`buy-backs sort by price (${bbPrices.length} priced)`)
    : fail(`buy-back price sort: ${JSON.stringify(bbPrices)}`);
  await page.select('#bb-sort', 'date-desc');
  await page.click('#bb-layout [data-layout="market"]');
  const bbm = await page.evaluate(() => ({
    rows: document.querySelectorAll('#buybacks-body .market-table tbody tr').length,
    cards: window.state ? null : null,
    reclaim: [...document.querySelectorAll('#buybacks-body .market-table tbody tr')].every((r) =>
      // Every row: Buy Back (owner, 2026-10-09); a retired ship adds a Retired* mark.
      /Buy Back/.test(r.textContent),
    ),
    ins: !!document.querySelector('#buybacks-body .market-table .mk-ins'),
  }));
  const bbTotal = await page.$eval('#buybacks-body .result-count', (e) =>
    Number((e.textContent.match(/of (\d+)/) || [])[1]),
  );
  bbm.rows === bbTotal && bbm.reclaim && bbm.ins
    ? ok(`buy-back market: ${bbm.rows} rows, one each, Buy Back + Insurance`)
    : fail(`buy-back market: ${JSON.stringify(bbm)} vs ${bbTotal}`);
  // The header's Below Store Price number turns Deals > Below Store Price on, and off
  // again (owner, 2026-10-09).
  const below = await page.evaluate(async () => {
    const go = () => document.querySelector('.page-sum .ps-go');
    if (!go()) return { none: true };
    go().click();
    await new Promise((r) => setTimeout(r, 250));
    const on =
      !!state.bbTraits.get('deals')?.has('below') && go()?.getAttribute('aria-pressed') === 'true';
    go().click();
    await new Promise((r) => setTimeout(r, 250));
    return { on, off: !state.bbTraits.get('deals')?.has('below') };
  });
  below.none
    ? ok('buy-backs header: nothing below store price in this hangar, so no button')
    : below.on && below.off
      ? ok('buy-backs header: Below Store Price turns its filter on, and off again')
      : fail(`buy-backs header Below Store Price: ${JSON.stringify(below)}`);
  // A CCU's Reclaim opens its one-item buy-back list entry, never the pledge store
  // its RSI button points at (owner, 2026-10-05).
  const ccuLink = await page.evaluate(() => {
    // A CCU that isn't retired (a retired one is labelled as such).
    const c = state.buybacks.find((b) => b.ccu && !OH.retiredBuyback(b));
    if (!c) return { none: true };
    const r = reclaimOf({ ...c, href: 'https://robertsspaceindustries.com/pledge' });
    return { href: r?.url || '' };
  });
  ccuLink.none || /buy-back-pledges\?pagesize=1&page=\d+$/.test(ccuLink.href)
    ? ok('CCU buy-back: Reclaim opens its own buy-back entry, not the pledge store')
    : fail(`CCU buy-back link: ${JSON.stringify(ccuLink)}`);
  // Market tools: pricing a row ticks it; picked rows are totalled.
  const bbTools = await page.evaluate(async () => {
    const row = document.querySelector('#buybacks-body .market-table tbody tr');
    const pct = row.querySelector('.mk-pct-in');
    pct.value = '50';
    pct.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    return {
      picked: row.querySelector('.mk-pick').checked,
      price: row.querySelector('.mk-price').value,
      sel: document.querySelector('#buybacks-body .mk-selcount').textContent,
      exports:
        !!document.querySelector('.bb-export-csv') && !!document.querySelector('.bb-export-img'),
      store: !!document.querySelector('#buybacks-body .mk-store'),
    };
  });
  bbTools.picked &&
  bbTools.price &&
  /1 picked/.test(bbTools.sel) &&
  bbTools.exports &&
  bbTools.store
    ? ok(`buy-back market tools: pick, % → price, total ("${bbTools.sel.trim()}"), exports`)
    : fail(`buy-back market tools: ${JSON.stringify(bbTools)}`);
  await page.evaluate(async (read) => {
    const kept = await OH.getBuybackDetails();
    for (const id of Object.keys(read)) delete kept[id];
    state.bbDetails = { ...kept };
    renderBuybacks();
  }, BB_READ);
  await page.evaluate(async () => {
    const box = document.querySelector('#buybacks-body .mk-pick');
    box.click(); // untick so later checks start clean
    const row = box.closest('tr');
    const price = row.querySelector('.mk-price');
    price.value = '';
    price.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
  });
  // Click a name: the details window reads the buy-back's own page.
  await page.click('#buybacks-body .bb-open');
  await page
    .waitForFunction(
      () => /Also Contains/.test(document.querySelector('#modal-body').textContent),
      {
        timeout: 8000,
      },
    )
    .catch(() => {});
  const bbModal = await page.$eval('#modal-body', (e) => e.textContent);
  /Also Contains/.test(bbModal) && /Lifetime Insurance/.test(bbModal) && /LTI/.test(bbModal)
    ? ok('buy-back details: ships, insurance, also contains')
    : fail(`buy-back details: "${bbModal.slice(0, 160)}"`);
  /full price|today's upgrade price/.test(bbModal)
    ? ok('buy-back window: the full price note sits by the price (#403)')
    : fail(`buy-back price note: "${bbModal.slice(0, 200)}"`);
  await page.keyboard.press('Escape');
  // Can't Be Bought Back (#403): a tag with the reason and no Reclaim link; and the
  // Melt on RSI confirm in a pledge window, red for a pledge RSI never sells back.
  const melt = await page.evaluate(async () => {
    const pause = () => new Promise((r) => setTimeout(r, 120));
    const q = (sel) => document.querySelector(`#item-modal ${sel}`);
    const text = (sel) => (q(sel) ? q(sel).textContent.replace(/\s+/g, ' ').trim() : '');
    const out = {};
    const b = state.buybacks.find((x) => !x.isCCU && /^\d+$/.test(String(x.id)));
    openBuybackModal({ ...b, name: 'Add-On - Name Reservation', kind: 'addon' });
    await pause();
    out.bbTag = text('.bb-blocked');
    out.bbReason = text('#bb-block-note');
    out.bbNoReclaim = !q('a.bb-reclaim');
    document.querySelector('#modal-close').click();
    const p = state.items.find((x) => x.meltable !== false && !x.isCCU) || state.items[0];
    openItemModal({
      ...p,
      meltable: true,
      contents: [...(p.contents || []), { kind: '', label: 'Squadron 42 Digital Download' }],
    });
    await pause();
    out.closedFirst = !q('#melt-confirm');
    q('#melt-open')?.click();
    await pause();
    out.red = !!q('#melt-confirm.danger');
    out.title = text('#melt-never');
    out.never = text('.melt-never');
    out.go = text('#melt-go');
    out.goHref = q('#melt-go')?.getAttribute('href') || '';
    out.keepFocused = document.activeElement?.textContent === 'Keep It';
    document.activeElement?.click();
    await pause();
    out.kept = !q('#melt-confirm');
    document.querySelector('#modal-close').click();
    openItemModal({ ...p, meltable: true, name: 'Standalone Ships - Arrow', contents: [] });
    await pause();
    q('#melt-open')?.click();
    await pause();
    out.plain = !!q('#melt-confirm') && !q('#melt-confirm.danger');
    out.plainGo = text('#melt-go');
    out.plainText = text('#melt-confirm');
    document.querySelector('#modal-close').click();
    return out;
  });
  melt.bbTag === "Can't Be Bought Back" && /Add-on pledges/.test(melt.bbReason) && melt.bbNoReclaim
    ? ok("buy-back window: Can't Be Bought Back with the reason, no Reclaim link")
    : fail(`can't be bought back: ${JSON.stringify(melt)}`);
  melt.closedFirst &&
  melt.red &&
  melt.title === 'Gone for Good if You Melt It' &&
  /RSI never sells this one back\. Pledges with Squadron 42/.test(melt.never) &&
  melt.go === 'I Understand, Open on RSI' &&
  /^https:\/\/robertsspaceindustries\.com\/account\/pledges\?page=\d+$/.test(melt.goHref) &&
  melt.keepFocused &&
  melt.kept
    ? ok('pledge window: Melt on RSI asks first; red Gone for Good warning for never-sold-back')
    : fail(`melt warning: ${JSON.stringify(melt)}`);
  melt.plain && melt.plainGo === 'Open on RSI' && /full price.*Buy-Back Token/.test(melt.plainText)
    ? ok('pledge window: a plain melt confirm says what melting costs')
    : fail(`melt confirm: ${JSON.stringify(melt)}`);
  await page.click('#bb-layout [data-layout="gallery"]');
  await page.click('#bb-layout [data-layout="list"]');
  await checkListAlignment('Buy-Backs', '#buybacks-body');

  console.log('Stats');
  // Stats is the Svelte page in ui/stats, mounted into #stats-body.
  await go('#stats');
  const tabs = await page.$$eval('#stats-body [data-stats-tab]', (b) =>
    b.map((x) => x.dataset.statsTab),
  );
  tabs.length === 8 ? ok('stats: 8 tabs') : fail(`stats tabs: ${tabs.join(',')}`);
  for (const tab of tabs) {
    await page.$eval(`[data-stats-tab="${tab}"]`, (b) => b.click());
    await new Promise((r) => setTimeout(r, 200));
    const t = await page.$eval('#stats-body', (e) => ({
      text: e.textContent.trim().length,
      picked: e.querySelector('[aria-selected="true"]')?.dataset.statsTab,
    }));
    t.text > 40 && t.picked === tab
      ? ok(`${tab} tab renders`)
      : fail(`${tab} tab: ${JSON.stringify(t)}`);
  }
  await page.$eval('[data-stats-tab="history"]', (b) => b.click());
  await new Promise((r) => setTimeout(r, 200));
  const acct = await page.evaluate(() => {
    const last = state.history[state.history.length - 1];
    return {
      title: [...document.querySelectorAll('#stats-body h3')].map((h) => h.textContent).join('|'),
      store: snapshotStore(last),
      now: meltValue().total,
      dots: document.querySelectorAll('.hist-chart circle').length,
      steps: document.querySelectorAll('#stats-body .hist-step').length,
      tip: document.querySelector('.hist-chart circle:last-of-type title')?.textContent || '',
    };
  });
  /Melt Value Over Time/.test(acct.title) &&
  acct.store > 0 &&
  Math.abs(acct.store - acct.now) < 1 &&
  acct.dots >= 2 &&
  acct.steps >= 1
    ? ok(`history charts melt value (latest ${acct.tip})`)
    : fail(`melt value: ${JSON.stringify(acct)}`);
  // Download Backup (the classic [data-backup] handler) updates the line beside it.
  const backup = await page.evaluate(async () => {
    const before = document.querySelector('#stats-body .backup-row').textContent;
    document.querySelector('#stats-body [data-backup]').click();
    await new Promise((r) => setTimeout(r, 400));
    return { before, after: document.querySelector('#stats-body .backup-row').textContent };
  });
  /never backed up/.test(backup.before) && /last backup/.test(backup.after)
    ? ok('download backup updates the last backup line')
    : fail(`backup row: ${JSON.stringify(backup)}`);

  for (const [tab, sel] of [
    ['fleet', '#stats-body .fleet-cols .bar-row'],
    ['collection', '#stats-body .bar-row'],
    ['buybacks', '#stats-body .row.clickable[data-open-bb]'],
    ['top', '#stats-body .row.clickable[data-open-item]'],
  ]) {
    await page.evaluate((t) => document.querySelector(`[data-stats-tab="${t}"]`).click(), tab);
    await page.waitForSelector(sel, { timeout: 8000 }).catch(() => {});
    (await page.$(sel)) ? ok(`${tab} tab has its rows`) : fail(`${tab} tab empty`);
  }
  await page.click('#stats-body .row.clickable');
  (await page.$eval('#item-modal', (m) => !m.hidden))
    ? ok('top list row opens the pledge')
    : fail('top list row did not open');
  await page.keyboard.press('Escape');
  // Streamer Mode hides every amount on the page.
  const masked = await page.evaluate(async () => {
    streamer.on = true;
    route();
    await new Promise((r) => setTimeout(r, 200));
    const text = document.querySelector('#stats-body').textContent;
    streamer.on = false;
    route();
    await new Promise((r) => setTimeout(r, 200));
    return { dots: /••••/.test(text), money: /\$\d/.test(text) };
  });
  masked.dots && !masked.money
    ? ok('streamer mode hides stats amounts')
    : fail(`stats streamer mode: ${JSON.stringify(masked)}`);

  console.log('Org Fleet');
  // The page is Svelte (ui/org); it redraws a microtask after each change.
  const orgTick = () => new Promise((r) => setTimeout(r, 150));
  await go('#org');
  (await page.$('#oh-org .org-actions #org-import'))
    ? ok('org page mounts with its buttons')
    : fail('org page did not mount');
  await page.click('#org-mine');
  await page
    .waitForFunction(
      () => /Added your fleet/.test(document.querySelector('#org-msg').textContent),
      {
        timeout: 8000,
      },
    )
    .catch(() => {});
  (await page.$eval('#org-msg', (m) => /Added your fleet \(\d+ ships\)/.test(m.textContent)))
    ? ok('Add My Fleet says what it added')
    : fail(`Add My Fleet message: ${await page.$eval('#org-msg', (m) => m.textContent)}`);
  const buddy = path.join(os.tmpdir(), 'open-hangar-htf-Buddy-2026-01-01.json');
  fs.writeFileSync(
    buddy,
    JSON.stringify([
      { name: 'Carrack', entity_type: 'ship', lti: true },
      { name: 'Cutlass Black', entity_type: 'ship', lti: false },
      // Salvage: a role the demo fleet doesn't cover, so only Buddy fills it.
      { name: 'Vulture', entity_type: 'ship', lti: false },
    ]),
  );
  const input = await page.$('#org-file');
  await input.uploadFile(buddy);
  await page
    .waitForFunction(() => document.querySelectorAll('.org-member').length >= 2, { timeout: 15000 })
    .catch(() => {});
  await page
    .waitForFunction(() => document.querySelector('.org-table tbody tr'), { timeout: 20000 })
    .catch(() => {});
  const org = await page.evaluate(() => ({
    members: document.querySelectorAll('.org-member').length,
    rows: document.querySelectorAll('.org-table tbody tr').length,
    msg: document.querySelector('#org-msg').textContent,
  }));
  org.members === 2 && org.rows > 0 && /Added 1 fleet\./.test(org.msg)
    ? ok(`org fleet: ${org.members} members, ${org.rows} ship types`)
    : fail(`org fleet: ${JSON.stringify(org)}`);
  const roleChips = await page.$$eval('.role-chip', (c) => c.length);
  const orgTables = await page.$$eval('.org-table', (t) => t.length);
  const roleCount = await page.evaluate(() => OH.ORG_ROLES.length);
  roleChips === roleCount && orgTables === 2
    ? ok(`org roles (${roleChips}) + biggest ships + ships`)
    : fail(`org extras: ${roleChips} role chips, ${orgTables} tables`);
  // Nothing is picked or ordered by price: Ships go most first, then A to Z; Biggest
  // Ships by size class, then most, then A to Z.
  const orgOrder = await page.evaluate(() => {
    const [big, all] = [...document.querySelectorAll('#oh-org .org-table')].map((t) =>
      [...t.querySelectorAll('tbody tr')].map((tr) => [...tr.cells].map((c) => c.textContent)),
    );
    const most = (a, b) => b.n - a.n || a.name.localeCompare(b.name);
    const sorted = (rows, cmp) => rows.every((r, i) => !i || cmp(rows[i - 1], r) <= 0);
    const size = ['Medium', 'Large', 'Capital'];
    const bigRows = big.map(([name, sz, n]) => ({ name, rank: size.indexOf(sz), n: +n }));
    const allRows = all.map(([name, n]) => ({ name, n: +n }));
    return {
      big: sorted(bigRows, (a, b) => b.rank - a.rank || most(a, b)),
      all: sorted(allRows, most),
      rows: [bigRows.length, allRows.length],
    };
  });
  orgOrder.big && orgOrder.all && orgOrder.rows.every((n) => n > 1)
    ? ok('org lists go by size and count, then A to Z, never by price')
    : fail(`org order: ${JSON.stringify(orgOrder)}`);
  // Each member chip button is at least 24px to tap.
  const orgTaps = await page.evaluate(() =>
    ['.org-mname[data-member="Buddy"]', '.org-remove[data-name="Buddy"]'].map((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      return [Math.round(r.width), Math.round(r.height)];
    }),
  );
  orgTaps.every(([w, h]) => w >= 24 && h >= 24)
    ? ok('member chip buttons are 24px or more to tap')
    : fail(`member chip tap sizes: ${JSON.stringify(orgTaps)}`);
  // Ships only (CLAUDE.md, What Not to Build): no prices or fleet values, no ship
  // counts on the member chips, nothing that compares members. Checked again below
  // with a missing role's suggestions and a member's panel open.
  const orgValues = () =>
    page.evaluate(() => {
      const el = document.querySelector('#oh-org');
      const text = el.textContent;
      return {
        money: /[$€£¥]\s?\d|\bUSD\b|Store Price|Fleet Value|of org value|\bShare\b/i.test(text),
        chipCounts: [...el.querySelectorAll('.org-member')].some((c) =>
          /\d+\s*ships?\b/i.test(c.textContent),
        ),
        compare: !!el.querySelector('select, .org-compare-bar, .cmp-cols, .pair-row'),
      };
    });
  const noValues = (v) => !v.money && !v.chipCounts && !v.compare;
  const shipsOnly = await orgValues();
  noValues(shipsOnly)
    ? ok('org shows ships only: no values, chip counts or member compare')
    : fail(`org values: ${JSON.stringify(shipsOnly)}`);
  await page.click('.role-chip.missing');
  await orgTick();
  const rolePanel = await page.evaluate(() => ({
    panel: !!document.querySelector('.org-panel'),
    open: document.querySelector('.role-chip.missing.open')?.getAttribute('aria-expanded'),
  }));
  rolePanel.panel && rolePanel.open === 'true'
    ? ok('missing role opens suggestions')
    : fail(`role click: ${JSON.stringify(rolePanel)}`);
  const roleValues = await orgValues();
  noValues(roleValues)
    ? ok('missing role suggestions show no prices')
    : fail(`role suggestions values: ${JSON.stringify(roleValues)}`);
  await page.click('.org-close[data-close="role"]');
  await orgTick();
  (await page.$('.org-panel')) ? fail('role panel did not close') : ok('role panel closes');
  await page.click('.org-mname[data-member="Buddy"]');
  await orgTick();
  const memberPanel = await page.evaluate(() => {
    const p = document.querySelector('.org-member-panel');
    return {
      panel: !!p,
      ships: p ? p.querySelector('.org-owners').textContent : '',
      intro: p ? [...p.querySelectorAll('.org-intro')].map((x) => x.textContent) : [],
      open: document
        .querySelector('.org-mname[data-member="Buddy"]')
        ?.getAttribute('aria-expanded'),
    };
  });
  const memberValues = await orgValues();
  memberPanel.panel &&
  memberPanel.open === 'true' &&
  /Carrack/.test(memberPanel.ships) &&
  /Cutlass Black/.test(memberPanel.ships) &&
  /Vulture/.test(memberPanel.ships) &&
  noValues(memberValues)
    ? ok("a member's name opens their ships, with no values")
    : fail(`member panel: ${JSON.stringify({ memberPanel, memberValues })}`);
  memberPanel.intro.some((t) => /^Roles: .*\bSalvage\b/.test(t)) &&
  memberPanel.intro.some((t) => /^Only Buddy covers: .*\bSalvage\b/.test(t))
    ? ok("a member's panel lists their roles and the ones only they cover")
    : fail(`member roles: ${JSON.stringify(memberPanel.intro)}`);
  await page.click('.org-close[data-close="member"]');
  await orgTick();
  (await page.$('.org-member-panel'))
    ? fail('member panel did not close')
    : ok('member panel closes');
  // Your entry follows your latest scan, and a concept-only role is amber, not missing.
  const live = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 50));
    const mine = OHApp.org.members.find((m) => m.mine);
    const before = mine.ships.length;
    state.items = [
      ...state.items,
      {
        id: 'pio-1',
        name: 'Pioneer',
        kind: 'ship',
        containsShip: true,
        insurance: 'LTI',
        contents: [{ kind: 'Ship', label: 'Pioneer' }],
      },
    ];
    await renderOrg();
    await tick();
    const chip = document.querySelector('.role-chip[data-role="construction"]');
    const res = {
      grew: mine.ships.length === before + 1,
      chip: chip && chip.className,
      intro: /Only in-concept ships for: Construction/.test(
        document.querySelector('#org-body').textContent,
      ),
    };
    state.items = state.items.filter((p) => p.id !== 'pio-1');
    await renderOrg();
    await tick();
    return res;
  });
  live.grew && /\bconcept\b/.test(live.chip || '') && live.intro
    ? ok('org: your fleet follows your scan; Pioneer-only Construction shows as in concept')
    : fail(`org live/concept: ${JSON.stringify(live)}`);
  // Export CSV: ships, counts, LTI and owners, no store price column.
  const orgCsv = await page.evaluate(async () => {
    let got = null;
    const real = window.downloadBlob;
    window.downloadBlob = (blob, name) => (got = { blob, name });
    document.querySelector('#org-csv').click();
    for (let t = 0; !got && t < 50; t++) await new Promise((r) => setTimeout(r, 100));
    window.downloadBlob = real;
    if (!got) return null;
    const text = await got.blob.text();
    return { name: got.name, head: text.split('\n')[0], rows: text.split('\n').length - 1 };
  });
  orgCsv &&
  orgCsv.head === 'Ship,Count,LTI,Owners' &&
  orgCsv.rows > 0 &&
  /^open-hangar-org-fleet-.*\.csv$/.test(orgCsv.name)
    ? ok(`org CSV: ships only (${orgCsv.rows} rows)`)
    : fail(`org CSV: ${JSON.stringify(orgCsv)}`);
  // Remove a member (with their panel open): its chip goes, the rest stays (and so does
  // what's saved).
  const removeBuddy = () =>
    page
      .click('.org-remove[data-name="Buddy"]')
      .then(() =>
        page.waitForFunction(() => document.querySelectorAll('.org-member').length === 1, {
          timeout: 5000,
        }),
      )
      .catch(() => {});
  await page.click('.org-mname[data-member="Buddy"]');
  await orgTick();
  await removeBuddy();
  const removed = await page.evaluate(async () => ({
    chips: document.querySelectorAll('.org-member').length,
    saved: ((await chrome.storage.local.get('orgFleet')).orgFleet?.members || []).map(
      (m) => m.name,
    ),
  }));
  removed.chips === 1 && !removed.saved.includes('Buddy')
    ? ok('remove a member')
    : fail(`remove member: ${JSON.stringify(removed)}`);
  // Their panel went with them: imported again, it doesn't pop back open.
  await input.uploadFile(buddy);
  await page
    .waitForFunction(() => document.querySelectorAll('.org-member').length === 2, {
      timeout: 15000,
    })
    .catch(() => {});
  await orgTick();
  const buddyBack = await page.evaluate(() => ({
    chips: document.querySelectorAll('.org-member').length,
    panel: !!document.querySelector('.org-member-panel'),
    open: !!document.querySelector('.org-member.open'),
  }));
  buddyBack.chips === 2 && !buddyBack.panel && !buddyBack.open
    ? ok("a removed member's panel stays shut when they're imported again")
    : fail(`member back: ${JSON.stringify(buddyBack)}`);
  await removeBuddy();
  // With one member left there's nobody to set them apart from: no "Only ... covers".
  await page.click('.org-mname');
  await orgTick();
  const lone = await page.evaluate(() => {
    const p = document.querySelector('.org-member-panel');
    return {
      panel: !!p,
      only: p
        ? [...p.querySelectorAll('.org-intro')].some((x) => /^Only /.test(x.textContent))
        : null,
    };
  });
  lone.panel && lone.only === false
    ? ok('a lone member gets no "Only ... covers" line')
    : fail(`lone member panel: ${JSON.stringify(lone)}`);
  await page.click('.org-close[data-close="member"]');
  await orgTick();

  console.log('Store');
  await go('#store');
  // The extension's Store is your side of it (0.3.0): Wishlist, Your CCUs and Find
  // in Store, under a link to the website's full store. No store-wide browsing.
  await page
    .waitForFunction(
      () => /^Search \d+ items…$/.test(document.querySelector('#find-ship')?.placeholder || ''),
      {
        timeout: 20000,
      },
    )
    .catch(() => {});
  const fs1 = await page.evaluate(async () => {
    const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));
    const box = document.querySelector('#find-ship');
    const placeholder = box.placeholder;
    box.value = 'c';
    box.dispatchEvent(new Event('input'));
    await tick();
    const oneLetter = document.querySelectorAll('.fis-hits li').length;
    box.value = 'cutlass';
    box.dispatchEvent(new Event('input'));
    await tick();
    const rows = [...document.querySelectorAll('.fis-hits li')];
    const hits = rows.map((li) => li.querySelector('.fis-name').textContent.trim());
    const kinds = rows.map((li) => li.querySelector('.badge').textContent);
    // Add a store item (a paint) to the wishlist from the results, then take it off.
    const paint = rows.find((li) => /Ghoulish Green/.test(li.textContent));
    paint?.querySelector('.fis-wish').click();
    await tick();
    const added = state.wishlist.some((e) => e && e.id === 'sku-501' && e.kind === 'paint');
    const pressed = paint?.querySelector('.fis-wish').textContent;
    paint?.querySelector('.fis-wish').click();
    await tick();
    const removed = !state.wishlist.some((e) => e && e.id === 'sku-501');
    // An upgrade: From → To, priced from the ship you pick.
    box.value = 'freelancer';
    box.dispatchEvent(new Event('input'));
    await tick();
    const up = [...document.querySelectorAll('.fis-hits li')].find((li) =>
      li.querySelector('.fis-from'),
    );
    const upOff = up ? up.querySelector('.fis-wish').disabled : null;
    const sel = up && up.querySelector('.fis-from');
    if (sel) {
      sel.value =
        [...sel.options].find((o) => /^Aurora M/.test(o.value))?.value || sel.options[1].value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await tick();
    const up2 = [...document.querySelectorAll('.fis-hits li')].find((li) =>
      li.querySelector('.fis-from'),
    );
    const upgrade = {
      off: upOff,
      on: up2 ? !up2.querySelector('.fis-wish').disabled : false,
      price: up2 ? /\$\d+/.test(up2.querySelector('.find-price').textContent) : false,
    };
    box.value = 'zzzz';
    box.dispatchEvent(new Event('input'));
    await tick();
    const none = /Nothing by that name/.test(document.querySelector('.find-ship').textContent);
    box.value = 'carrack';
    box.dispatchEvent(new Event('input'));
    await tick();
    // Bubbling, as a real key press does (Svelte listens at the root).
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(300);
    const modal = document.querySelector('#item-modal');
    const opened =
      !modal.hidden && /Carrack/.test(modal.querySelector('.modal-name')?.textContent || '');
    document.querySelector('#modal-close').click();
    box.value = '';
    box.dispatchEvent(new Event('input'));
    await tick();
    const link = document.querySelector('#full-store a');
    return {
      placeholder,
      oneLetter,
      hits,
      kinds,
      added,
      pressed,
      removed,
      upgrade,
      none,
      opened,
      href: link && link.href,
      target: link && link.target,
      label: link && link.textContent,
      line: /The full store lives on openhangar\.space/.test(
        document.querySelector('#full-store')?.textContent || '',
      ),
      gone: !document.querySelector('#price-table, [data-price-tab], #price-search'),
    };
  });
  /^Search \d+ items…$/.test(fs1.placeholder) &&
  fs1.oneLetter === 0 &&
  fs1.hits.length > 0 &&
  fs1.hits.length <= 8 &&
  fs1.hits.every((h) => /cutlass/i.test(h)) &&
  ['Ship', 'Paint', 'Gear'].every((k) => fs1.kinds.includes(k)) &&
  fs1.added &&
  fs1.pressed === 'On Your Wishlist' &&
  fs1.removed &&
  fs1.upgrade.off === true &&
  fs1.upgrade.on &&
  fs1.upgrade.price &&
  fs1.none &&
  fs1.opened &&
  fs1.href === 'https://openhangar.space/store' &&
  fs1.target === '_blank' &&
  fs1.label === 'Open the Full Store' &&
  fs1.line &&
  fs1.gone
    ? ok(
        `store: full store link, Find in Store (${fs1.hits.length} for "cutlass", ships and store items, Add to Wishlist, an upgrade From → To, Enter opens a ship), no price list`,
      )
    : fail(`store slim page: ${JSON.stringify(fs1)}`);
  const st = await page.evaluate(async () => {
    // The Store is Svelte (ui/store): it redraws a tick after a change.
    const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));
    const ccus = document.querySelectorAll('#ccu-owned tbody tr').length;
    // "In store now" comes from the store catalog (demo-shim.js): Cutlass Black
    // sold on its own, the Carrack not for sale.
    // Wishlist a ship with buy-backs; its row opens the list of them.
    state.wishlist = ['Cutlass Black', 'Carrack'];
    // A pack buy-back whose loaded details include the Carrack counts for it.
    state.buybacks.push({
      id: '999001',
      kind: 'pack',
      name: 'Packs - Origin Complete Pack 2951',
      contains: '400i and 9 other items',
    });
    state.bbDetails['999001'] = { ships: [{ name: 'Carrack' }], also: [] };
    renderStore();
    await tick();
    const packRow = [...document.querySelectorAll('#wishlist tbody tr')].find((r) =>
      /^Carrack/.test(r.textContent.trim()),
    );
    const packSummary = packRow ? packRow.textContent : '';
    state.buybacks.pop();
    delete state.bbDetails['999001'];
    renderStore();
    await new Promise((r) => setTimeout(r, 300));
    const stock = [...document.querySelectorAll('#wishlist .sale')].map((e) => e.textContent);
    document.querySelector('#wishlist .wish-open')?.click();
    await tick();
    const sub = document.querySelector('.wish-bbs');
    const res = {
      ccus,
      stock,
      bbRows: sub && !sub.hidden ? sub.querySelectorAll('table.inner > tbody > tr').length : 0,
      bbTypes: sub ? [...sub.querySelectorAll('tbody .badge')].map((b) => b.textContent) : [],
      pack: /1 pack/.test(packSummary) && !/buy-back|to it/.test(packSummary),
      reclaim: sub ? /Buy Back|Reclaim/.test(sub.textContent) : false,
      panels: document.querySelectorAll('#view-store .store-panel').length,
      ccugame: /ccugame/i.test(document.querySelector('#view-store').textContent),
    };
    state.wishlist = [];
    renderStore();
    return res;
  });
  st.panels === 3 && !st.ccugame
    ? ok('store panels: Wishlist, Your CCUs, Find in Store')
    : fail(`store page: ${JSON.stringify(st)}`);
  st.stock.join('|') === 'Not in store|In stock ($110)' &&
  st.ccus > 0 &&
  st.bbRows > 0 &&
  st.reclaim &&
  st.bbTypes.length === st.bbRows &&
  st.pack &&
  st.bbTypes.join() === [...st.bbTypes].sort((a, b) => (a === 'CCU') - (b === 'CCU')).join()
    ? ok(
        `wishlist stock from the store catalog (${st.stock.join(', ')}), buy-backs (${st.bbTypes.join(', ')})`,
      )
    : fail(`store details: ${JSON.stringify(st)}`);

  const ws = await page.evaluate(async () => {
    state.wishlist = ['Pioneer', 'Cutlass Black', 'Carrack'];
    const order = () =>
      [...document.querySelectorAll('#wishlist .wishlist > tbody > tr:not(.wish-bbs)')].map(
        (r) => r.querySelector('.ship-link').textContent,
      );
    const pick = async (v) => {
      const sel = document.querySelector('#wish-sort');
      sel.value = v;
      sel.dispatchEvent(new Event('change', { bubbles: true })); // as a real pick does
      await new Promise((r) => setTimeout(r, 300));
      return order().join(',');
    };
    const res = {
      name: await pick('name'),
      high: await pick('price-desc'),
      low: await pick('price-asc'),
      stock: await pick('stock'),
      mineBefore: await pick('mine'),
      grips: document.querySelectorAll('#wishlist .wish-grip').length,
    };
    OHApp.store.setWishOrder(['Carrack', 'Pioneer', 'Cutlass Black']);
    await new Promise((r) => setTimeout(r, 50));
    res.mineAfter = order().join(',');
    state.wishlist = [];
    state.wishSort = 'name';
    chrome.storage.local.set({ uiWishSort: 'name', wishlist: [] });
    return res;
  });
  ws.name === 'Carrack,Cutlass Black,Pioneer' &&
  ws.high === 'Pioneer,Carrack,Cutlass Black' &&
  ws.low === 'Cutlass Black,Carrack,Pioneer' &&
  ws.stock === 'Cutlass Black,Carrack,Pioneer' &&
  ws.mineBefore === 'Pioneer,Cutlass Black,Carrack' &&
  ws.grips === 3 &&
  ws.mineAfter === 'Carrack,Pioneer,Cutlass Black'
    ? ok('wishlist sorts (name, price both ways, in stock first) and drag order')
    : fail(`wishlist sort: ${JSON.stringify(ws)}`);

  // A real mouse drag in "My order": the last row dragged to the top.
  const rowsBox = await page.evaluate(async () => {
    state.wishlist = ['Pioneer', 'Cutlass Black', 'Carrack'];
    state.wishSort = 'mine';
    renderStore();
    await new Promise((r) => setTimeout(r, 200));
    const rows = [...document.querySelectorAll('#wishlist tr[data-wish-name]')];
    rows[rows.length - 1].scrollIntoView({ block: 'center' });
    return rows.map((r) => {
      const b = r.querySelector('.wish-grip').getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    });
  });
  await page.mouse.move(rowsBox[2].x, rowsBox[2].y);
  await page.mouse.down();
  let lifted = false;
  for (let k = 1; k <= 12; k++) {
    await page.mouse.move(
      rowsBox[2].x,
      rowsBox[2].y + ((rowsBox[0].y - 20 - rowsBox[2].y) * k) / 12,
    );
    if (k === 6)
      lifted = await page.evaluate(() => !!document.querySelector('#wishlist tr.lifted'));
  }
  await page.mouse.up();
  const dragged = await page.evaluate(() => {
    const out = state.wishlist.join(',');
    state.wishlist = [];
    state.wishSort = 'name';
    chrome.storage.local.set({ uiWishSort: 'name', wishlist: [] });
    renderStore();
    return out;
  });
  lifted && dragged === 'Carrack,Pioneer,Cutlass Black'
    ? ok('mouse drag lifts the row and reorders the wishlist')
    : fail(`live drag: lifted=${lifted} order=${dragged}`);

  // No CCU search for a handful of CCUs.
  const ccuHidden = await page.evaluate(() => document.querySelector('#ccu-search').hidden);
  ccuHidden ? ok('CCU search hidden for a few CCUs') : fail('CCU search shown for a few CCUs');

  console.log('Updates');
  await go('#updates');
  await page.waitForSelector('#updates-body .release', { timeout: 5000 }).catch(() => {});
  const rel = await page.$$eval('#updates-body .release', (r) => r.length);
  const tags = await page.$$eval('.release-tag', (t) => t.map((e) => e.textContent).join('|'));
  rel >= 3 ? ok(`${rel} releases listed`) : fail(`only ${rel} releases listed`);
  /Your version/.test(tags) ? ok('current version tagged') : fail('current version not tagged');
  const grp = await page.evaluate(() => ({
    labels: [
      ...new Set([...document.querySelectorAll('.release-group')].map((e) => e.textContent)),
    ],
    leaked: [...document.querySelectorAll('#updates-body li')].filter((li) =>
      /^(New|Improved|Changed|Fixed)\b\s*:/i.test(li.textContent),
    ).length,
  }));
  ['New', 'Improved', 'Fixed'].every((l) => grp.labels.includes(l)) && !grp.leaked
    ? ok('releases split into New / Improved / Fixed, prefixes stripped')
    : fail(`release groups: ${JSON.stringify(grp)}`);
  const chk = await page.evaluate(async () => {
    const btn = document.querySelector('#update-check-btn');
    const out = () => document.querySelector('#update-check-status').textContent;
    const wait = () => new Promise((r) => setTimeout(r, 200));
    // No update API in the demo = Firefox, which reads openhangar.space/versions.json.
    const realFetch = window.fetch;
    const amo = (v) => async (u) => {
      if (u !== 'https://openhangar.space/versions.json') throw new Error(`asked ${u}`);
      return Response.json({ stores: { firefox: { live: v } } });
    };
    window.fetch = amo('9.9.9');
    btn.click();
    await wait();
    const firefoxNew = out();
    window.fetch = amo(document.querySelector('#update-cur').textContent);
    btn.click();
    await wait();
    const firefoxSame = out();
    window.fetch = realFetch;
    const firefox = `${firefoxNew} | ${firefoxSame}`;
    chrome.runtime.requestUpdateCheck = async () => ({
      status: 'update_available',
      version: '9.9.9',
    });
    btn.click();
    await new Promise((r) => setTimeout(r, 200));
    const chrome1 = out();
    delete chrome.runtime.requestUpdateCheck;
    return { cur: document.querySelector('#update-cur').textContent, firefox, chrome1 };
  });
  chk.cur &&
  /9\.9\.9 is out.*\| You['’]re on the latest version/.test(chk.firefox) &&
  /9\.9\.9 is downloading/.test(chk.chrome1)
    ? ok('Check for updates: store check (Chrome) and versions.json check (Firefox)')
    : fail(`check for updates: ${JSON.stringify(chk)}`);
  const md = await page.evaluate(() => ({
    // Release notes are Svelte nodes, never markup strings: no stray ** or `.
    raw: [...document.querySelectorAll('#updates-body li, #updates-body p')].filter((e) =>
      /\*\*|`/.test(e.textContent),
    ).length,
    links: document.querySelectorAll('#updates-body .release a[target="_blank"]').length,
  }));
  !md.raw
    ? ok(`release notes markdown drawn (${md.links} links)`)
    : fail(`release notes markdown: ${JSON.stringify(md)}`);

  console.log('Known Issues');
  const ki = await page.evaluate(async () => {
    const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
    const body = () => document.querySelector('#issues-body');
    const open = async () => {
      location.hash = '#home';
      await wait(100);
      location.hash = '#issues';
      await wait();
    };
    // From the hour-long cache of openhangar.space's feed: no request.
    await chrome.storage.local.set({
      feedIssues: {
        at: Date.now(),
        data: {
          v: 1,
          issues: [
            {
              number: 7,
              title: 'Test bug <b>not bold</b>',
              url: 'https://github.com/Draco-Foundry/open-hangar/issues/7',
              createdAt: new Date().toISOString(),
              labels: ['bug', 'scan-broken'],
            },
            {
              number: 8,
              title: 'Older bug',
              url: 'https://github.com/Draco-Foundry/open-hangar/issues/8',
              createdAt: new Date(Date.now() - 3 * 86400000).toISOString(),
              labels: ['bug'],
            },
          ],
        },
      },
    });
    await open();
    const rows = [...body().querySelectorAll('.known-issues li')].map((li) =>
      li.textContent.replace(/\s+/g, ' ').trim(),
    );
    const bold = !!body().querySelector('.known-issues b');
    // Never loaded and the site busy (503): the fallback link, no error.
    const realFetch = window.fetch;
    window.fetch = async () => new Response('', { status: 503, headers: { 'retry-after': '300' } });
    await chrome.storage.local.remove('feedIssues');
    await open();
    const err = body().textContent.replace(/\s+/g, ' ').trim();
    // An empty list (fresh from the feed).
    window.fetch = async () => Response.json({ v: 1, issues: [] });
    await chrome.storage.local.remove('feedIssues');
    await open();
    const empty = body().textContent.trim();
    window.fetch = realFetch;
    await chrome.storage.local.remove('feedIssues');
    return { rows, bold, err, empty };
  });
  ki.rows.length === 2 &&
  /^Test bug <b>not bold<\/b> #7 · opened today · Scan broken$/.test(ki.rows[0]) &&
  /^Older bug #8 · opened 3 days ago$/.test(ki.rows[1]) &&
  !ki.bold &&
  /^The bug list is still in transit\. See it on GitHub for now\.$/.test(ki.err) &&
  /^No known bugs right now/.test(ki.empty)
    ? ok('Known Issues: cached list, Scan broken tag, offline fallback, empty list')
    : fail(`known issues: ${JSON.stringify(ki)}`);

  // Kill switch notice: shown from the cached status file, as text (never HTML).
  const notice = await page.evaluate(async () => {
    const el = document.querySelector('#site-notice');
    const show = async (banner) => {
      await chrome.storage.local.set({ remoteStatus: { at: Date.now(), data: { banner } } });
      await renderSiteNotice();
      return {
        hidden: el.hidden,
        text: el.textContent,
        html: el.innerHTML,
        info: el.classList.contains('info'),
      };
    };
    const warn = await show({ message: '<b>RSI</b> changed their site.' });
    const info = await show({ message: 'All good again.', level: 'info' });
    const off = await show(null);
    return { warn, info, off };
  });
  !notice.warn.hidden &&
  notice.warn.text === '<b>RSI</b> changed their site.' &&
  !notice.warn.html.includes('<b>') &&
  notice.info.info &&
  notice.off.hidden
    ? ok('status notice: warn and info shown as plain text, hidden when cleared')
    : fail(`status notice: ${JSON.stringify(notice)}`);

  // Card pictures offer two sizes (store_small + slideshow) so the browser picks
  // one sharp image and never swaps (#179); markup survives the sanitizer.
  // The cards are Svelte (ui/lib/Thumb.svelte); Inventory is hidden here, so the
  // lazy picture isn't fetched while we look.
  const sizes = await page.evaluate(async () => {
    const url = 'https://media.robertsspaceindustries.com/abc123/store_small.jpg';
    const p = state.items.find((x) => !x.isCCU);
    const keep = { image: p.image, layout: state.layout };
    p.image = url;
    state.layout = 'gallery';
    renderInventory();
    await new Promise((r) => setTimeout(r, 60));
    const im = document.querySelector(`#results .card[data-id="${p.id}"] img.thumb`);
    const got = { srcset: im?.getAttribute('srcset'), sizes: im?.getAttribute('sizes') };
    p.image = keep.image;
    state.layout = keep.layout;
    renderInventory();
    return {
      ...got,
      folder: srcsetFor('https://robertsspaceindustries.com/media/abc/store_small/a.jpg'),
      other: srcsetFor('https://robertsspaceindustries.com/media/abc/store_hub_small/a.jpg'),
    };
  });
  sizes.srcset ===
    'https://media.robertsspaceindustries.com/abc123/store_small.jpg 351w, https://media.robertsspaceindustries.com/abc123/slideshow.jpg 648w' &&
  sizes.sizes === 'auto, 220px' &&
  /\/slideshow\/a\.jpg 648w$/.test(sizes.folder) &&
  sizes.other === ''
    ? ok('card pictures: two sizes in both RSI URL shapes, others untouched')
    : fail(`card picture sizes: ${JSON.stringify(sizes)}`);

  console.log('Developers');
  // Developers is the Svelte page in ui/developers; its data tools call
  // window.OHApp.dev. Svelte redraws a microtask later, so wait a tick after actions.
  await go('#developers');
  const prof = await page.$$eval('#profiles .profile-row', (r) => r.map((e) => e.textContent));
  prof.length && /signed in/.test(prof[0])
    ? ok(`${prof.length} saved account(s) listed`)
    : fail('saved accounts list empty');
  const devUi = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 150));
    const q = (s) => document.querySelector(s);
    const files = [];
    window.downloadBlob = (blob, name) => files.push([blob.type, name]);
    const out = {
      links: document.querySelectorAll('#dev-links a').length,
      restoreHidden: q('#restore-db').hidden,
      supporters: q('#sup-contributors').textContent.trim(),
      boosters: q('#sup-boosters a')?.textContent,
      storage: q('#storage-use')?.textContent.trim(),
    };
    q('#export-db').click();
    await tick();
    out.json = q('#data-msg').textContent;
    q('#export-htf').click();
    await tick();
    out.htf = q('#data-msg').textContent;
    // The import picker opens from Import JSON and from the damaged-database notice.
    const input = q('#import-file');
    let opened = 0;
    input.click = () => opened++;
    q('#import-db').click();
    q('#db-restore').click();
    out.opened = opened;
    delete input.click;
    // A file that isn't JSON: an error note, nothing replaced.
    const realConfirm = window.confirm;
    window.confirm = () => true; // "Importing replaces your current data. Continue?"
    const dt = new DataTransfer();
    dt.items.add(new File(['not json'], 'x.json', { type: 'application/json' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();
    window.confirm = realConfirm;
    out.bad = q('#data-msg').textContent;
    out.badRed = q('#data-msg').classList.contains('error');
    out.items = state.items.length;
    q('#report-preview').open = true;
    await tick();
    await tick();
    out.report = q('#report-text').textContent.length;
    q('#clear-log').click();
    await tick();
    out.cleared = q('#report-msg').textContent;
    out.files = files.map((f) => f[1]);
    return out;
  });
  devUi.links === 5 && devUi.restoreHidden && /Be the first/.test(devUi.supporters)
    ? ok('quick links, supporters placeholder; Restore Previous Hangar hidden with no snapshot')
    : fail(`developers page: ${JSON.stringify(devUi)}`);
  /^Exported \d+ item\(s\) and \d+ history snapshot/.test(devUi.json) &&
  /Hangar Transfer Format/.test(devUi.htf) &&
  devUi.files.length === 2 &&
  /^open-hangar-.*\.json$/.test(devUi.files[0]) &&
  /^open-hangar-htf-/.test(devUi.files[1])
    ? ok(`Export JSON and Export HTF download and say so ("${devUi.json}")`)
    : fail(`developers exports: ${JSON.stringify(devUi)}`);
  devUi.opened === 2 && /valid JSON/.test(devUi.bad) && devUi.badRed && devUi.items > 0
    ? ok('Import JSON and the damaged-data notice open the picker; a bad file shows an error')
    : fail(`developers import: ${JSON.stringify(devUi)}`);
  /^Storage Used: [\d.]+ (MB|KB|B)$/.test(devUi.storage)
    ? ok(`storage total under the data tools ("${devUi.storage}")`)
    : fail(`developers storage line: ${JSON.stringify(devUi.storage)}`);
  devUi.report > 50 && devUi.cleared === 'Log cleared.'
    ? ok('error report preview fills when opened; Clear Log says so')
    : fail(`developers error report: ${JSON.stringify(devUi)}`);
  // The card menus' Backup item clicks #export-db, so it must work while Developers
  // is hidden (here from Inventory).
  await go('#inventory');
  const menuBackup = await page.evaluate(async () => {
    const files = [];
    window.downloadBlob = (blob, name) => files.push(name);
    document.querySelector('#export-db').click();
    await new Promise((r) => setTimeout(r, 300));
    return { files, msg: document.querySelector('#data-msg').textContent };
  });
  menuBackup.files.length === 1 && /^Exported/.test(menuBackup.msg)
    ? ok('#export-db downloads the backup from another page (the card menus use it)')
    : fail(`backup from another page: ${JSON.stringify(menuBackup)}`);

  console.log('Referrals');
  await go('#referrals');
  const refUi = await page.evaluate(() => ({
    hero: document.querySelector('.ref-hero-n')?.textContent.trim(),
    next: document.querySelector('.ref-hero-next')?.textContent.trim(),
    dots: document.querySelectorAll('.rt-step').length,
    lit: document.querySelectorAll('.rt-step.on').length,
    gallery: document.querySelectorAll('.ref-gcard').length,
    timeline: document.querySelectorAll('.ref-timeline li').length,
    ageBars: document.querySelectorAll('.ref-charts .bar-row').length,
    banner: !!document.querySelector('.ref-event-banner'),
  }));
  /^14 recruits/.test(refUi.hero) && /more to/.test(refUi.next)
    ? ok(`progress hero: "${refUi.hero}", "${refUi.next.slice(0, 50)}…"`)
    : fail(`referral hero: ${JSON.stringify(refUi)}`);
  refUi.dots > 19 && refUi.lit >= 10
    ? ok(`ladder tracks: ${refUi.lit} of ${refUi.dots} tiers lit`)
    : fail(`ladder tracks: ${JSON.stringify(refUi)}`);
  // Hovering a ladder dot pops up that tier's reward picture with a caption.
  await page.waitForSelector('.rt-step[data-image]', { timeout: 15000 }).catch(() => {});
  const dotBox = await page.evaluate(() => {
    const d = document.querySelector('.rt-step[data-image]');
    if (!d) return null;
    d.scrollIntoView({ block: 'center' });
    const b = d.querySelector('.rt-dot').getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, tip: d.dataset.tip };
  });
  let dotPop = null;
  if (dotBox) {
    await page.mouse.move(dotBox.x, dotBox.y);
    await new Promise((r) => setTimeout(r, 300));
    dotPop = await page.evaluate(() => {
      const p = document.querySelector('#item-preview');
      return {
        shown: p.classList.contains('show'),
        cap: p.querySelector('.ip-cap').textContent,
        img: !!p.querySelector('img').getAttribute('src'),
      };
    });
    await page.mouse.move(5, 5);
  }
  dotPop && dotPop.shown && dotPop.img && dotPop.cap === dotBox.tip
    ? ok(`ladder dot hover: picture + "${dotPop.cap.slice(0, 40)}…"`)
    : fail(`ladder dot hover: ${JSON.stringify({ dotBox, dotPop })}`);
  refUi.gallery >= 10 && refUi.timeline >= 10 && refUi.ageBars >= 5 && refUi.banner
    ? ok(
        `gallery ${refUi.gallery} rewards, ${refUi.timeline} milestones, prospect ages, event banner`,
      )
    : fail(`referral sections: ${JSON.stringify(refUi)}`);
  // People list (Svelte): tabs swap the list, sort reorders. Rows are dates only (no
  // handles are kept), so there's no search.
  const people = await page.evaluate(async () => {
    const wait = () => new Promise((r) => setTimeout(r, 50));
    const rows = () => [...document.querySelectorAll('#ref-tbody tr')];
    const count = () => document.querySelector('#ref-count').textContent;
    const out = {
      recruits: rows().length,
      count: count(),
      search: !!document.querySelector('#ref-search'),
    };
    document.querySelector('[data-reftab="prospects"]').click();
    await wait();
    out.prospects = rows().length;
    out.dateCol = document.querySelector('#ref-date-col').textContent;
    const sort = document.querySelector('#ref-sort');
    const firstRow = () => rows()[0]?.querySelector('td').textContent.trim() || '';
    const newest = firstRow();
    sort.value = 'oldest';
    sort.dispatchEvent(new Event('change', { bubbles: true }));
    await wait();
    out.sorted = firstRow() !== newest;
    document.querySelector('[data-reftab="recruits"]').click();
    sort.value = 'newest';
    sort.dispatchEvent(new Event('change', { bubbles: true }));
    await wait();
    return out;
  });
  people.recruits > 1 &&
  /^Showing \d+ of \d+$/.test(people.count) &&
  !people.search &&
  people.prospects > 0 &&
  people.dateCol === 'Enlisted' &&
  people.sorted
    ? ok(`people list: tabs (${people.recruits} recruits, ${people.prospects} prospects), sort`)
    : fail(`people list: ${JSON.stringify(people)}`);
  // jsQR (dev-only) reads the QR back out of the finished image.
  await page.addScriptTag({ path: 'node_modules/jsqr/dist/jsQR.js' });
  const share = await page.evaluate(async () => {
    let types = null;
    window.downloadBlob = (blob, name) => {
      types = [blob.type, name];
    };
    document.querySelector('#ref-share-code').checked = true;
    const c = await referralShareCanvas({ withCode: true });
    document.querySelector('#ref-share').click();
    // Drawing loads the reward pictures first, so wait for the download, not a fixed time.
    for (let t = 0; !types && t < 100; t++) await new Promise((r) => setTimeout(r, 100));
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    const qr = window.jsQR(px.data, c.width, c.height);
    return {
      w: c.width,
      h: c.height,
      qr: qr && qr.data,
      types,
      status: document.querySelector('#ref-share-status').textContent,
    };
  });
  share.w > 1000 &&
  share.types &&
  share.types[0] === 'image/png' &&
  /\.png$/.test(share.types[1]) &&
  share.qr === 'https://robertsspaceindustries.com/enlist?referral=STAR-DEMO-0000'
    ? ok(`share image ${share.w}×${share.h}, QR scans to the referral link, "${share.status}"`)
    : fail(`share image: ${JSON.stringify(share)}`);

  console.log('Add to RSI Cart');
  // RSI's upgrade calls are stubbed (no real RSI): the ship window's picker, the
  // add, the error notes, and the buy-back window's one button (#288).
  const cart = await page.evaluate(async () => {
    const wait = async (test, ms = 2000) => {
      for (let t = 0; t < ms; t += 25) {
        if (test()) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };
    const calls = [];
    const real = {
      upgradeOptions: OH.upgradeOptions,
      upgradePrice: OH.upgradePrice,
      addUpgradeToCart: OH.addUpgradeToCart,
    };
    let optionsAnswer = {
      ok: true,
      options: [
        { id: 102, name: 'Avenger Titan', image: null, eligible: true, price: 140 },
        { id: 101, name: 'Pulse', image: null, eligible: true, price: null },
        { id: 103, name: 'Cutlass Black', image: null, eligible: false, price: null },
      ],
    };
    let addAnswer = { ok: true };
    OH.upgradeOptions = async (...a) => (calls.push(['options', ...a]), optionsAnswer);
    OH.upgradePrice = async (...a) => (calls.push(['price', ...a]), { ok: true, price: 15 });
    OH.addUpgradeToCart = async (...a) => (calls.push(['add', ...a]), addAnswer);
    // RSI's store feed says an upgrade to the Carrack is on sale (SKU 9001).
    const carrack = {
      id: 900,
      name: 'Carrack',
      lname: 'carrack',
      link: null,
      forSale: true,
      editions: [{ id: 9001, title: 'Standard Edition', price: 600, warbond: false }],
    };
    const was = { storeRequested, storeData, storeByKey };
    storeRequested = Promise.resolve();
    storeData = { at: Date.now(), ships: [carrack] };
    storeByKey = new Map([
      [shipKey('Carrack'), carrack],
      ['carrack', carrack],
    ]);
    const q = (sel) => document.querySelector(`#item-modal ${sel}`);
    const text = (sel) => (q(sel) ? q(sel).textContent.replace(/\s+/g, ' ').trim() : '');
    const out = {};
    openShipModal('Carrack');
    await wait(() => q('[data-cart="upgrade"]'));
    out.heading = text('[data-cart="upgrade"] .modal-h');
    out.quietUntilClick = calls.length === 0;
    q('[data-cart="upgrade"] .cbtn').click();
    await wait(() => q('[data-cart] .opt'));
    out.rows = [...document.querySelectorAll('#item-modal [data-cart] .opt')].map((o) =>
      o.textContent.replace(/\s+/g, ' ').trim(),
    );
    out.sum = text('[data-cart] .sum');
    q('[data-cart] .opt:nth-child(2)').click();
    await wait(() => /\$15/.test(text('[data-cart] .sum')));
    out.sumAfterPick = text('[data-cart] .sum');
    const addBtn = [...document.querySelectorAll('#item-modal [data-cart] button.cbtn')].pop();
    out.addLabel = addBtn.textContent.trim();
    addBtn.click();
    await wait(() => q('[data-cart] .note.good'));
    out.added = text('[data-cart] .note.good');
    out.cartLink = q('[data-cart] a.cbtn')?.getAttribute('href') || '';
    out.addCall = calls.find((c) => c[0] === 'add');
    document.querySelector('#modal-close').click();

    // Signed out of RSI: the note and the way to log in.
    optionsAnswer = { ok: false, error: 'signed-out' };
    openShipModal('Carrack');
    await wait(() => q('[data-cart="upgrade"]'));
    q('[data-cart="upgrade"] .cbtn').click();
    await wait(() => q('[data-cart] .note.bad'));
    out.signedOut = text('[data-cart] .note.bad');
    out.logIn = q('[data-cart] a.cbtn')?.textContent.trim() || '';
    document.querySelector('#modal-close').click();

    // RSI says no to the add.
    optionsAnswer = { ok: true, options: [{ id: 101, name: 'Pulse', eligible: true, price: 100 }] };
    addAnswer = { ok: false, error: 'refused', rsiSays: 'Pretend: this item is unavailable' };
    openShipModal('Carrack');
    await wait(() => q('[data-cart="upgrade"]'));
    q('[data-cart="upgrade"] .cbtn').click();
    await wait(() => q('[data-cart] .opt'));
    [...document.querySelectorAll('#item-modal [data-cart] button.cbtn')].pop().click();
    await wait(() => q('[data-cart] .note.bad'));
    out.refused = text('[data-cart] .note.bad');
    out.addsAfterRefusal = calls.filter((c) => c[0] === 'add').length;
    document.querySelector('#modal-close').click();

    // Any Ship: a From ship you don't own, found by name, priced on pick, added.
    const fleet = Array.from({ length: 34 }, (_, i) => ({
      id: 500 + i,
      name: `Test Hull ${String(i + 1).padStart(2, '0')}`,
      image: null,
      msrp: 100 + i,
      price: null,
    }));
    optionsAnswer = {
      ok: true,
      options: [{ id: 103, name: 'Cutlass Black', image: null, eligible: false, price: null }],
      others: [{ id: 777, name: 'Gladius', image: null, msrp: 90, price: null }, ...fleet],
    };
    addAnswer = { ok: true };
    openShipModal('Carrack');
    await wait(() => q('[data-cart="upgrade"]'));
    q('[data-cart="upgrade"] .cbtn').click();
    await wait(() => q('[data-cart] [data-any] .opt'));
    out.anyHeading = text('[data-any] .any-h');
    out.anyNone = text('[data-cart] .cart-intro');
    out.anyRows = document.querySelectorAll('#item-modal [data-any] .opt').length;
    out.anyCount = text('[data-any] .any-count');
    out.anyAddBefore = !q('[data-cart] .sum');
    const search = q('[data-any] .any-q');
    search.value = 'glad';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(() => document.querySelectorAll('#item-modal [data-any] .opt').length === 1);
    out.anySearched = [...document.querySelectorAll('#item-modal [data-any] .opt')].map((o) =>
      o.textContent.replace(/\s+/g, ' ').trim(),
    );
    q('[data-any] .opt').click();
    await wait(() => /\$15/.test(text('[data-cart] .sum')));
    out.anySum = text('[data-cart] .sum');
    out.anyPriceCall = calls.filter((c) => c[0] === 'price').pop();
    [...document.querySelectorAll('#item-modal [data-cart] button.cbtn')].pop().click();
    await wait(() => q('[data-cart] .note.good'));
    out.anyAdded = text('[data-cart] .note.good');
    out.anyAddCall = calls.filter((c) => c[0] === 'add').pop();
    document.querySelector('#modal-close').click();

    // RSI's cart already holds a buy-back (or this is one and the cart isn't empty).
    optionsAnswer = { ok: true, options: [{ id: 101, name: 'Pulse', eligible: true, price: 100 }] };
    addAnswer = { ok: false, error: 'cart-conflict' };
    openShipModal('Carrack');
    await wait(() => q('[data-cart="upgrade"]'));
    q('[data-cart="upgrade"] .cbtn').click();
    await wait(() => q('[data-cart] .opt'));
    [...document.querySelectorAll('#item-modal [data-cart] button.cbtn')].pop().click();
    await wait(() => q('[data-cart] .note.bad'));
    out.busy = text('[data-cart] .note.bad');
    out.busyLink = q('[data-cart] a.cbtn')?.textContent.trim() || '';
    document.querySelector('#modal-close').click();

    // A buy-back upgrade: its ids from the buy-back button, RSI's price, one click.
    addAnswer = { ok: true };
    const b = {
      id: '8899',
      name: 'Upgrade - Pulse to Carrack',
      date: '2026-08-26',
      contains: '',
      href: '',
      price: '',
      isCCU: true,
      ccu: { from: 'Pulse', to: 'Carrack' },
      wasUpgraded: false,
      fromShipId: '101',
      toShipId: '900',
      toSkuId: '9001',
      kind: 'ccu',
      image: null,
    };
    const tokensWas = state.bbTokens;
    state.bbTokens = 0;
    openBuybackModal(b);
    await wait(() => /\$15/.test(text('[data-cart="buyback"]')));
    out.bbRows = text('[data-cart="buyback"]');
    state.bbTokens = tokensWas;
    q('[data-cart="buyback"] button.cbtn').click();
    await wait(() => q('[data-cart="buyback"] .note.good'));
    out.bbAdded = text('[data-cart="buyback"] .note.good');
    out.bbCall = calls.filter((c) => c[0] === 'add').pop();
    out.bbId = b.id;
    document.querySelector('#modal-close').click();
    // A buy-back upgrade RSI won't sell any more (ship values changed).
    addAnswer = { ok: false, error: 'refused', reason: 'invalid' };
    openBuybackModal(b);
    await wait(() => /\$15/.test(text('[data-cart="buyback"]')));
    q('[data-cart="buyback"] button.cbtn').click();
    await wait(() => q('[data-cart="buyback"] .note.bad'));
    out.bbInvalid = text('[data-cart="buyback"] .note.bad');
    addAnswer = { ok: true };
    document.querySelector('#modal-close').click();
    // Without the ids (older scans): no button.
    openBuybackModal({ ...b, toSkuId: '' });
    await new Promise((r) => setTimeout(r, 100));
    out.bbNoIds = !q('[data-cart]');
    document.querySelector('#modal-close').click();
    const old = state.buybacks.find((x) => x.isCCU && x.ccu && OH.retiredBuyback(x));
    // A retired ship's buy-back: RSI still sells it back, so the button stays; only
    // RSI's refusal says it closed (#306).
    addAnswer = { ok: false, error: 'refused' };
    openBuybackModal({ ...old, fromShipId: '101', toShipId: '900', toSkuId: '9001' });
    await wait(() => /\$15/.test(text('[data-cart="buyback"]')));
    out.bbRetiredBefore = text('[data-cart="buyback"]');
    q('[data-cart="buyback"] button.cbtn').click();
    await wait(() => q('[data-cart="buyback"] .note.bad'));
    out.bbRetired = !!old && text('[data-cart="buyback"] .note.bad');
    addAnswer = { ok: true };
    document.querySelector('#modal-close').click();
    Object.assign(OH, real);
    ({ storeRequested, storeData, storeByKey } = was);
    return out;
  });
  cart.heading === 'Upgrade From Your Ships' && cart.quietUntilClick
    ? ok('ship window: Upgrade From Your Ships, nothing asked of RSI until the click')
    : fail(`cart heading: ${JSON.stringify(cart)}`);
  cart.rows.length === 3 &&
  /Avenger Titan\s*\$140/.test(cart.rows[0]) &&
  /Cutlass Black.*RSI isn't selling this upgrade right now/.test(cart.rows[2]) &&
  /Avenger Titan to Carrack\s*\$140/.test(cart.sum) &&
  /Pulse to Carrack\s*\$15/.test(cart.sumAfterPick)
    ? ok('cart picker: your ships with RSI prices, greyed one, price on pick')
    : fail(`cart picker: ${JSON.stringify(cart)}`);
  cart.addLabel === 'Add to RSI Cart' &&
  /In Your RSI Cart\s*Pulse to Carrack, \$15\..*A buy-back can't share this cart/.test(
    cart.added,
  ) &&
  cart.cartLink === 'https://robertsspaceindustries.com/en/store/pledge/cart' &&
  JSON.stringify(cart.addCall) === JSON.stringify(['add', 101, 900, 9001, {}])
    ? ok('Add to RSI Cart: one call with the right ships, In Your RSI Cart, Open RSI Cart')
    : fail(`cart add: ${JSON.stringify(cart)}`);
  /Log In to RSI First.*log in to RSI in this browser first\. Nothing was added\./.test(
    cart.signedOut,
  ) && cart.logIn === 'Log In to RSI'
    ? ok('cart signed out: the signed-out note with Log In to RSI')
    : fail(`cart signed out: ${JSON.stringify(cart)}`);
  /RSI Didn't Add It.*Nothing was added\. RSI says: “Pretend: this item is unavailable”/.test(
    cart.refused,
  ) && cart.addsAfterRefusal === 2
    ? ok("cart refused: RSI Didn't Add It with RSI's own words, and no second try by itself")
    : fail(`cart refused: ${JSON.stringify(cart)}`);
  cart.anyHeading === 'Any Ship' &&
  /Any ship below works too/.test(cart.anyNone) &&
  cart.anyRows === 30 &&
  /Showing 30 of 35 ships/.test(cart.anyCount) &&
  cart.anyAddBefore &&
  cart.anySearched.length === 1 &&
  /Gladius/.test(cart.anySearched[0]) &&
  /Gladius to Carrack\s*\$15/.test(cart.anySum) &&
  JSON.stringify(cart.anyPriceCall) ===
    JSON.stringify(['price', 777, 9001, { toShipId: 900, setContext: true }]) &&
  /Gladius to Carrack, \$15/.test(cart.anyAdded) &&
  JSON.stringify(cart.anyAddCall) === JSON.stringify(['add', 777, 900, 9001, {}])
    ? ok('Any Ship: 30 of 35 shown, search finds one, priced on pick, added from a ship not owned')
    : fail(`any ship: ${JSON.stringify(cart)}`);
  /Cart Already Busy.*holds a buy-back/.test(cart.busy) && cart.busyLink === 'Open RSI Cart'
    ? ok('cart busy: Cart Already Busy with Open RSI Cart')
    : fail(`cart busy: ${JSON.stringify(cart)}`);
  /Buy-Back Price\s*\$15 from RSI just now/.test(cart.bbRows) &&
  /No Buy-Back Token right now: pay with cash, or wait for the next one \(\w{3} \d+\)\./.test(
    cart.bbRows,
  ) &&
  /Buy-backs check out alone: one per cart, nothing else in it\./.test(cart.bbRows) &&
  /Buy-back: Pulse to Carrack, \$15\. Check it out before you add anything else\./.test(
    cart.bbAdded,
  ) &&
  JSON.stringify(cart.bbCall) ===
    JSON.stringify(['add', 101, 900, 9001, { pledgeId: Number(cart.bbId) }]) &&
  /RSI Didn't Add It\s*RSI won't sell this buy-back upgrade any more \(ship values changed\)\./.test(
    cart.bbInvalid,
  ) &&
  cart.bbNoIds &&
  /RSI No Longer Sells This One Back\s*It's retired and RSI closed its buy-back\./.test(
    cart.bbRetired,
  ) &&
  /Add to RSI Cart/.test(cart.bbRetiredBefore) &&
  !/No Longer Sells/.test(cart.bbRetiredBefore)
    ? ok(
        'buy-back upgrade: RSI price, Add to RSI Cart with its pledge; none without ids; retired keeps it',
      )
    : fail(`buy-back cart: ${JSON.stringify(cart)}`);

  console.log('Wishlist, spending, events');
  const wse = await page.evaluate(async () => {
    openShipModal('Carrack');
    const btn = document.querySelector('[data-wish-toggle]');
    const before = btn.textContent;
    btn.click();
    const after = btn.textContent;
    document.querySelector('#modal-close').click();
    location.hash = '#store';
    await new Promise((r) => setTimeout(r, 400));
    const wish = document.querySelector('#wishlist').textContent;
    const tick = () => new Promise((r) => setTimeout(r, 50));
    document.querySelector('[data-wish-remove]')?.click();
    await tick();
    const undoBar = document.querySelector('#wish-undo');
    const undoShown = !undoBar.hidden && /Removed Carrack/.test(undoBar.textContent);
    undoBar.querySelector('[data-wish-undo]').click();
    await tick();
    const restored =
      state.wishlist.length === 1 &&
      undoBar.hidden &&
      /Carrack/.test(document.querySelector('#wishlist').textContent);
    document.querySelector('[data-wish-remove]')?.click();
    await tick();
    const cleared = !state.wishlist.length && undoShown && restored;
    setStatsTab('spending');
    location.hash = '#stats';
    await new Promise((r) => setTimeout(r, 400));
    const spend = document.querySelector('#stats-body').textContent;
    const bars = document.querySelectorAll('#stats-body .bar-row').length;
    location.hash = '#home';
    await new Promise((r) => setTimeout(r, 400));
    return {
      before,
      after,
      wish: /Carrack/.test(wish),
      cleared,
      spend: /pledged in total/.test(spend),
      bars,
    };
  });
  wse.before === 'Add to Wishlist' &&
  wse.after === 'Remove from Wishlist' &&
  wse.wish &&
  wse.cleared
    ? ok('wishlist: add from the ship window, listed on Store, remove with Undo')
    : fail(`wishlist: ${JSON.stringify(wse)}`);
  wse.spend && wse.bars >= 3
    ? ok(`spending tab: ${wse.bars} years`)
    : fail(`spending: ${JSON.stringify(wse)}`);

  // Top bar (ui/topbar, Svelte: it redraws a tick after a change). The page link is
  // marked; unticking a source reads "Scan Custom" (remembered) and keeps the ▾ menu
  // open; the scan's progress shows on the button and in the menu; Streamer Mode puts
  // a badge on the portrait; a waiting update puts a dot on it and a line in the menu.
  console.log('Top bar');
  await go('#inventory');
  const bar = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 50));
    const btn = document.querySelector('#scan-home');
    const label = () => btn.querySelector('.scan-label').textContent;
    const r = { active: document.querySelector('#nav a.active')?.dataset.view };
    document.querySelector('#scan-menu-btn').click();
    document.querySelector('.scan-src[value="store"]').click();
    await tick();
    r.stillOpen = !document.querySelector('#scan-menu').hidden;
    r.custom = label();
    r.saved = (await chrome.storage.local.get('scanSources')).scanSources.join(',');
    document.querySelector('[data-scan-all]').click();
    await tick();
    r.all = label();
    document.body.click();
    r.closed = document.querySelector('#scan-menu').hidden;
    scanProgress.i = 1;
    scanProgress.n = 4;
    setScanning('buy-backs… 200');
    scanDetail('Buy-backs · page 2 · 200 items');
    await tick();
    r.progress = {
      label: label(),
      fill: btn.querySelector('.scan-fill').style.width,
      title: btn.title,
      line: document.querySelector('#scan-menu-progress').textContent,
      bar: btn.classList.contains('scanning'),
    };
    scanDetail('');
    setScanning('');
    await tick();
    r.idle = label() === 'Scan All' && !btn.classList.contains('scanning');
    await OHApp.top.setStreamer(true);
    await tick();
    r.badge =
      !document.querySelector('#stream-dot').hidden &&
      /Streamer Mode is on/.test(document.querySelector('#settings-btn').title) &&
      document.querySelector('#streamer-toggle').checked;
    await OHApp.top.setStreamer(false);
    await tick();
    r.badgeOff = document.querySelector('#stream-dot').hidden;
    showUpdateBanner('99.0.0');
    await tick();
    r.update =
      !document.querySelector('#upd-dot').hidden &&
      document.querySelector('#menu-upd-text').textContent === 'Update ready: 99.0.0';
    topBar.update = null;
    homeUpdated();
    await tick();
    return r;
  });
  bar.active === 'inventory' &&
  bar.stillOpen &&
  bar.custom === 'Scan Custom' &&
  bar.saved === 'hangar,buybacks,referrals' &&
  bar.all === 'Scan All' &&
  bar.closed
    ? ok('top bar: page marked; Scan Custom once a source is unticked (remembered), Select All')
    : fail(`top bar scan menu: ${JSON.stringify(bar)}`);
  bar.progress.label === 'Scanning 2/4' &&
  bar.progress.fill === '25%' &&
  bar.progress.title === 'Buy-backs · page 2 · 200 items' &&
  bar.progress.line === 'Scanning: Buy-backs · page 2 · 200 items' &&
  bar.progress.bar &&
  bar.idle
    ? ok('top bar: Scan fills with the progress, the ▾ menu says what it is on, then Scan All')
    : fail(`top bar scan progress: ${JSON.stringify(bar)}`);
  bar.badge && bar.badgeOff && bar.update
    ? ok('top bar: Streamer Mode badge on the portrait; update dot and "Update ready" line')
    : fail(`top bar portrait: ${JSON.stringify(bar)}`);

  // Top Bar Option A, More Menu (owner, 2026-10-06; #260): Home, Inventory, Buy-Backs
  // and Store in the bar, Stats, Org Fleet and Referrals under More ▾ (shut on load;
  // More lights up and marks the page when you're on one; Escape and a click away
  // close it, focus back on More). Search is an icon that opens the field over the
  // page links on a click or /. The Game Status pill is the dot and the version. One
  // row at 1440, 1100 and 800, nothing scrolling sideways; under 900px the logo drops
  // its word and Scan All its words.
  const more = await page.evaluate(async () => {
    const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
    const $ = (sel) => document.querySelector(sel);
    const btn = $('#more-btn');
    const r = {
      links: [...document.querySelectorAll('#nav > a')].map((a) => a.textContent.trim()),
      shut: $('#more-menu').hidden && btn.getAttribute('aria-expanded') === 'false',
      notActive: !btn.classList.contains('active'),
      pill: $('#gs-pill .gs-txt').textContent.trim(),
      pillTip: $('#gs-pill').title,
    };
    btn.click();
    await tick();
    r.items = [...$('#more-menu').querySelectorAll('a')].map((a) => a.textContent.trim());
    r.open = !$('#more-menu').hidden && btn.getAttribute('aria-expanded') === 'true';
    r.focusIn = $('#more-menu').contains(document.activeElement);
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    r.arrow = document.activeElement.textContent.trim();
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await tick();
    r.escShut = $('#more-menu').hidden && document.activeElement === btn;
    btn.click();
    await tick();
    document.body.click();
    await tick();
    r.outsideShut = $('#more-menu').hidden;
    btn.click();
    await tick();
    [...$('#more-menu').querySelectorAll('a')].find((a) => a.dataset.view === 'referrals').click();
    await tick(400);
    r.onReferrals = location.hash === '#referrals' && $('#more-menu').hidden;
    r.moreActive = btn.classList.contains('active') && /Referrals/.test(btn.title);
    r.noBarActive = !document.querySelector('#nav > a.active');
    btn.click();
    await tick();
    r.marked = [...$('#more-menu').querySelectorAll('a[aria-current="page"]')].map((a) =>
      a.textContent.trim(),
    );
    // Its icons come through use:safeHTML (src/safe-html.js): drawn as SVG, not text.
    r.icons = [...$('#more-menu').querySelectorAll('svg')].map(
      (svg) => svg.children.length > 0 && [...svg.children].every((c) => c instanceof SVGElement),
    );
    document.body.click();
    await tick();
    // Search: shut, the field is out of sight; / opens it with focus in the box.
    const wrap = $('.tb-search');
    r.searchShut = !wrap.classList.contains('open') && $('#gsearch-top').tabIndex === -1;
    document.body.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
    await tick();
    r.slashOpens =
      wrap.classList.contains('open') &&
      document.activeElement === $('#gsearch-top') &&
      $('#gsearch-top').getBoundingClientRect().width > 200;
    $('#gsearch-top').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();
    r.escCloses =
      !wrap.classList.contains('open') && document.activeElement === $('#top-search-btn');
    $('#top-search-btn').click();
    await tick();
    r.iconOpens = wrap.classList.contains('open') && document.activeElement === $('#gsearch-top');
    document.body.click();
    $('#gsearch-top').blur();
    await tick();
    r.clickAwayCloses = !wrap.classList.contains('open');
    location.hash = '#inventory';
    await tick(300);
    return r;
  });
  more.links.join(',') === 'Home,Inventory,Buy-Backs,Store' &&
  more.shut &&
  more.notActive &&
  more.items.join(',') === 'Stats,Org Fleet,Referrals' &&
  more.open &&
  more.focusIn &&
  more.arrow === 'Org Fleet' &&
  more.escShut &&
  more.outsideShut &&
  more.onReferrals &&
  more.moreActive &&
  more.noBarActive &&
  more.marked.join(',') === 'Referrals' &&
  more.icons.length === 3 &&
  more.icons.every(Boolean)
    ? ok(
        'top bar: four pages in the bar, More ▾ for Stats, Org Fleet and Referrals (icons drawn), marks the page you are on',
      )
    : fail(`top bar More menu: ${JSON.stringify(more)}`);
  more.searchShut && more.slashOpens && more.escCloses && more.iconOpens && more.clickAwayCloses
    ? ok(
        'top bar: search icon opens the field over the links (click or /), Escape and a click away close it',
      )
    : fail(`top bar search: ${JSON.stringify(more)}`);
  /^\d+\.\d+/.test(more.pill) && /LIVE \d/.test(more.pillTip)
    ? ok(`top bar: Game Status pill is compact ("${more.pill}", LIVE on hover)`)
    : fail(`top bar pill: ${JSON.stringify(more)}`);
  const rows = {};
  for (const w of [1440, 1100, 800]) {
    await page.setViewport({ width: w, height: 900 });
    await new Promise((r) => setTimeout(r, 250));
    rows[w] = await page.evaluate(() => {
      const h = document.querySelector('.wrap > header');
      const tops = [...h.querySelectorAll('.brand, #nav > a, #more-btn, .hdr-prefs > *')]
        .filter((el) => el.getClientRects().length)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return Math.round(r.top + r.height / 2);
        });
      const scan = document.querySelector('#scan-home');
      return {
        oneRow: Math.max(...tops) - Math.min(...tops) <= 4,
        over: document.documentElement.scrollWidth - innerWidth,
        word: getComputedStyle(h.querySelector('.brand h1')).display !== 'none',
        scanWords: getComputedStyle(scan.querySelector('.sl-word')).display !== 'none',
        scanName: scan.getAttribute('aria-label'),
      };
    });
  }
  await page.setViewport({ width: 1280, height: 900 });
  [1440, 1100, 800].every((w) => rows[w].oneRow && rows[w].over <= 0) &&
  rows[1440].word &&
  rows[1100].scanWords &&
  !rows[800].word &&
  !rows[800].scanWords &&
  rows[800].scanName === 'Scan All'
    ? ok('top bar: one row at 1440, 1100 and 800; under 900px the logo and Scan All fold to icons')
    : fail(`top bar rows: ${JSON.stringify(rows)}`);

  // Keyboard (#200): cards open with Enter and Space, the pop-up keeps and returns
  // focus, chips keep focus when they redraw, menus close on Escape.
  // Scan report (owner sign-off, 2026-10-04): a scan that ends with a problem opens a
  // report under the Scan button on any page, and Home has no line of text for it.
  // Signed out of RSI, the scan reads and saves nothing.
  console.log('Scan report');
  await go('#inventory');
  const rep = await page.evaluate(async () => {
    const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
    const keep = { acct: OH.getAccount, scan: OH.scanSource, ref: OH.getReferral };
    const panel = () => document.querySelector('#scan-report');
    const btn = document.querySelector('#scan-home');
    const r = { before: { items: state.items.length, bbs: state.buybacks.length } };
    let asked = 0;
    try {
      OH.getAccount = async () => ({ loggedIn: false, fetchedAt: Date.now() });
      OH.scanSource = async () => (asked++, { ok: true, items: [], scannedAt: Date.now() });
      OH.getReferral = async () => (asked++, { ok: false, error: 'Not signed in to RSI.' });
      await runScan({ store: false });
      await wait();
      r.out = {
        asked,
        kept: state.items.length === r.before.items && state.buybacks.length === r.before.bbs,
        open: !!panel() && !panel().hidden,
        title: panel()?.querySelector('h3')?.textContent,
        sub: panel()?.querySelector('.sr-titles p')?.textContent,
        noLog: !panel()?.querySelector('#sr-send'),
        login: !!panel()?.querySelector('a[href*="robertsspaceindustries.com/connect"]'),
        label: btn.textContent.trim(),
        homeLine: document.querySelector('#status').textContent,
      };
      panel().querySelector('.sr-x').click();
      await wait(60);
      r.closed = panel().hidden;
      btn.click();
      await wait(60);
      r.reopened = !panel().hidden;
      document.body.click();
      await wait(60);

      // A good buy-back scan reads the never-read packs by itself afterwards (owner,
      // 2026-10-06), and only those.
      {
        const keepFetch = OH.fetchBuybackDetails;
        let asked = null;
        OH.fetchBuybackDetails = async (ids) => ((asked = ids), { done: ids.length });
        OH.scanSource = async (id) =>
          id === 'buybacks'
            ? { ok: true, items: state.buybacks, scannedAt: Date.now() }
            : { ok: true, items: state.items, scannedAt: Date.now(), unchanged: true };
        OH.getReferral = async () => ({ ok: true, referral: state.referral });
        OH.getAccount = keep.acct;
        await runScan({ store: false });
        await wait(150);
        OH.fetchBuybackDetails = keepFetch;
        const want = state.buybacks
          .filter(
            (b) =>
              !b.isCCU &&
              (!state.bbDetails[b.id] || state.bbDetails[b.id].partial) &&
              /^pack(age)?$/.test(b.kind),
          )
          .map((b) => String(b.id));
        r.packs = {
          asked: asked && asked.length,
          want: want.length,
          same: !!asked && asked.every((id) => want.includes(id)),
        };
        topBar.report = null;
      }

      // A buy-back scan that saves a new token count shows it on Home's wallet and the
      // Buy-Backs header straight away, no reload (#587).
      {
        const keepFetch = OH.fetchBuybackDetails;
        const keepLoad = OH.loadSource;
        const keepTokens = state.bbTokens;
        const shown = () =>
          [...document.querySelectorAll('#cc-account .bal-lbl')].find(
            (x) => x.textContent === 'Buy-Back Tokens',
          )?.nextElementSibling?.textContent;
        try {
          state.bbTokens = null;
          homeUpdated();
          await wait();
          OH.fetchBuybackDetails = async (ids) => ({ done: ids.length });
          OH.scanSource = async (id) =>
            id === 'buybacks'
              ? { ok: true, items: state.buybacks, scannedAt: Date.now() }
              : { ok: true, items: state.items, scannedAt: Date.now(), unchanged: true };
          OH.loadSource = async (id) =>
            id === 'buybacks'
              ? { items: state.buybacks, scannedAt: Date.now(), meta: { tokens: 7 } }
              : keepLoad(id);
          const before = shown();
          await runScan({ hangar: false, referrals: false, store: false });
          await wait(150);
          r.tokens = { before, home: shown(), header: OHApp.bb.summary().tokens };
        } finally {
          OH.fetchBuybackDetails = keepFetch;
          OH.loadSource = keepLoad;
          state.bbTokens = keepTokens;
          topBar.report = null;
          homeUpdated();
        }
      }

      // A pack melted since the last hangar scan is filled from your hangar history:
      // no RSI request, "From your hangar history" in its window, and the automatic
      // read skips it. That read takes 30 packs per scan at most.
      {
        const keepFetch = OH.fetchBuybackDetails;
        const keepWinFetch = window.fetch;
        const keepBbs = state.buybacks;
        const P = '990000001';
        let asked = null;
        const rsi = [];
        try {
          OH.fetchBuybackDetails = async (ids) => ((asked = ids), { done: ids.length });
          window.fetch = (u, init) => {
            if (/\/pledge\/buyback\//.test(String(u))) rsi.push(String(u));
            return keepWinFetch(u, init);
          };
          await chrome.storage.local.set({
            pledgeArchive: {
              [P]: {
                id: P,
                name: 'Package - Smoke Starter Pack',
                value: 45,
                currency: 'USD',
                contents: [
                  { kind: 'Ship', label: 'Aurora MR', image: null },
                  { kind: 'Ship', label: 'Mustang Alpha', image: null },
                  { kind: 'Insurance', label: '6 Month Insurance', image: null },
                ],
                insurance: '6M',
                kind: 'ship',
                goneAt: Date.now(),
              },
            },
          });
          const pack = (id, name) => ({
            id,
            name,
            kind: 'package',
            date: '',
            contains: '',
            href: '',
            isCCU: false,
            ccu: null,
          });
          const list = [
            ...keepBbs,
            pack(P, 'Package - Smoke Starter Pack'),
            ...Array.from({ length: 35 }, (_, i) =>
              pack(String(990000100 + i), `Package - Smoke Pack ${i}`),
            ),
          ];
          OH.scanSource = async (id) =>
            id === 'buybacks'
              ? { ok: true, items: list, scannedAt: Date.now() }
              : { ok: true, items: state.items, scannedAt: Date.now(), unchanged: true };
          await runScan({ store: false });
          await wait(150);
          const d = state.bbDetails[P];
          openDetail({ kind: 'bb', item: state.buybacks.find((b) => String(b.id) === P) });
          await wait(150);
          r.hist = {
            src: d && d.src,
            ships: d && d.ships.length,
            price: d && d.price,
            note: document.querySelector('#bbd-source')?.textContent.trim(),
            loading: !!document.querySelector('#bbd-modal-loading'),
            asked: asked && asked.length,
            skipped: !!asked && !asked.includes(P),
          };
          document.querySelector('#modal-close')?.click();
          await wait(60);
          r.hist.rsi = rsi.length;
        } finally {
          OH.fetchBuybackDetails = keepFetch;
          window.fetch = keepWinFetch;
          state.buybacks = keepBbs;
          await OH.pruneBuybackDetails(keepBbs.map((b) => String(b.id)));
          state.bbDetails = { ...(await OH.getBuybackDetails()) };
          await chrome.storage.local.remove('pledgeArchive');
          topBar.report = null;
        }
      }

      // Part of it failed: one row per source, the failed one marked.
      OH.getAccount = keep.acct;
      OH.scanSource = async (id) =>
        id === 'hangar'
          ? { ok: true, items: state.items, scannedAt: Date.now(), unchanged: true }
          : {
              ok: false,
              error: 'RSI stopped responding at page 8, so we kept your previous scan.',
            };
      OH.getReferral = async () => ({ ok: true, referral: state.referral });
      await runScan({ store: false });
      await wait();
      r.part = {
        open: !panel().hidden,
        title: panel().querySelector('h3').textContent,
        rows: [...panel().querySelectorAll('.sr-rows li')].map(
          (li) => `${li.querySelector('.sr-src').textContent}:${li.classList.contains('bad')}`,
        ),
        actions: [...panel().querySelectorAll('.sr-btn')].map((b) =>
          b.textContent.replace(/\s+/g, ' ').trim(),
        ),
        hint: panel().querySelector('.sr-hint')?.textContent.replace(/\s+/g, ' ').trim(),
      };
      // The problem card's Send Flight Log (#315): copies the log, then opens
      // #bug-reports on Discord in a new tab, and says to paste it there.
      const keepOpen = window.open;
      const keepWrite = navigator.clipboard.writeText;
      let copiedText = '';
      const opened = [];
      window.open = (...args) => (opened.push(args), null);
      navigator.clipboard.writeText = async (t) => {
        copiedText = t;
      };
      try {
        panel().querySelector('#sr-send').click();
        await wait();
      } finally {
        window.open = keepOpen;
        navigator.clipboard.writeText = keepWrite;
      }
      r.send = {
        log: /^```\nOpen Hangar flight log/.test(copiedText),
        opened: opened.map((o) => o[0]),
        said: panel().querySelector('.sr-hint')?.textContent.trim(),
        open: !panel().hidden,
      };
    } finally {
      Object.assign(OH, { getAccount: keep.acct, scanSource: keep.scan, getReferral: keep.ref });
      topBar.report = null;
      setScanning(''); // the button's "done" moment, over now
      document.body.click();
      await wait();
    }
    r.cleared = !document.querySelector('#scan-report') && !/Rough/.test(btn.textContent);
    return r;
  });
  rep.packs &&
  (rep.packs.want === 0
    ? rep.packs.asked === null || rep.packs.asked === 0
    : rep.packs.asked === Math.min(rep.packs.want, 30) && rep.packs.same) &&
  rep.out &&
  rep.out.asked === 0 &&
  rep.out.kept &&
  rep.out.open &&
  rep.out.title === 'Hangar Doors Are Locked' &&
  /Log in, come back and hit Scan All\. Mind the elevators\.$/.test(rep.out.sub) &&
  rep.out.noLog &&
  rep.out.login &&
  /Rough Landing/.test(rep.out.label) &&
  !rep.out.homeLine
    ? ok('signed out: the scan reads nothing, keeps your hangar, and the report says to log in')
    : fail(`signed-out scan report: ${JSON.stringify(rep)}`);
  rep.tokens && rep.tokens.before === '—' && rep.tokens.home === '7' && rep.tokens.header === 7
    ? ok('buy-back tokens: a scan that saves a new count shows it without a reload')
    : fail(`buy-back tokens after a scan: ${JSON.stringify(rep.tokens)}`);
  rep.hist &&
  rep.hist.src === 'history' &&
  rep.hist.ships === 2 &&
  rep.hist.price === 45 &&
  rep.hist.note === 'From your hangar history' &&
  !rep.hist.loading &&
  rep.hist.rsi === 0 &&
  rep.hist.skipped &&
  rep.hist.asked === 30
    ? ok(
        'buy-backs: a melted pack shows its contents from your hangar history, no RSI read; 30 packs per scan',
      )
    : fail(`buy-backs from hangar history: ${JSON.stringify(rep.hist)}`);
  rep.closed && rep.reopened
    ? ok('scan report: ✕ closes it, Rough Landing opens it again')
    : fail(`scan report close/reopen: ${JSON.stringify(rep)}`);
  rep.part &&
  rep.part.open &&
  rep.part.title === 'Rough Landing' &&
  rep.part.rows.join() === 'Hangar:false,Buy-Backs:true,Referrals:false' &&
  rep.part.actions.join() === 'Send Flight Log (opens Discord),Scan Again,Report on GitHub' &&
  /Nothing is sent until you submit it/.test(rep.part.hint) &&
  rep.cleared
    ? ok('scan report: one row per source with the failed one marked, and its buttons')
    : fail(`partial scan report: ${JSON.stringify(rep)}`);
  rep.send &&
  rep.send.log &&
  rep.send.opened.join() === 'https://discord.gg/pxJ6PzQe7z' &&
  rep.send.said === 'Flight log copied. Paste it in #bug-reports.' &&
  rep.send.open
    ? ok('problem card: Send Flight Log copies the log and opens #bug-reports on Discord')
    : fail(`send flight log: ${JSON.stringify(rep.send)}`);

  // Buy-back details: one batch at a time, quiet after a scan while an earlier hold is
  // on, and the status says why and how long (hours for a long hold).
  const bbd = await page.evaluate(async () => {
    const keepFetch = OH.fetchBuybackDetails;
    const keepBbs = state.buybacks;
    const r = {};
    try {
      state.buybacks = [
        {
          id: '990000201',
          name: 'Package - Smoke Pack',
          kind: 'package',
          date: '',
          contains: '',
          href: '',
          isCCU: false,
          ccu: null,
        },
      ];
      let calls = 0;
      let release;
      OH.fetchBuybackDetails = () => (calls++, new Promise((res) => (release = res)));
      const first = loadBuybackDetails({ packsOnly: true });
      await loadBuybackDetails({ packsOnly: true }); // a second while the first reads
      r.oneLane = calls === 1;
      release({ done: 1, errors: 0, total: 1 });
      await first;
      const say = async (res, opts) => {
        setStatus('');
        OH.fetchBuybackDetails = async () => res;
        await loadBuybackDetails({ packsOnly: true, ...opts });
        return { text: statusEl.textContent, error: statusEl.classList.contains('error') };
      };
      const hold = { errors: 0, total: 5, rateLimited: true };
      const soon = Date.now() + 10 * 60e3 - 5e3;
      const late = Date.now() + 6 * 3600e3 - 5e3;
      const held = { ...hold, done: 0, held: true };
      r.autoHeld = await say({ ...held, retryAt: soon }, { max: 30, auto: true });
      r.held = await say({ ...held, retryAt: late });
      r.busy = await say({ ...hold, done: 2, retryAt: soon, busy: true });
      r.slow = await say({ ...hold, done: 1, retryAt: late });
    } finally {
      OH.fetchBuybackDetails = keepFetch;
      state.buybacks = keepBbs;
      state.bbDetails = { ...(await OH.getBuybackDetails()) };
      setStatus('');
    }
    return r;
  });
  const single = 'Opening a single buy-back still works.';
  bbd.oneLane &&
  bbd.autoHeld.text === '' &&
  bbd.held.text === `Buy-back details are on an R&R stop for about 6 hours more. ${single}` &&
  !bbd.held.error &&
  bbd.busy.text ===
    `RSI is busy right now, so we stopped after 2 pages (kept). Try again in about 10 min. ${single}` &&
  !bbd.busy.error &&
  bbd.slow.text.startsWith(
    `RSI asked us to slow down, so we stopped after 1 page (kept). Give it about 6 hours to cool off. ${single}`,
  ) &&
  bbd.slow.error
    ? ok(
        'buy-back details: one batch at a time, quiet after a scan while held, says why and how long',
      )
    : fail(`buy-back details status: ${JSON.stringify(bbd)}`);

  // Your menu: Clear Data (red) asks once in place; Keep Data backs out with nothing
  // cleared and the menu still open.
  const ask = await page.evaluate(async () => {
    const tick = () => new Promise((r) => setTimeout(r, 60));
    const items = state.items.length;
    document.querySelector('#settings-btn').click();
    await tick();
    document.querySelector('#clear-home').click();
    await tick();
    const box = document.querySelector('#settings-menu .you-confirm.danger');
    const r = {
      asked: /Clear This Account's Data\?/.test(box?.textContent || ''),
      open: !document.querySelector('#settings-menu').hidden,
    };
    [...box.querySelectorAll('button')].find((b) => /Keep Data/.test(b.textContent)).click();
    await tick();
    r.back = !!document.querySelector('#clear-home') && !document.querySelector('.you-confirm');
    r.kept = state.items.length === items && items > 0;
    document.dispatchEvent(new CustomEvent('oh:close-menus'));
    return r;
  });
  ask.asked && ask.open && ask.back && ask.kept
    ? ok('your menu: Clear Data asks first, Keep Data clears nothing')
    : fail(`clear data confirm: ${JSON.stringify(ask)}`);

  console.log('Keyboard');
  await go('#inventory');
  await page.click('#layout [data-layout="gallery"]');
  const active = () =>
    page.evaluate(() => {
      const a = document.activeElement;
      return {
        id: a.id,
        card: a.classList.contains('card') ? a.dataset.id : null,
        chip: a.dataset.type || null,
        inModal: !!a.closest('#item-modal'),
        inMenu: !!a.closest('#settings-menu'),
        ring: getComputedStyle(a).outlineStyle,
      };
    });
  const modalOpen = () => page.$eval('#item-modal', (m) => !m.hidden);
  // The pop-up's picture comes from RSI or the wiki; offline neither answers, so
  // give the first card's item a local picture to fall back on (a real RSI image).
  await page.evaluate(() => {
    const id = document.querySelector('.card[data-id]').dataset.id;
    const item = state.items.find((x) => String(x.id) === id);
    if (item && !item.image) item.image = `${location.origin}/icons/icon128.png`;
  });
  await page.focus('.card[data-id]');
  const cardId = (await active()).card;
  await page.keyboard.press('Enter');
  const afterEnter = { open: await modalOpen(), ...(await active()) };
  for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
  const trapped = (await active()).inModal;
  await page.keyboard.press('Escape');
  const back = { open: await modalOpen(), ...(await active()) };
  afterEnter.open &&
  afterEnter.id === 'modal-close' &&
  trapped &&
  !back.open &&
  back.card === cardId
    ? ok('card opens with Enter, focus stays in the pop-up, Escape returns to the card')
    : fail(`card keyboard: ${JSON.stringify({ afterEnter, trapped, back })}`);
  back.ring === 'solid' ? ok('focused card shows a focus ring') : fail(`no ring: ${back.ring}`);
  await page.keyboard.press('Space');
  await new Promise((r) => setTimeout(r, 100));
  (await modalOpen())
    ? ok('Space opens the card and the pop-up stays open')
    : fail('Space did not open (or instantly closed) the pop-up');
  // Full-size picture (#299): the pop-up's picture opens the viewer, Escape closes
  // only the viewer and focus goes back to the picture.
  const picBtn = await page.waitForSelector('#modal-body .modal-img-btn', { timeout: 10000 });
  await picBtn.focus();
  await page.keyboard.press('Enter');
  const lb = () =>
    page.evaluate(() => ({
      open: !document.getElementById('lightbox').hidden,
      onClose: document.activeElement.id === 'lightbox-close',
      onPic: document.activeElement.classList.contains('modal-img-btn'),
      alt: document.getElementById('lightbox-img').alt,
    }));
  const lbOpen = await lb();
  await page.keyboard.press('Tab');
  const lbTrapped = (await lb()).onClose;
  await page.keyboard.press('Escape');
  const lbBack = { ...(await lb()), modal: await modalOpen() };
  lbOpen.open &&
  lbOpen.onClose &&
  lbOpen.alt &&
  lbTrapped &&
  !lbBack.open &&
  lbBack.modal &&
  lbBack.onPic
    ? ok('picture opens full size, Escape closes just the viewer and returns to the picture')
    : fail(`full-size viewer: ${JSON.stringify({ lbOpen, lbTrapped, lbBack })}`);
  await page.keyboard.press('Escape');
  await page.focus('.oh-fbar .oh-tp[data-type]');
  const chip = await active();
  const pressed = () =>
    page.$$eval('.oh-fbar .oh-tp[data-type][aria-pressed="true"]', (cs) => cs.length);
  const p0 = await pressed();
  await page.keyboard.press('Enter');
  const p1 = await pressed();
  const chipAfter = await active();
  await page.keyboard.press('Enter');
  p0 !== p1 && chipAfter.chip === chip.chip && (await pressed()) === p0
    ? ok('filter type pill toggles with Enter and keeps focus after redrawing')
    : fail(`chip keyboard: ${JSON.stringify({ p0, p1, chip, chipAfter })}`);
  await page.focus('#settings-btn');
  await page.keyboard.press('Enter');
  const inMenu = (await active()).inMenu;
  await page.keyboard.press('Escape');
  const menuBack = await active();
  const menuHidden = await page.$eval('#settings-menu', (m) => m.hidden);
  inMenu && menuHidden && menuBack.id === 'settings-btn'
    ? ok('gear menu: focus moves in, Escape closes it and returns to the gear')
    : fail(`gear menu keyboard: ${JSON.stringify({ inMenu, menuHidden, menuBack })}`);

  for (const view of ['referrals', 'developers']) {
    console.log(view[0].toUpperCase() + view.slice(1));
    await go('#' + view);
    const len = await page.$eval(`#view-${view}`, (e) => e.textContent.trim().length);
    len > 100 ? ok('renders') : fail(`${view} view looks empty`);
  }

  // The toolbar popup (the connector build, src/popup.html; the owner's 0.4.0 mockups,
  // 2026-10-14): the header (version, the scan's age, the bell), the three tabs and
  // their keys, the Hangar tab, Scan asking the background (a tab that scans, or the
  // background scanning unseen with the progress and report it shares), the states
  // (first scan, signed out, stopped), Settings, the Wishlist's Connect, the connected
  // state, light mode, 375 px and a phone.
  console.log('Popup');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // The page's clock (demo-clock.js): each load starts at the demo moment again.
  const T0 = Date.parse('2026-10-01T15:00:00Z');
  const pageNow = () => page.evaluate(() => Date.now());
  // The popup with storage seeded first (scripts/screenshots/demo-connector.js): each
  // load starts from the demo hangar again.
  // `seed.__tab`: the tab to click once open (every popup opens on Hangar).
  const popAt = async (seed = {}, wait = '#pp-age') => {
    const hook = await page.evaluateOnNewDocument((s) => Object.assign(window, s), seed);
    await page.goto('about:blank');
    await page.goto(URL0 + 'popup.html', { waitUntil: 'networkidle0' });
    await page.removeScriptToEvaluateOnNewDocument(hook.identifier);
    if (seed.__tab) {
      await page.waitForSelector(`#pp-tab-${seed.__tab}`);
      await page.click(`#pp-tab-${seed.__tab}`);
    }
    await page.waitForSelector(wait);
    await sleep(250);
  };
  // A write from elsewhere (the background, a scan): set, or removed for no newValue. The
  // demo storage tells the page's listeners itself, as the browser does.
  const told = (changes, area = 'local') =>
    page.evaluate(
      async (c, a) => {
        const gone = Object.keys(c).filter((k) => c[k].newValue === undefined);
        const vals = Object.fromEntries(
          Object.entries(c)
            .filter(([k]) => !gone.includes(k))
            .map(([k, v]) => [k, v.newValue]),
        );
        if (Object.keys(vals).length) await chrome.storage[a].set(vals);
        if (gone.length) await chrome.storage[a].remove(gone);
        await new Promise((r) => setTimeout(r, 300));
      },
      changes,
      area,
    );
  // The Wishlist's requests are the demo's to answer (demo-connector.js): none reaches the
  // internet.
  const ppAsked = [];
  const ppAsk = (req) => {
    if (/\/api\/v1\/wishlist/.test(req.url())) ppAsked.push(req.url());
  };
  page.on('request', ppAsk);
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const demoAccount = {
    loggedIn: true,
    nickname: 'Demo_Citizen',
    displayname: 'Demo Citizen',
    credits: {
      store: { value: 4250, currency: 'USD' },
      uec: { value: 1234567 },
      rec: { value: 90000 },
    },
  };
  const signedIn = {
    __demoAccount: demoAccount,
    __demoAvatar: { nickname: 'Demo_Citizen', src: PNG, at: T0 },
  };
  await page.setViewport({ width: 360, height: 600 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await popAt(signedIn, '#pp-value');
  await page.waitForFunction(() => /\$\d/.test(document.getElementById('pp-value')?.textContent));
  const pop = await page.evaluate(() => {
    const css = getComputedStyle(document.querySelector('.pp'));
    return {
      label: document.querySelector('.pp-value .pp-lbl').textContent,
      value: document.getElementById('pp-value').textContent,
      ver: !!document.getElementById('pp-ver'),
      age: document.getElementById('pp-age').textContent.trim(),
      fresh: document.getElementById('pp-age').classList.contains('fresh'),
      handle: document.getElementById('pp-handle').textContent,
      face: document.querySelector('.pp-face img')?.getAttribute('src') || '',
      credit: document.getElementById('pp-credit')?.textContent.replace(/\s+/g, ' ') || '',
      tokens: document.getElementById('pp-tokens')?.textContent.replace(/\s+/g, ' ') || '',
      uec: document.getElementById('pp-uec')?.textContent.replace(/\s+/g, ' ') || '',
      rec: document.getElementById('pp-rec')?.textContent.replace(/\s+/g, ' ') || '',
      uecTitle: document.getElementById('pp-uec')?.title || '',
      uecName: document.getElementById('pp-uec')?.getAttribute('aria-label') || '',
      tiles: [...document.querySelectorAll('.pp-tile')].every(
        (t) => t.scrollWidth <= t.clientWidth,
      ),
      // One balances strip (owner, 2026-10-23): Store Credit, UEC and REC on one row in
      // that order, each label over its number, no boxes; Buy-Back Tokens a line under it.
      strip: (() => {
        const [c, u, r] = ['pp-credit', 'pp-uec', 'pp-rec'].map((id) =>
          document.getElementById(id)?.getBoundingClientRect(),
        );
        const tok = document.getElementById('pp-tokens')?.getBoundingClientRect();
        const lbl = document.querySelector('#pp-credit .pp-lbl').getBoundingClientRect();
        const num = document.querySelector('#pp-credit b').getBoundingClientRect();
        return (
          !!(c && u && r && tok) &&
          Math.abs(c.top - u.top) < 1 &&
          Math.abs(u.top - r.top) < 1 &&
          c.left < u.left &&
          u.left < r.left &&
          lbl.bottom <= num.top + 0.5 &&
          tok.top >= Math.max(c.bottom, u.bottom, r.bottom) &&
          tok.height < 24 &&
          getComputedStyle(document.getElementById('pp-credit')).borderTopWidth === '0px'
        );
      })(),
      since: document.getElementById('pp-since')?.textContent || '',
      sinceTitle: document.getElementById('pp-since')?.title || '',
      tabs: [...document.querySelectorAll('[role="tab"]')].map(
        (b) => `${b.textContent.trim()}:${b.getAttribute('aria-selected')}`,
      ),
      bell: !!document.getElementById('pp-bell'),
      scan: document.getElementById('pp-scan')?.textContent || '',
      panel: css.backgroundColor,
      ring: css.borderLeftColor,
      top: `${css.borderTopWidth} ${css.borderTopColor}`,
      radius: css.borderTopLeftRadius,
      width: Math.round(document.body.getBoundingClientRect().width),
      wide: document.documentElement.scrollWidth > 360,
      oldLink: /Open Pledges and Settings/.test(document.body.textContent),
    };
  });
  // Melt Value, as the website (owner, 2026-11-02).
  pop.label === 'Melt Value' &&
  !pop.ver &&
  /^\dh ago$/.test(pop.age) &&
  pop.fresh &&
  pop.handle === 'Demo_Citizen' &&
  pop.face === PNG &&
  /^Store Credit\s*\$42\.50$/.test(pop.credit.trim()) &&
  /^Buy-Back Tokens\s*2\s*Next refill \w+ \d+$/.test(pop.tokens.trim()) &&
  pop.uec.trim() === 'UEC1.2 M' &&
  // In full up to 999,999, as the website's wallet shows it.
  pop.rec.trim() === 'REC90,000' &&
  pop.uecTitle === '1,234,567' &&
  pop.uecName === 'UEC 1,234,567' &&
  pop.tiles &&
  pop.strip &&
  // The value's change and UEC's since the same scan (Claude chat, Words, 2026-10-25). At
  // melt the demo's pledges melt as they did, so only UEC moved; in full, so no tooltip.
  /^((Up|Down) \$[\d,.]+, )?UEC up 234,567 since \w+ \d+$/.test(pop.since) &&
  !pop.sinceTitle &&
  pop.tabs.join() === 'Hangar:true,Wishlist:false,Settings:false' &&
  !pop.bell &&
  pop.scan === 'Scan' &&
  !pop.oldLink
    ? ok(
        `header and Hangar tab: ${pop.value} for ${pop.handle} (${pop.since}), the saved portrait, ${pop.age}`,
      )
    : fail(`popup: ${JSON.stringify(pop)}`);
  pop.panel === 'rgb(20, 25, 34)' &&
  pop.ring === 'rgb(42, 49, 61)' &&
  pop.top === '2px rgb(59, 106, 237)' &&
  pop.radius === '12px' &&
  pop.width === 360 &&
  !pop.wide
    ? ok(
        'Edge B: the lifted panel, its hairline ring and the thin cobalt bar, 360 px, no sideways scroll',
      )
    : fail(`popup look: ${JSON.stringify(pop)}`);
  // Melt Value leaves out the pledges RSI won't melt (owner, 2026-12-29, the website's
  // rule: src/lib.js OH.meltUsd): the demo's starter pack is `meltable: false`, so the
  // popup's figure is the other pledges' melt, below what they all list at.
  const lockedMelt = await page.evaluate(async () => {
    const { db } = await chrome.storage.local.get('db');
    const items = db?.sources?.hangar?.items || [];
    const usd = (p) => (Number.isFinite(p.value) && (p.currency || 'USD') === 'USD' ? p.value : 0);
    const sum = (list) => Math.round(list.reduce((a, p) => a + usd(p), 0));
    return {
      shown: document.getElementById('pp-value')?.textContent,
      melt: sum(items.filter((p) => p.meltable !== false)),
      listed: sum(items),
      locked: items.filter((p) => p.meltable === false && usd(p) > 0).length,
    };
  });
  lockedMelt.locked > 0 &&
  lockedMelt.melt < lockedMelt.listed &&
  lockedMelt.shown === `$${lockedMelt.melt.toLocaleString('en-US')}`
    ? ok(
        `Melt Value leaves out ${lockedMelt.locked} pledge(s) RSI won't melt: ${lockedMelt.shown}, not $${lockedMelt.listed.toLocaleString('en-US')}`,
      )
    : fail(`melt without the unmeltable: ${JSON.stringify(lockedMelt)}`);
  // New Since Last Scan (the newSinceScan flag, off in every build for now): none while
  // it's off; on, what the demo's last scan found that the scan before didn't (its
  // referral reward: no melt value, so no price, both marks struck, the LTI chip), as the
  // website's title-only pledge card.
  const offArrived = await page.evaluate(() => !!document.querySelector('#pp-arrived'));
  const newHook = await page.evaluateOnNewDocument(() => {
    let flags;
    const OH = (window.OH = window.OH || {});
    Object.defineProperty(OH, 'flags', {
      configurable: true,
      get: () => flags,
      set: (f) => (flags = Object.freeze({ ...f, newSinceScan: true })),
    });
  });
  await popAt(signedIn, '#pp-arrived');
  await page.removeScriptToEvaluateOnNewDocument(newHook.identifier);
  const arr = await page.evaluate(() => {
    const s = document.querySelector('#pp-arrived');
    const rows = [...s.querySelectorAll('.pp-arr')];
    const r = rows[0];
    const box = (el) => el && el.getBoundingClientRect();
    return {
      head: s.querySelector('#pp-arrived-h')?.textContent,
      total: s.querySelector('#pp-arrived-total')?.textContent,
      sr: s.getAttribute('aria-label'),
      when: s.querySelector('.pp-arrwhen')?.textContent,
      rows: rows.length,
      name: r?.querySelector('.pp-arrname')?.textContent,
      melt: !!r?.querySelector('.pp-arrmelt'),
      marks: [...(r?.querySelectorAll('.pp-gm i') || [])].map((i) => `${i.className}:${i.title}`),
      chip: r?.querySelector('.pp-ins')?.textContent,
      chipW: box(r?.querySelector('.pp-ins'))?.width,
      chipRight: Math.round(box(r?.querySelector('.pp-ins'))?.right - box(r)?.right),
      oneLine:
        Math.abs(box(r.querySelector('.pp-gm')).top - box(r.querySelector('.pp-ins')).top) < 2,
      beforeNews:
        !document.querySelector('#pp-news') ||
        !!(s.compareDocumentPosition(document.querySelector('#pp-news')) & 4),
      wide: document.documentElement.scrollWidth > 360,
    };
  });
  !offArrived &&
  arr.head === 'New Since Last Scan' &&
  arr.total === '1 new · $0 melt value' &&
  arr.sr === '1 new pledge since your last scan, $0 melt value' &&
  /^Since \w+ \d+$/.test(arr.when) &&
  arr.rows === 1 &&
  arr.name === 'Aegis Gladius Dunlevy - Referral Reward' &&
  !arr.melt &&
  arr.marks.join() === 'n:Not Giftable,n:Not Meltable' &&
  arr.chip === 'LTI' &&
  arr.chipW === 56 &&
  arr.chipRight === 0 &&
  arr.oneLine &&
  arr.beforeNews &&
  !arr.wide
    ? ok(
        `New Since Last Scan: off by default; on, ${arr.total}, ${arr.name} with its marks and chip`,
      )
    : fail(`popup new since last scan: ${JSON.stringify({ offArrived, ...arr })}`);
  // A new pledge priced in UEC (invented): its row says UEC as the UEC tile counts it,
  // never "$", and neither the new total nor Melt Value counts it (OH.usdValue).
  const uecHook = await page.evaluateOnNewDocument(() => {
    let flags;
    const OH = (window.OH = window.OH || {});
    Object.defineProperty(OH, 'flags', {
      configurable: true,
      get: () => flags,
      set: (f) => (flags = Object.freeze({ ...f, newSinceScan: true })),
    });
  });
  await popAt(
    {
      ...signedIn,
      __demoPledge: {
        id: 99001,
        name: 'Hangar Decoration - Invented Plush',
        value: 5000,
        currency: 'UEC',
        kind: 'other',
        contents: [],
        giftable: false,
        meltable: false,
      },
    },
    '#pp-arrived',
  );
  await page.removeScriptToEvaluateOnNewDocument(uecHook.identifier);
  const uecRow = await page.evaluate(() => {
    const s = document.querySelector('#pp-arrived');
    const r = s.querySelector('.pp-arr');
    return {
      total: s.querySelector('#pp-arrived-total')?.textContent,
      name: r?.querySelector('.pp-arrname')?.textContent,
      melt: r?.querySelector('.pp-arrmelt')?.textContent,
      title: r?.querySelector('.pp-arrmelt')?.title,
      value: document.getElementById('pp-value')?.textContent,
    };
  });
  uecRow.total === '1 new · $0 melt value' &&
  uecRow.name === 'Hangar Decoration - Invented Plush' &&
  // In full up to 999,999, as the UEC tile and the website.
  uecRow.melt === '5,000 UEC' &&
  !uecRow.title &&
  uecRow.value === pop.value
    ? ok(`New Since Last Scan: a UEC pledge shows ${uecRow.melt}, counted in no dollar total`)
    : fail(`popup UEC pledge: ${JSON.stringify({ ...uecRow, was: pop.value })}`);
  // Numbers that fit their box (budgets: ui/popup/currency.js): the widest full figure and
  // huge ones, at 360 px. Nothing clips or scrolls, and the full figure is the tooltip.
  const fitCase = async (credits, tokens, extra = {}) => {
    await popAt(
      {
        __demoAccount: { ...demoAccount, credits },
        __demoBuybackTokens: tokens,
        ...extra,
      },
      '#pp-value',
    );
    return page.evaluate(() => {
      const fits = (el) => !!el && el.scrollWidth <= el.clientWidth;
      const get = (id) => document.getElementById(id);
      return {
        value: get('pp-value')?.textContent,
        valueTitle: get('pp-value')?.title,
        credit: get('pp-credit')?.querySelector('b')?.textContent,
        creditTitle: get('pp-credit')?.querySelector('b')?.title,
        creditName: get('pp-credit')?.getAttribute('aria-label') || '',
        uec: get('pp-uec')?.querySelector('b')?.textContent,
        rec: get('pp-rec')?.querySelector('b')?.textContent,
        recName: get('pp-rec')?.getAttribute('aria-label') || '',
        tokens: get('pp-tokens')?.querySelector('b')?.textContent,
        tokensName: get('pp-tokens')?.getAttribute('aria-label') || '',
        fits: fits(get('pp-value')) && [...document.querySelectorAll('.pp-tile b')].every(fits),
        wide: document.documentElement.scrollWidth > 360,
      };
    });
  };
  const nb = ' ';
  const wide = await fitCase(
    { store: { value: 999999 }, uec: { value: 999999 }, rec: { value: 1000000 } },
    99,
  );
  wide.credit === '$9,999.99' &&
  !wide.creditName &&
  wide.uec === '999,999' &&
  wide.rec === `1${nb}M` &&
  wide.tokens === '99' &&
  wide.fits &&
  !wide.wide
    ? ok('numbers at their widest full figure fit the cards at 360 px')
    : fail(`popup fit (widest): ${JSON.stringify(wide)}`);
  const huge = await fitCase(
    {
      store: { value: 1200000000 },
      uec: { value: 3400000000 },
      rec: { value: 99999999999 },
    },
    100,
  );
  huge.credit === `$12${nb}M` &&
  huge.creditTitle === '$12,000,000.00' &&
  huge.creditName === 'Store Credit $12,000,000.00' &&
  huge.uec === `3.4${nb}B` &&
  huge.rec === `100${nb}B` &&
  huge.recName === 'REC 99,999,999,999' &&
  huge.tokens === '99+' &&
  huge.tokensName === 'Buy-Back Tokens 100' &&
  huge.fits &&
  !huge.wide
    ? ok('huge Store Credit, UEC, REC and tokens are compact, fit at 360 px, full in the tooltip')
    : fail(`popup fit (huge): ${JSON.stringify(huge)}`);
  // Store Credit is not in Melt Value, so the nine digits come from a pledge.
  const nine = await fitCase({ store: { value: 100 } }, 1, {
    __demoPledge: { id: 9000, name: 'Hangar Decoration - Plush Gold', value: 100000000 },
  });
  nine.value === `$100${nb}M` && nine.fits && !nine.wide
    ? ok(`a nine-digit Melt Value reads ${nine.value} and fits`)
    : fail(`popup fit (nine digits): ${JSON.stringify(nine)}`);
  // The basic page's notices at the top of every tab (#698, #664): status.json's banner
  // (as plain text) and an update the browser holds, with Reload to Update; the version
  // in the header is the manifest's.
  const notices = async () => {
    await told({
      updateReady: { newValue: '9.9.9' },
      remoteStatus: {
        newValue: { at: await pageNow(), data: { banner: { message: '<b>RSI</b> changed.' } } },
      },
    });
    const read = () =>
      page.evaluate(() => ({
        update: document.getElementById('pp-update')?.textContent.replace(/\s+/g, ' ').trim(),
        reload: !!document.getElementById('pp-update-reload'),
        banner: document.getElementById('pp-banner')?.textContent.trim(),
        html: document.getElementById('pp-banner')?.innerHTML.includes('<b>'),
        warn: !!document.getElementById('pp-banner')?.classList.contains('warn'),
        tag: !!document.getElementById('pp-ver'),
        ver: document.getElementById('pp-version')?.textContent.trim() ?? null,
        manifest: 'v' + chrome.runtime.getManifest().version,
        wide: document.documentElement.scrollWidth > 360,
        // Styled, not bare divs: the card's padding and fill (once lost in a squash).
        styled: ['pp-update', 'pp-banner'].every((id) => {
          const s = getComputedStyle(document.getElementById(id));
          return parseFloat(s.paddingLeft) > 0 && s.backgroundColor !== 'rgba(0, 0, 0, 0)';
        }),
      }));
    const hangar = await read();
    await page.click('#pp-tab-settings');
    await sleep(150);
    const settings = await read();
    await page.click('#pp-tab-hangar');
    // Let in, and the banner taken down (a fresh copy without one).
    await told({ updateReady: {}, remoteStatus: { newValue: { at: await pageNow(), data: {} } } });
    const gone = await page.evaluate(
      () => !document.getElementById('pp-update') && !document.getElementById('pp-banner'),
    );
    return { hangar, settings, gone };
  };
  const nt = await notices();
  [nt.hangar, nt.settings].every(
    (n) =>
      n.update === 'Open Hangar 9.9.9 is ready. Reload to Update' &&
      n.reload &&
      n.banner === '<b>RSI</b> changed.' &&
      !n.html &&
      n.warn &&
      n.styled &&
      !n.tag &&
      !n.wide,
  ) &&
  nt.hangar.ver === null &&
  nt.settings.ver === nt.settings.manifest &&
  nt.gone
    ? ok(
        'notices: update ready and the status banner on every tab; the version under Clear Data, the manifest’s',
      )
    : fail(`popup notices: ${JSON.stringify(nt)}`);
  // The tab row: arrows move along and wrap, Home and End jump, the choice is kept.
  await page.focus('#pp-tab-hangar');
  const keyTo = async (key) => {
    await page.keyboard.press(key);
    await sleep(150);
    return page.evaluate(() => ({
      focus: document.activeElement?.id || '',
      selected: document.querySelector('[role="tab"][aria-selected="true"]')?.id || '',
      panel: document.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby') || '',
    }));
  };
  const keys = [];
  for (const k of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'End', 'Home', 'ArrowLeft'])
    keys.push(await keyTo(k));
  const kept = await page.evaluate(
    async () => (await chrome.storage.local.get('popupPrefs')).popupPrefs,
  );
  keys.map((k) => k.selected).join() ===
    'pp-tab-wishlist,pp-tab-settings,pp-tab-hangar,pp-tab-settings,pp-tab-hangar,pp-tab-settings' &&
  keys.every((k) => k.focus === k.selected && k.panel === k.selected) &&
  !('tab' in (kept || {}))
    ? ok('tabs: a tab list, arrows wrap, Home and End jump, the tab picked is not kept')
    : fail(`popup tabs: ${JSON.stringify({ keys, kept })}`);
  await popAt({ ...signedIn, __demoLocal: { popupPrefs: { tab: 'wishlist' } } }, '#pp-value');
  const reopened = await page.$eval('[role="tab"][aria-selected="true"]', (b) => b.id);
  reopened === 'pp-tab-hangar'
    ? ok('opens on Hangar, even with a tab saved by an older version')
    : fail(`popup reopened on ${reopened}`);
  await page.click('#pp-tab-wishlist');
  await page.waitForSelector('#pp-wish-connect');
  // Not connected: the Wishlist's Connect opens the extension's page for it (the
  // browser's sign-in window would close the popup).
  await page.click('#pp-wish-connect');
  const wishGo = await page.evaluate(() => ({ url: __demo.opened.at(-1), closed: __demo.closed }));
  /basic\.html#settings$/.test(wishGo.url) && wishGo.closed
    ? ok('Wishlist, not connected: Connect opens the extension page')
    : fail(`popup wishlist connect: ${JSON.stringify(wishGo)}`);

  // Settings: openhangar.space with Notifications in its box (with a built-in site, as store
  // builds have), Look, Currency and the shortcut, Saved Accounts, the Export menu and Log
  // Out of RSI, the links, Clear Data. A faked Windows platform, so the shortcut reads
  // "Alt+Shift+O" on any machine: on a real Mac the popup writes it as ⌥⇧O
  // (ui/popup/data.js isMac), which the faked-Mac check below covers.
  const winHook = await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'Win32' });
    Object.defineProperty(navigator, 'userAgentData', { get: () => ({ platform: 'Windows' }) });
  });
  await popAt(
    {
      ...signedIn,
      __tab: 'settings',
      __demoLocal: { siteUrl: 'https://app.openhangar.space' },
    },
    '#pp-settings',
  );
  await page.waitForSelector('#pp-connect');
  const set = await page.evaluate(() => ({
    text: document.getElementById('pp-settings').textContent.replace(/\s+/g, ' '),
    alertsSw: !!document.getElementById('pp-al-sw'),
    nt: !!document.getElementById('pp-nt-sw'),
    shortcut: document.getElementById('pp-shortcut')?.textContent,
    look: document.getElementById('pp-look')?.value,
    autoScan: /Daily Scan Reminder|Auto Scan Daily/.test(document.body.textContent),
    // RSI Account Logs (on in store builds from 0.5.8): the switch, off until turned on.
    logsSw: document.getElementById('pp-logs-sw')?.getAttribute('aria-checked'),
    // Off: the first-scan note as its hint (no Load Full History since 0.5.9).
    logsFirst: document.getElementById('pp-logs-first')?.textContent,
    // In the openhangar.space box with the other switches (owner, 2026-11-01).
    logsInSite: !!document.querySelector('#pp-site #pp-logs-sw'),
    // Order History (on in store builds from 0.5.11): its switch, off until turned on, with
    // the first-scan note.
    ordersSw: document.getElementById('pp-orders-sw')?.getAttribute('aria-checked'),
    ordersFirst: document.getElementById('pp-orders-first')?.textContent,
  }));
  const setWords = [
    'openhangar.space',
    'Connect to openhangar.space',
    'Account History',
    'Order History',
    'Look',
    'Match Browser',
    'Currency',
    'USD',
    'Shortcut',
    'Export Data',
    'Saved Accounts',
    'Demo Citizen',
    'Signed In',
    'Log Out of RSI',
    'Clear Data',
    'Help',
    'Report a Scan Problem',
    'Privacy',
  ];
  const setMissing = setWords.filter((w) => !set.text.includes(w));
  !setMissing.length &&
  set.alertsSw === false &&
  !set.nt &&
  !/Notifications/.test(set.text) &&
  set.shortcut === 'Alt+Shift+O' &&
  set.look === 'auto' &&
  !set.autoScan &&
  set.logsSw === 'false' &&
  set.logsFirst === 'First scan will take several minutes.' &&
  set.logsInSite &&
  set.ordersSw === 'false' &&
  set.ordersFirst === 'First scan will take several minutes.'
    ? ok(
        'Settings: every group, no Store Alerts switch, the shortcut, Account History off in the site box with its first-scan note, Order History off with its note, no Auto Scan Daily or Notifications row until connected',
      )
    : fail(`popup settings: ${JSON.stringify({ set, setMissing })}`);
  // The layout (owner, 2026-10-24): Notifications inside the openhangar.space box; Look,
  // Currency and Shortcut as list rows, the name on the left and the value on the right on
  // one line, one row under another; the shortcut's value is the button to the browser's
  // page (no separate Change); Export next to Log Out of RSI; the links, then Clear Data on
  // its own line at the bottom. Nothing wraps or sticks out at 360 px: the selects show
  // their whole value, the buttons' names stay inside them.
  const setRows = await page.evaluate(() => {
    const box = (el) => el.getBoundingClientRect();
    const rows = [...document.querySelectorAll('#pp-prefs .pp-li')];
    const grp = box(document.getElementById('pp-prefs'));
    const labels = [
      ...document.querySelectorAll('#pp-prefs .pp-li > span:first-child, #pp-alert-set span'),
    ];
    const sel = ['pp-look', 'pp-currency'].map((id) => document.getElementById(id));
    const btns = ['pp-export', 'pp-logout'].map((id) => document.getElementById(id));
    const short = document.getElementById('pp-shortcut');
    const settings = box(document.getElementById('pp-settings'));
    const links = box(document.querySelector('#pp-settings .pp-links'));
    const clear = document.getElementById('pp-clear');
    const text = (b) => {
      const r = document.createRange();
      r.selectNodeContents(b);
      return r.getBoundingClientRect();
    };
    return {
      rows: rows.length,
      stacked: rows.every((r, i) => !i || box(r).top >= box(rows[i - 1]).bottom - 0.5),
      sides: rows.every((r) => {
        const [name, value] = [r.firstElementChild, r.lastElementChild].map(box);
        return (
          Math.abs(name.top + name.height / 2 - (value.top + value.height / 2)) < 3 &&
          value.left - name.right >= 4 &&
          Math.abs(value.right - (box(r).right - 12)) < 1.5
        );
      }),
      inside: rows.every((r) => box(r).left >= grp.left && box(r).right <= grp.right + 0.5),
      selects: sel.every((s) => s.scrollWidth <= s.clientWidth && box(s).right <= grp.right),
      muted: getComputedStyle(sel[0]).color === getComputedStyle(short).color,
      shortcutButton: short.tagName === 'BUTTON' && !document.getElementById('pp-shortcut-change'),
      wraps: labels.filter((l) => l.getClientRects().length > 1 || box(l).height > 24).length,
      pair: Math.abs(box(btns[0]).top - box(btns[1]).top) < 1,
      buttons: btns.every((b) => text(b).right <= box(b).right && box(b).right <= settings.right),
      menuShut:
        !document.getElementById('pp-export-menu') &&
        btns[0].getAttribute('aria-expanded') === 'false' &&
        btns[0].getAttribute('aria-haspopup') === 'menu',
      clearLast:
        clear.classList.contains('pp-link') &&
        box(clear).top >= links.bottom &&
        [...document.querySelectorAll('#pp-settings button')].at(-1) === clear,
      heading: [...document.querySelectorAll('#pp-site b')].some(
        (b) => b.textContent === 'openhangar.space',
      ),
      wide: document.documentElement.scrollWidth > 360,
    };
  });
  setRows.rows === 3 &&
  setRows.stacked &&
  setRows.sides &&
  setRows.inside &&
  setRows.selects &&
  setRows.muted &&
  setRows.shortcutButton &&
  !setRows.wraps &&
  setRows.pair &&
  setRows.buttons &&
  setRows.menuShut &&
  setRows.clearLast &&
  !setRows.heading &&
  !setRows.wide
    ? ok('Settings layout: three list rows, Export by Log Out, Clear Data last')
    : fail(`popup settings layout: ${JSON.stringify(setRows)}`);
  await page.click('#pp-shortcut');
  const shortGo = await page.evaluate(() => __demo.opened.at(-1));
  shortGo === 'chrome://extensions/shortcuts'
    ? ok("the shortcut opens the browser's shortcuts page")
    : fail(`popup shortcut change: ${shortGo}`);
  await page.removeScriptToEvaluateOnNewDocument(winHook.identifier);
  // A faked Mac (navigator.platform and userAgentData): Firefox's "Alt+Shift+O" shows as
  // ⌥⇧O, Chrome's own symbols stay, and the page doesn't spill. Not a real Mac.
  const macHook = await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
    Object.defineProperty(navigator, 'userAgentData', { get: () => ({ platform: 'macOS' }) });
  });
  const macShown = {};
  for (const [name, given] of [
    ['firefox', 'Alt+Shift+O'],
    ['chrome', '⌥⇧O'],
  ]) {
    await popAt({ __tab: 'settings', __demoShortcut: given }, '#pp-settings');
    macShown[name] = await page.evaluate(() => ({
      text: document.getElementById('pp-shortcut')?.textContent,
      wide: document.documentElement.scrollWidth > 360,
    }));
  }
  await page.removeScriptToEvaluateOnNewDocument(macHook.identifier);
  await popAt(
    { ...signedIn, __tab: 'settings', __demoLocal: { siteUrl: 'https://app.openhangar.space' } },
    '#pp-settings',
  );
  await page.waitForSelector('#pp-connect');
  macShown.firefox.text === '⌥⇧O' &&
  macShown.chrome.text === '⌥⇧O' &&
  !macShown.firefox.wide &&
  !macShown.chrome.wide
    ? ok('Settings on a faked Mac: the shortcut shows as ⌥⇧O')
    : fail(`popup shortcut on a faked Mac: ${JSON.stringify(macShown)}`);
  // The Export menu: a click opens it with JSON Backup, Pledges CSV and Buy-Backs CSV,
  // each one closes it and saves its file; by keyboard, Down opens it on the first item,
  // the arrows move, Escape closes it back to Export; a click outside closes it.
  await page.click('#pp-export');
  await page.waitForSelector('#pp-export-menu');
  const menuOpen = await page.evaluate(() => {
    const box = (el) => el.getBoundingClientRect();
    const menu = document.getElementById('pp-export-menu');
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    return {
      role: menu.getAttribute('role'),
      expanded: document.getElementById('pp-export').getAttribute('aria-expanded'),
      items: items.map((b) => b.textContent).join(),
      focus: document.activeElement?.id,
      seen: box(menu).top >= 0 && box(menu).right <= document.documentElement.clientWidth,
      wide: document.documentElement.scrollWidth > 360,
    };
  });
  await page.click('#pp-export-pledges');
  await sleep(100);
  const shutAfter = await page.evaluate(() => ({
    menu: !!document.getElementById('pp-export-menu'),
    focus: document.activeElement?.id,
  }));
  await page.click('#pp-export');
  await page.waitForSelector('#pp-export-buybacks');
  await page.click('#pp-export-buybacks');
  await sleep(100);
  const bbNote = await page.$eval('.pp-settings .pp-note[role="status"]', (e) => e.textContent);
  await page.click('#pp-export');
  await page.waitForSelector('#pp-export-json');
  await page.click('#pp-export-json');
  await sleep(100);
  const ppSaved = await page.evaluate(async () => ({
    types: __demo.saved.map((b) => b.type),
    head: (await __demo.saved[1]?.text())?.split('\r\n')[0] || '',
    rows: (await __demo.saved[1]?.text())?.trim().split('\r\n').length - 1,
    buybacks: (await chrome.storage.local.get('db')).db?.sources?.buybacks?.items?.length,
    note: document.querySelector('.pp-settings .pp-note[role="status"]')?.textContent || '',
  }));
  await page.focus('#pp-export');
  await page.keyboard.press('ArrowDown');
  await page.waitForSelector('#pp-export-menu');
  const menuKeys = [await page.evaluate(() => document.activeElement?.id)];
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) {
    await page.keyboard.press(k);
    menuKeys.push(await page.evaluate(() => document.activeElement?.id));
  }
  await page.keyboard.press('Escape');
  await sleep(50);
  const escaped = await page.evaluate(() => ({
    menu: !!document.getElementById('pp-export-menu'),
    focus: document.activeElement?.id,
  }));
  await page.click('#pp-export');
  await page.waitForSelector('#pp-export-menu');
  await page.click('#pp-accounts-h');
  await sleep(50);
  const outsideShut = await page.evaluate(() => !document.getElementById('pp-export-menu'));
  menuOpen.role === 'menu' &&
  menuOpen.expanded === 'true' &&
  menuOpen.items === 'JSON Backup,Pledges CSV,Buy-Backs CSV' &&
  menuOpen.focus === 'pp-export-json' &&
  menuOpen.seen &&
  !menuOpen.wide &&
  !shutAfter.menu &&
  shutAfter.focus === 'pp-export' &&
  ppSaved.types.join() === 'text/csv,text/csv,application/json' &&
  ppSaved.head === 'id,name,type,date,contains,insurance,price' &&
  ppSaved.rows === ppSaved.buybacks &&
  bbNote === `Saved ${ppSaved.buybacks} rows to a CSV file.` &&
  ppSaved.note === 'Backup saved.' &&
  menuKeys.join() ===
    'pp-export-json,pp-export-pledges,pp-export-buybacks,pp-export-json,pp-export-buybacks' &&
  !escaped.menu &&
  escaped.focus === 'pp-export' &&
  outsideShut
    ? ok(
        `Export menu: JSON Backup, Pledges CSV and Buy-Backs CSV (${ppSaved.rows} buy-backs) save their files; arrows, Escape and a click outside work`,
      )
    : fail(
        `popup exports: ${JSON.stringify({ menuOpen, shutAfter, ppSaved, bbNote, menuKeys, escaped, outsideShut })}`,
      );
  // Currency: USD until one is picked, and no exchange rates asked for USD; EUR picked asks for the day's rates once and shows the
  // dollar figure on hover; back to USD asks nothing more.
  const rated = () =>
    page.evaluate(() => __demo.fetched.filter((u) => /\/rates\.json$/.test(u)).length);
  const usdFirst = {
    picked: await page.$eval('#pp-currency', (s) => s.value),
    asked: await rated(),
  };
  await page.select('#pp-currency', 'EUR');
  await sleep(300);
  const ppEurAsked = await rated();
  await page.click('#pp-tab-hangar');
  await page.waitForFunction(() => /€/.test(document.getElementById('pp-value')?.textContent));
  const ppEur = await page.evaluate(async () => ({
    value: document.getElementById('pp-value').textContent,
    title: document.getElementById('pp-value').title,
    credit: document.querySelector('#pp-credit b')?.title || '',
    kept: (await chrome.storage.local.get('popupPrefs')).popupPrefs?.currency,
  }));
  await page.click('#pp-tab-settings');
  await page.waitForSelector('#pp-currency');
  await page.select('#pp-currency', 'USD');
  await sleep(300);
  usdFirst.picked === 'USD' &&
  usdFirst.asked === 0 &&
  ppEurAsked === 1 &&
  /€/.test(ppEur.value) &&
  /^\$[\d,]+$/.test(ppEur.title) &&
  ppEur.credit === '$42.50' &&
  ppEur.kept === 'EUR' &&
  (await rated()) === 1
    ? ok(`Currency: USD asks no rates; EUR asks once, ${ppEur.value} with ${ppEur.title} on hover`)
    : fail(`popup currency: ${JSON.stringify({ usdFirst, ppEurAsked, ppEur })}`);
  // Light: picked in Look, and following the browser.
  await page.select('#pp-look', 'light');
  await sleep(200);
  const lit = await page.evaluate(async () => ({
    look: document.documentElement.dataset.look,
    panel: getComputedStyle(document.querySelector('.pp')).backgroundColor,
    text: getComputedStyle(document.body).color,
    kept: (await chrome.storage.local.get('popupPrefs')).popupPrefs?.look,
    // The copy the next popup paints in before its settings load (no dark flash).
    copy: localStorage.getItem('ohPopupLook'),
  }));
  await page.select('#pp-look', 'auto');
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await sleep(200);
  const litAuto = await page.evaluate(() => ({
    panel: getComputedStyle(document.querySelector('.pp')).backgroundColor,
    top: getComputedStyle(document.querySelector('.pp')).borderTopColor,
    good: getComputedStyle(document.documentElement).getPropertyValue('--good').trim(),
  }));
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await sleep(100);
  const dark = await page.$eval('.pp', (e) => getComputedStyle(e).backgroundColor);
  lit.look === 'light' &&
  lit.panel === 'rgb(255, 255, 255)' &&
  lit.text === 'rgb(27, 34, 48)' &&
  lit.kept === 'light' &&
  lit.copy === 'light' &&
  litAuto.panel === 'rgb(255, 255, 255)' &&
  litAuto.top === 'rgb(59, 106, 237)' &&
  litAuto.good === '#1f9d5c' &&
  dark === 'rgb(20, 25, 34)'
    ? ok('light mode: picked in Look or following the browser, cobalt bar kept, darker green')
    : fail(`popup light: ${JSON.stringify({ lit, litAuto, dark })}`);
  // Disconnect asks first, Stay Connected focused; connected: who and when, Open My
  // Hangar to the website's My Hangar.
  const ppLink = { token: 't', name: 'demo@pilot', connectedAt: 1, lastSync: await pageNow() };
  await told({ siteLink: { newValue: ppLink } });
  await page.waitForSelector('#pp-disconnect');
  const linked = await page.$eval('#pp-site', (e) => e.textContent.replace(/\s+/g, ' '));
  // Sync Now is a small link on the Connected row; Disconnect sits with Clear Data.
  const oneRow = await page.evaluate(() => {
    const r = document.getElementById('pp-sync')?.closest('.pp-r');
    return (
      !!r &&
      !r.contains(document.getElementById('pp-disconnect')) &&
      /^Connected as/.test(r.textContent.trim()) &&
      document.getElementById('pp-sync').classList.contains('pp-link')
    );
  });
  await page.click('#pp-disconnect');
  await page.waitForSelector('#pp-disconnect-ask');
  const askFocus = await page.evaluate(() => document.activeElement?.id);
  await page.click('#pp-stay');
  const ppStayed = await page.evaluate(() => !!document.getElementById('pp-disconnect'));
  /Connected as demo@pilot/.test(linked) &&
  /Synced \d+m ago/.test(linked) &&
  askFocus === 'pp-stay' &&
  ppStayed &&
  oneRow
    ? ok(
        'connected: who and when; Sync Now and Disconnect on its row; Disconnect asks first and Stay Connected keeps it',
      )
    : fail(`popup connected: ${JSON.stringify({ linked, askFocus, stayed: ppStayed })}`);
  // Connected: Notifications in the openhangar.space box, no hint under it (alerts run
  // only while connected, #790; owner, 2026-10-23). No Store Alerts switch (they follow
  // Remind Me); Notifications off gives the permission back, and on asks as the click's
  // first step.
  const ntBox = await page.evaluate(() => {
    const sw = document.querySelector('#pp-site #pp-nt-sw');
    return {
      inBox: !!sw,
      hint: !document.getElementById('pp-nt-hint') && !sw?.hasAttribute('aria-describedby'),
      wraps: document.getElementById('pp-nt-l').getClientRects().length > 1,
    };
  });
  await page.click('#pp-nt-sw');
  await sleep(200);
  const ntOff = await page.$eval('#pp-nt-sw', (b) => b.getAttribute('aria-checked'));
  await page.click('#pp-nt-sw');
  await sleep(300);
  const sw = await page.evaluate(async () => ({
    asked: __demo.asked.join(),
    removed: __demo.removed.join(),
    nt: document.getElementById('pp-nt-sw').getAttribute('aria-checked'),
    label: document.getElementById('pp-nt-l').textContent,
  }));
  ntBox.inBox &&
  ntBox.hint &&
  !ntBox.wraps &&
  ntOff === 'false' &&
  sw.removed === 'notifications' &&
  sw.asked === 'notifications' &&
  sw.nt === 'true' &&
  sw.label === 'Notifications'
    ? ok(
        'connected: Notifications in the box with no hint; gives back and asks again; no Store Alerts switch',
      )
    : fail(`popup alert switches: ${JSON.stringify({ ntBox, sw, ntOff })}`);
  // The website took a sync moments ago (429, too soon): Settings has an amber dot and
  // says when it can go (owner, 2026-10-09), never an error code; a retry kept by the
  // basic page changes nothing (only that page, open, retries).
  const ppUntil = (await pageNow()) + 4 * 60e3;
  const ppTime = await page.evaluate(
    (u) => new Date(u).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    ppUntil,
  );
  await told({
    siteLink: { newValue: { ...ppLink, wait: { reason: 'too-soon', until: ppUntil, said: 'x' } } },
  });
  const popWait = await page.evaluate(() => ({
    card: document.getElementById('pp-sync-trouble')?.textContent.replace(/\s+/g, ' ') || '',
    dot: document.getElementById('pp-tab-settings').classList.contains('dot'),
  }));
  await told({ siteSyncAgain: { newValue: { at: await pageNow(), auto: false } } });
  const retry = await page.$eval('#pp-sync-trouble', (e) => e.textContent.replace(/\s+/g, ' '));
  popWait.card.includes("Last Sync Didn't Go Through") &&
  popWait.card.includes(`Try again at ${ppTime}. The last sync was moments ago.`) &&
  !/429|responded/.test(popWait.card) &&
  popWait.dot &&
  retry.includes(`Try again at ${ppTime}.`) &&
  !/Retrying/.test(retry)
    ? ok(
        `a sync that didn't go through: an amber dot and "Try again at ${ppTime}", no retry promised`,
      )
    : fail(`popup sync wait: ${JSON.stringify({ popWait, retry, time: ppTime })}`);
  await page.click('#pp-tab-hangar');
  await page.waitForSelector('#pp-hangar');
  await page.click('#pp-hangar');
  const went = await page.evaluate(() => __demo.opened.at(-1));
  went === 'https://app.openhangar.space/hangar'
    ? ok("Open My Hangar goes to the website's My Hangar")
    : fail(`popup Open My Hangar: ${went}`);

  // Auto Scan Daily (on in store builds from 0.5.8, in the Daily Scan Reminder's place):
  // its switch in the openhangar.space group while connected, off until it's turned on,
  // with no line under it until a run; then the run's line (calm, amber when a part was
  // kept back). On asks for notifications only when they aren't allowed yet, and a no
  // leaves it on (it scans without its notice). No reminder switch. A narrow window.
  await page.setViewport({ width: 360, height: 600 });
  const autoLink = { token: 't', name: 'demo@pilot', connectedAt: 1, lastSync: T0 - 60e3 };
  const autoSeed = {
    ...signedIn,
    __tab: 'settings',
    __demoLocal: { siteUrl: 'https://app.openhangar.space', siteLink: autoLink },
  };
  await popAt(autoSeed, '#pp-daily-sw');
  const autoState = () =>
    page.evaluate(async () => ({
      sw: document.getElementById('pp-daily-sw')?.getAttribute('aria-checked'),
      inGroup: !!document.querySelector('#pp-site #pp-daily-sw'),
      label: document.getElementById('pp-daily-l')?.textContent,
      reminder: !!document.getElementById('pp-auto-sw'),
      line: document.getElementById('pp-daily-line')?.textContent.replace(/\s+/g, ' ') ?? null,
      described: document.getElementById('pp-daily-sw')?.getAttribute('aria-describedby'),
      calm: !!document.getElementById('pp-daily-line')?.classList.contains('calm'),
      kept: (await chrome.storage.local.get('autoDailyOn')).autoDailyOn,
      asked: __demo.asked.join(),
      // The popup's own width (360 px, its narrowest): nothing sticks out sideways.
      wide:
        document.documentElement.scrollWidth > 360 ||
        (() => {
          const el = document.getElementById('pp-daily-line');
          return !!el && el.scrollWidth > el.clientWidth;
        })(),
    }));
  const autoOff = await autoState();
  await page.click('#pp-daily-sw');
  await sleep(200);
  const autoOn = await autoState();
  autoOff.sw === 'false' &&
  autoOff.inGroup &&
  autoOff.label === 'Auto Scan Daily' &&
  !autoOff.reminder &&
  autoOff.line === null &&
  autoOff.described === null &&
  autoOn.sw === 'true' &&
  autoOn.kept === true &&
  // Notifications already allowed here: no question, so Firefox's popup stays open.
  autoOn.asked === '' &&
  autoOn.line === null
    ? ok(
        'Auto Scan Daily: off in the openhangar.space group, no reminder switch, no line; on, with notifications allowed, asks nothing',
      )
    : fail(`popup auto scan switch: ${JSON.stringify({ autoOff, autoOn })}`);
  const autoNow = await pageNow();
  const autoWhen = await page.evaluate(
    (u) => ({
      time: new Date(u).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    }),
    autoNow,
  );
  const today = `today ${autoWhen.time}`.replace(/\s+/g, ' ');
  const ran = (line) => ({
    autoDaily: { newValue: { v: 1, at: autoNow, ended: autoNow + 1, line } },
  });
  await told(ran('quick'));
  const autoQuick = await autoState();
  await told(ran('other'));
  const autoOther = await autoState();
  await told(ran('bad'));
  const autoBad = await autoState();
  await page.click('#pp-daily-sw');
  await sleep(200);
  const autoAgain = await autoState();
  autoQuick.line === `Last: ${today}, no changes` &&
  autoQuick.calm &&
  autoOther.line ===
    `Skipped ${today}: couldn't confirm it's the RSI account you scan here. Scan to check.` &&
  autoOther.calm &&
  !autoOther.wide &&
  autoBad.line === `Last: ${today}, something looked wrong and wasn't saved. Scan to check.` &&
  !autoBad.calm &&
  !autoBad.wide &&
  autoAgain.sw === 'false' &&
  autoAgain.kept === false &&
  autoAgain.line === null
    ? ok(
        "Auto Scan Daily: a run's line, calm, amber when a part was kept back; off again, no line; 360 px holds it",
      )
    : fail(
        `popup auto scan lines: ${JSON.stringify({ autoQuick, autoOther, autoBad, autoAgain })}`,
      );
  // The browser says no to notifications: it stays on, and scans without its notice.
  await popAt({ ...autoSeed, __demoNotify: false }, '#pp-daily-sw');
  await page.click('#pp-daily-sw');
  await sleep(300);
  const autoNo = await autoState();
  autoNo.sw === 'true' && autoNo.kept === true && autoNo.line === null && !autoNo.wide
    ? ok('Auto Scan Daily: notifications refused, it stays on with no line')
    : fail(`popup auto scan refused: ${JSON.stringify(autoNo)}`);

  // A German browser with no currency picked: still US dollars, and no rates asked (the
  // policy: only if you pick a currency other than USD).
  const ppDeHook = await page.evaluateOnNewDocument(() =>
    Object.defineProperty(navigator, 'language', { get: () => 'de-DE' }),
  );
  await popAt(signedIn, '#pp-value');
  await sleep(300);
  const ppDe = await page.evaluate(() => ({
    value: document.getElementById('pp-value').textContent,
    asked: __demo.fetched.filter((u) => /\/rates\.json$/.test(u)).length,
  }));
  await page.removeScriptToEvaluateOnNewDocument(ppDeHook.identifier);
  /^\$/.test(ppDe.value.trim()) && !/€/.test(ppDe.value) && ppDe.asked === 0
    ? ok(`no currency picked: US dollars and no rates asked (de-DE: ${ppDe.value.trim()})`)
    : fail(`popup currency default: ${JSON.stringify(ppDe)}`);

  // Scan: a background that scans in the Open Hangar tab brings it to the front (the
  // popup closes, as before); one that scans unseen keeps the popup open with the bar,
  // the steps and, after, how long it took. Clear Data waits while it runs. The bar is on
  // by default (owner, 2026-10-23); this part forces it off to keep that path tested.
  const stepsHook = await page.evaluateOnNewDocument(() => {
    let flags;
    const OH = (window.OH = window.OH || {});
    Object.defineProperty(OH, 'flags', {
      configurable: true,
      get: () => flags,
      set: (f) => (flags = Object.freeze({ ...f, scanBar: false })),
    });
  });
  await popAt(signedIn, '#pp-scan');
  await page.click('#pp-scan');
  await sleep(150);
  const scanned = await page.evaluate(() => ({
    sent: __demo.sent.map((m) => m.ohPopup),
    closed: !!__demo.closed,
  }));
  // 'opened' first: every popup says it opened (a scan that stopped is cleared).
  scanned.sent.join() === 'opened,scan' && scanned.closed
    ? ok('Scan asks the background; a scan in a tab closes the popup, as before')
    : fail(`popup Scan: ${JSON.stringify(scanned)}`);
  await page.evaluate(() => {
    __demo.answers.scan = { ok: true };
    __demo.closed = false;
  });
  await page.click('#pp-scan');
  await page.waitForSelector('.pp-bar');
  const runAt = await pageNow();
  const run = { at: runAt, tabId: null, run: 'r1', by: 'offscreen' };
  await told({ scanRunning: { newValue: run } }, 'session');
  await told(
    {
      scanProgress: {
        newValue: { run: 'r1', at: runAt, part: 'buybacks', page: 2, count: 20, retry: null },
      },
    },
    'session',
  );
  const going = await page.evaluate(() => ({
    closed: !!__demo.closed,
    age: document.getElementById('pp-age').textContent.trim(),
    bar: Number(document.querySelector('.pp-bar')?.getAttribute('aria-valuenow')),
    steps: [...document.querySelectorAll('.pp-step')].map(
      (s) => `${s.className.split(' ')[1]}:${s.textContent.trim()}`,
    ),
    scan: !!document.getElementById('pp-scan'),
  }));
  await page.click('#pp-tab-settings');
  const clearHeld = await page.$eval('#pp-clear', (b) => b.disabled);
  await page.click('#pp-tab-hangar');
  await told(
    { scanRunning: { newValue: undefined }, scanProgress: { newValue: undefined } },
    'session',
  );
  await told({
    scanReport: {
      newValue: {
        v: 1,
        run: 'r1',
        by: 'offscreen',
        reason: 'popup',
        startedAt: runAt,
        at: runAt + 38e3,
        ms: 38e3,
        held: null,
        signedOut: false,
        switched: null,
        rows: [{ id: 'hangar', ok: true, partial: null, n: 20, error: null }],
        bad: false,
        sync: null,
      },
    },
  });
  const ppDone = await page.evaluate(() => ({
    done: document.getElementById('pp-done')?.textContent.replace(/\s+/g, ' ').trim() || '',
    bar: !!document.querySelector('.pp-bar'),
    scan: !!document.getElementById('pp-scan'),
  }));
  !going.closed &&
  going.age === 'Scanning' &&
  going.bar > 50 &&
  going.bar < 80 &&
  going.steps.join() === 'done:✓Hangar,now:●Buy-Backs,todo:○Referrals' &&
  !going.scan &&
  clearHeld &&
  ppDone.done === '✓Scanned in 38s' &&
  !ppDone.bar &&
  ppDone.scan
    ? ok(
        'a scan with no tab: the popup stays open, the bar and steps, Clear Data waits, "Scanned in 38s"',
      )
    : fail(`popup scan progress: ${JSON.stringify({ going, clearHeld, done: ppDone })}`);
  // Busy: the popup stays open and says so.
  await page.evaluate(() => (__demo.answers.scan = { ok: false, error: 'busy' }));
  await page.click('#pp-scan');
  await sleep(150);
  const busy = await page.evaluate(() => ({
    note: document.querySelector('.pp-note[role="status"]')?.textContent || '',
    closed: !!__demo.closed,
  }));
  busy.note === 'A scan is already running.' && !busy.closed
    ? ok('Scan while one runs: stays open and says so')
    : fail(`popup busy: ${JSON.stringify(busy)}`);
  // A scan the runner held (another page was scanning: ms 0, no rows): never "Scanned in
  // 1s"; it says a scan is running instead.
  await popAt(signedIn, '#pp-scan');
  await page.evaluate(() => (__demo.answers.scan = { ok: true }));
  await page.click('#pp-scan');
  await page.waitForSelector('.pp-bar');
  const heldAt = await pageNow();
  await told({
    scanReport: {
      newValue: {
        v: 1,
        run: 'r6',
        by: 'offscreen',
        reason: 'popup',
        startedAt: heldAt,
        at: heldAt + 1,
        ms: 0,
        held: 'busy',
        signedOut: false,
        switched: null,
        rows: [],
        bad: 0,
        sync: null,
      },
    },
  });
  const heldBusy = await page.evaluate(() => ({
    done: !!document.getElementById('pp-done'),
    note: document.querySelector('#pp-act .pp-note[role="status"]')?.textContent || '',
    bar: !!document.querySelector('.pp-bar'),
  }));
  !heldBusy.done && heldBusy.note === 'A scan is already running.' && !heldBusy.bar
    ? ok('a scan held because another page was scanning: no success line, says one is running')
    : fail(`popup held busy: ${JSON.stringify(heldBusy)}`);
  // Any other no from the background: it brought the Open Hangar page up, so the popup
  // closes, as before (no bar left running).
  await page.evaluate(() => {
    __demo.answers.scan = { ok: false, error: 'no tab' };
    __demo.closed = false;
  });
  await page.click('#pp-scan');
  await sleep(150);
  const refused = await page.evaluate(() => ({
    closed: !!__demo.closed,
    bar: !!document.querySelector('.pp-bar'),
  }));
  refused.closed && !refused.bar
    ? ok('a scan the background refused: the popup closes, as before, no bar')
    : fail(`popup refused: ${JSON.stringify(refused)}`);
  await page.removeScriptToEvaluateOnNewDocument(stepsHook.identifier);
  // The scan bar (the scanBar flag, owner 2026-10-20), forced on for this part: Scan
  // becomes the bar at once, the bar names the part and counts, fills by RSI's page
  // count, says when RSI asks to wait, then how long the scan took, with Scan back under
  // it. RSI's wait and another scan running grey Scan, said in the bar's spot.
  const barHook = await page.evaluateOnNewDocument(() => {
    let flags;
    const OH = (window.OH = window.OH || {});
    Object.defineProperty(OH, 'flags', {
      configurable: true,
      get: () => flags,
      set: (f) => (flags = Object.freeze({ ...f, scanBar: true })),
    });
  });
  const sbar = () =>
    page.evaluate(() => {
      const b = document.getElementById('pp-sbar');
      const scan = document.getElementById('pp-scan');
      return {
        text: b
          ? [...b.querySelectorAll('.pp-sbar-t > span')].map((x) => x.textContent.trim())
          : null,
        tone: b ? b.className.replace('pp-sbar', '').trim() : null,
        now: b ? Number(b.getAttribute('aria-valuenow')) || null : null,
        scan: scan ? (scan.disabled ? 'off' : 'on') : 'none',
        top: !!document.querySelector('.pp-bar'),
        steps: document.querySelectorAll('.pp-step').length,
      };
    });
  await popAt(signedIn, '#pp-scan');
  await page.evaluate(() => {
    __demo.answers.scan = { ok: true };
    __demo.closed = false;
  });
  await page.click('#pp-scan');
  await sleep(100);
  const barAsked = await sbar();
  const barAt = await pageNow();
  await told(
    { scanRunning: { newValue: { at: barAt, tabId: null, run: 'r20', by: 'offscreen' } } },
    'session',
  );
  const barProg = (p) =>
    told({ scanProgress: { newValue: { run: 'r20', at: barAt, retry: null, ...p } } }, 'session');
  await barProg({ part: 'hangar', page: 2, count: 1214, pages: 4 });
  await sleep(100);
  const barHangar = await sbar();
  // Between pages the fill creeps on: past page 2's point (30%), never to page 3's (42.5%).
  const fillAt = () =>
    page.evaluate(() => {
      const b = document.getElementById('pp-sbar');
      return b.querySelector('i').getBoundingClientRect().width / b.clientWidth;
    });
  await sleep(1800);
  const barCreep = await fillAt();
  await barProg({ part: 'hangar', page: 3, count: 1214, pages: 4, retry: { attempt: 1, of: 3 } });
  await sleep(100);
  const barWait = await sbar();
  // RSI Account Logs: a full history read names its page of RSI's pages on the bar, with
  // the first-scan note under it.
  await barProg({ part: 'pledgeLog', page: 121, pages: 173 });
  await sleep(100);
  const barLogs = {
    ...(await sbar()),
    first: await page.$eval('#pp-logs-first', (e) => e.textContent).catch(() => null),
  };
  barLogs.text?.[0] === 'Pledge log: page 121 of 173' &&
  barLogs.first === 'First scan will take several minutes.'
    ? ok('scan bar: a full Account History read shows its page of pages and the first-scan note')
    : fail(`scan bar logs: ${JSON.stringify(barLogs)}`);
  // Weighted by time (ui/lib/scan-pace.js): the scan's own fill; a quick scan has no fill.
  const under = () =>
    page.evaluate(() => ({
      quick: !!document.querySelector('#pp-sbar.quick'),
    }));
  // A scan of its own: within one, the fill never moves back from the slices' 97% above.
  await told(
    { scanRunning: { newValue: { at: barAt, tabId: null, run: 'r21', by: 'offscreen' } } },
    'session',
  );
  const timedProg = (p) =>
    told({ scanProgress: { newValue: { run: 'r21', at: barAt, retry: null, ...p } } }, 'session');
  await timedProg({ part: 'packs', page: 13, count: 30, f: 0.44, next: 0.46, left: 150e3 });
  await sleep(100);
  const barTimed = { ...(await sbar()), ...(await under()) };
  barTimed.now === 44 && barTimed.text?.[1] === '13 / 30' && !barTimed.quick
    ? ok('scan bar: filled by time (44% at 13 of 30 details)')
    : fail(`scan bar timed: ${JSON.stringify(barTimed)}`);
  await timedProg({ part: 'hangar', page: 1, pages: 1, f: 0.5, next: 0.6, left: 2e3, quick: true });
  await sleep(100);
  const barQuick = await under();
  barQuick.quick
    ? ok('scan bar: a quick repeat scan shows no fill')
    : fail(`scan bar quick: ${JSON.stringify(barQuick)}`);
  await told(
    { scanRunning: { newValue: undefined }, scanProgress: { newValue: undefined } },
    'session',
  );
  const barReport = {
    v: 1,
    run: 'r20',
    by: 'offscreen',
    reason: 'popup',
    startedAt: barAt,
    at: barAt + 72e3,
    ms: 72e3,
    held: null,
    signedOut: false,
    switched: null,
    rows: [{ id: 'hangar', ok: true, partial: null, n: 20, error: null }],
    bad: false,
    sync: null,
    wait: null,
  };
  await told({ scanReport: { newValue: barReport } });
  await sleep(100);
  const barDone = await sbar();
  // The done line holds Scan's place until 5 seconds after the scan ended, longer while
  // the pointer is on it.
  await page.hover('#pp-sbar');
  await sleep(5400);
  const barHeld = await sbar();
  await page.mouse.move(0, 0);
  await sleep(700);
  const barBack = await sbar();
  await told({
    scanReport: {
      newValue: {
        ...barReport,
        at: barAt + 80e3,
        rows: [
          { id: 'hangar', ok: false, partial: null, n: null, error: 'RSI asked us to slow down' },
        ],
        bad: true,
        wait: barAt + 80e3 + 5 * 60e3,
      },
    },
  });
  await sleep(100);
  const barHold = await sbar();
  // The longest it gets (a time like 12:45 PM) stays on one line of the bar, uncut, at
  // the popup's width.
  const barFits = await page.evaluate(() => {
    const t = document.querySelector('#pp-sbar .pp-sbar-t > span');
    t.textContent = 'RSI asked us to wait. Scan after 12:45 PM';
    return {
      fits: t.scrollWidth <= t.clientWidth,
      used: t.scrollWidth,
      room: t.clientWidth,
      width: document.body.clientWidth,
    };
  });
  await popAt(signedIn, '#pp-scan');
  await page.evaluate(() => (__demo.answers.scan = { ok: false, error: 'busy' }));
  await page.click('#pp-scan');
  await sleep(150);
  const barBusy = await sbar();
  // A scan stopped because RSI changed a page (its row's pageChanged): the bar's line,
  // not a trouble row, Scan there to press again.
  const changedRow = {
    id: 'hangar',
    ok: false,
    partial: null,
    n: null,
    error: 'x',
    pageChanged: true,
  };
  await popAt(
    {
      ...signedIn,
      __demoLocal: {
        scanReport: {
          v: 1,
          run: 'r8',
          by: 'offscreen',
          reason: 'popup',
          startedAt: T0 - 60e3,
          at: T0 - 30e3,
          ms: 30e3,
          held: null,
          signedOut: false,
          switched: null,
          rows: [changedRow],
          bad: 1,
          sync: null,
        },
      },
    },
    '#pp-sbar',
  );
  const barChanged = { ...(await sbar()), trouble: await page.$('#pp-trouble').then((e) => !!e) };
  // OH_SHOTS=<folder>: a picture of it there, for the pull request.
  if (process.env.OH_SHOTS)
    await page.screenshot({ path: path.join(process.env.OH_SHOTS, 'popup-page-changed.png') });
  // Before the first scan: the bar is as wide as Scan was, not a sliver.
  await popAt({ __demoLocal: { db: null } }, '#pp-first');
  await page.evaluate(() => (__demo.answers.scan = { ok: true }));
  await page.click('#pp-scan');
  await sleep(100);
  const barFirst = await page.evaluate(() => {
    const b = document.getElementById('pp-sbar');
    const box = document.getElementById('pp-first');
    return b ? b.getBoundingClientRect().width / box.clientWidth : 0;
  });
  await page.removeScriptToEvaluateOnNewDocument(barHook.identifier);
  const barOk =
    barFirst > 0.8 &&
    barAsked.text?.join() === 'Scanning' &&
    barAsked.scan === 'none' &&
    !barAsked.top &&
    barHangar.text?.join() === 'Hangar,1,214' &&
    barHangar.now === 30 &&
    barCreep > 0.31 &&
    barCreep < 0.425 &&
    barHangar.steps === 0 &&
    barWait.text?.join() === 'Waiting on RSI' &&
    barWait.now === 30 &&
    barDone.tone === 'done' &&
    barDone.text?.join() === 'Scanned in 1m 12s' &&
    barDone.scan === 'none' &&
    barHeld.tone === 'done' &&
    barBack.tone === null &&
    barBack.scan === 'on' &&
    barHold.tone === 'note' &&
    /^RSI asked us to wait\. Scan after \d/.test(barHold.text?.join() || '') &&
    barHold.scan === 'off' &&
    barFits.fits &&
    barBusy.text?.join() === 'A scan is already running.' &&
    barBusy.scan === 'off' &&
    barChanged.text?.join() === 'RSI changed a page. Holding your last scan.' &&
    barChanged.tone === 'note' &&
    barChanged.scan === 'on' &&
    !barChanged.trouble;
  barOk
    ? ok(
        "scan bar: in Scan's place at once, names and counts, fills by page, waits, done, holds, a changed page",
      )
    : fail(
        `popup scan bar: ${JSON.stringify({ barFirst, barAsked, barHangar, barCreep, barWait, barDone, barHold, barFits, barBusy, barChanged })}`,
      );
  // RSI didn't answer (its report's rsiDown): a 5xx says so, signed out or not, and a 429
  // says when to scan again; neither shows a trouble box or Log In to RSI, and Scan is
  // there to press again.
  const downRow = {
    id: 'hangar',
    ok: false,
    partial: null,
    n: null,
    error: 'RSI responded 503 on page 1.',
  };
  const downReport = (extra) => ({
    v: 1,
    run: 'r9',
    by: 'offscreen',
    reason: 'popup',
    startedAt: T0 - 60e3,
    at: T0 - 30e3,
    ms: 30e3,
    held: null,
    signedOut: false,
    switched: null,
    rows: [downRow],
    bad: 1,
    sync: null,
    rsiDown: true,
    ...extra,
  });
  const downShot = async (seed, name) => {
    await popAt({ ...signedIn, __demoLocal: { scanReport: seed } }, '#pp-age');
    const got = await page.evaluate(() => ({
      text: (
        document.querySelector('#pp-sbar .pp-sbar-t > span') || document.getElementById('pp-rsi')
      )?.textContent.trim(),
      trouble: !!document.getElementById('pp-trouble'),
      login: /Log In to RSI/.test(document.body.innerText),
      scan: !document.getElementById('pp-scan')?.disabled,
    }));
    if (process.env.OH_SHOTS)
      await page.screenshot({ path: path.join(process.env.OH_SHOTS, name) });
    return got;
  };
  const down5xx = await downShot(downReport({}), 'popup-rsi-down.png');
  const downOut = await downShot(downReport({ signedOut: true }), 'popup-rsi-down-signed-out.png');
  const down429 = await downShot(
    downReport({
      wait: T0 + 10 * 60e3,
      rows: [{ ...downRow, error: 'RSI asked us to slow down' }],
    }),
    'popup-rsi-wait.png',
  );
  [down5xx, downOut].every(
    (d) => d.text === "RSI isn't answering. Try again soon." && !d.trouble && !d.login && d.scan,
  ) &&
  /^RSI asked us to wait\. Scan after \d/.test(down429.text || '') &&
  !down429.trouble &&
  !down429.login
    ? ok('RSI not answering: a 5xx and a 429 each get their line, no trouble box, no Log In to RSI')
    : fail(`popup RSI down: ${JSON.stringify({ down5xx, downOut, down429 })}`);
  // A scan whose page went away (its mark left behind, its heartbeat quiet for 2
  // minutes): Scan stopped, Scan says Scan Again, and the line under it, with no second
  // Scan Again (owner, 2026-10-26). A heartbeat 90 seconds old is still Scanning, on the
  // scan bar.
  const markAt = (ago) => ({
    ...signedIn,
    __demoSession: { scanRunning: { at: T0 - ago, tabId: null, run: 'r9', by: 'offscreen' } },
  });
  await popAt(markAt(90e3), '#pp-sbar');
  const beating = await page.evaluate(() => ({
    age: document.getElementById('pp-age').textContent.trim(),
    line: !!document.getElementById('pp-stopped'),
  }));
  await popAt(markAt(3 * 60e3), '#pp-scan');
  const stopped = await page.evaluate(() => ({
    age: document.getElementById('pp-age').textContent.trim(),
    scan: document.getElementById('pp-scan').textContent,
    line: document.querySelector('#pp-stopped span')?.textContent || '',
    again: !!document.getElementById('pp-scan-again'),
    under:
      document
        .getElementById('pp-act')
        .compareDocumentPosition(document.getElementById('pp-stopped')) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  }));
  await page.click('#pp-scan');
  const againAsked = await page.evaluate(() => __demo.sent?.some?.((m) => m?.ohPopup === 'scan'));
  beating.age === 'Scanning' &&
  !beating.line &&
  stopped.age === 'Scan stopped' &&
  stopped.scan === 'Scan Again' &&
  stopped.line ===
    'Your last scan stopped before it finished. Your hangar shows the last full scan.' &&
  !stopped.again &&
  stopped.under &&
  againAsked
    ? ok(
        'a scan that stopped: Scan stopped, Scan Again at the top and the line under it; 90s quiet still Scanning',
      )
    : fail(`popup stopped: ${JSON.stringify({ beating, stopped, againAsked })}`);
  // Stopped and signed out of RSI: the signed-out line, no Scan Again (Log In to RSI is
  // at the top).
  await popAt({ ...markAt(3 * 60e3), __demoCookie: 'out' }, '#pp-login');
  const stoppedOut = await page.evaluate(() => ({
    line: document.querySelector('#pp-stopped span')?.textContent || '',
    again: !!document.getElementById('pp-scan-again'),
  }));
  stoppedOut.line ===
    'Your last scan stopped because RSI signed you out. Log in to RSI, then scan again.' &&
  !stoppedOut.again
    ? ok('a scan that stopped signed out: the signed-out line, no Scan Again')
    : fail(`popup stopped signed out: ${JSON.stringify(stoppedOut)}`);
  // After a browser restart there are no session marks: the start kept locally
  // (scanStarted, #676) with no report for it says the same; one
  // that ended (its run at its start) doesn't.
  const began = { run: 'r10', by: 'offscreen', reason: 'popup', at: T0 - 5 * 60e3 };
  const afterRestart = {};
  for (const [name, more] of [
    ['none', {}],
    ['report', { scanReport: { v: 1, run: 'r10', startedAt: began.at, at: T0 - 60e3 } }],
  ]) {
    await popAt({ ...signedIn, __demoLocal: { scanStarted: began, ...more } }, '#pp-scan');
    afterRestart[name] = await page.evaluate(() => ({
      age: document.getElementById('pp-age').textContent.trim(),
      scan: document.getElementById('pp-scan').textContent,
    }));
  }
  afterRestart.none.age === 'Scan stopped' &&
  afterRestart.none.scan === 'Scan Again' &&
  afterRestart.report.age !== 'Scan stopped' &&
  afterRestart.report.scan === 'Scan'
    ? ok('after a restart: a start with no end says Scan stopped and Scan Again; an ended one not')
    : fail(`popup stopped after a restart: ${JSON.stringify(afterRestart)}`);

  // Before the first scan: no tabs, one heading, its muted line under it (owner,
  // 2026-10-23) and Scan; signed out, neither the heading nor the line. Signed out: Log
  // In to RSI and a grey Scan, still there to press, while RSI's sign-in cookie is gone;
  // Scan once it's there, whatever the last scan said (the cookie can't tell, the scan
  // does). No access to RSI: Allow Access to RSI, on the basic page. After an update: New
  // in, once.
  await popAt({ __demoLocal: { db: null } }, '#pp-first');
  const ppFirst = await page.evaluate(() => ({
    text: document.getElementById('pp-first').textContent.replace(/\s+/g, ' ').trim(),
    tabs: document.querySelectorAll('[role="tab"]').length,
    age: document.getElementById('pp-age').textContent.trim(),
    bell: !!document.getElementById('pp-bell'),
    line: (() => {
      const l = document.getElementById('pp-first-line');
      const h = document.querySelector('#pp-first .pp-h');
      return (
        !!l &&
        l.getBoundingClientRect().top >= h.getBoundingClientRect().bottom &&
        getComputedStyle(l).color !== getComputedStyle(h).color
      );
    })(),
  }));
  await popAt(
    { __demoLocal: { db: null }, __demoAccount: { loggedIn: false }, __demoCookie: 'out' },
    '#pp-login',
  );
  const ppFirstOut = await page.evaluate(() => ({
    heading: !!document.querySelector('#pp-first .pp-h'),
    line: !!document.getElementById('pp-first-line'),
  }));
  ppFirst.text ===
    'Your Hangar, in One Scan Reads your hangar and buy-backs from RSI in this browser, using the RSI sign-in you already have. Scan' &&
  ppFirst.line &&
  !ppFirstOut.heading &&
  !ppFirstOut.line &&
  !ppFirst.tabs &&
  ppFirst.age === 'Not scanned' &&
  !ppFirst.bell
    ? ok(
        'before the first scan: one heading, its line and Scan, no tabs, "Not scanned"; signed out, neither',
      )
    : fail(`popup first run: ${JSON.stringify({ ppFirst, ppFirstOut })}`);
  await popAt({ __demoAccount: { loggedIn: false }, __demoCookie: 'out' }, '#pp-login');
  const ppOut = await page.evaluate(() => {
    const scan = document.getElementById('pp-scan');
    return {
      login: document.getElementById('pp-login').textContent,
      scanOn: !scan.disabled,
      grey: scan.classList.contains('grey') && !scan.classList.contains('primary'),
    };
  });
  await page.click('#pp-login');
  const outGo = await page.evaluate(() => __demo.opened.at(-1));
  ppOut.login === 'Log In to RSI' &&
  ppOut.scanOn &&
  ppOut.grey &&
  outGo === 'https://robertsspaceindustries.com/connect'
    ? ok("signed out of RSI: Log In to RSI opens RSI's sign-in page, a grey Scan under it")
    : fail(`popup signed out: ${JSON.stringify({ out: ppOut, outGo })}`);
  // RSI's sign-in cookie gone: a grey Scan still there to press; signing in (another tab)
  // brings Scan back, with no Log In to RSI. The check asks the browser only whether it's
  // there.
  await popAt({ ...signedIn, __demoCookie: 'out' }, '#pp-login');
  const ppGone = await page.evaluate(() => ({
    on: !document.getElementById('pp-scan').disabled,
    grey: document.getElementById('pp-scan').classList.contains('grey'),
    asks: __demo.cookieAsks,
  }));
  await page.evaluate(() => __demo.setCookie(true));
  await page.waitForFunction(() => !document.getElementById('pp-login'), { timeout: 3000 });
  const ppBack = await page.evaluate(() => ({
    on: !document.getElementById('pp-scan').disabled,
    primary: document.getElementById('pp-scan').classList.contains('primary'),
  }));
  // The last read said signed out, and the cookie is there (RSI keeps the same cookie
  // through a sign-in): Scan, no Log In to RSI (the owner, 0.5.0 on Firefox, 2026-10-19).
  await popAt(
    { ...signedIn, __demoAccount: { loggedIn: false, fetchedAt: T0 - 60e3 } },
    '#pp-scan',
  );
  const ppAgain = await page.evaluate(() => ({
    login: !!document.getElementById('pp-login'),
    primary: document.getElementById('pp-scan').classList.contains('primary'),
  }));
  ppGone.on &&
  ppGone.grey &&
  ppGone.asks >= 1 &&
  ppBack.on &&
  ppBack.primary &&
  !ppAgain.login &&
  ppAgain.primary
    ? ok(
        "RSI's sign-in cookie gone: a grey Scan still on; Scan once it's there, whatever the last scan said",
      )
    : fail(`popup sign-in cookie: ${JSON.stringify({ ppGone, ppBack, ppAgain })}`);
  await popAt({ ...signedIn, __demoNoRsi: true }, '#pp-rsi-allow');
  const noRsi = await page.evaluate(() => ({
    scan: !!document.getElementById('pp-scan'),
    label: document.getElementById('pp-rsi-allow').textContent,
  }));
  await page.click('#pp-rsi-allow');
  const noRsiGo = await page.evaluate(() => ({ url: __demo.opened.at(-1), closed: __demo.closed }));
  !noRsi.scan &&
  noRsi.label === 'Allow Access to RSI' &&
  /basic\.html$/.test(noRsiGo.url) &&
  noRsiGo.closed
    ? ok('no access to RSI: Allow Access to RSI instead of Scan, on the basic page')
    : fail(`popup no RSI: ${JSON.stringify({ noRsi, noRsiGo })}`);
  await popAt(
    { ...signedIn, __demoLocal: { justUpdated: { from: '0.2.6', to: '0.2.7' } } },
    '#pp-ver',
  );
  const newsBtn = await page.$eval('#pp-ver', (b) => b.textContent.trim());
  await page.click('#pp-ver');
  await page.waitForSelector('#pp-whatsnew');
  const news = await page.$eval('#pp-whatsnew', (e) => e.textContent.replace(/\s+/g, ' ').trim());
  await page.click('#pp-got-it');
  await sleep(150);
  const newsGone = await page.evaluate(async () => ({
    tag: document.getElementById('pp-ver')?.tagName ?? null,
    seen: (await chrome.storage.local.get('popupPrefs')).popupPrefs?.seenVersion,
  }));
  newsBtn === 'New in 0.2.7' &&
  news === 'New in 0.2.7 See What Changed Got It' &&
  newsGone.tag === null &&
  newsGone.seen === '0.2.7'
    ? ok("what's new after an update: New in 0.2.7 in the header, Got It hides it for good")
    : fail(`popup what's new: ${JSON.stringify({ news, newsGone })}`);
  // Opening New in counts as seen, without Got It; and it leaves on its own after a week.
  await popAt(
    { ...signedIn, __demoLocal: { justUpdated: { from: '0.2.6', to: '0.2.7' } } },
    '#pp-ver',
  );
  await page.click('#pp-ver');
  await sleep(150);
  const openSeen = await page.evaluate(async () => ({
    open: !!document.getElementById('pp-whatsnew'),
    seen: (await chrome.storage.local.get('popupPrefs')).popupPrefs?.seenVersion,
  }));
  // Long before the demo clock's today, whatever date that is.
  const weekOld = Date.UTC(2020, 0, 1);
  await popAt({
    ...signedIn,
    __demoLocal: { justUpdated: { from: '0.2.6', to: '0.2.7', at: weekOld } },
  });
  const oldTag = await page.evaluate(() => !!document.getElementById('pp-ver'));
  openSeen.open && openSeen.seen === '0.2.7' && !oldTag
    ? ok('New in: opening it counts as seen, and it leaves a week after the update')
    : fail(`popup new in fades: ${JSON.stringify({ openSeen, oldTag })}`);

  // The last scan ran into trouble: its rows (one not read, one read only in part) and
  // Report a Scan Problem on Hangar, never a success line.
  const badReport = {
    v: 1,
    run: 'r5',
    by: 'offscreen',
    reason: 'popup',
    startedAt: T0 - 60e3,
    at: T0 - 30e3,
    ms: 30e3,
    held: null,
    signedOut: false,
    switched: null,
    rows: [
      { id: 'hangar', ok: true, partial: 'stopped at page 3', n: 20, error: null },
      { id: 'buybacks', ok: false, partial: null, n: null, error: 'RSI answered 500' },
    ],
    bad: 2,
    sync: null,
  };
  await popAt({ ...signedIn, __demoLocal: { scanReport: badReport } }, '#pp-trouble');
  // As drawn: each row on its own line.
  const trouble = await page.$eval('#pp-trouble', (e) => e.innerText.replace(/\s+/g, ' ').trim());
  const troubleDone = await page.evaluate(() => !!document.getElementById('pp-done'));
  await page.click('#pp-report');
  await sleep(300);
  const reported = await page.evaluate(() => __demo.opened.at(-1) || '');
  trouble ===
    'The Scan Ran Into Trouble Hangar: 20 pledges Buy-Backs: RSI answered 500 Report a Scan Problem' &&
  !troubleDone &&
  /^https:\/\/github\.com\/Draco-Foundry\/open-hangar\/issues\/new\?/.test(reported) &&
  reported.includes(encodeURIComponent('Hangar: problem · Buy-Backs: problem').replace(/%20/g, '+'))
    ? ok('a scan with trouble: the rows not read or read in part, and Report a Scan Problem')
    : fail(`popup scan trouble: ${JSON.stringify({ trouble, troubleDone, reported })}`);

  // The scan's sync asked first (an RSI account new to this connection): the question on
  // Hangar; Not This One keeps it out, and the question goes.
  await popAt(
    {
      ...signedIn,
      __demoLocal: {
        siteUrl: 'https://app.openhangar.space',
        siteLink: {
          token: 't',
          name: 'demo@pilot',
          connectedAt: 1,
          lastSync: T0 - 3600e3,
          accounts: [{ handle: 'Other_Pilot', record: null }],
        },
        scanReport: {
          ...badReport,
          run: 'r7',
          ms: 20e3,
          rows: [{ id: 'hangar', ok: true, partial: null, n: 20, error: null }],
          bad: 0,
          sync: { state: 'ask', msg: null, at: T0 - 20e3 },
        },
      },
    },
    '#pp-pilot',
  );
  const askPilot = await page.$eval('#pp-pilot', (e) => e.textContent.replace(/\s+/g, ' ').trim());
  await page.click('#pp-pilot-no');
  await sleep(300);
  const askedPilot = await page.evaluate(async () => ({
    gone: !document.getElementById('pp-pilot'),
    declined: (await chrome.storage.local.get('siteLink')).siteLink?.declined?.map((p) => p.handle),
  }));
  askPilot.startsWith('Sync Demo_Citizen Too?') &&
  askPilot.endsWith('Sync It Not This One') &&
  askedPilot.gone &&
  askedPilot.declined?.join() === 'Demo_Citizen'
    ? ok("the scan's sync asked about a new RSI account: Sync It or Not This One on Hangar")
    : fail(`popup pilot ask: ${JSON.stringify({ askPilot, askedPilot })}`);

  // Connected, the website's Wishlist off for the extension (its 404), alerts on: the
  // Wishlist the store alerts read, read only as before: named rows, on sale or not, the
  // count, and Full Wishlist to the website.
  const ppSite = 'https://app.openhangar.space';
  const ppWishLink = { token: 't', name: 'demo@pilot', connectedAt: 1, lastSync: T0 - 60e3 };
  await popAt(
    {
      ...signedIn,
      __tab: 'wishlist',
      __demoLocal: {
        siteUrl: ppSite,
        siteLink: ppWishLink,
        alertsOn: true,
        // Zeus first: what's on sale sorts to the top all the same.
        alertsWish: {
          keys: ['ship:zeus-mk-ii-cl', 'ship:avenger-titan', 'sku:9'],
          at: T0 - 60e3,
          connectedAt: 1,
        },
        alertsFeed: {
          data: {
            v: 1,
            ships: [
              { slug: 'avenger-titan', name: 'Avenger Titan', keys: [] },
              { slug: 'zeus-mk-ii-cl', name: 'Zeus Mk II CL', keys: [] },
            ],
            items: [
              {
                id: 'sku-1',
                kind: 'ship',
                name: 'Avenger Titan',
                price: 55,
                sale: ['discount'],
                endsOn: null,
                ships: ['avenger-titan'],
              },
            ],
          },
        },
      },
    },
    '.pp-wlist li',
  );
  const ppWish = await page.evaluate(() => ({
    head: document.getElementById('pp-wish-h').textContent,
    rows: [...document.querySelectorAll('.pp-wlist li')].map((li) =>
      li.textContent.replace(/\s+/g, ' ').trim(),
    ),
    more: document.querySelector('#pp-wish .pp-note')?.textContent || '',
    // One line each: a name and, on sale, its price (no On Sale or Not for Sale line).
    tall: [...document.querySelectorAll('.pp-wlist li')].some((li) => li.offsetHeight > 36),
    remove: !!document.querySelector('#pp-wish input, #pp-wish [aria-label^="Remove"]'),
    asked: __demo.wish.map((w) => `${w.method} ${w.url} ${w.auth}`),
    // The tab's count of Remind Me items on sale: the number shown, a name read out.
    n: document.querySelector('#pp-wish-n [aria-hidden]')?.textContent || '',
    nName: document.querySelector('#pp-wish-n .pp-sr')?.textContent || '',
    // What a screen reader reads for the tab: its text without the hidden number.
    tabName: (() => {
      const b = document.getElementById('pp-tab-wishlist')?.cloneNode(true);
      b?.querySelectorAll('[aria-hidden="true"]').forEach((e) => e.remove());
      return b?.textContent.trim() || '';
    })(),
  }));
  await page.click('#pp-wish-full');
  const wishFull = await page.evaluate(() => __demo.opened.at(-1));
  ppWish.head === 'Your Wishlist · 3' &&
  ppWish.rows.join(' | ') === 'Avenger Titan $55 | Zeus Mk II CL' &&
  ppWish.more === 'And 1 more' &&
  !ppWish.tall &&
  !ppWish.remove &&
  ppWish.n === '1' &&
  ppWish.nName.trim() === '1 in store' &&
  ppWish.tabName === 'Wishlist 1 in store' &&
  ppWish.asked.join() === `GET ${ppSite}/api/v1/wishlist?with=items Bearer t` &&
  wishFull === `${ppSite}/hangar/wishlist`
    ? ok('Wishlist, read only: on sale first, the tab counts it (1, read as "1 in store")')
    : fail(`popup wishlist: ${JSON.stringify({ ppWish, wishFull })}`);
  // No sale feed kept yet: the ship list names the ships (never an empty list over "And
  // N more"), and nothing is said about sales.
  await popAt(
    {
      ...signedIn,
      __tab: 'wishlist',
      __demoLocal: {
        siteUrl: ppSite,
        siteLink: ppWishLink,
        alertsOn: true,
        alertsWish: {
          keys: ['ship:avenger-titan', 'ship:zeus-mk-ii-cl'],
          at: T0 - 60e3,
          connectedAt: 1,
        },
      },
    },
    '#pp-wish-h',
  );
  await page.waitForSelector('.pp-wlist li');
  const wishNoFeed = await page.evaluate(() => ({
    head: document.getElementById('pp-wish-h').textContent,
    rows: [...document.querySelectorAll('.pp-wlist li')].map((li) =>
      li.textContent.replace(/\s+/g, ' ').trim(),
    ),
    more: !!document.querySelector('#pp-wish .pp-note'),
    n: !!document.getElementById('pp-wish-n'),
  }));
  wishNoFeed.head === 'Your Wishlist · 2' &&
  wishNoFeed.rows.join(' | ') === 'Avenger Titan | Zeus Mk II CL' &&
  !wishNoFeed.more &&
  !wishNoFeed.n
    ? ok('Wishlist with no sale feed yet: named from the ship list, no sales, no tab count')
    : fail(`popup wishlist, no feed: ${JSON.stringify(wishNoFeed)}`);
  // The website's Wishlist off and store alerts off: the Wishlist lives on the website.
  await popAt(
    {
      ...signedIn,
      __tab: 'wishlist',
      __demoLocal: { siteUrl: ppSite, siteLink: ppWishLink },
    },
    '#pp-wish-off',
  );
  const wishOff = await page.$eval('#pp-wish-off', (e) =>
    e.textContent.replace(/\s+/g, ' ').trim(),
  );
  wishOff === 'Your Wishlist Lives on openhangar.space Full Wishlist'
    ? ok('Wishlist off on the website, alerts off: Full Wishlist to the website')
    : fail(`popup wishlist, alerts off: ${JSON.stringify({ wishOff })}`);

  // The website takes changes (its extension_wishlist_write on): the items it read, a
  // search on this device (what's typed goes nowhere), add and Remove (no Target Price), one
  // POST each with only the change, and Disconnect deletes the copy kept here.
  const wishItem = (key, name, more = {}) => ({
    key,
    name,
    category: 'ships',
    target: null,
    insurance: null,
    from: null,
    at: 1,
    ...more,
  });
  await popAt(
    {
      ...signedIn,
      __demoWish: {
        mode: 'items',
        items: [
          wishItem('ship:avenger-titan', 'Avenger Titan', { target: 5000, insurance: 'lti' }),
          wishItem('sku:501', 'Cutlass - Ghoulish Green Paint', { category: 'paints' }),
        ],
      },
      __tab: 'wishlist',
      __demoLocal: {
        siteUrl: ppSite,
        siteLink: ppWishLink,
        alertsOn: true,
        alertsFeed: {
          data: {
            v: 1,
            ships: [
              { slug: 'avenger-titan', name: 'Avenger Titan', keys: [] },
              { slug: 'zeus-mk-ii-cl', name: 'Zeus Mk II CL', keys: [] },
            ],
            items: [
              {
                id: 'sku-1',
                kind: 'ship',
                name: 'Avenger Titan',
                price: 55,
                sale: [],
                ships: ['avenger-titan'],
              },
              {
                id: 'sku-501',
                kind: 'paint',
                name: 'Cutlass - Ghoulish Green Paint',
                price: 10,
                sale: [],
                ships: [],
              },
              {
                id: 'upgrade-16',
                kind: 'upgrade',
                name: 'Upgrade to Freelancer',
                price: 110,
                sale: [],
                ships: [],
              },
            ],
          },
        },
      },
    },
    '.pp-wedit li',
  );
  const wishRowsNow = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.pp-wedit li')].map((li) => ({
        text: li.querySelector('.pp-wrow').textContent.replace(/\s+/g, ' ').trim(),
        target: !!li.querySelector('input'),
        remove: li.querySelector('.pp-wx').getAttribute('aria-label'),
        remind: !!li.querySelector('.pp-wsw'),
      })),
    );
  const ppEd = {
    head: await page.$eval('#pp-wish-h', (e) => e.textContent),
    rows: await wishRowsNow(),
    placeholder: await page.$eval('#pp-wish-q', (e) => e.placeholder),
    // A row's name opens our Store's page for what the store sells now (the alerts'
    // address: the id in the fragment).
    links: await page.evaluate(() =>
      [...document.querySelectorAll('.pp-wedit li')].map(
        (li) => li.querySelector('a.pp-aname')?.getAttribute('href') || null,
      ),
    ),
  };
  if (process.env.OH_SHOTS)
    await page.screenshot({ path: path.join(process.env.OH_SHOTS, 'popup-wishlist.png') });
  // Typing finds on the device: the request log doesn't move.
  const ppBefore = await page.evaluate(() => __demo.fetched.length);
  await page.type('#pp-wish-q', 'zeus');
  await page.waitForSelector('.pp-wadd');
  const ppFound = await page.evaluate(
    (n) => ({
      names: [...document.querySelectorAll('.pp-wadd')].map((b) =>
        b.textContent.replace(/\s+/g, ' ').trim(),
      ),
      sent: __demo.fetched.slice(n),
    }),
    ppBefore,
  );
  await page.click('.pp-wadd');
  await page.waitForFunction(() => document.querySelectorAll('.pp-wedit li').length === 3);
  const afterAdd = {
    q: await page.$eval('#pp-wish-q', (e) => e.value),
    focus: await page.evaluate(() => document.activeElement?.id),
    rows: (await wishRowsNow()).map((r) => r.text),
  };
  await page.type('#pp-wish-q', 'upgrade freel');
  await page.waitForFunction(
    () => document.querySelector('.pp-wadd .pp-iname')?.textContent === 'Upgrade to Freelancer',
  );
  await page.click('.pp-wadd');
  await page.waitForFunction(() => document.querySelectorAll('.pp-wedit li').length === 4);
  // Remove the Avenger Titan.
  await page.click('.pp-wedit .pp-wx[aria-label="Remove Avenger Titan"]');
  await page.waitForFunction(() => document.querySelectorAll('.pp-wedit li').length === 3);
  const wishDone = await page.evaluate(async () => ({
    head: document.getElementById('pp-wish-h').textContent,
    rows: [...document.querySelectorAll('.pp-wedit .pp-aname')].map((e) => e.textContent),
    posts: __demo.wish
      .filter((w) => w.method === 'POST')
      .map((w) => ({ auth: w.auth, url: w.url, body: w.body })),
    reads: __demo.wish.filter((w) => w.method === 'GET').length,
    kept: (await chrome.storage.local.get('popupWish')).popupWish?.items?.map((i) => i.key),
    wide: document.documentElement.scrollWidth > 360,
  }));
  const POSTS = [
    { v: 1, do: 'add', item: { kind: 'ship', name: 'Zeus Mk II CL' } },
    { v: 1, do: 'add', item: { kind: 'ccu', id: 'upgrade-16', name: 'Upgrade to Freelancer' } },
    { v: 1, do: 'remove', key: 'ship:avenger-titan' },
  ];
  ppEd.head === 'Your Wishlist · 2' &&
  ppEd.rows[0].text === 'Avenger Titan $55 ✕' &&
  !ppEd.rows.some((r) => r.target) &&
  !ppEd.rows.some((r) => r.remind) &&
  ppEd.rows[0].remove === 'Remove Avenger Titan' &&
  ppEd.rows[1].text === 'Cutlass - Ghoulish Green Paint $10 ✕' &&
  ppEd.placeholder === 'Add a ship, paint or upgrade' &&
  /\/store#item=1$/.test(ppEd.links[0] || '') &&
  /\/store#item=501$/.test(ppEd.links[1] || '') &&
  ppFound.names.slice(0, 3).join() === 'Zeus Mk II CL +,Zeus Mk II ES +,Zeus Mk II MR +' &&
  !ppFound.sent.length &&
  afterAdd.q === '' &&
  afterAdd.focus === 'pp-wish-q' &&
  // Added first on the website's list, shown after what's on sale.
  afterAdd.rows[2] === 'Zeus Mk II CL ✕' &&
  JSON.stringify(wishDone.posts.map((p) => p.body)) === JSON.stringify(POSTS) &&
  wishDone.posts.every((p) => p.auth === 'Bearer t' && p.url === `${ppSite}/api/v1/wishlist`) &&
  wishDone.reads === 1 &&
  wishDone.head === 'Your Wishlist · 3' &&
  wishDone.rows.join() === 'Upgrade to Freelancer,Cutlass - Ghoulish Green Paint,Zeus Mk II CL' &&
  wishDone.kept?.join() === 'ccu:16,ship:zeus-mk-ii-cl,sku:501' &&
  !wishDone.wide
    ? ok(
        'Wishlist editing: search here, add, Remove, no Target Price; one POST each, only the change',
      )
    : fail(`popup wishlist editing: ${JSON.stringify({ ppEd, ppFound, afterAdd, wishDone })}`);
  // A Remove that doesn't go through (the website down, no Retry-After the popup can
  // read): the item stays, the note says so, and the next change waits the website's
  // minute.
  await page.evaluate(() => (__demo.wishDown = true));
  const paintX = '.pp-wedit .pp-wx[aria-label="Remove Cutlass - Ghoulish Green Paint"]';
  await page.click(paintX);
  await page.waitForFunction(
    (x) => document.getElementById('pp-wish-note') && !document.querySelector(x).disabled,
    {},
    paintX,
  );
  await sleep(100);
  const wishDown = await page.evaluate(async () => {
    const { popupWish } = await chrome.storage.local.get('popupWish');
    return {
      rows: [...document.querySelectorAll('.pp-wedit .pp-aname')].map((e) => e.textContent),
      note: document.getElementById('pp-wish-note').textContent,
      sent: __demo.wish.at(-1)?.body,
      held: Number(popupWish?.holdUntil) > Date.now(),
    };
  });
  await page.evaluate(() => (__demo.wishDown = false));
  wishDown.rows.join() === 'Upgrade to Freelancer,Cutlass - Ghoulish Green Paint,Zeus Mk II CL' &&
  wishDown.note === "Couldn't Reach openhangar.space" &&
  wishDown.sent?.do === 'remove' &&
  wishDown.sent?.key === 'sku:501' &&
  wishDown.held
    ? ok("a Remove that didn't go through: the item stays, a minute's hold")
    : fail(`popup wishlist failed remove: ${JSON.stringify(wishDown)}`);
  // Disconnect deletes the copy kept here (the Wishlist stays on the account).
  await page.click('#pp-tab-settings');
  await page.waitForSelector('#pp-disconnect');
  await page.click('#pp-disconnect');
  await page.waitForSelector('#pp-disconnect-yes');
  await page.click('#pp-disconnect-yes');
  await sleep(300);
  const wishGone = await page.evaluate(async () => {
    const got = await chrome.storage.local.get(['popupWish', 'siteLink']);
    return { copy: 'popupWish' in got, link: 'siteLink' in got };
  });
  !wishGone.copy && !wishGone.link
    ? ok("Disconnect deletes the popup's Wishlist copy")
    : fail(`popup disconnect, the Wishlist copy: ${JSON.stringify(wishGone)}`);
  // Remind Me (the website's wishlist_remind on: each item has `remind`): a switch beside
  // each ✕; a click sends which item and on or off, and the switch follows the answer.
  // Without `remind` (the flag off) no switch shows, as checked above.
  await popAt(
    {
      ...signedIn,
      __demoWish: {
        mode: 'items',
        items: [
          wishItem('ship:avenger-titan', 'Avenger Titan', { remind: true }),
          wishItem('sku:501', 'Cutlass - Ghoulish Green Paint', { remind: false }),
        ],
      },
      __tab: 'wishlist',
      __demoLocal: { siteUrl: ppSite, siteLink: ppWishLink },
    },
    '.pp-wedit li',
  );
  const switches = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.pp-wedit .pp-wsw')].map((b) => [
        b.getAttribute('aria-label'),
        b.getAttribute('aria-checked'),
      ]),
    );
  const remindBefore = await switches();
  const twoSwitches = remindBefore.length === 2;
  // The column's label: shown once, not read (each switch has its name), centred over
  // the switches.
  const remindHead = await page.evaluate(() => {
    const h = document.querySelectorAll('#pp-wish-remind-h');
    const r = h[0]?.getBoundingClientRect();
    const s = document.querySelector('.pp-wedit .pp-wsw')?.getBoundingClientRect();
    return {
      count: h.length,
      text: h[0]?.textContent.trim(),
      hidden: h[0]?.getAttribute('aria-hidden'),
      off: r && s ? Math.abs(r.left + r.width / 2 - (s.left + s.width / 2)) : null,
    };
  });
  await page.click('.pp-wedit li:nth-child(1) .pp-wsw');
  await page.waitForFunction(
    () =>
      document.querySelector('.pp-wedit li:nth-child(1) .pp-wsw')?.getAttribute('aria-checked') ===
      'false',
  );
  const remindAfter = {
    states: await switches(),
    sent: await page.evaluate(() =>
      __demo.wish.filter((w) => w.method === 'POST').map((w) => w.body),
    ),
    wide: await page.evaluate(() => document.documentElement.scrollWidth > 360),
  };
  twoSwitches &&
  remindBefore[0][0] === 'Remind me about Avenger Titan' &&
  remindBefore.map((s) => s[1]).join() === 'true,false' &&
  remindAfter.states.map((s) => s[1]).join() === 'false,false' &&
  JSON.stringify(remindAfter.sent) ===
    JSON.stringify([{ v: 1, do: 'save', key: 'ship:avenger-titan', remind: false }]) &&
  !remindAfter.wide &&
  remindHead.count === 1 &&
  remindHead.text === 'Remind Me' &&
  remindHead.hidden === 'true' &&
  remindHead.off != null &&
  remindHead.off <= 3
    ? ok(
        'Wishlist Remind Me: a switch per item, "Remind Me" once above them, one save with which item and on or off',
      )
    : fail(`popup wishlist remind: ${JSON.stringify({ remindBefore, remindAfter, remindHead })}`);
  // Store alerts off: the search finds ships only and its placeholder says so; a search
  // that finds nothing (a paint's name: paints come with the alerts' sale feed) says No
  // matches. under the box; one letter isn't searched, so nothing is said.
  await popAt(
    {
      ...signedIn,
      __demoWish: { mode: 'items', items: [wishItem('ship:avenger-titan', 'Avenger Titan')] },
      __tab: 'wishlist',
      __demoLocal: { siteUrl: ppSite, siteLink: ppWishLink },
    },
    '.pp-wedit li',
  );
  const setWishQ = (v) =>
    page.$eval(
      '#pp-wish-q',
      (e, s) => {
        e.value = s;
        e.dispatchEvent(new Event('input', { bubbles: true }));
      },
      v,
    );
  const wishNoMatch = () =>
    page.evaluate(() => ({
      line: document.getElementById('pp-wish-none')?.textContent ?? null,
      found: document.querySelectorAll('.pp-wadd').length,
    }));
  const offHint = await page.$eval('#pp-wish-q', (e) => [
    e.placeholder,
    e.getAttribute('aria-label'),
  ]);
  await page.type('#pp-wish-q', 'ghoulish');
  await page.waitForSelector('#pp-wish-none');
  const offNone = await wishNoMatch();
  await setWishQ('g');
  await sleep(100);
  const offShort = await wishNoMatch();
  await setWishQ('');
  await page.type('#pp-wish-q', 'zeus');
  await page.waitForSelector('.pp-wadd');
  const offShips = await wishNoMatch();
  offHint.join() === 'Add a ship,Add a ship' &&
  offNone.line === 'No matches.' &&
  offNone.found === 0 &&
  offShort.line === null &&
  offShort.found === 0 &&
  offShips.line === null &&
  offShips.found > 0
    ? ok('Wishlist search, alerts off: Add a ship, and No matches. when a search finds nothing')
    : fail(
        `popup wishlist search, alerts off: ${JSON.stringify({ offHint, offNone, offShort, offShips })}`,
      );

  // Saved Accounts: another account's hangar can be removed (the privacy policy promises
  // it), after a question; Log Out of RSI; Clear Data asks first.
  const alt = await page.evaluate(async () => {
    const { db } = await chrome.storage.local.get('db');
    return { ...db, owner: { nickname: 'Alt_Pilot', displayname: 'Alt Pilot' } };
  });
  await popAt(
    { ...signedIn, __tab: 'settings', __demoLocal: { 'profile:alt_pilot': alt } },
    '#pp-accounts',
  );
  const accts = await page.$$eval('#pp-accounts .pp-acct b', (bs) => bs.map((b) => b.textContent));
  await page.evaluate(() =>
    [...document.querySelectorAll('#pp-accounts .pp-link')]
      .find((b) => b.textContent === 'Remove')
      .click(),
  );
  await sleep(150);
  const askAcct = await page.$eval('#pp-accounts', (e) => e.textContent.replace(/\s+/g, ' '));
  await page.evaluate(() =>
    [...document.querySelectorAll('#pp-accounts .pp-link.warn')]
      .find((b) => b.textContent === 'Remove')
      .click(),
  );
  await sleep(300);
  const afterAcct = await page.evaluate(async () => ({
    names: [...document.querySelectorAll('#pp-accounts .pp-acct b')].map((b) => b.textContent),
    parked: 'profile:alt_pilot' in (await chrome.storage.local.get('profile:alt_pilot')),
  }));
  accts.join() === 'Demo Citizen,Alt Pilot' &&
  askAcct.includes("Remove this account's saved hangar from this browser?") &&
  askAcct.includes('Keep It') &&
  afterAcct.names.join() === 'Demo Citizen' &&
  !afterAcct.parked
    ? ok('Saved Accounts: another account removed after a question, the signed-in one stays')
    : fail(`popup saved accounts: ${JSON.stringify({ accts, askAcct, afterAcct })}`);
  await page.click('#pp-logout');
  await sleep(200);
  const loggedOut = await page.$eval('.pp-settings .pp-note[role="status"]', (e) => e.textContent);
  await page.click('#pp-clear');
  await page.waitForSelector('#pp-clear-ask');
  const clearAsk = await page.$eval('#pp-clear-ask', (e) =>
    e.textContent.replace(/\s+/g, ' ').trim(),
  );
  await page.click('#pp-clear-yes');
  // Nothing scanned is left: the popup's first view, which says so under Scan.
  await page.waitForSelector('#pp-first', { timeout: 3000 }).catch(() => {});
  await sleep(200);
  const ppCleared = await page.evaluate(async () => ({
    note: document.querySelector('#pp-first .pp-note[role="status"]')?.textContent,
    tabs: document.querySelectorAll('[role="tab"]').length,
    db: 'db' in (await chrome.storage.local.get('db')),
  }));
  loggedOut === 'Logged out of RSI.' &&
  clearAsk ===
    'Clear all saved data from this browser? Export a backup first if you might want it. Clear Data Keep It' &&
  ppCleared.note === 'Saved data cleared from this browser.' &&
  !ppCleared.tabs &&
  !ppCleared.db
    ? ok(
        'Log Out of RSI, and Clear Data after its question: back to the first view, said under Scan',
      )
    : fail(`popup log out and clear: ${JSON.stringify({ loggedOut, clearAsk, ppCleared })}`);

  // 375 px wide: still no sideways scroll. A phone (Firefox for Android opens the popup as
  // a page): the whole width, the tabs at the bottom, 48 px targets.
  await page.setViewport({ width: 375, height: 700 });
  await popAt(signedIn, '#pp-value');
  const at375 = await page.evaluate(() => document.documentElement.scrollWidth);
  at375 <= 375 ? ok('375 px: no sideways scroll') : fail(`popup ${at375} px wide at 375`);
  const desktopUA = await browser.userAgent();
  // A touch screen that isn't a phone (a Windows tablet, ChromeOS): still the toolbar
  // popup's 360 px, never the phone layout.
  await page.emulate({
    viewport: { width: 800, height: 600, isMobile: false, hasTouch: true },
    userAgent: desktopUA,
  });
  await popAt(signedIn, '#pp-value');
  const touchDesk = await page.evaluate(() => ({
    phone: document.documentElement.classList.contains('phone'),
    width: Math.round(document.body.getBoundingClientRect().width),
  }));
  !touchDesk.phone && touchDesk.width === 360
    ? ok('a touch screen on a desktop: the 360 px popup, not the phone layout')
    : fail(`popup touch desktop: ${JSON.stringify(touchDesk)}`);
  await page.emulate({
    viewport: { width: 390, height: 844, isMobile: true, hasTouch: true },
    userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0',
  });
  await popAt(signedIn, '#pp-value');
  const ppPhone = await page.evaluate(() => {
    const tabs = document.querySelector('[role="tablist"]').getBoundingClientRect();
    const head = document.querySelector('.pp-hd').getBoundingClientRect();
    return {
      phone: document.documentElement.classList.contains('phone'),
      width: Math.round(document.body.getBoundingClientRect().width),
      wide: document.documentElement.scrollWidth > 390,
      tabsLow: tabs.top > head.bottom + 300 && Math.round(tabs.bottom) >= innerHeight - 1,
      tabH: Math.min(
        ...[...document.querySelectorAll('[role="tab"]')].map(
          (b) => b.getBoundingClientRect().height,
        ),
      ),
      scanH: document.getElementById('pp-scan').getBoundingClientRect().height,
    };
  });
  // A short phone screen, the Hangar tab taller than it: Scan at the top, seen without
  // scrolling, and the tabs still at the bottom (owner, 2026-10-26).
  await page.setViewport({ width: 390, height: 480, isMobile: true, hasTouch: true });
  await popAt(signedIn, '#pp-value');
  const ppPhoneAct = await page.evaluate(() => {
    const act = document.getElementById('pp-act').getBoundingClientRect();
    const tabs = document.querySelector('[role="tablist"]').getBoundingClientRect();
    const scan = document.getElementById('pp-scan').getBoundingClientRect();
    return {
      taller: document.documentElement.scrollHeight > innerHeight,
      above: act.bottom <= tabs.top + 0.5 && scan.top >= 0 && scan.bottom <= innerHeight,
      tabsSeen: tabs.bottom <= innerHeight + 0.5,
    };
  });
  ppPhoneAct.taller && ppPhoneAct.above && ppPhoneAct.tabsSeen
    ? ok('a short phone screen: Scan at the top, seen, the tabs at the bottom')
    : fail(`popup phone pinned Scan: ${JSON.stringify(ppPhoneAct)}`);
  await page.setUserAgent(desktopUA);
  await page.setViewport({ width: 1280, height: 900, isMobile: false, hasTouch: false });
  ppPhone.phone &&
  ppPhone.width === 390 &&
  !ppPhone.wide &&
  ppPhone.tabsLow &&
  ppPhone.tabH >= 48 &&
  ppPhone.scanH >= 48
    ? ok('a phone: the whole width, the tabs at the bottom, 48 px tabs and a 48 px Scan')
    : fail(`popup phone: ${JSON.stringify(ppPhone)}`);
  await page.emulateMediaFeatures([]);
  await page.setViewport({ width: 1280, height: 900 });
  page.off('request', ppAsk);
  !ppAsked.length
    ? ok('no Wishlist request reached the internet (the demo answers each one)')
    : fail(`popup Wishlist request went out: ${JSON.stringify(ppAsked)}`);

  // The basic page (the connector build, src/basic.html), small since 0.4.0: no lists,
  // search, totals or CSV (the popup and openhangar.space have the hangar), only what
  // needs a page that stays open. A scan, Report a Scan Problem, Firefox's asks and
  // Connect, all with every request off this computer refused (it must work with no
  // network).
  console.log('Basic Page');
  const outside = [];
  await page.setRequestInterception(true);
  const offline = (req) => {
    if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(req.url()) || req.url().startsWith('data:'))
      return req.continue();
    outside.push(req.url());
    req.abort('internetdisconnected');
  };
  page.on('request', offline);
  await page.goto(URL0 + 'basic.html', { waitUntil: 'networkidle0' });
  await page.waitForSelector('#bp-about');
  const slim = await page.evaluate(() => ({
    // The landmarks: the top bar is the header, the rest is the one main.
    landmarks:
      document.querySelectorAll('main').length === 1 &&
      !!document.querySelector('header.bp-top') &&
      !document.querySelector('main').contains(document.querySelector('header.bp-top')),
    about: document.getElementById('bp-about').textContent.trim(),
    scan: !!document.getElementById('bp-scan'),
    gone: [
      '#bp-pledges',
      '#bp-buybacks',
      '.bp-tabs',
      '.bp-search',
      '.bp-totals',
      'table',
      '#bp-site',
      '#bp-export-json',
      '#bp-clear',
      '#bp-accounts',
      '#bp-logout',
      '#bp-alerts',
    ].filter((sel) => document.querySelector(sel)),
    csv: [...document.querySelectorAll('button')].some((b) => /CSV/.test(b.textContent)),
  }));
  slim.about ===
    "Open Hangar lives in the toolbar popup now. This page only opens when it needs to ask you something, or when a scan can't run hidden." &&
  slim.scan &&
  slim.landmarks &&
  !slim.gone.length &&
  !slim.csv
    ? ok('the slim page: Scan and its one line; no lists, search, totals, CSV or settings')
    : fail(`basic page slim: ${JSON.stringify(slim)}`);
  // The cart guard's question (the cartGuard flag, off in store builds and here): an ask
  // waiting in session storage shows nothing while the flag is off.
  await page.evaluate(async () => {
    await chrome.storage.session.set({
      cartConfirm: {
        id: 'smoke',
        site: 'openhangar.space',
        count: 3,
        qty: 4,
        at: Date.now(),
        until: Date.now() + 60e3,
      },
    });
  });
  await new Promise((r) => setTimeout(r, 100));
  !(await page.$('#bp-cart'))
    ? ok('cart guard off: no cart question, even with one waiting')
    : fail('basic page: the cart question showed with cartGuard off');
  await page.evaluate(() => chrome.storage.session.remove('cartConfirm'));
  // Opened for openhangar.space (#settings: the popup's Connect, the background's asks):
  // the openhangar.space card and nothing else of the old settings. The demo has no sync
  // site built in, so it's set here (a store build has production's).
  await page.evaluate(async () => {
    await chrome.storage.local.set({ siteUrl: 'https://app.openhangar.space' });
    for (const f of __demo.listeners) f({ siteLink: { newValue: undefined } }, 'local');
    location.hash = '#settings';
  });
  await page.waitForSelector('#bp-site');
  const forSite = await page.evaluate(() => ({
    connect: !!document.getElementById('bp-connect'),
    about: !!document.getElementById('bp-about'),
    others: ['#bp-export-json', '#bp-clear', '#bp-accounts', '#bp-logout', '#bp-alerts'].filter(
      (sel) => document.querySelector(sel),
    ),
  }));
  forSite.connect && !forSite.about && !forSite.others.length
    ? ok('#settings: the openhangar.space card with Connect, and only that')
    : fail(`basic page #settings: ${JSON.stringify(forSite)}`);
  // Connect on Chrome before Before You Connect's Continue: the card first, what we send
  // and never send, without Firefox's line; Not Now closes it and saves nothing.
  await page.click('#bp-connect');
  await page.waitForSelector('#bp-firefox');
  const consentCard = await page.$eval('#bp-firefox', (e) => e.textContent.replace(/\s+/g, ' '));
  await page.click('#bp-firefox .bp-btn:not(.primary)');
  const consentAfter = await page.evaluate(async () => ({
    card: !!document.getElementById('bp-firefox'),
    saved: (await chrome.storage.local.get('dataConsent')).dataConsent ?? null,
  }));
  /Before You Connect/.test(consentCard) &&
  /What we send/.test(consentCard) &&
  /What we never send/.test(consentCard) &&
  !/Why Firefox asks/.test(consentCard) &&
  !consentAfter.card &&
  consentAfter.saved === null
    ? ok('Connect on Chrome: Before You Connect first, no Firefox line; Not Now saves nothing')
    : fail(`basic consent card: ${JSON.stringify({ consentCard, consentAfter })}`);
  await page.goto('about:blank'); // a new document (dropping the hash might only scroll)
  await page.goto(URL0 + 'basic.html', { waitUntil: 'networkidle0' });
  await page.waitForSelector('#bp-about');
  // A scan (RSI stood in for): saved, reported, then one that fails offers Report a
  // Scan Problem, which opens a prefilled GitHub issue.
  const bpScan = await page.evaluate(async () => {
    // Wait for the scan the click started to end (its scanRunning mark gone), not a fixed
    // time: the buy-back step's pause can run past 600 ms. performance.now: the page's clock
    // is set back to the demo's date.
    const scanDone = async () => {
      const end = performance.now() + 8000;
      await new Promise((r) => setTimeout(r, 100));
      while (performance.now() < end) {
        if (!(await chrome.storage.session.get('scanRunning')).scanRunning) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 100));
    };
    // An empty browser, so no buy-back pack is read after the scan (that asks RSI).
    await OH.clearData();
    const item = (i) => ({
      id: String(500 + i),
      name: `Demo Pledge ${i}`,
      value: 10 + i,
      kind: 'ship',
      contents: [],
    });
    OH.scanSource = async (id, onProgress) => {
      const items = id === 'hangar' ? [item(1), item(2)] : [];
      onProgress(1, items.length); // RSI's first page
      await OH.storageSettled();
      return { ok: true, items, scannedAt: Date.now() };
    };
    OH.getReferral = async () => ({ ok: true });
    // What the scan runner (ui/scan/runner.js) stores for other pages: its marks while
    // it runs, gone after; its report, ids and counts only.
    const marks = [];
    const sessionSet = chrome.storage.session.set;
    chrome.storage.session.set = (o) => {
      if (o.scanRunning || o.scanProgress) marks.push(JSON.parse(JSON.stringify(o)));
      return sessionSet(o);
    };
    document.getElementById('bp-scan').click();
    await scanDone();
    chrome.storage.session.set = sessionSet;
    const done = document.getElementById('bp-done')?.textContent || '';
    const stored = {
      report: (await chrome.storage.local.get('scanReport')).scanReport || null,
      left: Object.keys(await chrome.storage.session.get(['scanRunning', 'scanProgress'])),
      running: marks.find((m) => m.scanRunning)?.scanRunning || null,
      parts: [...new Set(marks.filter((m) => m.scanProgress).map((m) => m.scanProgress.part))],
    };
    OH.scanSource = async () => ({ ok: false, error: 'RSI changed something' });
    document.getElementById('bp-scan').click();
    await scanDone();
    stored.failed = (await chrome.storage.local.get('scanReport')).scanReport || null;
    const rep = document.getElementById('bp-report')?.textContent || '';
    const rows = [...document.querySelectorAll('#bp-report li')].map((li) => li.textContent);
    document.getElementById('bp-report-btn')?.click();
    await new Promise((r) => setTimeout(r, 300));
    const opened = __demo.opened.at(-1) || '';
    // Signed out of RSI: the title, and the line under it; nothing to report.
    const getAccount = OH.getAccount;
    OH.getAccount = async () => ({ loggedIn: false });
    document.getElementById('bp-scan').click();
    await scanDone();
    const out = {
      title: document.querySelector('#bp-report b')?.textContent || '',
      line: document.getElementById('bp-signed-out')?.textContent || '',
      report: !!document.getElementById('bp-report-btn'),
    };
    stored.signedOut = (await chrome.storage.local.get('scanReport')).scanReport?.signedOut;
    OH.getAccount = getAccount;
    return { done, rep, rows, opened, out, stored };
  });
  /Scan complete:\s*2 pledges · 0 buy-backs · referrals read/.test(bpScan.done) &&
  /RSI changed something/.test(bpScan.rep) &&
  bpScan.rows.includes('Referrals: read') &&
  bpScan.opened.startsWith('https://github.com/Draco-Foundry/open-hangar/issues/new?')
    ? ok('Scan reports what came home; a failed one offers Report a Scan Problem')
    : fail(`basic scan: ${JSON.stringify(bpScan)}`);
  bpScan.out.title === "You're Signed Out of RSI" &&
  bpScan.out.line ===
    'Nothing was scanned, and your saved hangar is safe. Log in on RSI, then scan again.' &&
  !bpScan.out.report
    ? ok('signed out: the title and the line under it, no Report a Scan Problem')
    : fail(`basic signed out: ${JSON.stringify(bpScan.out)}`);
  // RSI not answering (a 5xx, then a 429): each one's own line in the problem box, and
  // no Report a Scan Problem for either.
  const bpDown = await page.evaluate(async () => {
    // Wait for the scan the click started to end (its scanRunning mark gone), not a fixed
    // time: the buy-back step's pause can run past 600 ms. performance.now: the page's clock
    // is set back to the demo's date.
    const scanDone = async () => {
      const end = performance.now() + 8000;
      await new Promise((r) => setTimeout(r, 100));
      while (performance.now() < end) {
        if (!(await chrome.storage.session.get('scanRunning')).scanRunning) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 100));
    };
    const press = async (answer) => {
      OH.scanSource = async () => answer;
      document.getElementById('bp-scan').click();
      await scanDone();
      return {
        text: document.getElementById('bp-report')?.textContent.replace(/\s+/g, ' ') || '',
        report: !!document.getElementById('bp-report-btn'),
      };
    };
    const five = await press({
      ok: false,
      error: 'RSI responded 503 on page 1.',
      rsiDown: true,
      retryAfter: null,
    });
    const slow = await press({
      ok: false,
      error: 'RSI asked us to slow down',
      rsiDown: true,
      slowDown: true,
      retryAfter: 300,
    });
    return { five, slow };
  });
  if (process.env.OH_SHOTS)
    await page.screenshot({ path: path.join(process.env.OH_SHOTS, 'basic-rsi-wait.png') });
  bpDown.five.text.includes(
    "RSI isn't answering, so the scan stopped. The parts it didn't finish keep your last scan. Try again soon.",
  ) &&
  /RSI asked us to wait, so the scan stopped\. The parts it didn't finish keep your last scan\. Scan again after \d/.test(
    bpDown.slow.text,
  ) &&
  !bpDown.five.report &&
  !bpDown.slow.report
    ? ok(
        'basic page, RSI not answering: a 5xx and a 429 each get their line, no Report a Scan Problem',
      )
    : fail(`basic RSI down: ${JSON.stringify(bpDown)}`);
  const runStore = bpScan.stored;
  const rowsOf = (r) => JSON.stringify(r?.rows?.map((x) => [x.id, x.ok, x.n]));
  runStore.report?.v === 1 &&
  runStore.report.by === 'tab' &&
  runStore.report.reason === 'page' &&
  rowsOf(runStore.report) ===
    JSON.stringify([
      ['hangar', true, 2],
      ['buybacks', true, 0],
      ['referrals', true, null],
    ]) &&
  runStore.report.bad === false &&
  !JSON.stringify(runStore.report).includes('Demo Pledge') &&
  runStore.running?.by === 'tab' &&
  runStore.running.tabId === 42 &&
  typeof runStore.running.run === 'string' &&
  runStore.report.run === runStore.running.run &&
  ['start', 'account', 'hangar', 'buybacks'].every((p) => runStore.parts.includes(p)) &&
  !runStore.left.length &&
  runStore.failed?.bad === true &&
  runStore.failed.rows[0].error === 'RSI changed something' &&
  runStore.signedOut === true
    ? ok('the scan runner stores its marks while it runs and its report, ids only, for other pages')
    : fail(`basic scan storage: ${JSON.stringify(runStore)}`);
  // Another Open Hangar tab scanning (its scanRunning mark): this one's Scan waits and
  // says so; the mark gone, Scan is back (#658).
  const bpElsewhere = await page.evaluate(async () => {
    await chrome.storage.session.set({ scanRunning: { at: Date.now(), tabId: 999 } });
    __demo.listeners.forEach((f) => f({ scanRunning: { newValue: {} } }, 'session'));
    await new Promise((r) => setTimeout(r, 300));
    const during = {
      line: document.getElementById('bp-scan-elsewhere')?.textContent || '',
      off: document.getElementById('bp-scan')?.disabled,
    };
    await chrome.storage.session.remove('scanRunning');
    __demo.listeners.forEach((f) => f({ scanRunning: { oldValue: {} } }, 'session'));
    await new Promise((r) => setTimeout(r, 300));
    return {
      during,
      after: {
        line: !!document.getElementById('bp-scan-elsewhere'),
        off: document.getElementById('bp-scan')?.disabled,
      },
    };
  });
  bpElsewhere.during.line === 'A scan is already running.' &&
  bpElsewhere.during.off === true &&
  !bpElsewhere.after.line &&
  bpElsewhere.after.off === false
    ? ok('a scan in another tab: Scan waits and says so, then comes back')
    : fail(`basic scan elsewhere: ${JSON.stringify(bpElsewhere)}`);
  const outsideNow = outside.filter((u) => !/^https:\/\/openhangar\.space\/status\.json/.test(u));
  outsideNow.length === 0
    ? ok(`no request off this computer but the kill switch file (${outside.length} refused)`)
    : fail(`basic page asked the network: ${outsideNow.join(', ')}`);
  // A phone-width window: no sideways scroll for the page.
  await page.setViewport({ width: 375, height: 800 });
  await page.goto(URL0 + 'basic.html', { waitUntil: 'networkidle0' });
  const narrow = await page.evaluate(() => document.documentElement.scrollWidth);
  narrow <= 375
    ? ok('375 px wide: no sideways scroll')
    : fail(`basic page is ${narrow} px wide at 375`);
  // Firefox, our hangar page asking before Firefox said yes: the Local Mode card, every
  // approved line word for word (owner, 2026-10-10), never the Connect card's words.
  await page.setViewport({ width: 1280, height: 900 });
  const fxHook = await page.evaluateOnNewDocument(() => (window.__demoFirefoxLocal = true));
  await page.goto(URL0 + 'basic.html', { waitUntil: 'networkidle0' });
  await page.waitForSelector('#bp-firefox');
  const fx = await page.$eval('#bp-firefox', (e) => e.textContent.replace(/\s+/g, ' '));
  await page.removeScriptToEvaluateOnNewDocument(fxHook.identifier);
  const fxLines = [
    'Local Mode',
    'What Our Hangar Page Reads, and Why Firefox Asks',
    "The hangar this browser scanned: your pledges, buy-backs, Store Credit and RSI handle. It's your backup file without the scan history, referral code or referral prospects.",
    "Nowhere. The page shows it right here in this browser and doesn't save it. Nothing goes to our servers.",
    "None needed. Saying yes doesn't sign you up or turn on sync.",
    'The page is a website, so we ask Firefox before handing it your hangar. Firefox names what\'s shared from a short fixed list, so pledge prices and Store Credit show up as "financial and payment information".',
    "Nothing changes in Open Hangar. The hangar page can't show your hangar until you say yes, and its Try Again button asks again.",
    'Turn it off any time on Open Hangar\'s "Permissions and data" tab in Firefox\'s add-ons page.',
  ];
  const fxMissing = fxLines.filter((l) => !fx.includes(l));
  !fxMissing.length && !/Before You Connect|What we send/.test(fx)
    ? ok("Firefox: our hangar page's ask shows the Local Mode card, word for word")
    : fail(`basic Firefox card: missing ${JSON.stringify(fxMissing)}`);
  // Access to RSI turned off (Firefox's add-ons page): the card with its reason and
  // Allow Access to RSI instead of a scan that can only fail, a scan asked for from the
  // popup waits for it, and one click asks the browser and scans (owner, 2026-10-09).
  const rsiCheck = async (mode) => {
    const hook = await page.evaluateOnNewDocument((m) => (window.__demoNoRsi = m), mode);
    await page.goto(URL0 + 'basic.html', { waitUntil: 'networkidle0' });
    await page.removeScriptToEvaluateOnNewDocument(hook.identifier);
    await page.waitForSelector('#bp-rsi-access');
    return page.evaluate(async () => {
      let scans = 0;
      OH.scanSource = async (id) => {
        scans++;
        return { ok: true, items: [], scannedAt: Date.now() };
      };
      OH.getReferral = async () => ({ ok: true });
      // The demo's saved buy-backs: their own pages aren't asked for here either.
      OH.fetchBuybackDetails = async () => ({ done: 0, errors: 0, total: 0 });
      // The demo pilot is a subscriber, so a store build's scan reads the Subscriber
      // Store (the subStore flag): stood in for and counted, as RSI is off here.
      let subStore = 0;
      OH.getSubStore = async () => {
        subStore++;
        return { ok: false, error: 'busy' };
      };
      const card = document.getElementById('bp-rsi-access').textContent.replace(/\s+/g, ' ');
      // The popup's Scan (src/background.js requestScan) while access is off.
      const scanRequest = { at: Date.now(), tabId: 42 };
      await chrome.storage.session.set({ scanRequest });
      for (const f of __demo.listeners) f({ scanRequest: { newValue: scanRequest } }, 'session');
      await new Promise((r) => setTimeout(r, 300));
      const held = { scans, report: !!document.querySelector('#bp-report, #bp-done') };
      document.getElementById('bp-rsi-allow').click();
      await new Promise((r) => setTimeout(r, 600));
      return {
        card,
        held,
        asked: __demo.asked.filter((o) => o === 'https://robertsspaceindustries.com/*').length,
        scans,
        subStore,
        cardAfter: !!document.getElementById('bp-rsi-access'),
        done: !!document.getElementById('bp-done'),
        failed: !!document.getElementById('bp-report'),
      };
    });
  };
  const rsiYes = await rsiCheck(true);
  rsiYes.card.includes(
    'Scan reads your hangar on robertsspaceindustries.com, and only there. Allow it once and the scan starts.',
  ) &&
  rsiYes.card.includes('Allow Access to RSI') &&
  rsiYes.held.scans === 0 &&
  !rsiYes.held.report &&
  rsiYes.asked === 1 &&
  rsiYes.scans > 0 &&
  rsiYes.subStore === 1 &&
  !rsiYes.cardAfter &&
  rsiYes.done
    ? ok(
        'RSI access off: the reason and Allow Access to RSI, no failed scan; one click allows and scans',
      )
    : fail(`basic RSI access: ${JSON.stringify(rsiYes)}`);
  const rsiNo = await rsiCheck('deny');
  rsiNo.asked === 1 &&
  rsiNo.scans === 0 &&
  rsiNo.subStore === 0 &&
  rsiNo.cardAfter &&
  !rsiNo.failed &&
  !rsiNo.done
    ? ok('RSI access refused: the card stays, still no scan and no failure')
    : fail(`basic RSI access refused: ${JSON.stringify(rsiNo)}`);
  // A too-soon sync (429) on the basic page, offline: the time Sync Now works again,
  // and Sync Now meanwhile asks nothing and shows the website's calm words.
  await page.goto(URL0 + 'basic.html#settings', { waitUntil: 'networkidle0' });
  const askedBefore = outside.length;
  const bpWait = await page.evaluate(async () => {
    const until = Date.now() + 4 * 60e3;
    const said = 'openhangar.space just took a sync for this account.';
    const siteLink = {
      token: 't',
      name: 'demo@pilot',
      connectedAt: 1,
      lastSync: Date.now() - 60e3,
      wait: { reason: 'too-soon', until, said },
    };
    const wishImport = { link: 1, done: 1, sent: 0 }; // no wishlist import asked
    await chrome.storage.local.set({
      siteLink,
      wishImport,
      siteUrl: 'https://app.openhangar.space',
    });
    for (const f of __demo.listeners) f({ siteLink: { newValue: siteLink } }, 'local');
    await new Promise((r) => setTimeout(r, 300));
    [...document.querySelectorAll('#bp-site .bp-btn')]
      .find((b) => b.textContent === 'Sync Now')
      .click();
    await new Promise((r) => setTimeout(r, 300));
    const time = new Date(until).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
    return {
      card: document.getElementById('bp-site').textContent.replace(/\s+/g, ' '),
      calm: !!document.querySelector('#bp-site .bp-msg.calm'),
      said,
      time,
    };
  });
  const askedNow = outside.slice(askedBefore).filter((u) => !/status\.json/.test(u));
  bpWait.card.includes(`Try again at ${bpWait.time}. The last sync was moments ago.`) &&
  bpWait.card.includes(bpWait.said) &&
  bpWait.calm &&
  !askedNow.length &&
  !/429|responded/.test(bpWait.card)
    ? ok(`a too-soon sync: the time (${bpWait.time}) and the website's calm words, no error code`)
    : fail(`basic sync wait: ${JSON.stringify({ bpWait, askedNow })}`);
  // Connected: Disconnect asks first, two equal buttons side by side, one line each
  // (owner, 2026-10-09); Stay Connected keeps the link, Disconnect drops it. At phone
  // width, the narrowest the question gets. Nothing is sent: the website's half is
  // stood in for.
  await page.setViewport({ width: 375, height: 800 });
  await page.goto(URL0 + 'basic.html#settings', { waitUntil: 'networkidle0' });
  await page.evaluate(async () => {
    OH.siteDisconnect = async () => {
      __demo.disconnected = true;
      await chrome.storage.local.remove('siteLink');
      for (const f of __demo.listeners) f({ siteLink: { newValue: undefined } }, 'local');
    };
    const siteLink = { token: 't', name: 'demo@pilot', connectedAt: 1, lastSync: Date.now() };
    // The wishlist already went for this connection: no import asked of the website.
    const wishImport = { link: 1, done: 1, sent: 0 };
    await chrome.storage.local.set({
      siteLink,
      wishImport,
      siteUrl: 'https://app.openhangar.space',
    });
    for (const f of __demo.listeners) f({ siteLink: { newValue: siteLink } }, 'local');
  });
  await page.waitForSelector('#bp-disconnect');
  await page.click('#bp-disconnect');
  await page.waitForSelector('#bp-disconnect-ask');
  const dc = await page.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect();
    const line = (id) => parseFloat(getComputedStyle(document.getElementById(id)).lineHeight);
    const stay = box('bp-stay');
    const go = box('bp-disconnect-yes');
    return {
      text: document.getElementById('bp-disconnect-ask').textContent.replace(/\s+/g, ' '),
      sameRow: Math.abs(stay.top - go.top) < 1,
      equal: Math.abs(stay.width - go.width) < 1,
      oneLine: stay.height < 2 * line('bp-stay') && go.height < 2 * line('bp-disconnect-yes'),
      focused: document.activeElement?.id === 'bp-stay',
      wide: document.documentElement.scrollWidth > 375,
    };
  });
  await page.click('#bp-stay');
  const stayed = await page.evaluate(
    () => !!document.getElementById('bp-disconnect') && !__demo.disconnected,
  );
  await page.click('#bp-disconnect');
  await page.waitForSelector('#bp-disconnect-yes');
  await page.click('#bp-disconnect-yes');
  await page.waitForSelector('#bp-connect');
  const dropped = await page.evaluate(
    async () => __demo.disconnected && !(await chrome.storage.local.get('siteLink')).siteLink,
  );
  dc.text.includes('Disconnect From openhangar.space?') &&
  dc.sameRow &&
  dc.equal &&
  dc.oneLine &&
  dc.focused &&
  !dc.wide &&
  stayed &&
  dropped
    ? ok(
        'Disconnect asks first: two equal buttons side by side, one line each; Stay Connected keeps it',
      )
    : fail(`basic Disconnect: ${JSON.stringify({ dc, stayed, dropped })}`);
  // Connect This Browser on the website while connected, and the sign-in window comes
  // back with another account (connect hardening, #669): nothing is replaced or synced
  // until the question naming both is answered. Stay keeps the link and gives the new
  // token back (Switch, OH.siteLinkSave: test/site-sync.test.js, then the page goes on to
  // My Hangar). At phone width. The window and the website are stood in for.
  await page.goto(URL0 + 'basic.html#settings', { waitUntil: 'networkidle0' });
  const acctSw = await page.evaluate(async () => {
    const redirect = 'https://demo.chromiumapp.org/';
    const dropped = [];
    chrome.identity = {
      getRedirectURL: () => redirect,
      launchWebAuthFlow: async ({ url }) =>
        `${redirect}?code=c&state=${new URL(url).searchParams.get('state')}&sync=0`,
    };
    window.fetch = async (url, init) => {
      if (init?.method === 'DELETE') dropped.push(init.headers.authorization);
      return new Response(JSON.stringify({ token: 't-new', name: 'Someone Else' }));
    };
    const was = { token: 't-mine', name: 'demo@pilot', connectedAt: 1, lastSync: Date.now() };
    // Connected before, so Before You Connect was agreed then (ui/basic/consent.js).
    await chrome.storage.local.set({
      siteLink: was,
      siteUrl: 'https://app.openhangar.space',
      dataConsent: { v: 1, at: 1 },
    });
    for (const f of __demo.listeners) f({ siteLink: { newValue: was } }, 'local');
    await chrome.storage.session.set({ siteConnectAsk: { at: Date.now(), tabId: null } });
    for (const f of __demo.listeners)
      f({ siteConnectAsk: { newValue: { at: Date.now() } } }, 'session');
    for (let i = 0; i < 50 && !document.getElementById('bp-switch'); i++)
      await new Promise((r) => setTimeout(r, 50));
    const box = document.getElementById('bp-switch');
    const before = (await chrome.storage.local.get('siteLink')).siteLink.token;
    const text = box?.textContent.replace(/\s+/g, ' ').trim();
    const wide = document.documentElement.scrollWidth > 375;
    const yes = !!document.getElementById('bp-switch-yes');
    document.getElementById('bp-switch-no')?.click();
    await new Promise((r) => setTimeout(r, 300));
    const after = (await chrome.storage.local.get('siteLink')).siteLink?.token;
    const gone = !document.getElementById('bp-switch');
    return { text, wide, yes, before, after, dropped, gone };
  });
  acctSw.text?.includes('demo@pilot') &&
  acctSw.text.includes('Someone Else') &&
  acctSw.yes &&
  !acctSw.wide &&
  acctSw.before === 't-mine' &&
  acctSw.after === 't-mine' &&
  acctSw.dropped.join() === 'Bearer t-new' &&
  acctSw.gone
    ? ok('another account from Connect: asked first, naming both; Stay keeps the link')
    : fail(`basic account switch: ${JSON.stringify(acctSw)}`);
  // No sign-in window (Firefox for Android, #764): Connect shows a code and opens the
  // website's code page with it; approved there with another account, the same question
  // comes first. The website is stood in for.
  await page.goto(URL0 + 'basic.html#settings', { waitUntil: 'networkidle0' });
  const byCode = await page.evaluate(async () => {
    chrome.identity = undefined;
    if (globalThis.browser) globalThis.browser.identity = undefined;
    const opened = [];
    chrome.tabs.create = ({ url }) => opened.push(url);
    let approved = false;
    window.fetch = async (url) => {
      if (String(url).endsWith('/api/link/start'))
        return new Response(
          JSON.stringify({
            device_code: 'd',
            user_code: 'K7Q-4PX',
            verification_uri: 'https://elsewhere.example/link',
            expires_in: 600,
            interval: 0.05,
          }),
        );
      if (String(url).endsWith('/api/link/poll'))
        return new Response(
          JSON.stringify(
            approved
              ? { status: 'approved', token: 't-code', name: 'Someone Else' }
              : { status: 'pending' },
          ),
        );
      return new Response('{}');
    };
    const was = { token: 't-mine', name: 'demo@pilot', connectedAt: 1, lastSync: Date.now() };
    // Connected before, so Before You Connect was agreed then (ui/basic/consent.js).
    await chrome.storage.local.set({
      siteLink: was,
      siteUrl: 'https://app.openhangar.space',
      dataConsent: { v: 1, at: 1 },
    });
    for (const f of __demo.listeners) f({ siteLink: { newValue: was } }, 'local');
    await chrome.storage.session.set({ siteConnectAsk: { at: Date.now(), tabId: null } });
    for (const f of __demo.listeners)
      f({ siteConnectAsk: { newValue: { at: Date.now() } } }, 'session');
    for (let i = 0; i < 50 && !document.getElementById('bp-code'); i++)
      await new Promise((r) => setTimeout(r, 50));
    const code = document.getElementById('bp-code')?.textContent.replace(/\s+/g, ' ').trim();
    const wide = document.documentElement.scrollWidth > 375;
    approved = true;
    for (let i = 0; i < 50 && !document.getElementById('bp-switch'); i++)
      await new Promise((r) => setTimeout(r, 50));
    const asked = !!document.getElementById('bp-switch');
    const before = (await chrome.storage.local.get('siteLink')).siteLink.token;
    document.getElementById('bp-switch-no')?.click();
    await new Promise((r) => setTimeout(r, 300));
    const after = (await chrome.storage.local.get('siteLink')).siteLink?.token;
    return { code, wide, opened, asked, before, after };
  });
  byCode.code?.includes('Approve this code on openhangar.space') &&
  byCode.code.includes('K7Q-4PX') &&
  !byCode.wide &&
  byCode.opened.join() === 'https://app.openhangar.space/link?code=K7Q-4PX' &&
  byCode.asked &&
  byCode.before === 't-mine' &&
  byCode.after === 't-mine'
    ? ok('no sign-in window: a code on the website code page, then the account question')
    : fail(`basic connect by code: ${JSON.stringify(byCode)}`);
  // Off the guard only now: the runner's sync uses the page's own fetch, not the stand-in
  // above, so the earlier checks stay offline and never reach the real website (CORS).
  page.off('request', offline);
  await page.setRequestInterception(false);
  await page.setViewport({ width: 1280, height: 900 });

  // Extension Alerts (the `alerts` flag; the connector pages are served as a build with
  // it on): no bell (the Wishlist tab's count took its place, checked with the Wishlist
  // above), Fleet News on the Hangar tab (opening the popup marks the matches seen, an
  // item opens our Store), and the basic page's switch (on asks for Notifications first,
  // off gives them back).
  console.log('Store Alerts');
  await page.setViewport({ width: 360, height: 600 });
  await page.goto(URL0 + 'popup.html', { waitUntil: 'networkidle0' });
  await page.waitForSelector('[role="tab"]');
  const alOff = await page.evaluate(() => ({
    bell: !!document.querySelector('#pp-bell, #pp-alerts'),
    n: !!document.getElementById('pp-wish-n'),
  }));
  !alOff.bell && !alOff.n
    ? ok('no bell and no Alerts view; no Wishlist count with nothing on sale')
    : fail(`popup alerts off: ${JSON.stringify(alOff)}`);
  const why = (w, ships = []) => ({ why: w, ships });
  const alState = {
    alertsOn: true,
    // A tab saved by an older version: the popup opens on Hangar all the same.
    popupPrefs: { tab: 'settings' },
    alerts: {
      v: 1,
      checkedAt: Date.now() - 60e3,
      items: [
        {
          id: 'sku-19623',
          name: 'Sabre Raven EX',
          kind: 'ship',
          price: 185,
          sale: ['limited'],
          endsOn: '2026-10-15',
          why: [why('paint', ['Sabre Raven EX'])],
        },
        {
          id: 'sku-19699',
          name: 'Constellation Mk IV - Nightbreak Paint',
          kind: 'paint',
          price: 11,
          sale: ['listed'],
          endsOn: null,
          why: [why('paint', ['Constellation Andromeda'])],
        },
        {
          id: 'sku-19700',
          name: 'Cutlass Black',
          kind: 'ship',
          price: 110,
          sale: ['limited'],
          endsOn: null,
          why: [why('limited', ['Cutlass Black'])],
        },
      ],
      known: { 'sku-19623|paint': 1, 'sku-19699|paint': 2, 'sku-19700|limited': 3 },
      seen: { 'sku-19699|paint': 3 },
      gone: {},
    },
  };
  const alHook = await page.evaluateOnNewDocument((st) => (window.__demoAlerts = st), alState);
  await page.goto('about:blank');
  await page.goto(URL0 + 'popup.html', { waitUntil: 'networkidle0' });
  await page.waitForSelector('#pp-news');
  const alHome = await page.evaluate(() => ({
    tab: document.querySelector('[role="tab"][aria-selected="true"]')?.id,
    news: [...document.querySelectorAll('#pp-news .pp-item')].map((b) =>
      b.textContent.replace(/\s+/g, ' ').trim(),
    ),
    // The row's arrow is a drawn chevron since the arrow sweep, not a text glyph.
    chev: document.querySelectorAll('#pp-news .pp-item .pp-chev svg.chev').length,
    names: [...document.querySelectorAll('#pp-news .pp-item')].map((b) =>
      b.getAttribute('aria-label'),
    ),
    // Plain rows (owner, 2026-10-23): no box, the reason on one line (an ellipsis when long).
    plain: [...document.querySelectorAll('#pp-news .pp-item')].every((b) => {
      const st = getComputedStyle(b);
      const why = b.querySelector('.pp-itext small');
      return (
        st.borderTopWidth === '0px' &&
        st.backgroundColor === 'rgba(0, 0, 0, 0)' &&
        why.getClientRects().length === 1 &&
        getComputedStyle(why).textOverflow === 'ellipsis' &&
        why.scrollHeight <= why.clientHeight + 1
      );
    }),
    sent: __demo.sent.map((m) => m.ohPopup),
  }));
  alHome.tab === 'pp-tab-hangar' &&
  alHome.news.length === 3 &&
  alHome.news[0] ===
    'Not seen yet: Sabre Raven EX Paint for your Sabre Raven EX, in the store this week' &&
  alHome.names[0] ===
    'Not seen yet: Sabre Raven EX, Paint for your Sabre Raven EX, in the store this week' &&
  alHome.names[2] ===
    'Constellation Mk IV - Nightbreak Paint, Paint for your Constellation Andromeda, in the store this week' &&
  alHome.plain &&
  alHome.news[1] === 'Not seen yet: Cutlass Black Limited-time sale: Cutlass Black' &&
  alHome.news[2].startsWith('Constellation Mk IV - Nightbreak Paint') &&
  alHome.chev === 3 &&
  alHome.sent.includes('alerts-seen')
    ? ok(
        'Fleet News on Hangar: paint and limited sales for your ships, unseen first, all marked seen',
      )
    : fail(`popup fleet news: ${JSON.stringify(alHome)}`);
  // Scan always in view (owner, 2026-10-23): with three Fleet News items the Hangar tab
  // fits Chrome's 600 px popup, and a shorter window keeps Scan's area pinned to the
  // bottom.
  const scanSeen = () =>
    page.evaluate(() => ({
      taller: document.documentElement.scrollHeight > innerHeight,
      seen: document.getElementById('pp-scan').getBoundingClientRect().bottom <= innerHeight,
    }));
  const fit600 = await scanSeen();
  await page.setViewport({ width: 360, height: 420 });
  await sleep(100);
  const fit420 = await scanSeen();
  await page.setViewport({ width: 360, height: 600 });
  !fit600.taller && fit600.seen && fit420.taller && fit420.seen
    ? ok('Hangar with three Fleet News items fits 600 px; shorter, Scan stays pinned in view')
    : fail(`popup Scan in view: ${JSON.stringify({ fit600, fit420 })}`);
  await page.click('#pp-news .pp-item');
  const alRow = await page.evaluate(() => __demo.opened.at(-1));
  await page.click('#pp-news-wishlist');
  const alTab = await page.evaluate(
    () => document.querySelector('[role="tab"][aria-selected="true"]')?.id,
  );
  alTab === 'pp-tab-wishlist'
    ? ok("Fleet News's link opens the Wishlist tab")
    : fail(`fleet news link went to ${alTab}`);
  alRow === 'https://openhangar.space/store#item=19623'
    ? ok('a Fleet News item opens that item on our Store')
    : fail(`fleet news item went to ${alRow}`);
  await page.removeScriptToEvaluateOnNewDocument(alHook.identifier);
  // Alerts on with nothing that's news for your ships: Fleet News says so, with no link.
  const quiet = {
    ...alState,
    popupPrefs: { tab: 'hangar' },
    alerts: { ...alState.alerts, items: [] },
  };
  const quietHook = await page.evaluateOnNewDocument((st) => (window.__demoAlerts = st), quiet);
  await page.goto('about:blank');
  await page.goto(URL0 + 'popup.html', { waitUntil: 'networkidle0' });
  await page.waitForSelector('#pp-news');
  const alQuiet = await page.evaluate(() => ({
    none: document.getElementById('pp-news-none')?.textContent || '',
    items: document.querySelectorAll('#pp-news .pp-item').length,
    link: !!document.getElementById('pp-news-wishlist'),
  }));
  await page.removeScriptToEvaluateOnNewDocument(quietHook.identifier);
  alQuiet.none === 'No news for your ships right now.' && !alQuiet.items && !alQuiet.link
    ? ok('Fleet News with nothing for your ships: "No news for your ships right now."')
    : fail(`popup fleet news empty: ${JSON.stringify(alQuiet)}`);
  await page.setViewport({ width: 1280, height: 900 });
  // The alerts switch is the popup's since 0.4.0: the basic page has none.
  await page.goto(URL0 + 'basic.html#settings', { waitUntil: 'networkidle0' });
  await page.waitForSelector('#bp-scan:not([disabled])');
  const noSwitch = await page.evaluate(() => !document.querySelector('#bp-alerts, #bp-alerts-on'));
  noSwitch
    ? ok("the basic page has no alerts switch (it's the popup's)")
    : fail('basic page: an alerts switch is still there');
  await page.setViewport({ width: 1280, height: 900 });

  // The hidden scan page (src/scan.html, ui/scan/main.js), as Firefox's frame: it takes
  // the scan asked of its run, says it's still there as it reads (the event page would
  // be suspended otherwise), saves its report and says it's done. Offline, RSI stood in
  // for (__demoScan).
  console.log('Hidden Scan Page');
  const hiddenRun = 'smoke1-0a0b0c0d0e0f';
  const scanHook = await page.evaluateOnNewDocument((r) => {
    window.__demoScan = true;
    window.__demoSession = {
      scanRequest: { at: Date.now(), tabId: null, reason: 'popup', run: r, by: 'frame' },
    };
  }, hiddenRun);
  await page.setRequestInterception(true);
  const asked = [];
  const cutOff = (req) => {
    if (/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(req.url()) || req.url().startsWith('data:'))
      return req.continue();
    asked.push(req.url());
    req.abort('internetdisconnected');
  };
  page.on('request', cutOff);
  await page.goto(`${URL0}scan.html?run=${hiddenRun}&by=frame&v=0.4.0`, { waitUntil: 'load' });
  await page
    .waitForFunction(() => __demo.sent.some((m) => m.ohScan?.op === 'done'), { timeout: 30000 })
    .catch(() => {});
  const hidden = await page.evaluate(async () => ({
    sent: __demo.sent.map((m) => m.ohScan?.op || Object.keys(m)[0]),
    done: __demo.sent.find((m) => m.ohScan?.op === 'done')?.ohScan || null,
    report: (await chrome.storage.local.get('scanReport')).scanReport || null,
    left: Object.keys(
      await chrome.storage.session.get(['scanRequest', 'scanRunning', 'scanProgress']),
    ),
    text: document.body.innerText.trim(),
  }));
  page.off('request', cutOff);
  await page.setRequestInterception(false);
  await page.removeScriptToEvaluateOnNewDocument(scanHook.identifier);
  hidden.done?.run === hiddenRun &&
  hidden.sent.includes('ping') &&
  hidden.sent.at(-1) === 'done' &&
  hidden.report?.run === hiddenRun &&
  hidden.report.by === 'frame' &&
  hidden.report.reason === 'popup' &&
  hidden.report.rows?.[0]?.n === 2 &&
  !hidden.left.length &&
  !hidden.text
    ? ok('the hidden page: takes its run, pings as it reads, reports, says done, shows nothing')
    : fail(`hidden scan page: ${JSON.stringify(hidden)}`);
  const offStatus = asked.filter((u) => !/^https:\/\/openhangar\.space\/status\.json/.test(u));
  !offStatus.length
    ? ok(`the hidden page asked nothing off this computer but the kill switch file`)
    : fail(`hidden scan page asked the network: ${offStatus.join(', ')}`);
} finally {
  await browser.close();
  server.kill();
}

if (failures.length) {
  console.log(`\n${failures.length} UI check(s) failed.`);
  process.exit(1);
}
console.log('\nAll UI checks passed.');
