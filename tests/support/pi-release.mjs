// Test helper: republishes the current Pi agent with a patched profile so integration tests can
// exercise policies other than the default preset (for example a read-only worktree policy).
import { randomUUID } from 'node:crypto'

export function publishPiProfile(env, host, patch) {
  env.sql(db => db.transaction(() => {
    const bindings = db.prepare(
      'SELECT kind, catalog_version_id FROM agent_bindings WHERE agent_version_id = ?').all(host.piVersion)
    const profileId = bindings.find(row => row.kind === 'profile').catalog_version_id
    const modelId = bindings.find(row => row.kind === 'model').catalog_version_id
    const profile = db.prepare(
      'SELECT entry_id, version_no, created_by, created_at, spec_json FROM catalog_versions WHERE id = ?').get(profileId)
    const spec = { ...JSON.parse(profile.spec_json), ...patch }
    const specJson = JSON.stringify(spec)
    const nextProfileId = randomUUID()
    db.prepare(`INSERT INTO catalog_versions (id, entry_id, kind, version_no, spec_json, digest, created_by, created_at)
      VALUES (?, ?, 'profile', ?, ?, ?, ?, ?)`)
      .run(nextProfileId, profile.entry_id, profile.version_no + 1, specJson, host.hash(specJson),
        profile.created_by, profile.created_at)
    const release = db.prepare('SELECT * FROM agent_versions WHERE id = ?').get(host.piVersion)
    const nextReleaseId = randomUUID()
    db.prepare(`INSERT INTO agent_versions
      (id, agent_id, version_no, name, spec_json, delivery_spec_json, digest, published_by, published_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(nextReleaseId, release.agent_id, release.version_no + 1, release.name, release.spec_json,
        release.delivery_spec_json, host.hash(nextReleaseId), release.published_by, release.published_at)
    const tools = db.prepare(`SELECT cv.id AS id, ce.id AS tool_id FROM agent_bindings ab
      JOIN catalog_versions cv ON cv.id = ab.catalog_version_id
      JOIN catalog_entries ce ON ce.id = cv.entry_id
      WHERE ab.agent_version_id = ? AND ab.kind = 'tool'`).all(host.piVersion)
    const insertBinding = db.prepare(
      'INSERT INTO agent_bindings (agent_version_id, kind, catalog_version_id) VALUES (?, ?, ?)')
    insertBinding.run(nextReleaseId, 'profile', nextProfileId)
    insertBinding.run(nextReleaseId, 'model', modelId)
    for (const toolId of spec.allowed_tools) {
      const tool = tools.find(row => row.tool_id === toolId)
      if (!tool) throw new Error('Missing tool binding for ' + toolId)
      insertBinding.run(nextReleaseId, 'tool', tool.id)
    }
    db.prepare('UPDATE agents SET current_version_id = ?, revision = revision + 1 WHERE id = ?')
      .run(nextReleaseId, release.agent_id)
  })())
}
