# Blasto Vibe Desktop

Blasto Inc’s Electron client for [Blasto Vibe](https://github.com/blastoinc/vibe) runs on macOS, Windows and Linux. Download it from [blasto.dev/download](https://blasto.dev/download/) or the [latest GitHub Release](https://github.com/blastoinc/vibe-desktop/releases/latest). See [how installers are distributed](docs/DESKTOP_RELEASE.md#distribute-the-signed-installers). To look for a new version at any time, choose **Check for updates** in the Help menu.

Blasto Vibe Desktop is free, with no license key, plan or limit. AI providers and hosting companies may still charge you for what your workspace uses.

## Connect

The first launch asks for your self-hosted Blasto URL. Enter a bare hostname to use HTTPS, or an explicit `http://localhost` or `http://127.0.0.1` address for a local server. The app remembers the last URL and never fills in a hosted default. Sign in with Blasto Core is the primary action and opens that Core URL in the system browser so password managers can match the customer host. Sign in with QR code shows a `blasto://qr-login?v=1` approve code. Check connection, connect without Core, username and password sign-in, and recent workspaces stay under More options. Retry appears only after a connection or sign-in error. Only connect to a server you trust. Check connection probes the server without browser credentials. Connect requires a successful JSON response from `/api/health`. Discovery at `/api/capabilities` is optional. A network failure during navigation opens a retry screen.

Signed-in accounts are stored in the shared Blasto directory so the other Blasto desktop apps can restore the same login. Use the account switcher in the top-right corner to change accounts, link a mobile device with a QR code, add another account, or sign out.

| Action | macOS | Windows and Linux |
| --- | --- | --- |
| New session | ⌘ N | Ctrl N |
| Quick launcher | ⌘ K | Ctrl K |
| Documentation | F1 | F1 |
| Help Assistant | ⌘ Shift H | Ctrl Shift H |
| Desktop workspace settings | ⌘ , | Ctrl , |
| Quit | ⌘ Q | Ctrl Q |

Use the launcher to enter a project ID, reopen a recent project, or select a recent workspace and connect. Switching servers clears recent project IDs. Closing the window keeps the app in the tray. Use Quit to stop it. Change appearance among System, Light and Dark in desktop settings, the View menu or the tray, and language in settings or the tray. System follows the OS. Light uses the Warm Light palette and Dark uses Focused Dark.

## Integrations

The Help menu opens the documentation frozen with your Blasto Vibe release or the Help Assistant powered by Blasto Core. Both open inside the workspace. You can also use `blasto-vibe://help/docs` and `blasto-vibe://help/assistant`.

The OS dispatches `blasto-vibe://project/demo`, `blasto-vibe://home` and `blasto-vibe://settings` to the active workspace. A project link opens that project on the Coding page. The settings link opens the web settings page. IDs accept 1–128 ASCII letters, digits, underscores or hyphens.

Blasto Pulse Desktop can send `blasto-vibe://handoff?title=Review&summary=Plan%20next%20steps`. The desktop opens the Coding page. The web client does not read the title or summary, so the desktop does not send them. Keep secrets out of links because URLs can appear in logs.

Only the configured top-level workspace can invoke the native methods on `window.blastoDesktop`.

- `chooseRepository()` returns a promise for a normalized absolute path and folder name, or null on cancel. Choosing a folder shares its path with that workspace. File operations remain unavailable.
- `notify(body, deepLink)` returns a promise for a boolean. Clicks focus the window and open the validated route while the same workspace is active.

Desktop settings live in `settings.json` under Electron’s user data directory. Three rapid failed startups within 30 seconds open local recovery. Reset clears preferences and recent items. Browser cookies and server data remain intact. With [shared Blasto Core sign-in](docs/WEB_PARITY.md#shared-blasto-core-sign-in), the session is stored separately and encrypted by the OS. Reset removes it from this device, and signing out ends it in every Blasto app.

## Development

Node 22 and CommonJS. The main process owns navigation, IPC and native services. The sandboxed preload exposes narrow methods. The bundled shell has no network access of its own.

GitHub Actions installs dependencies, syntax-checks JavaScript and runs the Node test suite. Leave installs, tests, Electron execution and packaging to Actions. The only local generation step is `node scripts/generate-icons.js`. Use `node --check` for individual scripts.

`npm start` runs from `src/`. Package builds first run `scripts/bundle-app.js`, which bundles and minifies the app into `dist-app/`. `scripts/verify-compiled.js` fails the build if a package contains anything else.

Pull request packages are unsigned. Tagged releases and manual release builds always sign and fail if a secret or variable is missing. See the [signing setup guide](docs/CODE_SIGNING.md).

See [web parity](docs/WEB_PARITY.md), [service contract](spec/service.json), [localization contract](spec/i18n.json) and [release guide](docs/DESKTOP_RELEASE.md).
