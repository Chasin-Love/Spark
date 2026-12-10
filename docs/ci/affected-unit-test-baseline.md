# Architecture Check Comparison Baseline

The App affected unit test entry is retired; the default-branch selection function it used to share with the architecture check is kept in
`scripts/architecture/default-branch.mjs`. First push prefers `origin/staging`, then
`origin/HEAD`、`origin/main`、`origin/master`、`main`、`master`。

For the architecture check's actual baseline selection and push gate, see the [pre-push note](../testing/pre-push-hook.md).
App unit test selection or full fallback is no longer provided.
