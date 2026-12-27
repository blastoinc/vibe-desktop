# Blasto Vibe web and desktop integration

The configured HTTPS workspace serves the web UI and APIs. Desktop loads those routes in one sandboxed window using `persist:blasto-vibe`. Cookies with a persistent expiry and origin storage survive restarts. Server expiry and sign-out still apply. Desktop recovery stays local.

## Navigate menu

Use Command on macOS or Ctrl on Windows and Linux, plus the digit shown. Prefix the link column with `blasto-vibe://`.

| Key | Link | Web route | Capability and desktop support |
| --- | --- | --- | --- |
| 1 | home | `/` | Coding page. Chat, code and voice in `vibe.workspace.v1`. Native editing, spellcheck, find and audio consent |
| 2 | settings | `/settings` | Web settings. Command or Ctrl plus comma opens desktop preferences |

`blasto-vibe://project/<id>` opens the Coding page with `?project=<id>`.

Back and forward use the bracket keys with Command or Ctrl. Find uses Command or Ctrl plus F. View also includes reload, force reload, zoom and fullscreen.

## Workspace integration contract

- `window.blastoDesktop.platform` is `desktop`. Handle `#help/docs` and `#help/assistant` on initial load and on `hashchange`. The native Help menu and deep links preserve the active workspace path and query. Choosing the same destination again dispatches another `hashchange` so a dismissed panel can reopen. The workspace supplies the frozen documentation and the Help Assistant powered by Blasto Core.

- Copy buttons work: the main frame of the workspace may write plain text to the clipboard. Reading the clipboard stays refused.
- Chat streaming uses HTTPS event streams. Voice uses `voice_ws` with microphone approval. Workspace WebSocket handshakes and SSE requests pass through the session header hook. Use WSS on HTTPS pages because Chromium can block insecure WS as mixed content. Desktop keeps web security enabled.
- Project assets (`project_assets`) use standard file inputs. Downloads use a sanitized suggested name in the native save dialog. Progress and completion notifications use the current desktop language. Click a completed download to reveal its saved path.
- Password login, TOTP, WebAuthn and passkeys run in the workspace at `/api/auth/login` and `/api/auth/verify`. Passkeys depend on the platform authenticator and the workspace relying party.
- Register `window.blastoDesktop.onAuthCallback(handler)` before calling `startOAuthFlow('github' | 'cloudflare', 'loopback' | 'protocol')` on the same bridge. The default is loopback. Direct navigation to the bare provider endpoint also starts loopback sign-in. The system browser opens `/api/auth/github` or `/api/auth/cloudflare` with `redirect_uri` and random `state`. The server must support those parameters and return the state with a code or token. The workspace handler must redeem the result and establish its own session.
- The loopback listener binds only to `127.0.0.1` on an ephemeral port for up to three minutes. The protocol alternative uses `blasto-vibe://auth/callback`. Codes require a matching live flow. Token-only protocol links require explicit confirmation of the workspace host. Prefer short-lived codes since operating systems may log protocol URLs. Desktop keeps pending credentials in memory for up to one minute and sends them only to the active workspace main frame.
- Desktop negotiates English or Spanish and sets `Accept-Language` on workspace requests. Listen to `onLocaleChanged` or the window event `blasto:locale-change` for `en` or `es`. The preload also updates the document language. Apply the selected catalog in the web app without discarding open drafts.
- Appearance uses `theme_preference`: `system` (default, follows the OS), `light` (Warm Light) or `dark` (Focused Dark). Desktop caches the preference in `settings.json` before the window opens, applies it to native chrome, and mirrors `blasto.theme_preference` for the workspace. Change it in desktop settings, the View menu or the tray.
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

The route and API mappings follow the supplied web contract. Integration verification requires a deployed workspace with the matching callback and language handlers. Check both providers and transports, session restoration, unsaved edits during language changes, voice permissions, asset transfers and passkeys on each supported platform. Discovery remains optional for older v1 deployments.
