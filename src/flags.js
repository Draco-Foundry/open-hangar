/*
 * flags.js: every build flag the extension has, in one place.
 * ---------------------------------------------------------------------------
 * A flag is decided when the extension is built and never changes after. Nothing
 * is fetched to turn one on: the stores don't allow remote code or remote switches
 * for it, so there is no remote config here, ever. docs/FLAGS.md has the rules.
 *
 * Each entry: `about` (one line), `default` (the public store build's value, off
 * unless there's a reason), `beta` (Open Hangar Beta's value; `default` if left
 * out), and `devOnly: true` for a flag no store build may have on
 * (scripts/check-store-build.mjs). Removing an entry retires the flag: a build
 * fails while code still has its markers.
 *
 * scripts/pack.mjs writes each build's values into BUILD_VALUES in the built copy
 * (dist/<target>/src/flags.js) and cuts the code of every flag that's off. This
 * file in the repo always holds the defaults.
 *
 * Read as OH.flags.<name> (true or false): the dashboard (loaded before lib.js),
 * the background worker (self.OH.flags) and the Svelte pages (ui/lib/flags.js).
 */
(function (root) {
  const REGISTRY = {
    sync: {
      about: 'Website sync: Connect This Browser, Sync Now and your hangar on the website.',
      default: true,
      beta: true,
    },
    orgFleet: {
      about: 'Org Fleet sharing with your org on the website. Nothing behind it yet.',
      default: false,
      devOnly: true,
    },
    // On since the privacy policy names our hangar page and what it may read
    // (test/privacy-permissions.test.js, owner-approved words 2026-10-10); in the store
    // builds from 0.3.0 (owner, 2026-10-13: the extension ships as the connector).
    localMode: {
      about: 'Our hangar page reads the hangar this browser scanned (Local Mode).',
      default: true,
    },
    // The website is the full app and the extension its connector (owner, 2026-10-10):
    // the toolbar opens a popup, and one basic page stays. Needs localMode. In every
    // build from 0.3.0 (owner, 2026-10-13).
    connector: {
      about: 'The connector: a toolbar popup and one basic page instead of the dashboard.',
      default: true,
    },
    // The basic page sends the wishlist this browser kept to the openhangar.space account,
    // once per connection (ui/scan/wishlist-import.js). On in every build from 0.3.0:
    // the privacy policy names it ("Your old wishlist, once", owner-approved words
    // 2026-10-13; test/privacy-permissions.test.js). It runs in the connector's basic page.
    wishlistImport: {
      about: "This browser's wishlist goes to your openhangar.space account, once per connection.",
      default: true,
    },
    // Store alerts matched on the device (connector plan 0.4, src/alerts.js). On in every
    // build from 0.3.0: the privacy policy names the sale feed, the Wishlist read and the
    // alarms and notifications permissions (owner-approved words 2026-10-13;
    // test/privacy-permissions.test.js). Off for each pilot until they turn it on. Needs
    // connector.
    alerts: {
      about: "Store alerts: a badge and notifications for what's on sale for you, matched here.",
      default: true,
    },
    // The Daily Scan Reminder (owner, 2026-10-26; it replaced Auto Scan Daily, #666): a
    // notification once a day at most, while connected, when the last scan in this
    // browser is over a day old; clicking it starts a scan. It never reads RSI on its
    // own. The flag keeps Auto Scan Daily's name until the privacy policy's words for the
    // reminder land (test/privacy-permissions.test.js). Off for each pilot until they
    // turn it on. Needs alerts, whose build brings the alarms and notifications
    // permissions (scripts/pack.mjs).
    autoScan: {
      about: 'Daily Scan Reminder: a notification to scan once a day while connected.',
      default: true,
    },
    // Auto Scan Daily returns (owner, 2026-11-01; #666): once a day at a random time, while
    // connected, a quick check of the newest hangar and buy-back pages, and a full scan
    // only when something is new or a week has passed, in the hidden page
    // (ui/scan/runner.js autoScan), only when the RSI account signed in is the one this
    // browser last scanned. It replaces the Daily Scan Reminder in a build with it.
    // In every build from the release that puts its privacy policy and store words live
    // (Words privacy-ext.auto-scan, approved 2026-11-01; test/privacy-permissions.test.js).
    // Off for each pilot until they turn it on. Needs autoScan.
    autoScanRun: {
      about: 'Auto Scan Daily: a daily scan of the same RSI account, quick check first.',
      default: true,
    },
    // The popup's scan bar (owner, 2026-10-20): one bar where Scan sits, naming the part
    // running and counting what it has read, filled by RSI's page count, then how long
    // the scan took; Scan held back while one starts or RSI asks to wait. On in every
    // build (owner, 2026-10-23). Off: the bar under the header and the step list
    // (ui/popup/Hangar.svelte).
    scanBar: {
      about: 'The popup shows a scan as one counting bar where Scan sits, not a step list.',
      default: true,
    },
    // New Since Last Scan (owner, 2026-10-26): the pledges a scan found that the one
    // before it didn't, with their melt value, insurance and G and M marks, on the
    // popup's Hangar tab (ui/popup/Hangar.svelte). Off until its words are approved and
    // the privacy policy says the popup shows RSI's pictures of them.
    newSinceScan: {
      about: "The popup lists what the last scan found that the one before it didn't.",
      default: false,
    },
    // Order History (owner, 2026-10-30): once a pilot turns it on, a scan reads RSI's
    // order history (Account, Billing) and sync sends it as sources.orders
    // (schema/sync-payload.schema.json), so the website can show what each pledge cost.
    // The page reader (src/scraper/parser.js parseOrders, Pledge Store tab only), the scan
    // step (src/lib.js readOrderHistory, ui/scan/runner.js: every page the first scan after
    // it's turned on, then the newest orders until one already kept) and the switch on the
    // popup's Settings tab (ui/popup/Settings.svelte, off to start; off stops the reads and
    // the sending, the orders read stay until Clear Data). In the store builds and the beta
    // from 0.5.11 (owner, 2026-11-13): the privacy policy names the read (Words
    // privacy.order-history, approved word for word; test/privacy-permissions.test.js).
    orderHistory: {
      about: 'Order History: a scan reads RSI order history and sync sends it, once turned on.',
      default: true,
    },
    // Your Subscriber Store and Concierge items (#418; owner, 2026-10-31): a scan reads the
    // Subscriber Store RSI shows the signed-in subscriber, and the pledge store items RSI
    // marks for a Concierge member, at most once a day (src/lib.js getSubStore,
    // ui/scan/runner.js), and sync sends them as sources.subStore
    // (schema/sync-payload.schema.json) for the website's Store. RSI lists them only to
    // that signed-in account, so only the pilot's own extension can read them. In the store
    // builds and the beta from 0.5.12 (owner, 2026-11-13): the privacy policy names the read
    // (Members' Store Items, approved word for word 2026-10-31, #869;
    // test/privacy-permissions.test.js).
    subStore: {
      about:
        'Your Subscriber Store and Concierge items: a scan reads them once a day and sync sends them.',
      default: true,
    },
    // RSI Account Logs (owner, 2026-11-01): a scan reads RSI's pledge log and store credit
    // log (Account), the full history once when the pilot asks and the day's new lines
    // after (src/lib.js readAccountLogs, ui/scan/runner.js), and sync sends them as
    // sources.pledgeLog and sources.creditLog (schema/sync-payload.schema.json). Handles
    // and emails never leave the parser (src/scraper/parser.js). Off for each pilot until
    // they turn on Account History (the popup's Settings tab); turning it off stops the
    // reads and removes the logs (OH.stopAccountLogs). In the store builds and the beta
    // from 0.5.8 (owner, 2026-11-01): the privacy policy names both reads (Words
    // privacy-ext.account-logs, approved word for word; test/privacy-permissions.test.js).
    accountLogs: {
      about: 'RSI Account Logs: a scan reads the pledge and store credit logs and sync sends them.',
      default: true,
    },
    // A buy-back's own page that RSI fails (a 5xx, no network) after every retry, while
    // other pages in the same batch read fine, waits a day, then doubling, like a page
    // that answers 404 (src/lib.js fetchBuybackDetails, bbdMisses), instead of being
    // asked again every scan (owner, 2026-11-15). No words, no new requests.
    bbdMissTransient: {
      about: 'A buy-back page RSI keeps failing waits a day, then doubling, like a 404.',
      default: false,
    },
    // First-run setup (owner, 2026-11-15, mockup v2; open-hangar-server #2188): a fresh
    // install opens the basic page's setup once (src/background.js onInstalled, reason
    // install): Welcome, Before You Connect with the opt-in switches, Connect, First Scan
    // (ui/basic/Setup.svelte). Off in the store and beta builds until its words are
    // approved (the switches' tips and the welcome line are placeholders).
    firstRun: {
      about: 'First-run setup: a fresh install opens a setup page once.',
      default: false,
    },
    // The Upgraded filter (owner, 2026-11-28): an Upgraded chip in Inventory's Status
    // filters shows only the pledges RSI marks upgraded, and each one's card adds the
    // ship it holds now after its name (what it was bought as). Read from what a scan
    // already reads (src/scraper/parser.js `upgraded`, src/lib.js OH.upgradedNow), no new
    // request. Off until its words are approved (the "now" line is a placeholder).
    upgradedFilter: {
      about: "Inventory's Upgraded chip, and the ship an upgraded pledge holds now on its card.",
      default: false,
    },
    // RSI changed a page (2026-11-28): after a scan whose hangar or buy-back pages hold
    // what the parser doesn't recognize (src/scraper/parser.js unknownShapes, the same
    // checks as the parser report), the popup says so in one calm line until a scan
    // reads them clean. From what a scan already reads, no new request; kept on the
    // device, never synced. Off until its words are approved (a placeholder).
    rsiChangeNotice: {
      about: 'The popup says when RSI changed a page and some details may be missing.',
      default: false,
    },
    // A cart budget for our pages (Bridge Review 2026-10, F4; owner-approved 2026-11-17):
    // each of our pages may write to the RSI cart at most 3 times a minute and 20 an
    // hour, and a Haul of more than one item waits for the pilot's yes on the basic page
    // (src/background.js). The confirm's words are approved; off until the website has
    // words for cart-limit, cart-declined and cart-confirming. Needs connector.
    cartGuard: {
      about: "Our pages' cart adds: a budget per page, and the pilot's yes for a list.",
      default: false,
    },
  };

  // Set per build by scripts/pack.mjs. Keep it empty here.
  const BUILD_VALUES = {};

  const OH = (root.OH = root.OH || {});
  const flags = {};
  for (const [name, f] of Object.entries(REGISTRY))
    flags[name] = Object.prototype.hasOwnProperty.call(BUILD_VALUES, name)
      ? BUILD_VALUES[name] === true
      : f.default === true;
  OH.flags = Object.freeze(flags);
  OH.flagRegistry = Object.freeze(REGISTRY);
})(typeof self !== 'undefined' ? self : globalThis);
