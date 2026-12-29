/*
 * parser.js — THE FRAGILE LAYER (re-anchored to RSI's real markup)
 * ---------------------------------------------------------------------------
 * RSI renders each pledge as a card whose real container is `.row` (NOT `.item`,
 * which `closest('.item')` missed for most cards). Each card carries hidden
 * <input>s with the authoritative structured data:
 *   <input class="js-pledge-id"       value="108485174">
 *   <input class="js-pledge-name"     value="Upgrade - Pulse to C8R Pisces ...">
 *   <input class="js-pledge-value"    value="$35.00 USD">
 *   <input class="js-pledge-currency" ...>
 *
 * A card ALSO contains zero or more `.kind` elements ("Ship", "Skin",
 * "Insurance", "Component", "Paint", ...). These describe the items CONTAINED
 * in the pledge — they are NOT the pledge's own category. There is no single
 * authoritative pledge-category field in the markup, so we derive classification
 * from the name (CCU / add-on) plus the contained `.kind` set (containsShip).
 *
 * Where each of these is (selectors, cell positions, name patterns) lives in the
 * parser rules, src/data/parser-rules.json (read through src/parser-rules.js as
 * RULES); this file is how they're read. When RSI moves something, fix the rules.
 *
 * Loaded via <script> in dashboard.html BEFORE lib.js (and after parser-rules.js),
 * so its helpers hang off globalThis.OpenHangar and lib.js can parse fetched HTML.
 */

