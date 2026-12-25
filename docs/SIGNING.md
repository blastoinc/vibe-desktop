# Set up package signing

Signing is required for tagged releases and optional for manual rehearsals. Pull request builds stay unsigned and need no credentials. Set up the three platforms below once. All three must be ready, because a signed run builds every platform.

| Build | Signed? |
| --- | --- |
| Pull request that changes packaging | No |
| **Actions → Desktop release → Run workflow** | Only if you check **Sign the packages** |
| Pushed `v*` tag | Always. Missing credentials fail the run. |

With signing on, the run stops and lists any missing settings. It never falls back to unsigned packages. Signing runs only from `main` or a `v*` tag.

## Where the settings go

Open **vibe-desktop → Settings → Secrets and variables → Actions** and add everything at repository level as **secrets**. On the GitHub Free plan, private repositories cannot use environments or organization secrets, so values saved in the `blasto-windows-signing` environment of `blastoinc/blasto` are not visible here. Enter them again.

Anyone who can push to this repository can write a workflow that reads its secrets. Limit write access to people you trust with the signing keys.

| Platform | Kind | Name | Value |
| --- | --- | --- | --- |
| Mac | Secret | `MACOS_CERTIFICATE_P12` | Developer ID Application certificate and private key, as a base64 P12 |
| Mac | Secret | `MACOS_CERTIFICATE_PASSWORD` | Password of that P12 |
| Mac | Secret | `APPLE_API_KEY_P8` | App Store Connect API key, as the `.p8` text or its base64 |
| Mac | Secret | `APPLE_API_KEY_ID` | Key ID of that API key |
| Mac | Secret | `APPLE_API_ISSUER_ID` | Issuer ID of that API key |
| Linux | Secret | `LINUX_GPG_PRIVATE_KEY` | ASCII-armored private key |
| Linux | Secret | `LINUX_GPG_PASSPHRASE` | Passphrase of that key |
| Linux | Secret | `LINUX_GPG_FINGERPRINT` | Full fingerprint of the primary key |
| Windows | Secret | `AZURE_CLIENT_ID` | Entra app → Application (client) ID |
| Windows | Secret | `AZURE_TENANT_ID` | Entra app → Directory (tenant) ID |
| Windows | Secret | `AZURE_SUBSCRIPTION_ID` | Subscription that holds the signing account |
| Windows | Secret | `AZURE_SIGNING_ENDPOINT` | Signing account → Overview → Account URI |
| Windows | Secret | `AZURE_SIGNING_ACCOUNT` | Signing account name |
| Windows | Secret | `AZURE_CERTIFICATE_PROFILE` | Active Public Trust certificate profile name |

The old `MAC_CERTIFICATE`, `MAC_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`, `WIN_CERTIFICATE`, `WIN_PASSWORD` and `AZURE_SIGNER_NAME` secrets are no longer used. Delete them if they exist.

