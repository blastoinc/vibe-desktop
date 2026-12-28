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

GitHub Releases in this private repository are the internal record of what was built. Customers cannot open them.

Use the [Draft release workflow](#create-the-draft) for anything customers will download, because only it signs the checksums of every file. A tag can still create a draft for internal use, which **Publish download** refuses.

For tag drafts, set RELEASE_TOKEN to a repository-scoped token with contents write permission. A pushed tag matching the package version, for example `v1.0.0`, always signs every platform and fails if any signing secret or variable is missing. With RELEASE_TOKEN, the same run then creates a draft release after every platform builds, signs and verifies. Without the token, a signed tag still uploads Actions artifacts and does not create a draft.

Verify all architectures, installers, signatures, blockmaps and generated latest metadata in the draft. Check the Linux files against `SHA256SUMS` and `SHA256SUMS.asc`, and check every uploaded file against `Blasto-Vibe-Desktop-<version>-SHA256SUMS.txt`. Check installation, deep links, recovery and upgrade from the preceding signed version in release validation infrastructure. Publish the complete draft manually. To rebuild a tag, delete its draft first.

## Distribute the signed installers

This repository is private, so customers cannot open its GitHub Releases. Keep those releases as the internal record of what was built, signed and approved. Never put a GitHub token in a public link or in the app.

Customers download from a public Cloudflare R2 bucket. [blasto.dev/download](https://blasto.dev/download/) links to it.

| Part | Value |
| --- | --- |
| Bucket | `blasto-downloads`, used only for public files |
| Address | `https://downloads.blasto.dev`, connected as the bucket's custom domain |
| Current version | `/vibe-desktop/latest/` with `Blasto-Vibe-Desktop-mac-arm64.dmg`, `Blasto-Vibe-Desktop-mac-x64.dmg`, `Blasto-Vibe-Desktop-windows-x64.exe`, `Blasto-Vibe-Desktop-linux-x64.AppImage`, `Blasto-Vibe-Desktop-linux-x64.deb` |
| Every version | `/vibe-desktop/v1.0.0/Blasto-Vibe-Desktop-1.0.0-arm64.dmg` and so on, with `SHA256SUMS` and the signatures |
| Updates | `/vibe-desktop/latest.yml`, `latest-mac.yml` and `latest-linux.yml`. Installed apps read them. |

The names under `latest/` stay the same for every version, so a new version needs no website change. Never rename them.

### Set up once

Create an R2 account token with **Object Read & Write** for the `blasto-downloads` bucket only. Store its two values in this repository as the secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. The Linux signing secrets must be set too.

### Create the draft

1. Run **Actions > Desktop release** on `main`. Every platform must finish signed.
2. Run **Actions > Draft release** on `main` with the number at the end of that run's address. It checks the Linux signatures, writes and signs `SHA256SUMS` for every file, and saves a draft release. It refuses unsigned runs and versions that already have a release.
3. Install and test the packages from the draft, then publish the draft in GitHub. This is the approval.

### Publish a version

Run **Actions > Publish download** on `main` and enter the version, such as `1.0.0`. The workflow:

1. Downloads the files of the published release. It refuses a draft.
2. Checks the signature of `SHA256SUMS` against `LINUX_GPG_FINGERPRINT` and every file against `SHA256SUMS`.
3. Uploads the version to its own folder. A published version is never replaced with other files.
4. Points the names under `latest/` to this version.
5. Uploads `latest*.yml` last. This is the step that offers the update to installed apps. Then it checks that the public address serves the files.

To go back, run the workflow again with the earlier version. Installed apps never downgrade, so correct a faulty release with a higher version. To withdraw a version, go back first, then delete its folder and purge it from the Cloudflare cache.

Installed apps keep the update address they were built with. Never change `publish.url` in `electron-builder.yml`.

## Updates

Packaged clients use electron-updater and the provider configuration generated from electron-builder.yml. That address must be readable by clients without embedded access tokens. Stable releases are checked from Help and once after each start, when the workspace page has loaded or after ten seconds. Downloads prompt before restart. Recovery suppresses updates. Linux self-update is restricted to AppImage. Upgrade deb installations through package management.

For a faulty release, stop distribution and publish a corrected higher version. Preserve settings compatibility because automatic downgrades are disabled.
