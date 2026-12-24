---
name: fp-qa-staging-login
description: Sign in as the regular user on Finance Platform (FP, fin-plat) QA staging, check the session, or make authenticated GraphQL requests. Use only when the request or project context clearly identifies Finance Platform.
---

# Finance Platform QA staging login

If the project is unclear, confirm that the user means Finance Platform before accessing credentials.

Use the shared GraphQL helper. This creates an API session only. It reads the email from `pass fp/qa-staging/user/u` and password from `pass fp/qa-staging/user/p` internally. Never print credentials or tokens, enable shell tracing, or fall back to admin.

For a status check alone, run:

```bash
FP_GQL_USER=qa-user ~/.agents/skills/staging-graphql/fp-gql qa-staging status
```

For login, reuse the stored refresh token when present and verify the session without displaying account details:

```bash
set -eo pipefail
export FP_GQL_USER=qa-user
gql="$HOME/.agents/skills/staging-graphql/fp-gql"
"$gql" qa-staging login
"$gql" qa-staging query 'query { userMe { hashid } }' |
  jq -e '(.errors | length) == 0 and (.data.userMe.hashid != null)' >/dev/null
```

Report success only if both commands succeed. Stop on failure. Repeated sign-ins can lock the account; ask before retrying or using `login --force`.

For follow-up requests, follow `staging-graphql` and prefix **every** command with `FP_GQL_USER=qa-user` because shell state may reset. Run mutations only when requested.
