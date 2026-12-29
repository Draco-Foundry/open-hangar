# "Nothing else to install" line in the store listing

Goal: add the owner's approved line (listing.no-install) to the English long description in
docs/STORE.md, section 6: "Works in your browser, right on the RSI site. Nothing else to
install."

Steps:

1. Add it as its own paragraph after the opening paragraph, in the plain-text version.
2. Add the same line in the Firefox (AMO) Markdown version.
3. Run format:check, lint:firefox, npm test.

Done when: both versions carry the line word for word, nothing else changes.
