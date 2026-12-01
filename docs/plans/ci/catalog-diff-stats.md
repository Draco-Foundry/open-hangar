# ci/catalog-diff-stats

## Goal

The weekly ship catalog PR's summary (`scripts/catalog-diff.mjs`) lists price and flight
status moves only. The 2026-11-30 refresh (#954) moved the plain Hammerhead to another wiki
row under the same name, and its crew went 11 → 8 and cargo 40 → 64 without a line in the
summary. List fleet stat moves too.

## Steps

1. `catalogDiff`: a "Stats changed" list (size, crew, cargo, career, role), one line per ship.
2. A test in `test/catalog-diff.test.js`.

## Done

Format, `npm test`.
