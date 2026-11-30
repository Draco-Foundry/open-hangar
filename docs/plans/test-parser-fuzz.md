# test/parser-fuzz

Goal: property (fuzz) tests for the RSI parsers, from the sc-radar review.

Steps: seeded generator, random markup over every parser, cut-up corpus pages, date
checks; fix what they find.

Done: `npm test` passes with the new file in its list; bugs found fixed with a case.
