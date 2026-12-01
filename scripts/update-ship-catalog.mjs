/*
 * Refresh src/data/ship-catalog.json, the ship list (names, class names, store
 * prices, role, size, crew, cargo) bundled with the extension so hangar value
 * shows instantly and works offline. Data: the Star Citizen Wiki API
 * (api.star-citizen.wiki), English fields only. Run weekly by
 * .github/workflows/ship-catalog.yml, or by hand: `npm run update:ships`.
 *
 * Only this script (on GitHub, never in anyone's browser) talks to the wiki: the
 * extension itself reads the bundled list plus openhangar.space/api/ships, which
 * the website builds from this same file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src/data/ship-catalog.json');
const SC_API = 'https://api.star-citizen.wiki/api/v2';

// lib.js is a browser script; give it the globals it expects.
globalThis.window = globalThis;
globalThis.chrome ??= {
  storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
};
createRequire(import.meta.url)(path.join(ROOT, 'src/lib.js'));
const OH = globalThis.OH;

// Walk one paged wiki endpoint and return every record's slim entry. The API
// serves 50 per page whatever we ask for, so walk until last_page. Politely: one
// page at a time with a pause between them.
async function fetchAllPages(endpoint, fetchFn, pause) {
  const list = [];
  for (let page = 1; page <= 12; page++) {
    if (page > 1) await pause();
    const res = await fetchFn(`${SC_API}/${endpoint}?page%5Bsize%5D=200&page%5Bnumber%5D=${page}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'OpenHangarShipCatalog/1.0' },
    });
    // A failed page means an incomplete list: throw, so nothing half-empty is written.
    if (!res.ok) throw new Error(`${endpoint} page ${page}: HTTP ${res.status}`);
    const json = await res.json();
    const data = Array.isArray(json.data) ? json.data : [];
    for (const v of data) {
      const slim = OH.slimVehicle(v);
      if (slim) list.push(slim);
    }
    const last =
      (json.meta && json.meta.last_page) || (json.links && json.links.next ? page + 1 : page);
    if (!data.length || page >= last) break;
  }
  return list;
}

// The game files put Anvil's "HM6" code in front of its ground vehicles ("HM6 Ballista",
// since November 2026). RSI's store, its Ship Matrix and pilots' hangars say "Ballista",
// and so do the approved ship names on openhangar.space, so the list keeps RSI's name.
// The class name (anvl_ballista) still ties the row to the game files. Pure.
export function storeName(v) {
  const name = v.name.replace(/^HM6\s+/i, '');
  return name === v.name ? v : { ...v, name, lname: name.toLowerCase() };
}

// A ship name's words, without accents, punctuation or the maker in front ("Anvil
// Ballista Snowblind" → ballista snowblind).
function nameWords(name, mfr) {
  const words = String(name)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const maker = String(mfr || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const makerWords = new Set([...maker, maker.map((w) => w[0]).join('')]);
  while (words.length > 1 && makerWords.has(words[0])) words.shift();
  return words;
}

// The same words in any order.
function sameWords(a, b) {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((w, i) => w === y[i]);
}
const MARK = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x|\d+)$/;

// Is the matrix row `m` the catalog row `v` under another spelling? The same words in any
// order ("Hammerhead Best In Show Edition 2949" is "Hammerhead 2949 Best In Show
// Edition"), or only a mark more on our side ("Constellation Phoenix Emerald" is the
// "Constellation Mk IV Phoenix Emerald") when the matrix name has no mark and the price is
// the same, so a Mk I is never taken for a Mk II.
function sameShip(v, m) {
  const ours = nameWords(v.name || v.lname, v.mfr);
  const theirs = nameWords(m.name || m.lname, m.mfr);
  if (sameWords(ours, theirs)) return true;
  if (theirs.includes('mk') || v.msrp == null || v.msrp !== m.msrp) return false;
  const at = ours.indexOf('mk');
  if (at < 0 || !MARK.test(ours[at + 1] || '')) return false;
  return sameWords([...ours.slice(0, at), ...ours.slice(at + 2)], theirs);
}

// A ship the game-file list stops carrying while RSI's Ship Matrix still lists it as
// flight-ready under its own spelling (the Constellation Mk IV Phoenix Emerald and the
// Hammerhead 2949 Best In Show Edition, November 2026: their own classes left the game
// data). OH.mergeCatalogs drops flight-ready matrix rows it can't match by slug or name,
// since a flight-ready ship is usually in the game files under a slightly different name,
// so the ship would vanish and hangars holding it would lose its price and stats. Keep
// last week's row (`prev`, its name as hangars match it) with the matrix's price and
// status. Only a match to exactly one matrix row counts. A ship the matrix drops too
// still goes, and the weekly PR then waits for a person (.github/workflows/ship-catalog.yml).
// Pure: returns the merged list with the kept rows added.
export function keepMatrixShips(prev, merged, matrix) {
  const slugs = new Set(merged.map((v) => v.slug));
  const names = new Set(merged.map((v) => v.lname));
  const loose = (matrix || []).filter(
    (m) => m.status === 'flight-ready' && !slugs.has(m.slug) && !names.has(m.lname),
  );
  const kept = [];
  for (const v of prev || []) {
    if (!v?.lname || names.has(v.lname) || slugs.has(v.slug)) continue;
    const hits = loose.filter((m) => sameShip(v, m));
    if (hits.length !== 1) continue;
    const [m] = hits;
    kept.push({ ...v, msrp: m.msrp ?? v.msrp, status: m.status ?? v.status });
  }
  return [...merged, ...kept];
}

// The whole ship list, slimmed. `vehicles` is what's in the game files
// (flight-ready ships, ground vehicles); `shipmatrix` is RSI's ship matrix, which
// adds concept ships (Pioneer, Odyssey, …) and fills prices/status the first list
// lacks. Both halves or nothing (OH.mergeCatalogs merges them). `prev` is last week's
// list, for the ships keepMatrixShips keeps.
export async function fetchShipCatalog(
  fetchFn = globalThis.fetch,
  pause = () => new Promise((r) => setTimeout(r, 1000)),
  prev = [],
) {
  const list = (await fetchAllPages('vehicles', fetchFn, pause)).map(storeName);
  const matrix = await fetchAllPages('shipmatrix/vehicles', fetchFn, pause);
  return keepMatrixShips(prev, OH.mergeCatalogs(list, matrix), matrix);
}

async function main() {
  const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
  const list = await fetchShipCatalog(undefined, undefined, prev?.list);
  if (list.length < 200) {
    console.error(`Only ${list.length} vehicles came back; not overwriting the snapshot.`);
    process.exit(1);
  }
  list.sort((a, b) => a.slug.localeCompare(b.slug));
  const same = prev && JSON.stringify(prev.list) === JSON.stringify(list);
  if (same) {
    console.log(`No changes (${list.length} vehicles).`);
    return;
  }
  const out = {
    source:
      'https://api.star-citizen.wiki/api/v2/vehicles + /shipmatrix/vehicles (Star Citizen Wiki community)',
    fetched: new Date().toISOString().slice(0, 10),
    count: list.length,
    list,
  };
  fs.writeFileSync(OUT, JSON.stringify(out) + '\n');
  const priced = list.filter((v) => v.msrp).length;
  console.log(`Wrote ${list.length} vehicles (${priced} priced) to src/data/ship-catalog.json`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
