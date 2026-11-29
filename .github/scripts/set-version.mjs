// Gives every CI build its own version (0.1.<run number>) so installed apps can tell
// a build is newer, and switches on signed updater artifacts when the key is set up.
import fs from 'node:fs'

const p = 'src-tauri/tauri.conf.json'
const c = JSON.parse(fs.readFileSync(p, 'utf8'))
c.version = `0.1.${process.env.RUN_NUMBER}`
if (process.env.HAS_KEY === 'true' && process.env.UPDATER_PUBKEY?.trim()) {
  c.plugins.updater.pubkey = process.env.UPDATER_PUBKEY.trim()
  c.bundle.createUpdaterArtifacts = true
  console.log(`Signed build ${c.version}: the app will update itself`)
} else {
  console.log(`Unsigned build ${c.version} (updater key not set up, see docs/UPDATES.md)`)
}
fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n')
