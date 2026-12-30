# Record the cart guard words as approved

Goal: the comments and docs that call the cart question's words drafts say they're approved.

Steps:

1. `ui/basic/copy.js`: replace the DRAFT comment.
2. `docs/FLAGS.md` and `src/flags.js`: same.

Done: no words or flag values change, `cartGuard` stays off, checks pass.
