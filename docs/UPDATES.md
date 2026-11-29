# Automatic updates (Windows app)

Every change merged to `main` is built by GitHub Actions and published to the
**latest** release. The installed app checks that release when it starts (and
every few hours). When there's a newer build, it shows **"A new version of
Marginalia is ready → Restart to update"**. Settings → About also has *Check
for updates*. Updating keeps all your notes.

Each build is **signed**, and the app only installs updates whose signature
matches the public key built into it. So nobody else can push an update to
your app, even if they could change the release. The signing key is yours: it
stays on your PC and in your repository's secrets.

## One-time setup

1. **Create a signing key** on your PC. In a terminal (PowerShell is fine):

   ```bash
   npx.cmd @tauri-apps/cli signer generate -w "$env:USERPROFILE\.tauri\marginalia.key"
   ```

   - Choose a password when asked; you'll need it in step 2.
   - This creates two files in `C:\Users\<you>\.tauri\`: `marginalia.key` (private, keep it secret) and `marginalia.key.pub` (public).
2. **Add three secrets on GitHub.** In the repository, go to **Settings → Secrets and variables → Actions → New repository secret** and add each of these:

   | Name | Value |
   |---|---|
   | `TAURI_SIGNING_PRIVATE_KEY` | the whole contents of `marginalia.key` (open it in Notepad, copy everything) |
   | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | the password you chose |
   | `TAURI_UPDATER_PUBKEY` | the whole contents of `marginalia.key.pub` |

3. **Install once by hand.** The next build after the secrets are added is the first one with updates switched on. Download it from the [latest release](https://github.com/nirvairkataria/marginalia/releases/tag/latest) (`Marginalia_0.1.<n>_x64-setup.exe`) and install it over your current version. From then on it updates itself.

**Back up `marginalia.key`**, for example in a password manager. If you lose it, make a new key and repeat steps 1–3, including installing once by hand again.

## Details

- **Version numbers.** Builds are numbered `0.1.<build number>`. The number goes up with every CI run, so each build is newer than the last.
- **What gets published.** The release holds the installer, the `.msi`, the installer's signature (`.sig`) and `latest.json`. That small file tells the app the newest version, where to download it, and its signature.
- **Before the key is set up,** builds aren't signed and no `latest.json` is published. The app then simply finds no update, and everything else works as before.
- **During an update on Windows,** the app closes and the installer runs with a progress bar, then Marginalia reopens. Pending edits are saved to your library folder first.
- **Code:** `.github/scripts/set-version.mjs`, `.github/scripts/publish-latest.sh`, `src/lib/updates.ts`.
