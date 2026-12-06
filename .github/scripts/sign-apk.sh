#!/usr/bin/env bash
# Aligns and signs the release APK built by `tauri android build`.
set -euo pipefail
version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
apk=$(find src-tauri/gen/android/app/build/outputs/apk -name '*release*.apk' | head -n 1)
[ -n "$apk" ] || { echo "No APK built"; exit 1; }
bt=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -n 1)
"$bt/zipalign" -f -p 4 "$apk" aligned.apk
if [ -n "${ANDROID_KEYSTORE_B64:-}" ]; then
  echo "$ANDROID_KEYSTORE_B64" | base64 -d > release.jks
  ks=release.jks; pass="$ANDROID_KEYSTORE_PASSWORD"; alias="$ANDROID_KEY_ALIAS"
  echo "Signing with the app's key from the repository secrets"
else
  echo "::warning::ANDROID_KEYSTORE_B64 not set: signing with a one-off key (uninstall the app before installing a newer APK). See docs/ANDROID.md."
  pass=$(openssl rand -hex 16); alias=oneoff; ks=oneoff.jks
  keytool -genkeypair -keystore "$ks" -storepass "$pass" -keypass "$pass" -alias "$alias" -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Marginalia build" >/dev/null
fi
PASS="$pass" "$bt/apksigner" sign --ks "$ks" --ks-pass env:PASS --key-pass env:PASS --ks-key-alias "$alias" --out "Marginalia_${version}_android.apk" aligned.apk
rm -f release.jks oneoff.jks aligned.apk
"$bt/apksigner" verify "Marginalia_${version}_android.apk"
ls -la Marginalia_*_android.apk
echo "Native libraries in the APK:"
unzip -l "Marginalia_${version}_android.apk" | grep 'lib/' || true
unzip -l "Marginalia_${version}_android.apk" | grep -q 'lib/arm64-v8a/libc++_shared.so' || { echo "::error::libc++_shared.so is missing from the APK (the handwriting engine needs it)"; exit 1; }
