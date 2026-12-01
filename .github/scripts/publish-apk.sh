#!/usr/bin/env bash
# Adds the Android APK to the rolling "latest" pre-release, replacing the previous one.
set -euo pipefail
if ! gh release view latest >/dev/null 2>&1; then
  gh release create latest --prerelease --target "$GITHUB_SHA" --title "Latest build" --notes "Automatic build of main." || true
fi
apk=$(ls Marginalia_*_android.apk)
gh release upload latest "$apk" --clobber
for a in $(gh release view latest --json assets --jq '.assets[].name'); do
  case "$a" in *_android.apk) [ "$a" = "$(basename "$apk")" ] || gh release delete-asset latest "$a" --yes ;; esac
done
