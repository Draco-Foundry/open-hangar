# Keep hangar files and browser profiles out of the repo and away from agents

Goal: a file holding a pilot's hangar, or a browser profile, never reaches this public
repo, and agents don't read them.

Steps:

1. .gitignore: ignore open-hangar-_.json and open-hangar-_.csv.
2. check-private: refuse a staged or tracked file with that name; add tests.
3. .claude/settings.json: deny reads of browser profile folders and exported files.
4. CLAUDE.md: update the two lines about what check-private and the deny list cover.

Done: format, firefox lint, tests, build and store check pass.
