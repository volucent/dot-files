---
name: staging-graphql
description: Call the fin-plat staging or qa-staging GraphQL API as a signed-in user, signing in once and reusing the stored refresh and access tokens. Use when the user wants to query, mutate, or test something against staging or qa-staging GraphQL.
argument-hint: '[staging | qa-staging] [optional: what to query]'
allowed-tools: Bash
---

# Staging GraphQL

All calls go through `fp-gql`, the script next to this file (use its full path). It owns the tokens:

- **Sign-in happens once per env and account.** `signIn` returns a 1-hour access token and a refresh token that stays valid for years. The refresh token is stored in `pass` (`fp/<env>/gql/<user>/refresh-token`), and the access token is cached in `~/.cache/fp-gql/` (mode 0600).
- **Every later call uses the tokens.** `fp-gql <env> query` renews an expired or rejected access token from the refresh token, and never signs in.
- **Tokens stay out of the transcript.** The script reads and writes them itself and never prints them, so use it for every call instead of curl.

Each `signIn` creates a new refresh token on the account, and failed sign-ins count toward rate limits that can lock the account out. So a session holds one refresh token, reused across every call and every later session.

`<env>` is `staging`, `qa-staging` or `qa-staging-2` (API at `https://finance-platform-api-<env>.birdsdontexist.com/graphql`). The account is `admin` unless `FP_GQL_USER` names another pass folder under `fp/<env>/gql/`.

## Step 1: Check what is stored

For the Finance Platform QA staging **regular user**, follow `fp-qa-staging-login`. Set `FP_GQL_USER=qa-user` on every `qa-staging` command. This account reads credentials from `fp/qa-staging/user/{u,p}` and keeps tokens separate from admin.

```bash
fp-gql staging status
```

Done when you know whether a refresh token exists. If it does, go to Step 3.

## Step 2: Get a refresh token (only when none is stored)

Either the user hands you a token, or you sign in once:

- The user gives you a refresh or access token → store it, with the token on stdin: `fp-gql <env> set-refresh` (or `set-access`). A refresh token is better, since an access token alone stops working after an hour.
- Otherwise → `fp-gql <env> login`. It reads the email and password from `pass` (`fp/<env>/gql/<user>/u` and `/p`). If they're missing, it says so: ask the user to add them.

`login` is a no-op while a refresh token exists. When it fails, report the error and stop: the next attempt is the user's call.

## Step 3: Query

```bash
fp-gql staging query 'query { userMe { hashid email } }'
fp-gql staging query 'query($id: ID!) { user(hashid: $id) { hashid email } }' '{"id": "abc123"}'
fp-gql staging query - <<'GQL'
query { userMe { hashid } }
GQL
```

The response JSON is printed as-is; GraphQL `errors` come back in it. The schema is `schema.graphql` in the fin-plat repo (`~/repos/trend/fin-plat/api-clone-1`), so look up field names there before guessing.

- `refresh token ... was rejected` → it has been revoked. Ask the user before running `fp-gql <env> login --force`, which signs in again and replaces it.
- `still unauthenticated after refreshing` → stop and ask the user.

## Mutations

Staging and qa-staging are shared with the team. Run a mutation only when the user asked for that change, and say what it changed. `fp-gql <env> logout` deletes the stored tokens: run it only when the user asks.
