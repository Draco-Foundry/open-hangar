# Melt Value leaves out pledges RSI won't melt

Goal: the extension's Melt Value counts only what a pilot could get back, the same rule
as the website: a pledge the scan marks `meltable: false` (RSI shows no Exchange button)
adds nothing. A missing field (a scan from before it was read) counts as before.

Steps:

1. `src/lib.js`: one rule, `OH.meltUsd(p)` (null for `meltable: false`, else
   `OH.usdValue`). `OH.totalValue` and `OH.accountValue` read it; a left-out pledge is
   counted in `locked`, not in `unpriced`.
2. The popup's New Since Last Scan total reads `OH.meltUsd`.
3. Scan history: `OH.snapshotValue` already values pledges still owned from today's
   `byId`, so a left-out pledge counts 0 on both sides. Test that the change since an
   earlier scan doesn't drop the first time.
4. Tests in `test/value.test.js` and `test/connector.test.js`.
5. CHANGELOG fragment (drafted line, owner's OK needed).
6. Checks in CLAUDE.md order; popup screenshots before and after on the demo.

Done: every melt total in the extension matches the website's rule, tests pass, no new
words on screen, the plan file deleted before the last push.
