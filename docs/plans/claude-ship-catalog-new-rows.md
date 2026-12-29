# Ship catalog: place the new rows (issue #972)

Goal: the weekly ship catalog run of 2026-12-28 stopped on two tests. Make both pass with
the new list, so the next run can open its PR.

Steps:

1. Give the two new roles from RSI's Ship Matrix ("Fabrication", the Greycat MFC;
   "Cleaning", the MISC RAPTOR) an org role each in `OH.ORG_ROLES`.
2. Judge the new row "MISC PELICAN": keep it, with the reason, in the test's keep list.
3. Check both tests against a copy of the catalog with the three new rows added (not
   committed: the catalog is generated).
4. Checks in CLAUDE.md order.

Done: format:check, lint:firefox, npm test, build and check:store pass; the two tests pass
with the new rows.
