# ci/release-split

Goal: release builds without write tokens, build provenance, and a check that the AMO source zip rebuilds the Firefox package.

Done: release.yml has a read-only build job and a publish job; publish.yml checks the source rebuild; SECURITY.md says how to verify.
