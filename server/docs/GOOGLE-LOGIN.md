# Continue with Google (customers)

The login and registration pages show Google's own button once the API knows a Google client ID. Email and password keep working. Admins always use email and password.

## Switch it on

1. [Google Cloud Console](https://console.cloud.google.com/) → choose or create a project (free, no billing needed).
2. **Google Auth Platform** (OAuth consent screen): app name `Stitchly`, support email, audience **External**. Only the basic scopes `openid`, `email` and `profile` are used. Then **Publish app**; while it is in "Testing", only listed test users can sign in.
3. **Clients → Create client → Web application**.
   - **Authorized JavaScript origins**: `https://stitchly-lyart.vercel.app`. For local work also `http://localhost` and `http://localhost:5173`.
   - **Authorized redirect URIs**: leave empty. The sign-in runs in Google's popup and hands over an ID token; there is no redirect.
4. Copy the **client ID** (`…apps.googleusercontent.com`). The client secret is not needed anywhere; do not store it.
5. On the server: `sudo bash /opt/stitchly/scripts/set-google-login.sh <client ID>` (`off` removes the button). Locally: `GOOGLE_CLIENT_ID` in `server/.env`. The frontend asks the API, so it needs no new build.

## How it works

| Step | Rule |
|---|---|
| `GET /api/auth/google` | `{ enabled, clientId, nonce }`. The nonce is signed by the server and valid for 30 minutes. |
| `POST /api/auth/google` `{ credential }` | Google's library checks signature, audience, issuer and expiry of the ID token. The nonce must be ours and unused (protection against replay and forged requests). Answers with the normal Stitchly login token. |
| Known Google user | Found by Google's permanent user id (`googleId`), not by email address. |
| New address | A `customer` account is created; the same welcome email as after a normal registration. |
| Address with an existing account | `409`: the page asks for that account's password once (`POST /api/auth/google/link`). Registration does not verify addresses, so without this somebody could prepare an account with another person's address. Wrong passwords count in the normal login limits. |
| Address not verified by Google | Refused. |
| Admin accounts | Never created, connected or signed in with Google. |

One Google user can have one account (unique index on `googleId`). Used nonces and limits are kept in memory of the single API process.

Tests: `node tests/api/phaseZ-google-login.test.mjs` (own database; Google is not contacted).
