#!/usr/bin/env bash
# Publishes a Windows build to the rolling "latest" pre-release, with the updater
# manifest (latest.json) that installed apps check for new versions.
set -euo pipefail

if ! gh release view latest >/dev/null 2>&1; then
  gh release create latest --prerelease --target "$GITHUB_SHA" --title "Latest build" --notes "Automatic build of main."
fi

version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
exe=$(ls src-tauri/target/release/bundle/nsis/*.exe)
files=("$exe" src-tauri/target/release/bundle/msi/*.msi)

if [ -f "$exe.sig" ]; then
  url="https://github.com/${GITHUB_REPOSITORY}/releases/download/latest/$(basename "$exe")"
  VERSION="$version" SIG_FILE="$exe.sig" URL="$url" SHA="${GITHUB_SHA::7}" node -e '
    const fs = require("fs")
    const e = process.env
    const entry = { signature: fs.readFileSync(e.SIG_FILE, "utf8").trim(), url: e.URL }
    fs.writeFileSync("latest.json", JSON.stringify({
      version: e.VERSION,
      notes: `Automatic build of main at ${e.SHA}`,
      pub_date: new Date().toISOString(),
      platforms: { "windows-x86_64": entry, "windows-x86_64-nsis": entry },
    }, null, 2))
  '
  files+=("$exe.sig" latest.json)
fi

# Upload first, then remove the previous build's files (their names include the old version).
# Only the Windows files: the Android job manages its own APK.
gh release upload latest "${files[@]}" --clobber
for a in $(gh release view latest --json assets --jq '.assets[].name'); do
  case "$a" in *.exe | *.msi | *.sig | latest.json) ;; *) continue ;; esac
  keep=false
  for f in "${files[@]}"; do [ "$(basename "$f")" = "$a" ] && keep=true; done
  $keep || gh release delete-asset latest "$a" --yes
done
gh release edit latest --notes "Automatic build of main at ${GITHUB_SHA::7} ($(date -u +%Y-%m-%d)), version ${version}."
