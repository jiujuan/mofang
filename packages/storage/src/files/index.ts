// File-object storage: input objects, result candidates/artifacts and the bounded ticket store.
export { createInputObjects } from './inputs.js'
export { stageCandidate } from './staging.js'
export { createResultFiles } from './artifacts.js'
export { createArtifactTicketStore } from './tickets.js'
export { createNodeDirectoryHost } from './directory-host.js'
export type { NodeDirectoryHostOptions, NodeDirectoryIdentity, NodeDirectoryInspection } from './directory-host.js'
export { createNodeWorkspaceStagingProvider } from './workspace-staging.js'
export type { NodeWorkspaceStagingOptions } from './workspace-staging.js'
