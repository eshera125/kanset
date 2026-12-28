export {
  parseDocumentName,
  resolveSyncDocumentAccess,
  type ParsedDocumentName,
  type ResolveSyncDocumentAccessInput,
  type SyncAccessDeniedReason,
  type SyncDocumentAccess,
  type SyncDocumentAccessAllowed,
  type SyncDocumentAccessDenied,
} from "./acl";
export { SyncGateway, type SyncGatewayOptions } from "./gateway";
export {
  materializeDocument,
  rebuildAll,
  rebuildDocument,
  stripTaskServerOrigin,
  syncDocumentFromReadModel,
  SyncMaterializer,
  SyncSnapshotError,
  type ApplyDocumentOptions,
  type MaterializeDocumentResult,
  type RebuildResult,
  type RebuildSkip,
  type StripServerOriginResult,
  type SyncDocumentFromReadModelOptions,
  type SyncMaterializerOptions,
} from "./materializer";
export {
  InMemorySyncPersistence,
  SqliteSyncPersistence,
  syncStateChecksum,
  type SqliteSyncPersistenceOptions,
  type SyncPersistence,
} from "./persistence";
export {
  ConnectionRegistry,
  type SyncAccessRevoker,
  type SyncConnectionRecord,
  type SyncDocumentKind,
} from "./registry";
