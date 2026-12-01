# Android app

The Android app is the same Marginalia editor as the tablet web app (notes are
kept in the app, and sync through your relay with library sync), installed as
an app. Its own addition: the **S Pen's button works like a pen's eraser** —
hold the button while writing and the stroke erases; let go and you write
again. (In a browser that can't work: Chrome takes those strokes for text
selection before the page sees them.)

## Install

Every build of `main` is published to the
[latest release](https://github.com/nirvairkataria/marginalia/releases/tag/latest)
as `Marginalia_<version>_android.apk`. On the tablet:

1. Open that page and download the APK.
2. Open the downloaded file. Android asks to allow installing apps from your
   browser (or Files app) the first time: allow it, then **Install**.
3. To update, install a newer APK the same way (your notes stay).

Pull requests also build an APK: it's attached to the CI run (Actions → the
run → Artifacts) for 5 days, for trying a change before it's merged.

## Signing key (do this once, so updates install over the old version)

Android only installs an update if it's signed with the same key as the
installed app. Until the key below is set up, each build is signed with a
one-off key, and you'd have to uninstall (losing notes that aren't synced)
before installing a newer build.

Create the key on your own computer (it needs Java's `keytool`, which comes
with Android Studio or any JDK) and keep a copy of the `.jks` file and its
password somewhere safe:

```bash
keytool -genkeypair -v -keystore marginalia-android.jks -alias marginalia -keyalg RSA -keysize 2048 -validity 10000
```

Then add three repository secrets (GitHub → the repository → Settings →
Secrets and variables → Actions → New repository secret):

| Name | Value |
| --- | --- |
| `ANDROID_KEYSTORE_B64` | the `.jks` file in base64: `base64 -w0 marginalia-android.jks` (PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("marginalia-android.jks"))`) |
| `ANDROID_KEYSTORE_PASSWORD` | the password you chose |
| `ANDROID_KEY_ALIAS` | `marginalia` |

The next build of `main` is signed with it. If you installed a build signed
with a one-off key, uninstall it once (sync your notes first) and install the
new one; from then on, updates install over it.
