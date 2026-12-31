# KSeF Monitor

MV3 browser extension (Chrome, Brave, Firefox) that polls the Polish e-invoicing system KSeF API 2.0 for new purchase invoices and shows them in a popup with a badge count. Everything runs locally in the browser; there is no backend.

## Where things are

- `extension/`: the extension itself, loaded unpacked as is in Chrome/Brave. ES modules, no build step for Chrome.
  - `background.js`: service worker with per-NIP alarms, polling, auth chain, badge and notifications.
  - `ksef-api.js`: KSeF API 2.0 client.
  - `storage.js`: storage schema and migrations.
  - `crypto-utils.js`: AES-GCM, PBKDF2 and RSA-OAEP.
  - `notifications.js`: cross-browser notifications that never throw.
  - `ksef-token.js`: reads the NIP and the dates from the token text and turns the KSeF refusal reason into advice.
  - `xades.js`: reads a KSeF certificate and its password-protected key and signs AuthTokenRequest (XAdES) for the certificate login of 2.0.0; not wired in yet.
  - `company-lookup.js`: company name from the White List (VAT taxpayers register), used only in onboarding.
  - `popup.*`: the popup UI.
  - `onboarding.*`: setup wizard opened in its own window.
- `scripts/build.mjs`: builds `dist/chrome` and `dist/firefox` plus both zips. The Firefox background is bundled by esbuild into one classic script (event page). Zen/Firefox loads `dist/firefox/manifest.json`.
- `docs/`: GitHub Pages root (`privacy-policy.html` is linked from both stores). Also:
  - `architecture.md`
  - `decisions.md`: product decision log with dates; read it before proposing UX or security changes.
  - `release.md`
- `store/`: listing texts (`listing.md`), screenshot HTML sources and badges. Not shipped.
- `CHANGELOG.md`: user-facing release notes, in Polish.

## Commands

- `npm ci` once, then `npm run build` for both packages, or `npm run dev:firefox` to keep `dist/firefox` rebuilt while editing.
- `npm test` runs node:test against fakes of `chrome.*` (`test/helpers/chrome.js`) and of the KSeF API written from the official OpenAPI (`test/helpers/ksef-server.js`). Tests marked `todo` describe what the docs require and the code does not do yet; drop the `todo` when fixing.
- `npm run store:images` captures the popup and wizard on made-up data and renders the store slides and tiles from `store/screenshots/*.html`. It renders without the GPU, so the same code gives byte-identical PNGs: compare them to check that a change did not alter the look.
- `npm run test:popup` opens the real popup in a headless Brave with a throwaway profile and checks the lock. It is local only, not in CI. Run it after every change to `popup.js` views, the lock or the PIN: a popup opened as a tab gets no `focus` event at the same moment and hid a lock bypass.
- Changes the maintainer is testing in the browsers are merged only after they confirm that the behaviour is right.
- `npm run format` formats the repo with Prettier (`.prettierrc.json`: single quotes, 120 columns; tabs from `.editorconfig`); a husky pre-commit hook runs it on staged files through lint-staged, VS Code formats on save (`.vscode/settings.json`), and CI runs `npm run format:check`. `.git-blame-ignore-revs` lists the reformat commits; run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once so local `git blame` skips them (GitHub does it on its own).
- `npm run typecheck` (`tsc --checkJs` on background, API, storage and crypto modules; the UI scripts follow later), `npm run lint` (ESLint), `npm run check` (versions, CHANGELOG, store limits, permission allowlist). CI (`.github/workflows/ci.yml`) runs all of them, builds both packages and runs `web-ext lint` on every PR.
- Release: a `v*` tag runs `.github/workflows/release.yml`, which builds both ZIPs, creates the GitHub release and signs on AMO. The Chrome Web Store upload is manual. Checklist: `docs/release.md`.

## Rules

- **Source of truth for the KSeF API** is the official documentation: OpenAPI at `https://api.ksef.mf.gov.pl/docs/v2` and the repos CIRFMF/ksef-docs and CIRFMF/ksef-api. Field names and behaviour found by trial in early 2026 are not trusted until checked there (see the API table in `docs/decisions.md`).
- **Languages:**
  - Polish: user-facing text (UI, README, privacy policy, store listings, CHANGELOG, docs/).
  - English: code, comments, commit messages.
  - Talk to the maintainer in Polish.
- **Commits** are short plain English sentences describing the technical change, with no `feat:`/`fix:` prefixes. Branch names use prefixes: `fix/`, `feat/`, `chore/`, `docs/`, `test/`.
- **GitHub Flow:** short-lived branches off `main`, PR with green CI into a protected `main`, releases are tags (`vX.Y.Z`) made after a "Release vX.Y.Z" PR. There is no long-lived `dev`. Unreleased changes wait in `main` under "Niewydane" in the CHANGELOG. A hotfix for a released version while `main` has unreleased work goes on a branch cut from the release tag.
- **Small PRs** of roughly 400 changed lines of code at most, one topic each, squash-merged. Do not commit, push, open PRs, comment on issues or change repo settings unless asked.
- **Versions** must match in `extension/manifest.json`, `package.json` and `CHANGELOG.md`. Bump them only in the release PR.
- **Security stance** (agreed with the maintainer):
  - A 4-digit PIN protects the invoice list from casual viewing on a private computer; it is not meant to stop someone with access to the browser profile.
  - The new-invoice badge must keep working regardless of the PIN; only the list content sits behind it.
  - Privacy claims in README, the policy and the store listings must match what the code does, including the White List lookup at `wykazpodatnikowvat.mf.gov.pl`.

## Gotchas

- The Chrome popup is capped at 600 px height. The list height is computed in `popup.js` and the settings height is set in the CSS of `popup.html`, both from measured constants; update them when paddings change.
- Firefox throws on unsupported `notifications.create` options (`requireInteraction`) and shows only basic notifications. Always go through `showNotification` in `notifications.js`, which never throws, so a notification cannot abort a poll (#2).
- Minimum versions: Chrome 103 (`storage.session` needs 102, `AbortSignal.timeout` 103; `minimum_chrome_version`), Firefox 142 (`strict_min_version`). README and `store/listing.md` state the same; `npm run check` compares them.
- `docs/privacy-policy.html` goes live on GitHub Pages as soon as it is merged. The copy on AMO is pasted by hand at release.
- KSeF limits the metadata query to 8 requests/s, 16/min and 20/h per context and IP, and to a date range of at most 100 days in UTC (3 months before API 2.7.1). Incremental polling follows the MF HWM guide: PermanentStorage dates, Asc, resume from `permanentStorageHwmDate`.
- Test browsers:
  - Brave: daily use, unpacked from `extension/`.
  - Chrome: the store build.
  - Zen: Firefox, from `dist/firefox/`.
