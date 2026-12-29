# Blasto Vibe web and desktop integration

The configured HTTPS workspace serves the web UI and APIs. Desktop loads those routes in one sandboxed window using `persist:blasto-vibe`. Cookies with a persistent expiry and origin storage survive restarts. Server expiry and sign-out still apply. Desktop recovery stays local.

## Navigate menu

Use Command on macOS or Ctrl on Windows and Linux, plus the digit shown. Prefix the link column with `blasto-vibe://`.

| Key | Link | Web route | Capability and desktop support |
| --- | --- | --- | --- |
| 1 | home | `/` | Coding page. Vibe opens `/vibe/` itself after sign-in and setup. Native editing, spellcheck and find |
| 2 | settings | `/vibe/settings.html` | Web settings. Command or Ctrl plus comma opens desktop preferences |

`blasto-vibe://project/<id>` opens `/vibe/?project=<id>`, which also survives sign-in. `blasto-vibe://handoff?title=...&summary=...` opens the Coding page. The web client reads neither value, so Desktop checks them and leaves them out of the address.

**File > New session** uses Command or Ctrl plus N. It opens `/vibe/#new`, and the web client starts a new session and removes the fragment. On the open Coding page only the fragment changes, so unsent text stays. A web client without this support just shows the Coding page.

Back and forward use the bracket keys with Command or Ctrl. Find uses Command or Ctrl plus F. View also includes reload, force reload, zoom and fullscreen.

## Start

Desktop shows its window at once, with the header and an outline of the workspace. The outline is part of the app, so it needs no server, account or network. It follows the saved language and theme. Then Desktop reads the shared accounts and the encrypted session, and loads the workspace. Without a saved account it shows sign-in. Links, Quick launcher and Preferences opened during this time wait until the accounts are read. Recovery mode skips the outline.

While the outline loads, Desktop opens one connection to the saved workspace. It sends no request until the page loads. Desktop does not connect early without a workspace or in recovery mode.

The app switcher list and the update check wait until the workspace page has loaded, or ten seconds if it does not load.

## Workspace integration contract

- `window.blastoDesktop.platform` is `desktop`. Handle `#help/docs` and `#help/assistant` on initial load and on `hashchange`. The native Help menu and deep links preserve the active workspace path and query. Choosing the same destination again dispatches another `hashchange` so a dismissed panel can reopen. The workspace supplies the frozen documentation and the Help Assistant powered by Blasto Core.

- Copy buttons work: the main frame of the workspace may write plain text to the clipboard. Reading the clipboard stays refused.
- Chat streaming uses HTTPS event streams. `voice_ws` is planned in the Vibe spec, and Desktop is ready for it with microphone approval. Workspace WebSocket handshakes and SSE requests pass through the session header hook. Use WSS on HTTPS pages because Chromium can block insecure WS as mixed content. Desktop keeps web security enabled.
- Chat attachments and settings imports use standard file inputs. Downloads use a sanitized suggested name in the native save dialog. Progress and completion notifications use the current desktop language. Click a completed download to reveal its saved path.
- Password login runs in the workspace at `/api/auth/login`. TOTP, WebAuthn and passkeys at `/api/auth/verify` are planned in the Vibe spec. Passkeys will depend on the platform authenticator and the workspace relying party.
- Register `window.blastoDesktop.onAuthCallback(handler)` before calling `startOAuthFlow('github' | 'cloudflare', 'loopback' | 'protocol')` on the same bridge. The default is loopback. Direct navigation to the bare provider endpoint also starts loopback sign-in. Vibe lists both providers as planned, and the flow stays ready for them. The system browser opens `/api/auth/github` or `/api/auth/cloudflare` with `redirect_uri` and random `state`. The server must support those parameters and return the state with a code or token. The workspace handler must redeem the result and establish its own session.
- The loopback listener binds only to `127.0.0.1` on an ephemeral port for up to three minutes. The protocol alternative uses `blasto-vibe://auth/callback`. Codes require a matching live flow. Token-only protocol links require explicit confirmation of the workspace host. Prefer short-lived codes since operating systems may log protocol URLs. Desktop keeps pending credentials in memory for up to one minute and sends them only to the active workspace main frame.
- Desktop negotiates English or Spanish and sets `Accept-Language` on workspace requests. Listen to `onLocaleChanged` or the window event `blasto:locale-change` for `en` or `es`. The preload also saves the language as `vibe.preferred_language`, which the web client reads when a page loads. The web client owns the `lang` of its page, so Desktop leaves that alone and open drafts stay.
- Appearance uses `theme_preference`: `system` (default, follows the OS), `light` (Warm Light) or `dark` (Focused Dark). Desktop caches the preference in `settings.json` before the window opens, applies it to native chrome, and shares it with the web client through the `blasto_theme_preference` cookie and the `blasto.theme_preference` storage key. The web client reads the cookie before its first paint. A choice made on the web is saved on the desktop too. Change it in desktop settings, the View menu or the tray.
- Colors, Geist text, Outfit headings and the sign-in card match `website/public/vibe/ui.css` in `blastoinc/vibe`. The fonts ship with the app.
- The app switcher refreshes when `X-Blasto-Switcher-Revision`, `X-Entitlements-Revision` or `blasto:entitlements-change` reports another revision. The revision is a hash, so a lower value counts too.
- When a workspace session is available, desktop reads and writes `/api/profile/theme` on that origin only. Core remains the source of truth when the profile responds. Without Core, or if the profile request fails, the local cache stays in effect.
- `onThemeChanged` and `blasto:theme-change` supply `{ source, preference, dark }` with the selected preference and effective appearance. Bridge subscriptions return unsubscribe functions.

