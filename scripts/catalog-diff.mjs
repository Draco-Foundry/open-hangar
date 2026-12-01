// What a ship catalog refresh changes that players would see, as Markdown for the
// weekly PR (.github/workflows/ship-catalog.yml): ships added or removed, renamed
// (same slug, new name), and price, flight status and fleet stat moves. The tests check the new
// catalog works; this lets a person spot a wiki data mistake (a price that jumped,
// a ship that vanished) before it reaches every hangar.
//
//   node scripts/catalog-diff.mjs <old.json> <new.json> [--removed-count]
// prints the Markdown; with --removed-count, how many names went on stderr.

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const money = (v) => (v == null ? 'no price' : `$${v}`);
const status = (v) => v ?? 'no status';
// The fleet stats a hangar shows for a ship (Stats → Fleet), in the order a line names them.
const STATS = ['size', 'crew', 'cargo', 'career', 'role'];
const stat = (v) => (v == null || v === '' ? 'none' : v);

// Two catalogs ({ list: [{ slug, name, msrp, status }] }) → { md, removed }: md is the
// Markdown ('' when nothing a player sees changed), removed the names no longer listed.
// Compared by name, as hangars are matched: a slug the wiki moves ("aegs-hammerhead" to
// "aegs-hammerhead-gs") under the same name is no change by itself, only what its row
// says (price, status, stats) is. The first
// row of a name speaks for it (later ones are display or variant rows). Pure.
export function catalogDiff(before, after) {
  const byName = (cat) => {
    const m = new Map();
    for (const s of cat?.list ?? []) if (s?.name && !m.has(s.name)) m.set(s.name, s);
    return m;
  };
  const was = byName(before);
  const now = byName(after);
  const slugWas = new Map((before?.list ?? []).map((s) => [s.slug, s]));
  const added = [];
  const removed = [];
  const renamed = [];
  const priced = [];
  const statused = [];
  const stats = [];
  for (const [name, s] of now) {
    let o = was.get(name);
    if (!o) {
      const old = slugWas.get(s.slug);
      if (!old || old.name === name || now.has(old.name)) {
        added.push(`${name} (${money(s.msrp)}, ${status(s.status)})`);
        continue;
      }
      renamed.push(`${old.name} → ${name}`);
      o = old; // a renamed ship's price and status still compare with what it was
    }
    if (o.msrp !== s.msrp) priced.push(`${name}: ${money(o.msrp)} → ${money(s.msrp)}`);
    if (o.status !== s.status) statused.push(`${name}: ${status(o.status)} → ${status(s.status)}`);
    // Stats too: a slug the wiki moves under the same name can bring other numbers
    // (the Hammerhead's crew 11 → 8 and cargo 40 → 64 on 2026-11-30, #954).
    const moved = STATS.filter((k) => stat(o[k]) !== stat(s[k]));
    if (moved.length)
      stats.push(`${name}: ${moved.map((k) => `${k} ${stat(o[k])} → ${stat(s[k])}`).join(', ')}`);
  }
  const renamedFrom = new Set(renamed.map((r) => r.split(' → ')[0]));
  for (const name of was.keys()) if (!now.has(name) && !renamedFrom.has(name)) removed.push(name);

  const md = [
    ['Removed', removed],
    ['Renamed', renamed],
    ['Added', added],
    ['Price changed', priced],
    ['Flight status changed', statused],
    ['Stats changed', stats],
  ]
    .filter(([, rows]) => rows.length)
    .map(([title, rows]) => {
      const shown = rows.sort((a, b) => a.localeCompare(b)).slice(0, 50);
      const more = rows.length > shown.length ? `\n- …and ${rows.length - shown.length} more` : '';
      return `**${title} (${rows.length})**\n${shown.map((r) => `- ${r}`).join('\n')}${more}`;
    })
    .join('\n\n');
  return { md, removed };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [a, b] = process.argv.slice(2);
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const { md, removed } = catalogDiff(read(a), read(b));
  process.stdout.write((md || 'No ship a player sees changed.') + '\n');
  // --removed-count prints only how many names went (the workflow holds auto-merge on > 0).
  if (process.argv.includes('--removed-count')) process.stderr.write(`${removed.length}\n`);
}
