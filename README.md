# Nolan’s 52WAV Progression

A tracker for New Hampshire’s official **2025** 52 With a View list. The public tracker stays on GitHub Pages at <https://52wav.chanrithya.com/>. A separate Node/Express owner portal checks one owner password and saves updates to GitHub. GitHub Pages alone cannot run secure password authentication. There is no frontend build step.

## Owner editing

Open **Owner portal** in the tracker footer (`admin/`), enter your password, and choose a peak. You can change summit completion and dates, hike date, route, miles, elevation gain, notes, your personal view rating (1–10), next-outing selections, and a photo per entry. View ratings appear with your trip notes, not the peak information; leave the rating blank to keep it unrated or clear a previous score. No GitHub sign-in, browser token entry, or manual commits are needed.

- The server stores a salted **scrypt password hash**, not your plaintext password. The setup utility requires a unique 16–128-character password; prefer a password-manager-generated password or a long random passphrase. Scrypt uses N=131072, r=8, p=1 and constant-time key comparison. Passwords are not trimmed.
- Successful login creates a random 256-bit session cookie: **HttpOnly, Secure, SameSite=Strict, host-only**, with an absolute eight-hour lifetime. Only a hash of the session ID and its expiry are stored in Redis. Reloading or restarting a server preserves a valid session. Signing out deletes the server-side session, so even a copied cookie stops working.
- Login attempts are limited to **10 per 15-minute window across the entire portal**, including successful attempts. Redis applies the counter and its first-attempt expiry atomically, across clients and server instances. Changing cookies or spoofing IP headers does not bypass it. Blocked attempts do not extend the window. This deliberately simple single-owner limit means someone can temporarily block new logins by exhausting the allowance; the public tracker and already-signed-in sessions are unaffected. It is not DDoS protection.
- If Redis is unavailable, login and authenticated API access fail closed. There is no in-memory production fallback. Redis is only for sessions and throttling; your hiking records stay in GitHub.
- The GitHub write token stays in the backend environment, never in browser JavaScript, cookies, local/session storage, URLs, or public session responses. The token must be fine-grained, limited to this repository, with **Contents → Read and write**. The server checks the token type, but cannot infer or reduce the permissions you granted it.
- The API edits only allowed log fields in `data.json` and adds JPEGs under `photos/`. It preserves official list metadata and other peaks. It is not an arbitrary GitHub proxy. The backend serves only portal assets, not source or environment files.
- API writes require the exact configured same-origin `Origin` header and JSON. HTTPS is mandatory outside localhost development. Scripts/styles are self-hosted with a restrictive Content Security Policy, no third-party scripts or fonts, and no caching of portal responses.
- Saving creates a GitHub commit automatically. GitHub Pages then updates the public tracker, usually within a few minutes. Conflicting or uncertain saves keep your draft and require reloading instead of silently overwriting newer edits.
- JPEG/PNG/WebP uploads are re-encoded to JPEG, at most 1600 pixels on the longest side and 1 MB, before upload. This strips camera metadata. **All saved log information, photos, and their Git history are public.** Removing a photo from an entry does not erase its repository history. Never publish credentials or information you want private.

The main site reads its deployed `data.json`. The temporary `/52wav-preview/` fallback reads the main repository’s raw `data.json`, so both sites share the same log. Both sites’ `admin/` pages redirect to the same hosted portal using `admin/config.json`. The fallback’s UI files still need a separate deployment when the interface changes. Never copy the main site’s `CNAME` into the fallback.

## One-time hosting setup

The owner portal is hosted at <https://52wav-owner.vercel.app/admin/> on **Vercel Hobby**, with a dedicated **Upstash Free** Redis database. Automatic database upgrades, the paid production pack, eviction, and read replicas are disabled. No paid plans or add-ons are required. Free-tier limits can temporarily interrupt editing; they must not be worked around by enabling billing automatically. The steps below document setup and recovery for this deployment. Do not publish Pages redirects for another instance before its backend works. No DNS changes to the tracker, personal website, or email are needed.

