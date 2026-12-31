---
name: fp-prod-login
description: Sign in as a regular Finance Platform (FP, fin-plat) production user to reproduce a reported bug through GraphQL. Use only when the user requests FP production access.
---

# Finance Platform production login

Use `pass` without printing any values:

- GraphQL endpoint: `fp/prod/gql-url`
- Refresh token: `fp/prod/user/refresh-token` (optional)
- Email: `fp/prod/user/u`
- Password: `fp/prod/user/p`

To seed this user's refresh token manually, use `pass insert fp/prod/user/refresh-token` at a private terminal prompt.

1. If a refresh token exists, try `refreshAccessToken(refreshToken:)` at the HTTPS endpoint first. On success, skip `signIn`.
2. Only if the token is missing or explicitly rejected as expired or revoked, call `signIn(email:, password:)` once. Request `accessToken` and `refreshToken`. Stop on other errors, including network or `pass` failures.
3. Verify that `userMe.email` matches `fp/prod/user/u` before proceeding. After a verified sign-in, save the new refresh token to `fp/prod/user/refresh-token` through `pass insert -m -f` via stdin.
4. Use the access token in memory as a bearer token for the requested read-only investigation. Keep credentials and tokens out of command arguments, logs and chat.
