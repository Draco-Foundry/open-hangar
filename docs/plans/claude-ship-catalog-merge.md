# Ship catalog: merge the weekly PR once its CI passes

Goal: the weekly catalog PR merges by itself again. Auto-merge never fires for it, because
the CI run the workflow starts is a workflow_dispatch run that GitHub doesn't tie to the PR.

Steps:

1. After starting CI, wait for that run (same commit) to finish.
2. If it passed, merge the PR directly (squash, only the tested commit).
3. If it failed or ran too long, fail the job so the "needs a look" issue is opened.

Done: the workflow file passes format:check and a YAML parse; npm test passes.
