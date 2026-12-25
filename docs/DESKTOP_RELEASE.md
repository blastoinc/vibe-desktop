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

Set RELEASE_TOKEN to a repository-scoped token with contents write permission. A pushed tag matching the package version, for example `v1.0.0`, always signs every platform and fails if any signing secret or variable is missing. With RELEASE_TOKEN, the same run then creates a draft release after every platform builds, signs and verifies. Without the token, a signed tag still uploads Actions artifacts and does not create a draft.

Verify all architectures, installers, signatures, blockmaps and generated latest metadata in the draft. Check the Linux files against `SHA256SUMS` and `SHA256SUMS.asc`, and check every uploaded file against `Blasto-Vibe-Desktop-<version>-SHA256SUMS.txt`. Check installation, deep links, recovery and upgrade from the preceding signed version in release validation infrastructure. Publish the complete draft manually. To rebuild a tag, delete its draft first.

## Distribute the signed installers

**No public download location exists yet.** This section describes the recommended one. blasto.dev already runs on Cloudflare, so use an R2 bucket on its own subdomain and link to it from the website. Nothing in this repository uploads there.

Set it up once:

1. In Cloudflare, create an R2 bucket named `blasto-downloads` and connect the custom domain `downloads.blasto.dev`. Leave the `r2.dev` address off. Files in the bucket are public, so store only released installers there.
2. In `electron-builder.yml`, replace the `publish` block with the one below and update its check in `test/contracts.test.js`. Do this before the first public release. Apps look for updates at the address they were built with, and the current GitHub address is private, so automatic updates cannot work for customers until this changes.

```yaml
publish:
  provider: generic
  url: https://downloads.blasto.dev/vibe-desktop
```

3. In `blastoinc/website`, add a download page at `https://blasto.dev/download/`. Link the Mac DMGs for Apple silicon and Intel, the Windows EXE, and the Linux AppImage and deb. Show the version, the checksums link and the Linux key fingerprint.

For each release:

1. Download the files from the approved GitHub release and check them again with `sha256sum --check` on the SHA256SUMS file. Never upload files from an unsigned run.
2. Upload everything except the `latest*.yml` files to `vibe-desktop/` in the bucket. Keep all files in that one folder because the updater expects them side by side. Keep older versions and never replace a published file.
3. Download each installer from its public address without signing in, and check its signature and checksum.
4. Upload `latest.yml`, `latest-mac.yml` and `latest-linux.yml` last, with `Cache-Control: no-cache`. This is the step that offers the update to installed apps.
5. Update the version and links on the download page.

## Updates

Packaged clients use electron-updater and the provider configuration generated from electron-builder.yml. That address must be readable by clients without embedded access tokens. Stable releases are checked at startup and from Help. Downloads prompt before restart. Recovery suppresses updates. Linux self-update is restricted to AppImage. Upgrade deb installations through package management.

For a faulty release, stop distribution and publish a corrected higher version. Preserve settings compatibility because automatic downgrades are disabled.