(function () {
  const ns = (globalThis.OpenHangar = globalThis.OpenHangar || {});
  if (!globalThis.OHRules && typeof require === 'function') require('../parser-rules.js');
  const RULES = globalThis.OHRules;

  // --- Classification -------------------------------------------------------
  // The name patterns are RULES.names: an upgrade ("Upgrade - <from> to <to>", gated
  // on the "Upgrade -" prefix AND the " to " join so a stray "Upgrade -" without a
  // target can't false-positive), a standalone add-on ("Add-On - …"), a store coupon
  // (no contents, no value: neither ship nor add-on), game access ("Star Citizen
  // Digital Download", "Squadron 42 Digital Game", …: anything carrying it is a
  // package, not a pack, owner 2026-10-01; the same test as the dashboard's Game
  // Packages chip, GAME_ITEM_RE) and paints / skins / liveries (a common reward and
  // buy-back type RSI doesn't tag).

  ns.detectCCU = function detectCCU(name) {
    const m = RULES.names.ccu.exec(name || '');
    if (!m) return null;
    return { from: m.groups.from.trim(), to: m.groups.to.trim() };
  };

  // RSI prefixes most pledge names with their store category — "Standalone Ships
  // - …", "Paints - …", "Gear - …", "Subscribers Store - …", "Add-On - …". Pull
  // that leading category out (the text before the first spaced " - "); '' if
  // none. The dash must have spaces around it: "Add-Ons - X" is category
  // "Add-Ons", not "Add".
  ns.buybackCategoryPrefix = function buybackCategoryPrefix(name) {
    const m = String(name || '').match(RULES.names.category);
    return m ? m.groups.prefix.trim() : '';
  };

  // Classify a buy-back from its name + the free-text "contains" string (buy-back
  // cards have no structured .kind tiles like the hangar). The store-category
  // prefix is the most reliable signal — e.g. "Subscribers Store - Chance Cube"
  // is NOT a ship — so map it first, then fall back to content hints, then 'ship'
  // (most untagged melted pledges are ships). Returns: ccu|paint|addon|coupon|
  // other|ship.
  ns.classifyBuyback = function classifyBuyback(name, contains) {
    const hay = `${name || ''} ${contains || ''}`;
    if (ns.detectCCU(name)) return 'ccu';
    if (RULES.names.coupon.test(hay)) return 'coupon';

    const prefix = ns.buybackCategoryPrefix(name);
    if (RULES.categories.package.test(prefix)) return 'package';
    // Owner: a package is anything with game access (Star Citizen or Squadron 42),
    // whatever it's called ("Mustang Alpha Starter Pack" + "Star Citizen Digital
    // Download" in its items line).
    if (RULES.names.gameAccess.test(hay)) return 'package';
    // Owner's rule: "Pack" in the name makes it a pack, whatever the label in front
    // says ("Standalone Ships - Nine Tails Shogun Pack", "Paints - Wolf - 8 Paint
    // Pack", "… Paint Pack - Referral Reward"). Game packages ("Package - … Starter
    // Pack") stay packages, just above.
    if (RULES.names.pack.test(name || '')) return 'pack';
    for (const row of RULES.categories.kinds) if (row.pattern.test(prefix)) return row.kind;
    if (RULES.categories.ship.test(prefix)) return 'ship';

    if (RULES.names.paint.test(hay)) return 'paint';
    if (RULES.names.addon.test(name)) return 'addon';
    return 'ship';
  };

  // Insurance term, read from the contained item RSI tags kind "Insurance" (its
  // label names the duration: "Lifetime Insurance", "120 Month Insurance",
  // "6 Months Insurance", …). Normalized to the short forms sellers use —
  // LTI / 120M / 6M / 5Y. Returns null when the pledge carries no insurance item
  // (most CCUs, gear, and add-ons), which the UI renders as "----".
  // Insurance hinted by a buy-back's name ("… - LTI", "… - 10 Year", "6 Month"),
  // since RSI's buy-back list doesn't list contents. null when there's no hint.
  ns.insuranceFromName = function insuranceFromName(name) {
    const n = String(name || '');
    if (RULES.insurance.fromName.lti.test(n)) return 'LTI';
    const yr = n.match(RULES.insurance.fromName.years);
    if (yr) return `${Number(yr.groups.n) * 12}M`;
    const mo = n.match(RULES.insurance.fromName.months);
    if (mo) return `${mo.groups.n}M`;
    return null;
  };

  // One insurance item's term in months (Infinity for LTI), or null when the
  // phrasing isn't recognized. Years count as months, the same as
  // insuranceFromName ("10 Year" → 120), so one term never shows up two ways in
  // filters and stats.
  function insuranceMonths(label) {
    if (RULES.insurance.fromItem.lti.test(label)) return Infinity;
    const mo = label.match(RULES.insurance.fromItem.months);
    if (mo) return Number(mo.groups.n);
    const yr = label.match(RULES.insurance.fromItem.years);
    if (yr) return Number(yr.groups.n) * 12;
    return null;
  }

  // An upgraded pledge lists its original insurance and the upgrade as separate
  // items, original first (#712), so the best term wins: LTI, then the most months.
  ns.insuranceTerm = function insuranceTerm(contents) {
    const items = (contents || []).filter((c) => RULES.kinds.insurance.test(c.kind || ''));
    if (!items.length) return null;
    let best = null;
    for (const c of items) {
      const m = insuranceMonths(c.label || '');
      if (m !== null && (best === null || m > best)) best = m;
    }
    if (best === Infinity) return 'LTI';
    if (best !== null) return `${best}M`;
    return items[0].label || null; // unrecognized phrasing — surface RSI's text verbatim
  };

  // RSI leaves the type off some contained items (#296; other tools see about 1 in
  // 6). When it's missing, read it from the item's own name where that's safe:
  // insurance and paints say so, and the ship in a "Standalone Ships - …" pledge
  // is the item the pledge is named after. Anything else stays untyped ('').
  ns.inferKind = function inferKind(label, pledgeName) {
    const l = String(label || '').trim();
    if (!l) return '';
    if (RULES.kinds.insuranceName.test(l)) return 'Insurance';
    if (RULES.names.paint.test(l)) return 'Paint';
    const n = String(pledgeName || '');
    if (
      RULES.categories.ship.test(ns.buybackCategoryPrefix(n)) &&
      n.toLowerCase().includes(l.toLowerCase())
    )
      return 'Ship';
    return '';
  };

  ns.normalizePledge = function normalizePledge(raw) {
    const name = (raw.name ?? '').trim();
    // Untyped items get a type from their name when it's safe (see inferKind),
    // marked `guessed` so it's never mistaken for what RSI said.
    const contents = (Array.isArray(raw.contents) ? raw.contents : []).map((c) => {
      if (!c || (c.kind || '').trim()) return c;
      const kind = ns.inferKind(c.label, name);
      return kind ? { ...c, kind, guessed: true } : c;
    });
    const containsShip = contents.some((c) => RULES.kinds.ship.test((c.kind || '').trim()));
    const gameAccess = Array.isArray(raw.gameAccess)
      ? raw.gameAccess.filter((l) => typeof l === 'string' && l)
      : [];

    const ccu = ns.detectCCU(name);
    const isCCU = ccu != null;
    // A coupon is a non-upgrade, non-ship reward whose name says so.
    const isCoupon = !isCCU && !containsShip && RULES.names.coupon.test(name);
    // An add-on is anything that isn't an upgrade/coupon and carries no ship:
    // either explicitly name-prefixed, or a card whose only contents are
    // non-ship items (a standalone paint, skin, decoration, etc.).
    const isAddOn =
      !isCCU &&
      !isCoupon &&
      (RULES.names.addon.test(name) || (!containsShip && contents.length > 0));

    // Paint/skin/livery — a finer add-on type. Detect from the name OR from a
    // contained item's kind (RSI tags some as kind "Paint"/"Skin"). Best-effort;
    // untagged reward paints still need the external reference (ROADMAP).
    const contentIsPaint = contents.some((c) =>
      RULES.names.paint.test(`${c.kind || ''} ${c.label || ''}`),
    );
    const isPaint =
      !isCCU && !containsShip && !isCoupon && (RULES.names.paint.test(name) || contentIsPaint);

    // Backward-compatible display category (the dashboard renders `kind`). Derived,
    // best-effort — the structured fields above are the source of truth.
    const kind = isCCU
      ? 'ccu'
      : containsShip
        ? 'ship'
        : isCoupon
          ? 'coupon'
          : isPaint
            ? 'paint'
            : isAddOn
              ? 'addon'
              : 'other';

    return {
      id: raw.id ?? null,
      name,
      value: raw.value ?? null, // numeric dollars, e.g. 35
      currency: raw.currency ?? null,
      contents, // [{ kind, label, image, manufacturer? }] of items contained in this pledge
      image: raw.image ?? null, // hero thumbnail URL (RSI CDN), or null
      containsShip, // true if any contained .kind === "Ship"
      isCCU,
      ccu, // { from, to } | null
      isAddOn,
      isCoupon,
      isPaint,
      kind, // display category: 'ccu' | 'ship' | 'paint' | 'addon' | 'coupon' | 'other'
      giftable: raw.giftable === true, // hangar showed a "Gift" action → transferable
      meltable: raw.meltable === true, // hangar showed an "Exchange" (melt) action
      upgraded: raw.upgraded === true, // RSI marks the card upgraded (an upgrade applied to it)
      // RSI's game-access locks, as it labels them ("SC Game Access"); only on a locked card.
      ...(gameAccess.length ? { gameAccess } : {}),
      insurance: ns.insuranceTerm(contents), // 'LTI' | '120M' | '6M' | … | null
      date: raw.date ?? null, // pledge (purchase) date, ISO 'YYYY-MM-DD', or null
      raw: raw.raw ?? null, // keep originals while reverse-engineering
    };
  };

  // RSI prints dates as "December 08, 2016" / "Dec 8, 2016" (sometimes behind a
  // "Created:" label). Return ISO 'YYYY-MM-DD' — built by hand, not via Date, so
  // the user's timezone can't shift the day — or null if it doesn't parse.
  ns.parseRsiDate = function parseRsiDate(text) {
    const s = String(text || '')
      .replace(RULES.dates.label, '')
      .trim();
    let year;
    let month;
    let day;
    let m = s.match(RULES.dates.iso); // already ISO
    if (m) {
      year = Number(m.groups.year);
      month = Number(m.groups.month);
      day = Number(m.groups.day);
    } else {
      m = s.match(RULES.dates.named);
      if (!m) return null;
      year = Number(m.groups.year);
      month = RULES.dates.months.indexOf(m.groups.month.toLowerCase()) + 1;
      day = Number(m.groups.day);
    }
    // Only a day the calendar has: "February 31" or "2020-13-45" is null, never a date
    // that sorts and groups wrongly (test/parser-fuzz.test.js found both).
    const t = new Date(Date.UTC(year, month - 1, day));
    if (!month || t.getUTCMonth() !== month - 1 || t.getUTCDate() !== day) return null;
    return `${m.groups.year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };

  // --- DOM extraction -------------------------------------------------------

  // Resolve a pledge card from one of its hidden inputs. Climb to the NEAREST
  // ancestor that both is a card AND contains a name input, so the full card
  // (inputs + .kind list) is guaranteed in scope and we never grab a parent `.row`
  // that wraps several cards. Falls back progressively.
  function resolveCard(anchor) {
    for (let el = anchor; el && el.nodeType === 1; el = el.parentElement) {
      if (el.matches(RULES.hangar.card) && el.querySelector(RULES.hangar.cardHas)) {
        return el;
      }
    }
    for (const fallback of RULES.hangar.cardFallbacks) {
      const el = anchor.closest && anchor.closest(fallback);
      if (el) return el;
    }
    return anchor.parentElement || anchor;
  }

  // Build the contents array from the card's contained-item tiles (`.item`).
  // Each tile carries a `.title`/`.name` (the item) and OPTIONALLY a `.kind`
  // ("Ship", "Skin", "Insurance", …). RSI omits `.kind` for many reward/gear
  // items (armor sets, reward paints, posters, merch), so we anchor on the tile
  // and treat kind as optional — anchoring on `.kind` alone drops every untagged
  // item and misclassifies whole gear bundles as empty/"other". Falls back to
  // bare `.kind` elements if a card exposes no `.item` tiles.
  // Pull the URL out of an element's inline `background-image: url(...)`.
  function bgUrl(el) {
    const m = (el?.getAttribute('style') || '').match(/url\((['"]?)(.*?)\1\)/i);
    if (!m) return null;
    // RSI serves some art as a RELATIVE path ("/media/…"), which would resolve
    // against the extension's own origin and break. Make it absolute.
    return m[2].startsWith('/') && !m[2].startsWith('//')
      ? 'https://robertsspaceindustries.com' + m[2]
      : m[2];
  }

  function readContents(card) {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const contents = [];

    for (const tile of card.querySelectorAll(RULES.hangar.item)) {
      const kind = clean(tile.querySelector(RULES.hangar.itemKind)?.textContent);
      const label = clean(tile.querySelector(RULES.hangar.itemName)?.textContent);
      if (!kind && !label) continue; // structural noise, not a real item tile
      const item = { kind, label, image: bgUrl(tile.querySelector(RULES.hangar.itemImage)) };
      // The maker line some tiles show, as RSI wrote it ("Aegis Dynamics (AEGS)", #568).
      const maker = clean(tile.querySelector(RULES.hangar.itemMaker)?.textContent);
      if (maker) item.manufacturer = maker;
      // RSI lists some items apart, by name only, under the card's "Also Contains"
      // line (RULES.hangar.itemAlso). Marked so the website can show them the same
      // way; the mark is only there when it's true.
      if (tile.closest(RULES.hangar.itemAlso)) item.also = true;
      contents.push(item);
    }
    if (contents.length) return contents;

    // Fallback for layouts that expose `.kind` without an `.item` wrapper.
    return Array.from(card.querySelectorAll(RULES.hangar.kindFallback)).map((k) => ({
      kind: clean(k.textContent),
      label: '',
      image: null,
    }));
  }

  // Game access (since RSI's Game Library, October 2026). The pledge that grants a
  // pilot's game gets a lock on its title row, one per game ("SC Game Access", "SQ42 Game
  // Access", test/fixtures/game-library.html), and RSI won't melt or gift it while it
  // holds that game. Each lock's label is kept as RSI wrote it, in RSI's order, a few at
  // most and each short, so a page that went wrong can't grow the hangar; which game each
  // names is ns.gameAccessGames. [] for a card with no lock.
  const GAME_ACCESS_MAX = 4;
  const GAME_LABEL_MAX = 60;
  function readGameAccess(card) {
    const out = [];
    for (const lock of card.querySelectorAll(RULES.hangar.gameLock)) {
      const el = lock.querySelector(RULES.hangar.gameLockLabel) || lock;
      const label = (el.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, GAME_LABEL_MAX)
        .trim();
      if (label && !out.includes(label)) out.push(label);
      if (out.length >= GAME_ACCESS_MAX) break;
    }
    return out;
  }

  // What a pledge's game-access labels mean: 'sc' (Star Citizen), 'sq42' (Squadron 42),
  // or { unknown: RSI's words } for a label naming neither; each game once, in RSI's
  // order. The website reads the same labels the same way (the shared cases,
  // test/fixtures/game-access-cases.json). Pure.
  ns.gameAccessGames = function gameAccessGames(labels) {
    const out = [];
    for (const l of Array.isArray(labels) ? labels : []) {
      if (typeof l !== 'string' || !l.trim()) continue;
      // One label can name both games ("Star Citizen + Squadron 42 Game Access").
      const games = [];
      if (RULES.hangar.gameLockGames.sc.test(l)) games.push('sc');
      if (RULES.hangar.gameLockGames.sq42.test(l)) games.push('sq42');
      for (const g of games) if (!out.includes(g)) out.push(g);
      if (!games.length && !out.some((g) => g.unknown === l.trim()))
        out.push({ unknown: l.trim() });
    }
    return out;
  };

  // The card's hero thumbnail: prefer the contained Ship's art, then any item
  // with art, then any image on the card. CCUs/coupons often have none.
  function pickImage(card, contents) {
    const ship = contents.find((c) => RULES.kinds.ship.test(c.kind) && c.image);
    return (
      ship?.image ||
      contents.find((c) => c.image)?.image ||
      bgUrl(card.querySelector(RULES.hangar.image)) ||
      null
    );
  }

  // Read every pledge card under `root` (a Document or Element).
  ns.parsePledgesFromDOM = function parsePledgesFromDOM(root = document) {
    const seen = new Set();
    const pledges = [];

    for (const idInput of root.querySelectorAll(RULES.hangar.id)) {
      const card = resolveCard(idInput);
      if (seen.has(card)) continue; // guard against shared-ancestor double counts
      seen.add(card);

      // An input's value is text, but `.value` on another element can be a number (an
      // <li>'s) or missing, so only text counts: anything else reads as nothing, not a
      // crash that ends the scan (test/parser-fuzz.test.js found it).
      const val = (selector) => {
        const v = card.querySelector(selector)?.value;
        return typeof v === 'string' ? v.trim() : null;
      };
      const name = val(RULES.hangar.name) || '';
      const rawValue = val(RULES.hangar.value); // "$35.00 USD"
      // A value with no digits in it means RSI showed none: no price (null), never
      // $0, so totals can say what they leave out. "$0.00 USD" is a real $0.
      const digits = rawValue ? rawValue.replace(/[^0-9.]/g, '') : '';
      const hasDigit = [...digits].some((c) => c >= '0' && c <= '9');
      const numeric = hasDigit && Number.isFinite(Number(digits)) ? Number(digits) : null;
      // RSI stuffs junk into js-pledge-currency for $0 reward items (e.g.
      // "TyCustomer_ledger_-en"); keep only a real ISO-4217 code, else derive it
      // from the value string ("$35.00 USD" → USD), else null.
      const rawCurrency = val(RULES.hangar.currency);
      let currency = /^[A-Z]{3}$/.test(rawCurrency || '') ? rawCurrency : null;
      if (!currency) {
        const m = (rawValue || '').match(/\b([A-Z]{3})\b/);
        currency = m ? m[1] : null;
      }
      // In-game money ("¤ 5,000 UEC", "5,000 aUEC") is 'UEC', never dollars: OH.usdValue
      // (src/lib.js) leaves it out of every money total.
      if (RULES.hangar.uec.test(rawCurrency || '') || RULES.hangar.uec.test(rawValue || ''))
        currency = 'UEC';
      const contents = readContents(card);
      // Giftability is whatever RSI decided: a transferable pledge renders a
      // "Gift" action (`a.js-gift`, `a.js-gift-v2` since November 2026), a bound one doesn't. We read the rendered
      // button rather than re-deriving the rules (store-credit purchases, gear,
      // CCUs, …) — RSI already computed it. `.js-gift` lives inside this card's
      // `.row`, so scope the query to the card to avoid neighbour bleed.
      const giftable = !!card.querySelector(RULES.hangar.gift);
      // Meltable: RSI renders an "Exchange" action (`a.js-reclaim`) on pledges you
      // can melt for store credit — same approach as giftability, same scoping.
      const meltable = !!card.querySelector(RULES.hangar.melt);
      // Upgraded: RSI marks a pledge with an upgrade applied three ways on its card (the
      // title's class, the orange "upgraded" tag and the Upgrades button). The name stays
      // what the pledge was bought as; the Ship item is what it holds now. Any of the
      // three counts (RULES.hangar.upgraded), scoped to the card like Gift.
      const upgraded = !!card.querySelector(RULES.hangar.upgraded);
      const gameAccess = readGameAccess(card);
      // Pledge date: the card's first `.date-col` (the selector HangarXPLOR has
      // relied on for years), e.g. "Created: December 08, 2016".
      const dateEl = card.querySelector(RULES.hangar.date);
      const date = dateEl ? ns.parseRsiDate(dateEl.textContent.replace(/\s+/g, ' ')) : null;

      pledges.push(
        ns.normalizePledge({
          id: val(RULES.hangar.id),
          name,
          value: Number.isFinite(numeric) ? numeric : null,
          currency,
          contents,
          image: pickImage(card, contents),
          giftable,
          meltable,
          upgraded,
          gameAccess,
          date,
          raw: { rawValue },
        }),
      );
    }

    return pledges;
  };

  // Accept either an HTML string (from fetch) or an object, return pledges.
  ns.parsePledges = function parsePledges(payload) {
    if (payload == null) return [];
    if (typeof payload === 'string') {
      const doc = new DOMParser().parseFromString(payload, 'text/html');
      return ns.parsePledgesFromDOM(doc);
    }
    // already a Document/Element
    if (payload.querySelectorAll) return ns.parsePledgesFromDOM(payload);
    return [];
  };

  // --- Buy-backs ------------------------------------------------------------
  // The buy-back page (/account/buy-back-pledges) is the SAME server-rendered
  // HTML style as the hangar — a list of <article> cards — NOT the GraphQL
  // frontend earlier notes assumed. Per card (RULES.buybacks):
  //   • name        → <h1>
  //   • date/items  → the card's <dd> cells: 4 cells → [0]=date, [2]=items;
  //                   2 cells → [0]=date, [1]=items (cellLayouts)
  //   • id + reclaim link + ship ids → the `.holosmallbtn` element's
  //                   data-pledgeid / data-fromshipid / data-toshipid /
  //                   data-toskuid attributes and its href
  //   • art         → best-effort: an <img> or a background-image in the card
  // Selector map derived from the MIT-licensed SC-Open/hangarlink-hangarexport
  // extension. Returns:
  //   { id, name, image, date, contains, href, wasUpgraded, fromShipId, toShipId,
  //     toSkuId, kind }
  // (`wasUpgraded` = a melted CCU'd ship reverted to its original; its name suffix
  //  is stripped and its stale "Contained" string discarded — see below.)
  ns.parseBuybacksFromDOM = function parseBuybacksFromDOM(root = document) {
    const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const out = [];
    for (const node of root.querySelectorAll(RULES.buybacks.card)) {
      const name = clean(node.querySelector(RULES.buybacks.name)?.textContent);
      if (!name) continue; // every real buy-back card has a name

      const dds = node.querySelectorAll(RULES.buybacks.cells);
      const layout = RULES.buybacks.cellLayouts.find((l) => dds.length >= l.min);
      const date = layout ? clean(dds[layout.date]?.textContent) : '';
      const contains =
        layout && layout.contains != null ? clean(dds[layout.contains]?.textContent) : '';

      // The reclaim button carries the ids and the buy-back href.
      const btn = node.querySelector(RULES.buybacks.button);
      const href = btn?.getAttribute('href') || '';
      // getAttribute is case-insensitive for HTML, so lowercase names match data-pledgeId etc.
      let id = btn?.getAttribute(RULES.buybacks.ids.pledge) || '';
      const fromShipId = btn?.getAttribute(RULES.buybacks.ids.fromShip) || '';
      const toShipId = btn?.getAttribute(RULES.buybacks.ids.toShip) || '';
      const toSkuId = btn?.getAttribute(RULES.buybacks.ids.toSku) || '';
      if (!id) {
        const m = href.match(RULES.buybacks.hrefId); // fall back to an id embedded in the reclaim URL
        id = m ? m.groups.id : null; // no button: the scanner gives it a per-page id (never merged)
      }

      const img = node.querySelector(RULES.buybacks.image);
      let image =
        img?.getAttribute('src') || bgUrl(node.querySelector(RULES.buybacks.background)) || null;
      // RSI sometimes returns a RELATIVE image path (e.g. "/media/…"); in the
      // extension page context that resolves to chrome-extension://… and 404s.
      // Absolutize any root-relative URL to the RSI host so the <img> loads.
      if (image && image.startsWith('/')) {
        image = 'https://robertsspaceindustries.com' + image;
      }

      // Best-effort buy-back price (store-credit cost). RSI's exact markup here is
      // unconfirmed, so we read a price-labelled element if one exists; otherwise
      // leave it blank. Refine the selector once a real capture is available.
      const price = clean(node.querySelector(RULES.buybacks.price)?.textContent) || '';

      // Melted-CCU quirk: when an upgraded ship is melted, RSI reverts it to the
      // ORIGINAL ship but tags the name "<ship> - upgraded" and leaves a STALE
      // "Contained" cell naming the former CCU target (e.g. "Tiburon and 2 items")
      // — which you do NOT get back. So for "- upgraded" buybacks, drop the suffix
      // and discard the misleading contains string; the original ship is the truth.
      const wasUpgraded = RULES.buybacks.upgraded.test(name);
      let displayName = name;
      let displayContains = contains;
      if (wasUpgraded) {
        displayName = name.replace(RULES.buybacks.upgraded, '').trim();
        displayContains = ''; // stale CCU-target data — not what's actually returned
      }

      // A buy-back can itself be a CCU ("Upgrade - X to Y"); detect it so the UI
      // can show the from→to flow and resolve art from the *target* ship.
      const ccu = ns.detectCCU(displayName);
      const kind = ns.classifyBuyback(displayName, displayContains); // ship|ccu|paint|addon|coupon

      out.push({
        id: id ? String(id) : null,
        name: displayName,
        image,
        date,
        contains: displayContains,
        href,
        price,
        isCCU: !!ccu,
        ccu,
        wasUpgraded, // true = a melted CCU'd ship, reverted to its original
        fromShipId,
        toShipId,
        toSkuId,
        kind,
      });
    }
    return out;
  };

  // Buy-back tokens: the page header reads "You have <strong>2</strong>
  // opportunity to buy back a pledge with store credits." → 2. "no" → 0.
  // null when the sentence isn't there (RSI changed the page, or signed out).
  ns.parseBuybackTokens = function parseBuybackTokens(html) {
    const text = String(html || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');
    const m = text.match(RULES.buybacks.tokens);
    if (!m) return null;
    return RULES.buybacks.noTokens.test(m.groups.n) ? 0 : Number(m.groups.n);
  };

  // One buy-back's own page (/pledge/buyback/<pledge id>): what the list page
  // leaves out. → { title, price (USD), currency, ships: [{ name, manufacturer,
  // focus, image }], also: [labels], insurance } or null if it isn't one.
  ns.parseBuybackDetail = function parseBuybackDetail(html) {
    const doc =
      typeof html === 'string' ? new DOMParser().parseFromString(html, 'text/html') : html;
    const clean = (t) =>
      String(t || '')
        .replace(/\s+/g, ' ')
        .trim();
    const priceEl = doc.querySelector(RULES.buybackDetail.price);
    const title = clean(doc.querySelector(RULES.buybackDetail.title)?.textContent);
    if (!priceEl && !title) return null;
    const ships = [...doc.querySelectorAll(RULES.buybackDetail.ships)].map((li) => {
      const info = {};
      for (const d of li.querySelectorAll(RULES.buybackDetail.info)) {
        const m = clean(d.textContent).match(RULES.buybackDetail.infoLine);
        if (m) info[m.groups.label.toLowerCase()] = m.groups.value;
      }
      // A field is the first of its labels the ship has.
      const field = (labels) => labels.map((l) => info[l]).find(Boolean) || '';
      let image = li.querySelector(RULES.buybackDetail.image)?.getAttribute('src') || null;
      if (image && image.startsWith('/')) image = 'https://robertsspaceindustries.com' + image;
      return {
        name: field(RULES.buybackDetail.fields.name),
        manufacturer: field(RULES.buybackDetail.fields.manufacturer),
        focus: field(RULES.buybackDetail.fields.focus),
        image,
      };
    });
    const also = [...doc.querySelectorAll(RULES.buybackDetail.also)].map((li) =>
      clean(li.textContent),
    );
    const cents = priceEl ? Number(priceEl.getAttribute(RULES.buybackDetail.cents)) : NaN;
    return {
      title,
      price: Number.isFinite(cents) ? cents / 100 : null,
      currency: priceEl?.getAttribute(RULES.buybackDetail.currency) || 'USD',
      ships: ships.filter((x) => x.name),
      also,
      insurance: ns.insuranceTerm(
        also.map((label) => ({
          kind: RULES.kinds.insurance.test(label) ? 'Insurance' : '',
          label,
        })),
      ),
    };
  };

  // RSI's pager under a paged account list (hangar and buy-backs): → { current, max }
  // (the page shown, and the highest page it links to; null when it doesn't say), or
  // null with no pager. It reads page numbers from the links' ?page=N, not from their
  // arrows, so the last page needs no markup of its own. The buy-back list's page-size
  // picker is a plain link too (?page=1&pagesize=N), so whatever size RSI serves, these
  // numbers follow it. scanHtmlSource in src/lib.js stops on them.
  ns.parsePager = function parsePager(html) {
    const doc =
      typeof html === 'string' ? new DOMParser().parseFromString(html, 'text/html') : html;
    const pager = doc.querySelector(RULES.paging.pager);
    if (!pager) return null;
    const pageOf = (a) => {
      const query = (a?.getAttribute('href') || '').split('?')[1];
      const n = Number(new URLSearchParams(query || '').get(RULES.paging.page));
      return Number.isInteger(n) && n > 0 ? n : null;
    };
    const pages = [...pager.querySelectorAll(RULES.paging.links)].map(pageOf).filter(Boolean);
    return {
      current: pageOf(pager.querySelector(RULES.paging.active)),
      max: pages.length ? Math.max(...pages) : null,
    };
  };

  ns.parseBuybacks = function parseBuybacks(payload) {
    if (payload == null) return [];
    if (typeof payload === 'string') {
      return ns.parseBuybacksFromDOM(new DOMParser().parseFromString(payload, 'text/html'));
    }
    if (payload.querySelectorAll) return ns.parseBuybacksFromDOM(payload);
    return [];
  };

  // --- Order history (the orderHistory flag) -----------------------------------
  // One page of the Pledge Store order history (Account, Billing; HTML or a Document) →
  // the orders on it, each in the sync's shape (schema/sync-payload.schema.json order):
  // the card's labelled cells, its line table and the labelled sums under it, every
  // amount in whole cents (null where it doesn't read). Only what RULES.orders names is
  // read, so an order's bill-to address and its payments table (the processor) never
  // are; test/orders.test.js checks that nothing of them comes out. The date is the
  // day, read like a pledge's (parseRsiDate), so the two compare.
  const cents = (text) => {
    const digits = String(text || '').replace(/[^0-9.]/g, '');
    const n = [...digits].some((c) => c >= '0' && c <= '9') ? Number(digits) : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
  };
  const words = (el) =>
    String(el?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
  // A label's own words, as the rules write labels: lower case, no colon.
  const labelOf = (el) => {
    const w = words(el).toLowerCase();
    return w.endsWith(':') ? w.slice(0, -1).trim() : w;
  };
  // The value after a label: the text or element that follows it, up to the next one.
  const afterLabel = (label) => {
    for (let n = label.nextSibling; n; n = n.nextSibling) {
      if (n.nodeType === 1 && (n.nodeName === 'BR' || n.nodeName === 'STRONG')) break;
      const t = words(n);
      if (t) return t;
    }
    return '';
  };
  // A cell's value: its words without its label's.
  const cellValue = (cell, label) => {
    const all = words(cell);
    const own = words(label);
    return (all.startsWith(own) ? all.slice(own.length) : all).trim();
  };
  // Which value a label names, or undefined: `map` holds each value's labels.
  const pick = (map, key) => Object.keys(map).find((k) => map[k].includes(key));
  // RSI's order ids are letters and digits; the sync also allows - and _.
  const idChar = (c) =>
    (c >= '0' && c <= '9') ||
    (c >= 'A' && c <= 'Z') ||
    (c >= 'a' && c <= 'z') ||
    c === '-' ||
    c === '_';
  const short = (v) => (v ? String(v).slice(0, 40) : null);

  // Page `page` (from 1) of the Pledge Store order history, as a path on RSI's site,
  // RULES.orders.pageSize orders a page. Only the Pledge Store tab: the others sell
  // physical goods and merch, which hold no hangar items.
  ns.ordersPath = function ordersPath(page) {
    const q = new URLSearchParams();
    q.set(RULES.orders.storefront.param, RULES.orders.storefront.value);
    q.set(RULES.paging.page, String(Number.isInteger(page) && page > 0 ? page : 1));
    q.set(RULES.paging.size, String(RULES.orders.pageSize));
    return `${RULES.orders.path}?${q}`;
  };

  ns.parseOrders = function parseOrders(payload) {
    const doc =
      typeof payload === 'string' ? new DOMParser().parseFromString(payload, 'text/html') : payload;
    if (!doc?.querySelectorAll) return [];
    const fields = {
      date: RULES.orders.fields.date,
      id: RULES.orders.fields.id,
      status: RULES.orders.fields.status,
      payment: RULES.orders.fields.payment,
      fulfillment: RULES.orders.fields.fulfillment,
    };
    const sumLabels = {
      items: RULES.orders.sums.items,
      discount: RULES.orders.sums.discount,
      credit: RULES.orders.sums.credit,
      beforeTax: RULES.orders.sums.beforeTax,
      total: RULES.orders.sums.total,
    };
    const out = [];
    for (const card of doc.querySelectorAll(RULES.orders.card)) {
      const f = {};
      for (const cell of card.querySelectorAll(RULES.orders.cell)) {
        const label = cell.querySelector(RULES.orders.cellLabel);
        const key = label && pick(fields, labelOf(label));
        if (key && !(key in f)) f[key] = cellValue(cell, label);
      }
      const id = f.id || '';
      if (!id || id.length > 40 || ![...id].every(idChar)) continue;
      const lines = [];
      for (const row of card.querySelectorAll(RULES.orders.lineRow)) {
        const cell = (i) => (row.children[i]?.nodeName === 'TD' ? words(row.children[i]) : '');
        const name = cell(RULES.orders.lineCells.name).slice(0, 200);
        if (!name) continue; // the heading row has th cells, no td
        const qty = Number(cell(RULES.orders.lineCells.qty));
        lines.push({
          name,
          qty: Number.isInteger(qty) && qty >= 1 ? qty : null,
          price: cents(cell(RULES.orders.lineCells.price)),
          discount: cents(cell(RULES.orders.lineCells.discount)),
          total: cents(cell(RULES.orders.lineCells.total)),
        });
      }
      const sums = {};
      for (const label of card.querySelectorAll(RULES.orders.sumLabel)) {
        const key = pick(sumLabels, labelOf(label));
        if (key && !(key in sums)) sums[key] = afterLabel(label);
      }
      const amount = (k) => (k in sums ? cents(sums[k]) : null);
      const currency = String(sums.total || '').match(/\b([A-Z]{3})\b/);
      out.push({
        id,
        date: ns.parseRsiDate(f.date),
        status: short(f.status),
        payment: short(f.payment),
        fulfillment: short(f.fulfillment),
        currency: currency ? currency[1] : null,
        items: amount('items'),
        discount: amount('discount'),
        credit: amount('credit'),
        beforeTax: amount('beforeTax'),
        total: amount('total'),
        lines,
      });
    }
    return out;
  };

  // --- Account logs (the accountLogs flag) -------------------------------------
  // RSI's pledge log and store credit log (Account): src/lib.js asks for a page and hands
  // its server HTML (the reply's data.rendered) here. Each line starts with its time, in
  // UTC on RSI's side. Only the rules' named groups ever leave a line: the order number,
  // an amount, a pledge's id and name. Who did it (a handle, maybe an old one) and whom a
  // gift went to (an email) are never read out of the words, so nothing can store or
  // sync them (test/account-logs.test.js checks).
  const squash = (s) =>
    String(s || '')
      .replace(/\s+/g, ' ')
      .trim();
  const toDoc = (payload) =>
    typeof payload === 'string' ? new DOMParser().parseFromString(payload, 'text/html') : payload;
  // The words before and after `el` inside `parent` (el, or the child of parent holding it).
  const around = (parent, el) => {
    let mark = el;
    while (mark && mark.parentNode && mark.parentNode !== parent) mark = mark.parentNode;
    let before = '';
    let after = '';
    let seen = false;
    for (const n of parent.childNodes) {
      if (n === mark) seen = true;
      else if (seen) after += n.textContent || '';
      else before += n.textContent || '';
    }
    return [squash(before), squash(after)];
  };
  // "Oct 30, 2026, 10:12 pm" (UTC) → "2026-10-30T22:12:00Z", or null.
  ns.parseLogTime = function parseLogTime(text) {
    const m = RULES.accountLogs.when.exec(squash(text));
    if (!m) return null;
    const g = m.groups;
    const month = RULES.dates.months.indexOf(g.month.slice(0, 3).toLowerCase()) + 1;
    const day = Number(g.day);
    const minute = Number(g.minute);
    const second = g.second ? Number(g.second) : 0;
    let hour = Number(g.hour);
    if (g.ampm) {
      if (hour < 1 || hour > 12) return null;
      hour = (hour % 12) + (g.ampm[0].toLowerCase() === 'p' ? 12 : 0);
    }
    if (!month || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
    const d = new Date(Date.UTC(Number(g.year), month - 1, day, hour, minute, second));
    if (d.getUTCDate() !== day) return null; // Feb 30 and the like
    return d.toISOString().slice(0, 19) + 'Z';
  };
  // The amount a line ends with ("$1,234.50 USD") in whole cents, or null.
  const endAmount = (said) => {
    const m = RULES.accountLogs.amount.exec(said);
    return m ? cents(m.groups.value) : null;
  };
  // Which event the words after the pledge id name: the first rule that matches, in this
  // order (a buy-back's "Created by" before a purchase's; 'granted' is a line with no
  // "by"), else 'other'.
  const VALUED = ['bought', 'melted', 'giftSent', 'giftClaimed'];
  const logKind = (said) => {
    const tries = [
      ['buyBackCreated', RULES.accountLogs.events.buyBackCreated],
      ['bought', RULES.accountLogs.events.bought],
      ['boughtBack', RULES.accountLogs.events.boughtBack],
      ['melted', RULES.accountLogs.events.melted],
      ['giftSent', RULES.accountLogs.events.giftSent],
      ['giftClaimed', RULES.accountLogs.events.giftClaimed],
      ['granted', RULES.accountLogs.events.granted],
    ];
    for (const [kind, rule] of tries) {
      const m = rule.exec(said);
      if (m) return { kind, order: m.groups?.order || null };
    }
    return { kind: 'other', order: null };
  };

  // One page of the pledge log → { events, unread }: each event
  // { at, pledge, name, kind, order, value } (value in whole cents, for a purchase, a
  // melt or a gift; null otherwise), unread the lines this couldn't read. A gift claimed
  // stays 'giftClaimed' here: whether it was yours or one you received is decided over
  // the whole log (src/lib.js).
  ns.parsePledgeLog = function parsePledgeLog(payload) {
    const doc = toDoc(payload);
    const events = [];
    let unread = 0;
    if (!doc?.querySelectorAll) return { events, unread };
    for (const entry of doc.querySelectorAll(RULES.accountLogs.entry)) {
      const line = entry.querySelector(RULES.accountLogs.line) || entry;
      const span = line.querySelector(RULES.accountLogs.name);
      const [before, after] = span ? around(line, span) : ['', ''];
      const at = ns.parseLogTime(before);
      const lead = RULES.accountLogs.lead.exec(after);
      const name = span ? squash(span.textContent).slice(0, 200) : '';
      if (!at || !lead || !name) {
        unread++;
        continue;
      }
      const said = after.slice(lead[0].length);
      const { kind, order } = logKind(said);
      events.push({
        at,
        pledge: lead.groups.id,
        name,
        kind,
        order,
        value: VALUED.includes(kind) ? endAmount(said) : null,
      });
    }
    return { events, unread };
  };

  // One page of the store credit log → { lines, unread }: each line
  // { at, dir ('in' | 'out'), amount (whole cents), kind ('melt' | 'order' | 'other'),
  // pledge, name (a melt's), order (an order's) }.
  ns.parseCreditLog = function parseCreditLog(payload) {
    const doc = toDoc(payload);
    const lines = [];
    let unread = 0;
    if (!doc?.querySelectorAll) return { lines, unread };
    for (const entry of doc.querySelectorAll(RULES.accountLogs.entry)) {
      const line = entry.querySelector(RULES.accountLogs.line) || entry;
      const inEl = line.querySelector(RULES.accountLogs.creditIn);
      const el = inEl || line.querySelector(RULES.accountLogs.creditOut);
      const [before, after] = el ? around(line, el) : ['', ''];
      const at = ns.parseLogTime(before);
      const amount = el ? cents(el.textContent) : null;
      if (!at || amount == null) {
        unread++;
        continue;
      }
      const melt = RULES.accountLogs.credit.reclaim.exec(after);
      const order = melt ? null : RULES.accountLogs.credit.order.exec(after);
      lines.push({
        at,
        dir: inEl ? 'in' : 'out',
        amount,
        kind: melt ? 'melt' : order ? 'order' : 'other',
        pledge: melt ? melt.groups.id : null,
        name: melt ? squash(melt.groups.name).slice(0, 200) || null : null,
        order: order ? order.groups.order : null,
      });
    }
    return { lines, unread };
  };

  // --- Has RSI changed the page? ----------------------------------------------
  // One hangar or buy-back page (HTML or a Document) that has cards → what of the
  // rules' shape it no longer has, as a list of short reasons, [] when it fits. A scan
  // checks every page with this on the device and saves nothing when a page doesn't
  // fit (src/lib.js scanHtmlSource): better your last scan than one read wrong. Only
  // what the parser can't do without: a pledge's name, a date it can read, the items
  // inside; a buy-back's name and date. A new label or js-* hook isn't a change here
  // (unrecognized, below, lists those for the saved pages' test).
  ns.pageChanged = function pageChanged(payload, kind) {
    const doc =
      typeof payload === 'string' ? new DOMParser().parseFromString(payload, 'text/html') : payload;
    const out = [];
    if (kind === 'hangar') {
      // Cards are found by their id input: one without it would drop out unread.
      const names = doc.querySelectorAll(RULES.hangar.name).length;
      if (names > doc.querySelectorAll(RULES.hangar.id).length)
        out.push('a pledge card without its id');
      const list = ns.parsePledgesFromDOM(doc);
      if (!list.length) return out;
      if (list.some((p) => !p.id || !p.name)) out.push('a pledge without its id or name');
      if (!list.some((p) => p.date)) out.push('no pledge date reads');
      if (list.length >= 3 && !list.some((p) => p.contents.length)) out.push('no pledge items');
    } else {
      const cards = doc.querySelectorAll(RULES.buybacks.card).length;
      const list = ns.parseBuybacksFromDOM(doc);
      if (cards && !list.length) out.push('buy-back cards without names');
      else if (list.length < cards) out.push('a buy-back card without its name');
      if (list.length && !list.some((b) => ns.parseRsiDate(b.date)))
        out.push('no buy-back date reads');
    }
    return out;
  };

  // --- Is the list there, and empty? ------------------------------------------
  // A hangar or buy-back page (HTML or a Document) → true when it has the list's own
  // frame (RULES[kind].list, as on every saved page) and that frame holds nothing: RSI's
  // list with no cards in it. A page without the frame (an error or challenge page, a
  // page sent without its list) or with anything inside it is false, so a page the
  // parser read no cards from is never taken for an empty list by mistake
  // (src/lib.js scanHtmlSource).
  ns.emptyList = function emptyList(payload, kind) {
    const doc =
      typeof payload === 'string' ? new DOMParser().parseFromString(payload, 'text/html') : payload;
    const rule = kind === 'hangar' ? RULES.hangar.list : RULES.buybacks.list;
    const frames = [...(doc?.querySelectorAll?.(rule) || [])];
    return frames.length > 0 && frames.every((f) => f.children.length === 0);
  };

  // --- What the parser didn't recognize --------------------------------------
  // One hangar or buy-back page (HTML or a Document) → { pledges, items, tags,
  // labels, hooks }, each a list of what the page shows outside the rules: a pledge
  // with no id, name, readable date or kind; an item kind, a tag beside a pledge's
  // name, a card label or a js-* class (RSI's script hooks, so a new one usually
  // means a new feature) not in RULES.known. test/parser-corpus.test.js runs it over
  // saved pages (test/parser-report.js) and fails on anything listed.
  // walkUnknown makes the checks once; emit(group, line, shape, card) gets each
  // finding: `line` names the pledge, `shape` is the same without its id (what kind of
  // change it is), `card` says which card on the page it was found on.
  function walkUnknown(payload, kind, emit) {
    const doc =
      typeof payload === 'string' ? new DOMParser().parseFromString(payload, 'text/html') : payload;
    const clean = (s) =>
      String(s || '')
        .replace(/\s+/g, ' ')
        .trim();
    const hangar = kind === 'hangar';
    const known = hangar
      ? { labels: RULES.known.hangar.labels, hooks: RULES.known.hangar.hooks }
      : { labels: RULES.known.buybacks.labels, hooks: RULES.known.buybacks.hooks };
    const cards = hangar
      ? [...doc.querySelectorAll(RULES.hangar.id)].map(resolveCard)
      : [...doc.querySelectorAll(RULES.buybacks.card)];

    if (hangar) {
      ns.parsePledgesFromDOM(doc).forEach((p, i) => {
        if (!p.id || !p.name) {
          const s = `a pledge with no ${p.id ? 'name' : 'id'}`;
          emit('pledges', s, s, i);
        } else if (!p.date)
          emit('pledges', `pledge ${p.id}: date doesn't read`, "pledge: date doesn't read", i);
        else if (p.kind === 'other')
          emit('pledges', `pledge ${p.id}: no kind`, 'pledge: no kind', i);
        for (const c of p.contents) {
          if (c.kind && !c.guessed && !RULES.known.hangar.itemKinds.includes(c.kind))
            emit('items', `pledge ${p.id}: item kind "${c.kind}"`, `item kind "${c.kind}"`, i);
        }
      });
      cards.forEach((card, i) => {
        for (const t of card.querySelectorAll(RULES.hangar.tag)) {
          const text = clean(t.textContent);
          if (text && !RULES.known.hangar.tags.includes(text))
            emit('tags', `tag "${text}"`, `tag "${text}"`, i);
        }
      });
    } else {
      ns.parseBuybacksFromDOM(doc).forEach((b, i) => {
        if (!b.id || !b.name) {
          const s = `a buy-back with no ${b.id ? 'name' : 'id'}`;
          emit('pledges', s, s, i);
        } else if (!ns.parseRsiDate(b.date))
          emit('pledges', `buy-back ${b.id}: date doesn't read`, "buy-back: date doesn't read", i);
      });
    }

    const labels = hangar ? RULES.hangar.label : RULES.buybacks.label;
    const hooks = hangar ? RULES.hangar.hook : RULES.buybacks.hook;
    cards.forEach((card, i) => {
      for (const l of card.querySelectorAll(labels)) {
        const text = clean(l.textContent);
        if (text && !known.labels.includes(text))
          emit('labels', `label "${text}"`, `label "${text}"`, i);
      }
      for (const el of card.querySelectorAll(hooks))
        for (const c of String(el.className).split(' '))
          if (c.startsWith('js-') && !known.hooks.includes(c))
            emit('hooks', `hook ${c}`, `hook ${c}`, i);
    });
    return cards.length;
  }

  ns.unrecognized = function unrecognized(payload, kind) {
    const out = { pledges: [], items: [], tags: [], labels: [], hooks: [] };
    walkUnknown(payload, kind, (group, line) => out[group].push(line));
    for (const k of Object.keys(out)) out[k] = [...new Set(out[k])]; // one line per shape
    return out;
  };

  // --- Telling the player RSI changed a page ----------------------------------
  // The same findings for the popup's notice (the rsiChangeNotice flag, src/lib.js
  // scanSource): one page → { cards, shapes: { shape: how many cards show it } }. A
  // shape names no pledge or buy-back (no ids), only what kind of change it is, and
  // never leaves the browser.
  ns.unknownShapes = function unknownShapes(payload, kind) {
    const seen = {};
    const cards = walkUnknown(payload, kind, (group, line, shape, card) => {
      if (group === 'hooks') return; // see rsiChangeShapes
      (seen[shape] ||= new Set()).add(card);
    });
    const shapes = {};
    for (const [shape, on] of Object.entries(seen)) shapes[shape] = on.size;
    return { cards, shapes };
  };

  // A whole scan's tally (unknownShapes added up over its pages) → the shapes worth
  // telling the player about, sorted, at most RSI_CHANGE_MAX. One stray thing doesn't
  // count: a shape has to show on at least two cards (or on every card of a list with
  // just one), so an odd label on one pledge stays the parser report's business. js-*
  // hooks never count: they're RSI's script hooks (a new button, a new feature), not
  // something we read, so a new one doesn't mean a detail went missing.
  const RSI_CHANGE_MIN_CARDS = 2;
  const RSI_CHANGE_MAX = 20;
  ns.rsiChangeShapes = function rsiChangeShapes(tally) {
    const cards = Number(tally?.cards) || 0;
    const min = Math.min(RSI_CHANGE_MIN_CARDS, Math.max(cards, 1));
    return Object.entries(tally?.shapes || {})
      .filter(([shape, n]) => !shape.startsWith('hook ') && n >= min)
      .map(([shape]) => shape.slice(0, 120))
      .sort()
      .slice(0, RSI_CHANGE_MAX);
  };
})();
