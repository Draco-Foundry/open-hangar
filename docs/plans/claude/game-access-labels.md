# claude/game-access-labels

## Goal

The hangar scan reads RSI's game-access lock labels ("SC Game Access", "SQ42 Game Access")
on a pledge's title row into an optional `gameAccess` field, synced additively, with a
shared case file so the website reads the labels the same way.

## Steps

1. Parser rules: the lock and its label selectors, and the two games' label patterns
   (src/data/parser-rules.json, schema/parser-rules.schema.json, `npm run rules`).
2. Parser: `gameAccess` (RSI's labels, only on a locked card) and `gameAccessGames`
   (the labels' meaning). PARSER_VERSION 6.
3. Sync schema: the optional `gameAccess` key (`npm run schema`), a valid and an
   invalid vector, docs/dev/sync-fields.md.
4. Meaning cases: test/fixtures/game-access-cases.json and its test.
5. Guards: storage budget worst case carries the field; tests for the parser.
6. Checks in CLAUDE.md order; load dist/chrome in a fresh profile.

## Done

All checks pass, the plan file is deleted, a draft PR says it goes before the website's.
