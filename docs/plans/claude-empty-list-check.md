# Empty Lists vs Odd Pages

## Goal

A genuinely empty hangar, buy-back list or Hangar Log reads as empty and saves. A page
with no cards for any other reason (an error or challenge page, a page without its list)
is an error that keeps the last scan, never an empty list.

## Steps

1. Parser rules: each list's own frame (`hangar.list`, `buybacks.list`), from the saved
   pages in `test/fixtures/corpus/`. `OpenHangar.emptyList(html, kind)`: the frame is
   there and holds nothing.
2. `scanHtmlSource`, page 1 with no cards: empty only on buy-backs' empty sentence or the
   empty frame. Anything else is the existing "RSI sent back an empty page" error for
   both lists (the `requiresRender` case, now for every list).
3. Hangar Log: a page inside RSI's own page count with no lines at all is an error; a
   reply with no page count stays a whole, empty log.
4. Tests for each list: a real empty page saves as empty, an odd page with no cards is an
   error that keeps the last scan. Fix tests that served a blank page as an empty list.
5. Docs: ARCHITECTURE.md's scan steps and source table. Changelog fragment.
6. File an issue asking for saved empty pages from RSI (the scrub can't take one yet).

## Done

`npm run format:check`, `npm run lint:firefox`, `npm test`, `npm run build`,
`npm run check:store` pass. Commit carries `Parser-Version-Unchanged`. This file deleted.
