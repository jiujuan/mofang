// Expectations derived from the migration journal instead of hardcoded counts.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

export const migrationsDir = fileURLToPath(new URL('../../packages/storage/src/sqlite/migrations/', import.meta.url))

export async function migrationJournal(dir = migrationsDir) {
  return JSON.parse(await readFile(join(dir, 'meta', '_journal.json'), 'utf8'))
}

// Tables the migrations create, excluding rebuild scratch tables (__new_*).
export async function expectedTables(dir = migrationsDir) {
  const journal = await migrationJournal(dir)
  const tables = new Set()
  for (const { tag } of journal.entries) {
    const sql = await readFile(join(dir, tag + '.sql'), 'utf8')
    for (const match of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?`?([a-zA-Z_][a-zA-Z0-9_]*)`?/g)) {
      if (!match[1].startsWith('__new_')) tables.add(match[1])
    }
  }
  return tables
}

export async function migrationExpectations(dir = migrationsDir) {
  const journal = await migrationJournal(dir)
  return { migrations: journal.entries.length, tables: await expectedTables(dir) }
}
