# cart-guard

## Goal

Our own pages can put things in the pilot's RSI cart over bridge v2 (`oh-add-upgrade`,
`oh-add-items`). Nothing limits how often, and a list of many items needs no say from
the pilot. Add, behind a new build flag `cartGuard` (off in store builds):

- a per-page cart budget in the background: 3 cart writes a minute and 20 an hour for
  each of our pages; past it the page gets a clear refusal (`cart-limit`, with
  `retryAt`);
- an extension-owned confirm on the basic page before `oh-add-items` with more than one
  item: nothing goes to RSI until the pilot says yes there.

## Steps

1. Flag `cartGuard` in `src/flags.js` and docs/FLAGS.md.
2. Budget and confirm in `src/background.js`, inside the flag's markers.
3. The confirm card on the basic page (`ui/basic/`), its draft words in `ui/basic/copy.js`.
4. Tests in `test/bridge-v2.test.js`.
5. ARCHITECTURE.md "Messages From Our Pages".
6. Checks in CLAUDE.md order; screenshots before and after.

## Done

All checks pass or are reported honestly; draft PR open; words listed as drafts for the
owner; the website told (PR) about the new refusals.
