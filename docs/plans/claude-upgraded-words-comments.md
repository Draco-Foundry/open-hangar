# Stale "Needs Words" comments (Upgraded pledges)

Goal: the words for inv.status-upgraded and inv.upgraded-now were approved 2026-11-28 and
are already in src/dashboard.js, but two comments still call them placeholders.

Steps:

1. Reword the comment above the Upgraded chip (status group) in src/dashboard.js.
2. Reword the comment above UPGRADED_NOW in src/dashboard.js.
3. Search src/ and ui/ for other notes on these two keys.

Done when: comments only, no parser file touched, format:check, lint:firefox and test pass.
