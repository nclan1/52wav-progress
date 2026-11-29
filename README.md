# Nolan’s 52WAV Progression

A static tracker for New Hampshire’s official 2025 52 With a View list. GitHub Pages serves `index.html`, `data.json`, and `admin/` directly; there is no build step or application server.

## Owner editing

Open **Owner portal** in the tracker footer (`admin/`). The portal supports summit completion and dates, hike date, route, miles, elevation gain, notes, next-outing selections, and a photo per entry.

Sign in with a **fine-grained GitHub personal access token**, not your GitHub password. Choose resource owner `nclan1`, grant access only to `52wav-progress`, and set repository **Contents → Read and write**. Instructions are also in the portal. Tokens expire; create a replacement when needed.

- Tokens are held only in JavaScript memory, not cookies, URLs, local storage, or session storage. Sign out or reload to clear one. Never commit a token or send one in chat.
- The editor verifies GitHub account ID `144292887` (`nclan1`); GitHub’s API enforces the repository write permission. There is no shared password or public write credential.
- Use a trusted HTTPS origin. The portal refuses token entry over insecure HTTP (localhost remains available for development). Its scripts/styles are self-hosted, with a restrictive Content Security Policy and no third-party scripts or fonts.
- Saving updates `data.json` through GitHub’s Contents API. GitHub creates the commits and Pages deployments automatically; no manual Git workflow is needed. Expect a few minutes for public changes to appear.
- Each save includes the version originally loaded. Conflicting or uncertain saves retain the draft and require reloading before retrying rather than overwriting another edit.
- Uploaded JPEG/PNG/WebP photos are re-encoded as JPEG, at most 1600 pixels on the longest side, before being saved under `photos/`. This strips original camera metadata. Log entries and photos are **public**, including Git history; removing a photo from an entry does not erase its repository history.

The main site reads its deployed `data.json`. The temporary `/52wav-preview/` fallback reads the main repository’s raw `data.json`, so both sites share the same log. The admin portal always saves to `nclan1/52wav-progress`, including when opened on the fallback. The fallback’s UI files still require a separate deployment when the interface changes. Never copy the main site’s `CNAME` into the fallback.

## Local development and verification

Run `python3 -m http.server 5275` from this directory and open the served page. The owner portal makes real GitHub API requests unless intercepted by tests: do not save test data to the public log.

For the browser tests, install development tools with `npm ci`, then `npx playwright install chromium`, and run `npm test`. Run `npm run format:check` to check formatting. The tests start their own static server and use a stateful simulated GitHub API; they never modify a real repository. Live GitHub writes require separate deployment verification.
