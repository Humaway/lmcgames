import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const schema = readFileSync(new URL('../drizzle/0000_arcade.sql', import.meta.url), 'utf8')

// Only the D1 operations used by the Worker are exposed to application code.
export function openDatabase(filename) {
  const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true })
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;')
  db.exec(schema)
  const counters = db.prepare('SELECT total_changes() AS total, changes() AS changes, last_insert_rowid() AS last_row_id')
  const execute = Symbol('execute')

  function statement(sql, values = []) {
    const query = db.prepare(sql)
    function run() {
      const before = counters.get().total
      const results = query.all(...values).map(row => ({ ...row }))
      const { total, changes, last_row_id } = counters.get()
      return { success: true, results, meta: { changes: total === before ? 0 : changes, last_row_id } }
    }
    return {
      bind(...args) { return statement(sql, args) },
      async first(column) {
        const row = query.get(...values)
        if (!row) return null
        return column == null ? { ...row } : row[column]
      },
      async all() { return run() },
      async run() { return run() },
      [execute]: run
    }
  }

  return {
    prepare: sql => statement(sql),
    async batch(statements) {
      // No await between BEGIN and COMMIT: requests cannot share a transaction.
      db.exec('BEGIN IMMEDIATE')
      try {
        const results = statements.map(item => item[execute]())
        db.exec('COMMIT')
        return results
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close() { db.close() }
  }
}
