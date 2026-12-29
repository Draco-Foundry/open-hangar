/*
 * run.mjs — regenerate the store screenshots (`npm run screenshots`).
 * ---------------------------------------------------------------------------
 * Serves the REAL dashboard from src/ on localhost, with two extra scripts
 * injected into dashboard.html:
 *   demo-shim.js       stubs chrome.* (in-memory storage seeded with a
 *                      fictional demo account) and routes public RSI
 *                      ship-matrix lookups through the local proxy
 *   demo-after-lib.js  swaps the live account/referral calls for demo data
 *   demo-clock.js      runs the page at a fixed date (2026-10-01 15:00 UTC), so
 *                      date-dependent demo data never drifts (OH_DEMO_NOW)
 * Then drives your installed Chrome (puppeteer-core, no browser download) at
 * exactly 1280x800 and saves one JPEG per view into docs/store-assets/.
 *
 * No personal data: nothing reads your RSI session, and the proxy only allows
 * GETs to public endpoints, without cookies.
 *
 * Chrome is found automatically; override with CHROME_PATH=/path/to/chrome.
 * `npm run demo` serves the same demo dashboard without capturing, for trying
 * UI changes by hand at http://localhost:8323.
 *
 * `npm run screenshots -- --popup` captures the store listing's popup Settings shot
 * instead (docs/store-assets/screenshot-058-3-settings.jpg and .png): the demo's
 * connected, signed-in account, the store build's flags (the registry's defaults), on the
 * listing's 1280x800 dark backdrop, as the 0.4.0 set was framed. OH_SHOT_NAME=<name>
 * picks another file name (without the extension); OH_SHOT_TAB=hangar or wishlist shoots that
 * tab instead of Settings; OH_SHOT_THEME=light shoots it in light mode;
 * OH_SHOT_VERSION=0.5.9 sets the version label (before the release bumps the manifest).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = path.join(ROOT, 'src');
const OUT = path.join(ROOT, 'docs', 'store-assets');
// DEMO_PORT lets two checkouts run the demo or the UI test at once.
const PORT = Number(process.env.DEMO_PORT) || 8323;

// Order = store listing order (first is the hero shot).
const VIEWS = ['inventory', 'home', 'referrals', 'buybacks', 'stats'];

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};
const PROXY_ALLOW = /^https:\/\/robertsspaceindustries\.com\/ship-matrix\//;
const proxyCache = new Map();

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const hit = candidates.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('Chrome not found — set CHROME_PATH to your Chrome/Chromium binary.');
  return hit;
}

// The demo runs at a fixed moment (demo-clock.js) so its dates read the same every
// day. OH_DEMO_NOW=2026-12-24T12:00:00Z picks another moment; OH_DEMO_NOW=real
// uses the real clock.
const DEMO_NOW = process.env.OH_DEMO_NOW || '';

// dashboard.html with the demo scripts injected: the clock first in <head>, before
// any page script, then the shims around parser.js / lib.js.
const demoClock = () =>
  (DEMO_NOW ? `<script>window.__OH_DEMO_NOW = ${JSON.stringify(DEMO_NOW)};</script>\n    ` : '') +
  '<script src="/__demo/demo-clock.js"></script>';
function demoDashboard() {
  return fs
    .readFileSync(path.join(SRC, 'dashboard.html'), 'utf8')
    .replace('<head>', `<head>\n    ${demoClock()}`)
    .replace(
      '<script src="scraper/parser.js"></script>',
      '<script src="/__demo/demo-shim.js"></script>\n    <script src="scraper/parser.js"></script>',
    )
    .replace(
      '<script src="lib.js"></script>',
      '<script src="lib.js"></script>\n    <script src="/__demo/demo-after-lib.js"></script>',
    );
}
// The connector's own pages (src/popup.html, src/basic.html, the hidden src/scan.html): the
// same shims, before flags.js, plus
// what only those pages use (demo-connector.js: session storage, change events, the
// popup's message to the background). Their flags are a connector build's, Extension
// Alerts and the Daily Scan Reminder (the autoScan flag) on (connectorFlags), as
// `--flag localMode=on --flag connector=on --flag alerts=on --flag autoScan=on` builds
// them.
function demoConnectorPage(file) {
  return fs
    .readFileSync(path.join(SRC, file), 'utf8')
    .replace('<head>', `<head>\n    ${demoClock()}`)
    .replace(
      '<script src="flags.js"></script>',
      '<script src="/__demo/demo-shim.js"></script>\n    <script src="/__demo/demo-connector.js"></script>\n    <script src="/__connector-flags.js"></script>',
    )
    .replace(
      '<script src="lib.js"></script>',
      '<script src="lib.js"></script>\n    <script src="/__demo/demo-after-lib.js"></script>',
    );
}

// src/flags.js as a connector build with Extension Alerts writes it (scripts/pack.mjs).
const connectorFlags = () =>
  fs
    .readFileSync(path.join(SRC, 'flags.js'), 'utf8')
    .replace(
      'const BUILD_VALUES = {};',
      'const BUILD_VALUES = {"sync":true,"orgFleet":false,"localMode":true,"connector":true,"alerts":true,"autoScan":true' +
        // OH_DEMO_FIRST_RUN=1: the first-run setup too (basic.html#setup), off in the store.
        (process.env.OH_DEMO_FIRST_RUN === '1' ? ',"firstRun":true' : '') +
        // OH_DEMO_RSI_CHANGE=1: the popup's RSI-changed notice (rsiChangeNotice), off in the store.
        (process.env.OH_DEMO_RSI_CHANGE === '1' ? ',"rsiChangeNotice":true' : '') +
        // OH_DEMO_CART_GUARD=1: the basic page's cart question (cartGuard), off in the store.
        (process.env.OH_DEMO_CART_GUARD === '1' ? ',"cartGuard":true' : '') +
        '};',
    );

async function handle(req, res) {
  const u = new URL(req.url, 'http://localhost');

  if (u.pathname === '/__connector-flags.js') {
    return res
      .writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' })
      .end(connectorFlags());
  }

  if (u.pathname === '/proxy') {
    const target = u.searchParams.get('u') || '';
    // A buy-back's own page needs a signed-in session; serve the saved sample.
    if (/\/pledge\/buyback\/\d+/.test(target)) {
      return res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(fs.readFileSync(path.join(SRC, '..', 'test', 'fixtures', 'buyback-detail.html')));
    }
    if (!PROXY_ALLOW.test(target)) return res.writeHead(403).end();
    try {
      if (!proxyCache.has(target)) {
        const r = await fetch(target, { headers: { accept: 'application/json' } });
        proxyCache.set(target, {
          status: r.status,
          type: r.headers.get('content-type') || 'application/json',
          body: Buffer.from(await r.arrayBuffer()),
        });
      }
      const c = proxyCache.get(target);
      return res.writeHead(c.status, { 'content-type': c.type }).end(c.body);
    } catch (e) {
      return res.writeHead(502).end(String(e));
    }
  }

  if (['/popup.html', '/basic.html', '/scan.html'].includes(u.pathname)) {
    return res
      .writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
      .end(demoConnectorPage(u.pathname.slice(1)));
  }
  if (u.pathname === '/' || u.pathname === '/dashboard.html') {
    return res
      .writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
      .end(demoDashboard());
  }

  // RSI Spectrum Patch Notes (a POST too): the saved fixture.
  if (u.pathname === '/__patchnotes.json') {
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(fs.readFileSync(path.join(SRC, '..', 'test', 'fixtures', 'patch-notes.json')));
  }
  // RSI's store status (a POST the proxy can't forward): a saved snapshot.
  if (u.pathname === '/__store-ships.json') {
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(fs.readFileSync(path.join(SRC, '..', 'test', 'fixtures', 'store-ships.json')));
  }

  // Home's Game Status (the wikis' live pages change every patch): saved snapshots,
  // dated for the demo clock. The wiki main page settings and the LIVE version list.
  if (u.pathname === '/__wiki-mainpage.json' || u.pathname === '/__game-versions.json') {
    const f =
      u.pathname === '/__wiki-mainpage.json' ? 'wiki-mainpage.json' : 'wiki-game-versions.json';
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(fs.readFileSync(path.join(SRC, '..', 'test', 'fixtures', f)));
  }

  if (u.pathname === '/CHANGELOG.md') {
    return res
      .writeHead(200, {
        'content-type': 'text/markdown; charset=utf-8',
        'cache-control': 'no-store',
      })
      .end(fs.readFileSync(path.join(SRC, '..', 'CHANGELOG.md')));
  }

  // The extension's icons sit beside src/ (the dashboard links ../icons/...).
  const base = u.pathname.startsWith('/__demo/')
    ? HERE
    : u.pathname.startsWith('/icons/')
      ? path.join(SRC, '..')
      : SRC;
  const rel = decodeURIComponent(u.pathname.replace(/^\/__demo\//, '/'));
  const file = path.join(base, rel);
  if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return res.writeHead(404).end();
  }
  res.writeHead(200, {
    'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store', // always serve the latest edits (npm run demo)
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(handle);
// This computer only: the demo proxy is for local screenshots and tests (#285).
await new Promise((ok) => server.listen(PORT, '127.0.0.1', ok));
console.log(`demo dashboard on http://localhost:${PORT}`);

// `npm run demo` (--serve): just keep the demo dashboard running for manual
// testing in a normal browser — no screenshots. Ctrl+C to stop.
if (process.argv.includes('--serve')) {
  console.log('serving only (Ctrl+C to stop)');
  await new Promise(() => {});
}

// The popup Settings store shot (`--popup`): the popup alone, in its own 360 px page with
// the demo's account connected, then placed on the listing's 1280x800 backdrop.
async function popupSettingsShot(browser) {
  const T0 = Date.parse('2026-10-01T15:00:00Z');
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const seed = {
    __demoAccount: {
      loggedIn: true,
      nickname: 'Demo_Citizen',
      displayname: 'Demo Citizen',
      credits: {
        store: { value: 4250, currency: 'USD' },
        uec: { value: 1234567 },
        rec: { value: 90000 },
      },
    },
    __demoAvatar: { nickname: 'Demo_Citizen', src: PNG, at: T0 },
    __demoLocal: {
      siteUrl: 'https://app.openhangar.space',
      siteLink: { token: 't', name: 'Demo_Citizen', connectedAt: 1, lastSync: T0 - 60e3 },
      autoDailyOn: true,
      accountLogs: {},
    },
  };
  // The Hangar tab's Fleet News: a Wishlist ship on sale and a limited-time sale.
  if (process.env.OH_SHOT_TAB === 'hangar') {
    // No picture: the popup draws its person outline, as the 0.4.0 shot did.
    delete seed.__demoAvatar;
    seed.__demoAlerts = {
      alertsOn: true,
      alerts: {
        v: 1,
        checkedAt: T0 - 60e3,
        items: [
          {
            id: 'sku-1',
            name: 'Avenger Titan',
            kind: 'ship',
            price: 70,
            sale: ['listed'],
            endsOn: null,
            why: [{ why: 'wishlist', ships: [] }],
          },
          {
            id: 'sku-2',
            name: 'Cutlass Black',
            kind: 'ship',
            price: 110,
            sale: ['limited'],
            endsOn: null,
            why: [{ why: 'limited', ships: ['Cutlass Black'] }],
          },
        ],
        known: { 'sku-1|wishlist': 1, 'sku-2|limited': 2 },
        seen: { 'sku-1|wishlist': 3, 'sku-2|limited': 3 },
        gone: {},
      },
    };
  }
  // The Wishlist tab: four items, two on sale (named by the store feed, priced by its items).
  if (process.env.OH_SHOT_TAB === 'wishlist') {
    const wishItem = (key, name, category = 'ships') => ({
      key,
      name,
      category,
      target: null,
      insurance: null,
      from: null,
      at: 1,
    });
    seed.__demoWish = {
      mode: 'items',
      items: [
        wishItem('ship:avenger-titan', 'Avenger Titan'),
        wishItem('ship:zeus-mk-ii-cl', 'Zeus Mk II CL'),
        wishItem('ship:cutlass-black', 'Cutlass Black'),
        wishItem('sku:501', 'Cutlass - Ghoulish Green Paint', 'paints'),
      ],
    };
    Object.assign(seed.__demoLocal, {
      alertsOn: true,
      alertsFeed: {
        data: {
          v: 1,
          ships: [
            { slug: 'avenger-titan', name: 'Avenger Titan', keys: [] },
            { slug: 'zeus-mk-ii-cl', name: 'Zeus Mk II CL', keys: [] },
            { slug: 'cutlass-black', name: 'Cutlass Black', keys: [] },
            { slug: 'prospector', name: 'Prospector', keys: [] },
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
            {
              id: 'sku-2',
              kind: 'ship',
              name: 'Cutlass Black',
              price: 110,
              sale: ['limited'],
              endsOn: null,
              ships: ['cutlass-black'],
            },
          ],
        },
      },
    });
  }
  const page = await browser.newPage();
  await page.setViewport({ width: 360, height: 1000, deviceScaleFactor: 1 });
  // OH_SHOT_THEME=light shoots the popup in light mode (store screenshot 5).
  const scheme = process.env.OH_SHOT_THEME === 'light' ? 'light' : 'dark';
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  await page.evaluateOnNewDocument((s) => Object.assign(window, s), seed);
  await page.goto(`http://localhost:${PORT}/popup.html`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('#pp-tab-settings');
  // OH_SHOT_TAB=hangar keeps the popup's first view (the Hangar tab) instead of Settings.
  if (process.env.OH_SHOT_TAB === 'hangar') {
    await page.waitForSelector('#pp-news');
  } else if (process.env.OH_SHOT_TAB === 'wishlist') {
    await page.click('#pp-tab-wishlist');
    await page.waitForSelector('.pp-wlist li');
  } else {
    await page.click('#pp-tab-settings');
    await page.waitForSelector('#pp-daily-sw');
  }
  // The demo shim's manifest says 0.2.7; the shot shows the version it is for.
  const version =
    process.env.OH_SHOT_VERSION ||
    JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
  await page.evaluate((v) => {
    const el = document.getElementById('pp-version');
    if (el) el.textContent = 'v' + v;
  }, version);
  await new Promise((r) => setTimeout(r, 500));
  const box = await (await page.$('.pp')).boundingBox();
  const popup = await page.screenshot({
    type: 'png',
    clip: { x: box.x, y: box.y, width: box.width, height: box.height },
  });
  const icon = fs.readFileSync(path.join(ROOT, 'icons', 'icon.svg')).toString('base64');
  const top = Math.max(20, Math.round((800 - box.height) / 2));
  const stage = await browser.newPage();
  await stage.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await stage.setContent(`<!doctype html><meta charset="utf-8"><style>
    html,body{margin:0;width:1280px;height:800px;overflow:hidden;font-family:'Segoe UI',system-ui,sans-serif}
    body{background:radial-gradient(ellipse 600px 500px at 1000px 280px,#1a2f6b 0%,transparent 70%),
      radial-gradient(ellipse 500px 400px at 200px 760px,#2a1f55 0%,transparent 70%),#0b1024}
    .brand{position:absolute;left:56px;top:48px;display:flex;align-items:center;gap:16px;color:#e8ecf6;font-size:30px;font-weight:600}
    .brand img{width:44px;height:44px;border-radius:10px}
    .pop{position:absolute;left:460px;top:${top}px;border-radius:12px}
  </style>
  <div class="brand"><img src="data:image/svg+xml;base64,${icon}">Open Hangar</div>
  <img class="pop" src="data:image/png;base64,${popup.toString('base64')}">`);
  await new Promise((r) => setTimeout(r, 300));
  const name = process.env.OH_SHOT_NAME || 'screenshot-058-3-settings';
  for (const type of ['jpeg', 'png']) {
    const file = path.join(OUT, `${name}.${type === 'jpeg' ? 'jpg' : 'png'}`);
    await stage.screenshot({ path: file, type, ...(type === 'jpeg' ? { quality: 92 } : {}) });
    console.log(`  ${path.relative(ROOT, file)}  (popup ${box.width}x${box.height})`);
  }
}

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true,
  defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
});

try {
  fs.mkdirSync(OUT, { recursive: true });
  if (process.argv.includes('--popup')) {
    await popupSettingsShot(browser);
    process.exit(0);
  }
  const page = await browser.newPage();
  for (const [i, view] of VIEWS.entries()) {
    await page.goto(`http://localhost:${PORT}/#${view}`, { waitUntil: 'networkidle0' });
    // Ship art resolves lazily after render — wait until every visible image has loaded.
    await page
      .waitForFunction(() => [...document.images].every((img) => img.complete), { timeout: 20000 })
      .catch(() => console.warn(`  (${view}: some images still loading — capturing anyway)`));
    // Inventory and Buy-Backs show their List view (the redesigned rows).
    if (view === 'inventory' || view === 'buybacks') {
      await page.evaluate(() => {
        state.layout = 'list';
        state.bbLayout = 'list';
        route();
      });
      await page
        .waitForFunction(() => [...document.images].every((img) => img.complete), {
          timeout: 20000,
        })
        .catch(() => {});
    }
    // Home's cards fill in after their own fetches; wait for them and their pictures.
    if (view === 'home') {
      await page
        .waitForFunction(
          () => {
            const g = document.querySelector('#oh-home');
            return (
              g &&
              g.textContent.trim().length > 50 &&
              [...g.querySelectorAll('img')].every((i) => i.complete)
            );
          },
          { timeout: 20000 },
        )
        .catch(() => console.warn('  (home: news panel still loading — capturing anyway)'));
    }
    await new Promise((r) => setTimeout(r, 500));
    const file = path.join(OUT, `screenshot-${i + 1}-${view}.jpg`);
    await page.screenshot({ path: file, type: 'jpeg', quality: 92 });
    console.log(`  ${path.relative(ROOT, file)}`);
  }
} finally {
  await browser.close();
  server.close();
}
