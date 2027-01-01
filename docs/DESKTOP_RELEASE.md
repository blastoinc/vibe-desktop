# Desktop releases

## Prepare

1. Review the version in package.json and the provider in electron-builder.yml. The app ID must remain `dev.blasto.vibe.desktop`. The provider targets `blastoinc/vibe-desktop`.
2. Run **Desktop release** manually on a trusted ref. Each native runner uses Node 22, installs dependencies, checks syntax and runs tests before packaging. It uploads installers only after checking that each `app.asar` contains nothing but compiled output. Manual runs never create a release, even on a tag. They always sign and fail if any secret or variable is missing. Download each runner’s installer artifacts and update metadata from Actions.
3. Configure signing with the [setup guide](CODE_SIGNING.md). Restrict release access and protect version tags. Keep certificates and credentials out of the checkout.

## Platform requirements

| Runner | Deliverables | Credentials and checks |
| --- | --- | --- |
| macOS | arm64 and x64 DMG and ZIP | [Developer ID and notarization](CODE_SIGNING.md#mac-developer-id-and-notarization). The build staples both the app and the DMG. |
| Windows | x64 NSIS EXE | [Azure Artifact Signing](CODE_SIGNING.md#windows-azure-artifact-signing). The build signs the app executable and the NSIS installer, then verifies the timestamp. |
| Linux | x64 AppImage and deb | [GPG signatures](CODE_SIGNING.md#linux-gpg). Check executable permissions for AppImage and package metadata for deb. Desktop integration is needed for the AppImage protocol association. Verify the `.asc` files, `SHA256SUMS` and `blasto-release-key.asc`. |

Review the hardened runtime entitlements in build/entitlements.mac.plist before distribution. The baseline grants JIT for Chromium. Verify the Developer ID signature, notarization and Gatekeeper acceptance for both architectures. Preserve the ZIPs for the macOS updater. On Windows, verify Authenticode on the installer and installed application. Keep the signing identity consistent across upgrades.

## Create the internal release

Use the [Draft release workflow](#create-the-draft) for anything customers will download, because only it signs the checksums of every file. A tag can still create a draft for internal use, which **Publish download** refuses.

For tag drafts, set RELEASE_TOKEN to a repository-scoped token with contents write permission. A pushed tag matching the package version, for example `v1.0.0`, always signs every platform and fails if any signing secret or variable is missing. With RELEASE_TOKEN, the same run then creates a draft release after every platform builds, signs and verifies. Without the token, a signed tag still uploads Actions artifacts and does not create a draft.

Verify all architectures, installers, signatures, blockmaps and generated latest metadata in the draft. Check the Linux files against `SHA256SUMS` and `SHA256SUMS.asc`, and check every uploaded file against `Blasto-Vibe-Desktop-<version>-SHA256SUMS.txt`. Check installation, deep links, recovery and upgrade from the preceding signed version in release validation infrastructure. Keep the draft unpublished. To rebuild a tag, delete its draft first.

## Distribute the signed installers

The published GitHub Release is the download. Nothing is copied to another host.

| Part | Address |
| --- | --- |
| Current version | `https://github.com/blastoinc/vibe-desktop/releases/latest/download/` followed by `Blasto-Vibe-Desktop-mac-arm64.dmg`, `Blasto-Vibe-Desktop-mac-x64.dmg`, `Blasto-Vibe-Desktop-windows-x64.exe`, `Blasto-Vibe-Desktop-linux-x64.AppImage` or `Blasto-Vibe-Desktop-linux-x64.deb` |
| Every version | `https://github.com/blastoinc/vibe-desktop/releases/download/v1.0.0/Blasto-Vibe-Desktop-1.0.0-arm64.dmg` and so on, with `SHA256SUMS` and the signatures |
| Updates | `latest.yml`, `latest-mac.yml` and `latest-linux.yml` in the latest release. Installed apps read them. |

Every release also holds its packages under the names without a version. [blasto.dev/download](https://blasto.dev/download/) links to them, so a new version needs no website change. Never rename them.

These links work only while this repository is public. Never put a GitHub token in a public link or in the app.

### Create the draft

1. Run **Actions > Desktop release** on `main`. Every platform must finish signed.
2. Run **Actions > Draft release** on `main` with the number at the end of that run's address. It checks the Linux signatures, writes and signs `SHA256SUMS` for every file, and saves a draft release. It also adds a copy of each package under the name of its [download link](#distribute-the-signed-installers), so the signature covers the copies. It refuses unsigned runs and versions that already have a release.
3. Install and test the packages from the draft. Then run **Publish download**. Do not publish the draft by hand, because that workflow checks it first.

### Publish a version

Run **Actions > Publish download** on `main` and enter the version, such as `1.0.0`. The workflow:

1. Stops with a message while the repository is private. Nothing changes.
2. Checks the signature of `SHA256SUMS` against `LINUX_GPG_FINGERPRINT`, every file against `SHA256SUMS`, the copies for the download links and the update files.
3. Publishes the draft and marks it as the latest release. This creates the version tag on the commit that was built. This is the step that offers the update to installed apps.
4. Downloads from the public links without signing in and compares the result with the release.

A draft that was signed without the copies is refused, because adding a file would need a new signature. Release a new version instead. Never change the files of a signed release.

To go back, run the workflow again with the earlier version. It becomes the latest release again. Installed apps never downgrade, so correct a faulty release with a higher version. To withdraw a version, go back first, then delete its release.

Installed apps keep the address of this repository. Never rename or move it.

## Updates

Packaged clients use electron-updater and the GitHub provider in electron-builder.yml. They check for a stable release once after each start, when the workspace page has loaded or after ten seconds. People can also choose **Check for updates** in the Help menu. Downloads prompt before restart. Recovery suppresses updates. Linux self-update is restricted to AppImage. Upgrade deb installations through package management.

It asks github.com for the latest release of this repository and contacts GitHub's download servers only. There are no staged rollouts. `electron-updater` would send a random ID of the installation with each request, so src/main/updater.js replaces it with the same fixed value for everyone. The library still writes its random ID to a file on the computer, but never sends it.

For a faulty release, stop distribution and publish a corrected higher version. Preserve settings compatibility because automatic downgrades are disabled.
