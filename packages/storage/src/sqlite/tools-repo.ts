// SQLite implementation of the tool catalog port over catalog_entries/catalog_versions (kind='tool').
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { ToolCatalogRecord, ToolCatalogRepo } from '@mofang/platform-core/dependencies'
import { agentBindings, catalogEntries, catalogVersions } from './schema/catalog.js'

function toRecord(row: {
  toolId: string
  name: string
  status: string
  catalogVersionId: string
  versionNo: number
  specJson: string
  digest: string
  createdBy: string
  createdAt: number
}): ToolCatalogRecord {
  return {
    toolId: row.toolId,
    name: row.name,
    status: row.status === 'disabled' ? 'disabled' : 'enabled',
    catalogVersionId: row.catalogVersionId,
    versionNo: row.versionNo,
    specJson: row.specJson,
    digest: row.digest,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  }
}

const catalogRecordColumns = {
  toolId: catalogEntries.id,
  name: catalogEntries.name,
  status: catalogEntries.status,
  catalogVersionId: catalogVersions.id,
  versionNo: catalogVersions.versionNo,
  specJson: catalogVersions.specJson,
  digest: catalogVersions.digest,
  createdBy: catalogVersions.createdBy,
  createdAt: catalogVersions.createdAt,
}

export function createToolsRepo(database: () => BetterSQLite3Database): ToolCatalogRepo {
  function findLatest(toolId: string): ToolCatalogRecord | undefined {
    const row = database().select(catalogRecordColumns).from(catalogEntries)
      .innerJoin(catalogVersions, and(
        eq(catalogVersions.entryId, catalogEntries.id), eq(catalogVersions.kind, catalogEntries.kind),
        eq(catalogVersions.versionNo, sql<number>`(select max(latest_version.version_no)
          from catalog_versions latest_version
          where latest_version.entry_id = ${catalogEntries.id} and latest_version.kind = 'tool')`),
      ))
      .where(and(eq(catalogEntries.id, toolId), eq(catalogEntries.kind, 'tool')))
      .get()
    return row ? toRecord(row) : undefined
  }

  return {
    findLatestTool: findLatest,
    ensureTool({ id, name, versionId, specJson, digest, createdBy, createdAt }) {
      const db = database()
      const existing = findLatest(id)
      if (existing) return existing
      db.insert(catalogEntries).values({
        id, kind: 'tool', name, status: 'enabled', revision: 1, createdAt,
      }).onConflictDoNothing().run()
      const latestVersion = db.select({ versionNo: catalogVersions.versionNo }).from(catalogVersions)
        .where(and(eq(catalogVersions.entryId, id), eq(catalogVersions.kind, 'tool')))
        .orderBy(desc(catalogVersions.versionNo)).get()
      if (!latestVersion) {
        db.insert(catalogVersions).values({
          id: versionId, entryId: id, kind: 'tool', versionNo: 1, specJson, digest,
          createdBy, createdAt,
        }).run()
      }
      const created = findLatest(id)
      if (!created) throw new Error('Tool catalog entry missing after initialization')
      return created
    },
    listTools() {
      return database().select(catalogRecordColumns).from(catalogEntries)
        .innerJoin(catalogVersions, and(
          eq(catalogVersions.entryId, catalogEntries.id), eq(catalogVersions.kind, catalogEntries.kind),
          eq(catalogVersions.versionNo, sql<number>`(select max(latest_version.version_no)
            from catalog_versions latest_version
            where latest_version.entry_id = ${catalogEntries.id} and latest_version.kind = 'tool')`),
        ))
        .where(eq(catalogEntries.kind, 'tool'))
        .orderBy(asc(catalogEntries.id))
        .all()
        .map(toRecord)
    },
    listBound(agentVersionId) {
      const rows = database().select(catalogRecordColumns).from(agentBindings)
        .innerJoin(catalogVersions, and(
          eq(catalogVersions.id, agentBindings.catalogVersionId), eq(catalogVersions.kind, agentBindings.kind),
        ))
        .innerJoin(catalogEntries, and(
          eq(catalogEntries.id, catalogVersions.entryId), eq(catalogEntries.kind, catalogVersions.kind),
        ))
        .where(and(eq(agentBindings.agentVersionId, agentVersionId), eq(agentBindings.kind, 'tool')))
        .orderBy(asc(catalogEntries.id))
        .all()
      return rows.map(toRecord)
    },
  }
}
