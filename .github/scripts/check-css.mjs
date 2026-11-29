// Fails if a stylesheet has unbalanced braces or a top-level rule nested by
// accident (browsers then silently ignore everything after it). Catches bad
// merge-conflict resolutions, which the CSS build doesn't report.
import fs from 'node:fs'

let failed = false
for (const file of process.argv.slice(2)) {
  const lines = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).split('\n')
  let depth = 0
  lines.forEach((l, i) => {
    if (/^[^\s@}][^{]*\{\s*$/.test(l) && depth > 0) {
      console.error(`${file}:${i + 1}: top-level rule "${l.trim()}" is inside an unclosed block`)
      failed = true
    }
    depth += (l.match(/\{/g) ?? []).length - (l.match(/\}/g) ?? []).length
    if (depth < 0) {
      console.error(`${file}:${i + 1}: unexpected }`)
      failed = true
      depth = 0
    }
  })
  if (depth !== 0) {
    console.error(`${file}: ${depth} unclosed block(s) at the end`)
    failed = true
  }
}
if (failed) process.exit(1)
console.log('CSS structure OK')