1. With the owner’s approval, create a separate Vercel project for this Express backend. Use Node.js 22 or newer and a stable production HTTPS URL. The root `server.mjs` exports the app; `vercel.json` includes the admin assets. Keep the public tracker on GitHub Pages. Provisioning, plan selection, and deployment require approval; do not silently enable paid services.
2. Connect a dedicated **Upstash Redis** database through Vercel Marketplace. Confirm the free plan/limits before accepting; disable automatic plan upgrades and eviction. Use one primary region without read replicas for consistent session revocation. It must support Redis transactions and `EXPIRE NX`. The integration sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` automatically; these are the names this app uses. Use a separate store/credentials for development, never production credentials in untrusted previews.
3. Generate your owner password hash on your own computer from this repository:

   ```bash
   npm ci
   npm run password:hash
   ```

   The utility asks twice with input hidden, then prints **only the hash**. Save the password in your password manager. Copy the entire `scrypt$…` hash into the hosting provider’s private environment settings. Treat the hash as sensitive too; do not post it in chat or commit it. Do not pass plaintext passwords on the command line or put them in environment files.

4. In [GitHub fine-grained token settings](https://github.com/settings/personal-access-tokens/new), create a dedicated token:
   - Resource owner: `nclan1`.
   - Repository access: **Only select repositories → 52wav-progress**.
   - Repository permissions: **Contents → Read and write**; metadata read access is automatic. No other permissions.
   - Choose an expiration date and keep a reminder to renew it. Enter the token only in the host’s private `GITHUB_TOKEN` setting. Do not reuse a broad Git/CLI credential or paste a token in chat.
5. Set these **server-side production** variables in Vercel’s private environment settings:

   | Variable              | Value                                                    |
   | --------------------- | -------------------------------------------------------- |
   | `PORTAL_ORIGIN`       | Exact production HTTPS origin, no path or trailing slash |
   | `OWNER_PASSWORD_HASH` | Entire output hash from `npm run password:hash`          |
   | `AUTH_SECRET`         | Cryptographically random secret, at least 32 characters  |
   | `GITHUB_TOKEN`        | Dedicated, restricted fine-grained repository token      |
   | `KV_REST_API_URL`     | HTTPS REST endpoint from the Redis integration           |
   | `KV_REST_API_TOKEN`   | Redis integration secret                                 |

   Generate `AUTH_SECRET` with a password manager or `openssl rand -hex 32`. No GitHub OAuth App, callback, client ID, client secret, or account registration is needed. Do not put production secrets in preview deployments.

6. Deploy the backend with approval. Verify real password login, invalid-password rejection, session persistence, sign-out, Redis connectivity, and a read of the real log. Only perform a production write using an owner-approved log edit, never invented hiking data.
7. Set `admin/config.json`’s `portalOrigin` to the verified HTTPS origin, then publish the admin assets/configuration to **both** Pages sites with approval. Until then it stays `null`: the new static-host UI disables password entry and reports that sign-in is unavailable instead of collecting passwords it cannot check.
8. Once the new portal is verified, revoke the old browser-used repository token in GitHub settings. Do not revoke unrelated Git/CLI credentials or revoke the new backend token.

## Recovery and maintenance

- **Forgotten/compromised password:** generate a new hash, replace `OWNER_PASSWORD_HASH` in private hosting settings, then redeploy production. Existing sessions are invalid under the new configuration. There is intentionally no public signup, email reset, or browser password-change endpoint.
- **Lost device or session exposure:** rotate `AUTH_SECRET` and redeploy production to invalidate every session. Sign-out otherwise revokes only the current device’s session.
- **Expired/revoked GitHub token:** replace `GITHUB_TOKEN` with a new equally restricted token and redeploy. No hiking data is lost. Authentication may still work while saves are denied; the editor retains drafts.
- **Redis outage:** restore the service/configuration and retry; do not remove authentication or substitute a process-local session/rate-limit map.
- **Login throttled:** wait 15 minutes. Do not reset the counter automatically or disable throttling to work around it.
- Keep the host/GitHub accounts protected with 2FA and keep dependencies updated. A single password has no second factor; use a strong unique password and sign out on shared devices.

The backend emits `portal.requests` and `portal.duration_ms`, tagged only by bounded operation/outcome values. These are no-ops locally/on hosts without Vercel Custom Metrics; querying them requires the applicable observability plan. No passwords, tokens, IPs, log contents, or photos appear in metric tags.

## Local development and verification

Use Node.js 22 or newer. Serve the public tracker with `python3 -m http.server 5275`. To run the portal, create an ignored `.env.local` with the variables above, a separate development Redis database and restricted development token, and `PORTAL_ORIGIN=http://127.0.0.1:5276`; then run `npm start`. Do not use production secrets or save test hikes into the public log.

Run `npm ci`, `npx playwright install chromium`, `npm test`, `npm run format:check`, and `git diff --check`. Tests start the real Express backend, browser, password hashing and Redis SDK. They simulate GitHub and a Redis REST service, never write to a real repository, and cover wrong/correct passwords, shared throttling and expiry, session persistence/revocation/rotation, storage failure, cookie security, cross-site rejection, validation, conflicts, drafts, photo uploads, and the public tracker/fallback. Real hosting, Redis compatibility, and production credentials require verification after provisioning.