## Shared Blasto Core sign-in

A workspace uses Blasto Core when `/api/auth/status` or `/api/auth/session` returns `sso_enabled: true` with `sso_login_url: "/api/auth/sso/login"`. Desktop reads the Core origin from the redirect of that URL and checks it against `/.well-known/openid-configuration`.

- **Sign in with Blasto Core** in the File menu, the workspace's own sign-in link and `startOAuthFlow('core', 'loopback' | 'protocol')` open Core in the system browser with Authorization Code and PKCE S256. Other Blasto apps share the Core session in that browser. `onAuthCallback` is not called. Desktop reloads the workspace when sign-in finishes.
- Core returns to `http://127.0.0.1:<port>/auth/callback` or `blasto-vibe://auth/callback`. GitHub and Cloudflare sign-in keep their `/callback` loopback path.
- Desktop keeps the tokens in the main process, encrypted by the OS, and adds the access token as a Bearer header to workspace requests only. It renews the token when needed.
- Signed-in accounts are also written to the shared Blasto `shared-accounts.json` store so the other Blasto desktop apps can restore the same login. Tokens in that file use AES-256-GCM. A lock file lets one app write at a time, and accounts and fields that Vibe does not know stay as they are. If another app renews the shared login first, Vibe uses its tokens instead of signing out.
- Sign in with QR code creates an approve challenge at `POST /api/auth/qr/create`, shows `blasto://qr-login?v=1&core=<encodedCoreUrl>&mode=approve&challenge=<challengeId>`, and polls `GET /api/auth/qr/status` with `clientId=vibe-desktop` and `X-QR-Poll-Token`. Core issues the tokens for that client. Approval signs in and saves the shared account. The account switcher can create a link challenge with `mode: "link"` and show `blasto://qr-login?v=1&core=<encodedCoreUrl>&mode=link&code=<code>` with a countdown and refresh. The code comes from the `qrUri` that Core returns.
- Username and password sign-in uses a semantic form with `autocomplete="username"` and `autocomplete="current-password"`. Sign in with Blasto Core still opens the entered self-hosted Core URL in the system browser.
- **Sign out of all Blasto apps** ends the Core session at `end_session_endpoint` with `id_token_hint`. QR sign-in returns no ID token until the first renewal, so sign-out before that posts the access token to `/revoke`. Signing out in the web app does the same.
- The window may show only `/authorize`, `/api/auth/sso/*` and `/logout` on that exact Core origin.

Register a public client in Core with the ID `vibe-desktop`, the app `vibe` and the redirect URIs `http://127.0.0.1:*/auth/callback` and `blasto-vibe://auth/callback`. Without that client, sign-in opens inside the window and is not shared with other apps. To use another client or to fix the Core origin, set `ssoClientId` or `coreOrigin` in `settings.json` while the app is closed. Both return to their defaults when you connect to another workspace.

## Verification scope

The route and API mappings follow the supplied web contract. Integration verification requires a deployed workspace with the matching callback and language handlers. Check both providers and transports, session restoration, unsaved edits during language changes, uploads and downloads on each supported platform. Discovery remains optional for older v1 deployments.