The commands below use the [GitHub CLI](https://cli.github.com/), so values go straight to GitHub. Run `export GH_REPO=blastoinc/vibe-desktop` first. When a command shows no value, `gh` asks for it.

## Mac: Developer ID and notarization

You need a paid [Apple Developer Program](https://developer.apple.com/programs/) membership and a Mac. Only the team's Account Holder can create a Developer ID certificate.

1. In Keychain Access, choose **Certificate Assistant → Request a Certificate From a Certificate Authority**. Save the request to disk.
2. In [Certificates](https://developer.apple.com/account/resources/certificates/list), add a certificate of type **Developer ID Application** and upload the request. The other types, including Developer ID Installer, do not work here.
3. Download the certificate and open it. In Keychain Access, select it under **My Certificates**, check that a private key is nested below it, and export it as `developer-id.p12` with a strong password.
4. As an admin, open [App Store Connect → Users and Access → Integrations](https://appstoreconnect.apple.com/access/integrations/api) and create a **Team Key** with the Developer role. Download the `.p8` file. Apple lets you download it only once.
5. Copy the Key ID and Issuer ID from that page.
6. Save the five secrets.

```sh
base64 -i developer-id.p12 | gh secret set MACOS_CERTIFICATE_P12
gh secret set MACOS_CERTIFICATE_PASSWORD
gh secret set APPLE_API_KEY_P8 < AuthKey_YOUR_KEY_ID.p8
gh secret set APPLE_API_KEY_ID
gh secret set APPLE_API_ISSUER_ID
```

Move the P12 and P8 to your password manager and delete the local copies.

The build signs the arm64 and x64 apps with Developer ID and the hardened runtime, sends each to Apple with `notarytool` and staples the ticket. It then checks the certificate type, hardened runtime, team, ticket and Gatekeeper result. The DMG is only a container and is not signed itself. macOS checks the app inside.

## Linux: GPG

1. On a trusted computer, create a signing key and choose a strong passphrase.

```sh
gpg --quick-generate-key "Blasto Inc <support@blasto.dev>" rsa4096 sign 3y
gpg --list-secret-keys --with-fingerprint support@blasto.dev
```

2. Save the settings. Replace `FINGERPRINT` with the 40 characters shown, without spaces.

```sh
gpg --armor --export-secret-keys FINGERPRINT | gh secret set LINUX_GPG_PRIVATE_KEY
gh secret set LINUX_GPG_PASSPHRASE
gh secret set LINUX_GPG_FINGERPRINT --body FINGERPRINT
```

3. Back up the private key and the revocation certificate from `~/.gnupg/openpgp-revocs.d/` offline.
4. Publish the fingerprint on blasto.dev, separately from the download files, so users can check the key.

The build writes an `.asc` signature next to the AppImage and the deb, a `SHA256SUMS` file and `SHA256SUMS.asc`, plus the public key as `blasto-release-key.asc`. Each signature is checked against the pinned `LINUX_GPG_FINGERPRINT`. Users verify a download like this:

```sh
gpg --import blasto-release-key.asc
gpg --fingerprint
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
gpg --verify Blasto-Vibe-Desktop-1.0.0-amd64.deb.asc Blasto-Vibe-Desktop-1.0.0-amd64.deb
```

`apt` and `dpkg` do not check these signatures when installing a downloaded deb. Automatic checks would need a signed APT repository, which does not exist yet.

Before the key expires, extend it with `gpg --quick-set-expire FINGERPRINT 3y`, save the private key secret again and publish the new public key. The fingerprint stays the same.

## Windows: Azure Artifact Signing

This uses the same service as `blastoinc/blasto`. If that signing account and its Public Trust profile are active, reuse them and start at step 2. The [blasto signing guide](https://github.com/blastoinc/blasto/blob/main/packaging/windows/SIGNING.md) covers identity checks and troubleshooting in more detail.

**The certificate shows its owner's details.** With an individual identity, everyone who downloads the installer can see that person's legal name and location.

1. Create an [Artifact Signing account](https://learn.microsoft.com/azure/artifact-signing/quickstart), complete identity validation and create a **Public Trust** certificate profile.
2. In **Microsoft Entra ID → App registrations**, register a single-tenant app named `Blasto Vibe Desktop signing`. It needs no redirect URI and no client secret.
3. In the signing account, open the certificate profile. Under **Access control (IAM)**, give that app the **Artifact Signing Certificate Profile Signer** role on this profile only.
4. In the app, open **Certificates & secrets → Federated credentials → Add credential → Other issuer** and add a credential for `main`.

| Field | Value |
| --- | --- |
| Issuer | `https://token.actions.githubusercontent.com` |
| Subject | `repo:blastoinc@372207722/vibe-desktop@1507285041:ref:refs/heads/main` |
| Audience | `api://AzureADTokenExchange` |

5. Tagged releases need their own credential. Before pushing a tag, add one with the same issuer and audience and a subject ending in that exact tag, for example `repo:blastoinc@372207722/vibe-desktop@1507285041:ref:refs/tags/v1.0.0`. To cover all version tags at once, use a [flexible credential](https://learn.microsoft.com/entra/workload-id/workload-identities-flexible-federated-identity-credentials), which Microsoft still labels a preview, with this expression:

```text
claims['sub'] matches 'repo:blastoinc@372207722/vibe-desktop@1507285041:ref:refs/tags/v*' and claims['repository_id'] eq '1507285041'
```

6. Save the secrets.

```sh
gh secret set AZURE_CLIENT_ID
gh secret set AZURE_TENANT_ID
gh secret set AZURE_SUBSCRIPTION_ID
gh secret set AZURE_SIGNING_ENDPOINT
gh secret set AZURE_SIGNING_ACCOUNT
gh secret set AZURE_CERTIFICATE_PROFILE
```

The workflow logs in with GitHub's short-lived identity token, so no certificate file or Azure password is stored. `azure/artifact-signing-action` signs the app executable. The verified publisher is then written into the unpacked app update configuration, the installer is built around the signed app, and the same signing module signs the uninstaller, the elevation helper and the NSIS installer. Every file must have a trusted, timestamped Authenticode signature. Installed apps refuse updates from any other publisher name.

If login fails with `AADSTS70025` or `AADSTS700213`, no federated credential matches. Compare the subject in the error with step 4 or 5. If login works but signing is denied, check the role from step 3 and allow ten minutes for it to apply.

## Test the setup

1. Open **Actions → Desktop release → Run workflow**, keep `main`, check **Sign the packages** and run it. This publishes nothing.
2. If a job stops at **Require signing credentials**, add the settings it names.
3. Download the three artifacts and install each package on a clean computer.

To sign outside Actions, set the environment variables listed in [`scripts/signing.js`](../scripts/signing.js) and run `npm run build:signed`. `npm run build` always builds without these credentials. On Windows, also run `az login` and `Install-Module ArtifactSigning` first.

After signing works, see [how to release and distribute](DESKTOP_RELEASE.md).
