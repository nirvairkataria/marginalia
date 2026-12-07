/// <reference lib="webworker" />
/**
 * SQL: SQLite (sql.js, shipped with the app). One in-memory database per
 * session: tables made in one block are there for the next, until the kernels
 * are restarted. Each statement's result is shown as a table.
 */
import initSqlJs, { type Database } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { post, serial } from './protocol'

let db: Promise<Database> | null = null

function table(columns: string[], rows: unknown[][]): string {
  const MAX = 200
  const shown = rows.slice(0, MAX)
  const cell = (v: unknown) => (v === null ? 'NULL' : v instanceof Uint8Array ? `<${v.length} bytes>` : String(v))
  const cols = columns.map((c, i) => Math.max(c.length, ...shown.map((r) => cell(r[i]).length)))
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(cols[i])).join(' │ ')
  const out = [line(columns), cols.map((w) => '─'.repeat(w)).join('─┼─'), ...shown.map((r) => line(r.map(cell)))]
  if (rows.length > MAX) out.push(`… ${rows.length - MAX} more rows`)
  out.push(`(${rows.length} row${rows.length === 1 ? '' : 's'})`)
  return out.join('\n') + '\n'
}

serial(async ({ id, code }) => {
  db ??= initSqlJs({ locateFile: () => wasmUrl }).then((SQL) => new SQL.Database())
  const database = await db
  const results = database.exec(code)
  for (const r of results) post({ type: 'stream', id, stream: 'stdout', text: table(r.columns, r.values) })
  if (!results.length) post({ type: 'result', id, text: `OK (${database.getRowsModified()} row${database.getRowsModified() === 1 ? '' : 's'} changed)` })
})
