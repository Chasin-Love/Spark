# zcode-mr CLI authentication and creation contract

`setup`, `mr` and `create` all use the glab login state of the target GitLab host; the credential source is managed by glab itself, and the helper does not read environment Tokens, credential files, or send HTTP requests on its own.

```text
setup → glab auth status --hostname <origin host> → ready / install or login guidance
mr / create → same auth check → validate branch and push → glab api query for existing MR
                                             ├─ exists: return IID / URL
                                             └─ missing: glab api create → return IID / URL
```

- `mr` and `create` behave the same; `create duo <target>` stays compatible with `mr --duo <target>`.
- When authentication is unavailable, fail before pushing. Git push still uses Git's own SSH/HTTPS authentication; glab's login state does not guarantee push permission.
- Query and create both go through the glab CLI with the same host specified explicitly. The creation body is passed via JSON stdin, preserving Chinese text, newlines and shell literals, and never putting the token in command arguments.
- A failed glab query does not proceed to creation; a POST error does not automatically retry with different credentials, avoiding duplicate creation under network uncertainty.
- Push succeeded but MR query/create failed: exit non-zero, returning a clear failure state and a prefill link. Only `created` / `already_exists` can be reported as success.
- Description rules, branch protection, DUO titles and the idempotent existing-MR query stay unchanged.

Regression coverage: no push when the CLI is missing/not logged in; creation works when logged in without an environment Token; environment Token interpretation is left to glab; host consistency; no duplicate creation of an existing MR; body escaping; query/create failure exits non-zero; both commands and DUO behave the same.

## Recommend a Personal Access Token by default when not logged in

- When already authenticated, reuse it directly without re-login or credential-store migration. When not logged in, output the target host's PAT creation page link, the `api,write_repository` scope suggestion and the `Token` login method.
- Create the Token at GitLab avatar → Edit profile → Access / Personal access tokens (older versions may call it Access Tokens directly): fill in a name and expiry, tick `api` and `write_repository`, and save it right after creation. The Token value is only shown at creation time and cannot be viewed again from the list.
- The user types it into glab's hidden Token input; do not paste it into chat or write it into command arguments. Then run setup and verify read-only project access through glab.
- The Git/API protocol and credential storage follow the current user's choice. When the current user requires config-file storage, use glab's `--insecure-storage`; this flag is not a default requirement for all new environments. Isolated tests use a private temporary GLAB_CONFIG_DIR and explicitly choose config-file storage, cleaned up afterwards, avoiding writes to the real system keychain.
- This round's self-hosted GitLab Web test reported a missing `client_id`. The default Token flow does not require deploying an OAuth app; only handle its prerequisites when the user explicitly chooses Web/Device.

References: [GitLab PAT creation docs](https://docs.gitlab.com/user/profile/personal_access_tokens/), [scope docs](https://docs.gitlab.com/security/tokens/access_token_scopes/).
