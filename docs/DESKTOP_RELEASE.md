# Desktop releases

## Prepare

1. Review the version in package.json and the provider in electron-builder.yml. The app ID must remain `dev.blasto.vibe.desktop`. The provider targets `blastoinc/vibe-desktop`.
2. Run **Desktop release** manually on a trusted ref. Each native runner uses Node 22, installs dependencies, checks syntax and runs tests before packaging. Manual runs always use `--publish never`, even on a tag. Download each runner’s installer artifacts and update metadata from Actions.
3. Configure signing secrets in GitHub Actions. Restrict release access and protect version tags. Keep certificates and credentials out of the checkout.

## Platform requirements

| Runner | Deliverables | Credentials and checks |
| --- | --- | --- |
| macOS | arm64 and x64 DMG and ZIP | Store a base64 Developer ID Application P12 in MAC_CERTIFICATE and its password in MAC_PASSWORD. Set APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID for notarization. |
| Windows | x64 NSIS EXE | Store a base64 code-signing PFX in WIN_CERTIFICATE and its password in WIN_PASSWORD. Use a trusted signing identity and verify the publisher and timestamp. |
| Linux | x64 AppImage and deb | Check executable permissions for AppImage and package metadata for deb. Desktop integration is needed for the AppImage protocol association. |

Review the hardened runtime entitlements in build/entitlements.mac.plist before distribution. The baseline grants JIT for Chromium. Verify the Developer ID signature, notarization and Gatekeeper acceptance for both architectures. Preserve the ZIPs for the macOS updater. On Windows, verify Authenticode on the installer and installed application. Keep the signing identity consistent across upgrades.

## Publish and update

Set RELEASE_TOKEN to a repository-scoped token with contents write permission. A pushed tag matching the package version, for example `v1.0.0`, enables draft uploads when that secret exists. Without it, the workflow only uploads Actions artifacts. Tagged publishing requires signing credentials on Windows and macOS, including Apple notarization credentials on macOS.

Wait for every matrix job to succeed. A failed job can leave a partial draft. Verify all architectures, installers, blockmaps and generated latest metadata against the draft. Confirm the channel files reference the uploaded filenames and checksums. Check installation, deep links, recovery and upgrade from the preceding signed version in release validation infrastructure. Publish the complete draft manually.

Packaged clients use electron-updater and the generated GitHub provider configuration. The repository’s release assets must be readable by clients without embedded access tokens. Stable releases are checked at startup and from Help. Downloads prompt before restart. Recovery suppresses updates. Linux self-update is restricted to AppImage. Upgrade deb installations through package management.

For a faulty release, stop distribution and publish a corrected higher version. Preserve settings compatibility because automatic downgrades are disabled.
