# fix/catalog-keep-matrix-ships

## Goal

The weekly ship catalog refresh held PR #954 (issue #955) because two ship names left the
wiki's game-file list: Constellation Mk IV Phoenix Emerald and Hammerhead 2949 Best In Show
Edition. RSI's Ship Matrix still lists both as flight-ready, under its own spelling, and
`OH.mergeCatalogs` drops flight-ready matrix rows it can't match. The same refresh renamed
Anvil's ground vehicles to the game files' "HM6 Ballista" and so on, which RSI and the
approved ship names don't use.

## Steps

1. `scripts/update-ship-catalog.mjs`: drop the game files' "HM6 " in front of a name.
2. Same script: keep last week's row for a ship the game-file list dropped while the Ship
   Matrix still lists it as flight-ready (same words, or only a mark more at the same price),
   with the matrix's price and status.
3. Tests in `test/catalog.test.js` for both, with the two real cases.
4. Check against the live wiki: the refresh's diff shows no removed or renamed ships.

## Done

Format, `npm test`, a dry run of the refresh against the live wiki with nothing removed.
After merge: re-run the Ship catalog workflow (owner's yes), its new PR merges by itself,
#954 and #955 close.
