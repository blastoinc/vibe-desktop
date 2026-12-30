# Blasto Vibe Desktop contributor rules

Read spec/service.json and spec/i18n.json before changing behavior. Preserve additive v1 compatibility with blastoinc/vibe. Use Blasto, Blasto Inc, blastoinc and blasto.dev consistently.

- Keep CommonJS JavaScript and a sandboxed, context-isolated renderer with web security and spellcheck enabled. Keep Node integration off. Validate all navigation, external protocols, IPC senders, frames and arguments in main. Never expose IPC or filesystem primitives.
- Keep shared Blasto Core sign-in in src/main/sso.js. Trust only the exact Core HTTPS origin found through the workspace or set as `coreOrigin`, and only its sign-in and sign-out pages. Use the system browser with PKCE S256 and `/auth/callback`. Keep tokens in the main process, encrypted at rest, and send them only to the workspace origin. Sign-out must end the Core session. Leave password, token, GitHub and Cloudflare sign-in unchanged for workspaces without Core.
- Keep recovery local. Test migrations and crash tracking in CI. Preserve explicit update consent and tagged release gates.
- Keep frozen Documentation and the Blasto Core Help Assistant inside the configured workspace. Route Help actions and deep links to `#help/docs` and `#help/assistant` without changing numbered Navigate shortcuts.
- Update both catalogs together. Require matching keys and placeholder multisets, nonempty translations and localized Intl date and time output.
- Ship compiled output only. Customer packages contain the minified `dist-app/` bundle, runtime assets, `package.json` and a license, never source, source maps, tests, specs, scripts or `node_modules`. Add new entry points to `scripts/bundle-app.js` and `scripts/verify-compiled.js`, resolve app files through `src/main/paths.js`, and keep the verification steps in both workflows.
- Leave dependency installation, tests, builds and Electron smoke tests to GitHub Actions. Local checks are limited to node --check and the built-in-only scripts/generate-icons.js generator.
- Blasto Vibe Desktop is free: add no license key, plan, limit or billing check, and call no host that Blasto runs. Downloads and updates come only from GitHub Releases, with the constant update ID in `src/main/updater.js`. Show every app that the workspace lists, except the retired Blasto Admin.
