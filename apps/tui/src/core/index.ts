/**
 * Core module exports.
 */

// Types
export type {
  DiscoveryResult,
  DiscoveredSession,
  DiscoveryError,
  ParseResult,
  ParsedSession,
  TokenUsage,
  NormalizeResult,
  SourceAdapter,
  LocalConfig,
  ConfigValidationResult,
  ScanOptions,
  ScanResult,
  CostEnrichmentResult,
} from "./types";

// Config
export {
  getConfigDir,
  getConfigPath,
  configExists,
  loadConfig,
  saveConfig,
  validateConfig,
  redactApiKey,
  updateLastSync,
  clearConfig,
} from "./config";
export {
  inspectLocalDb,
} from "./dbInspect";
export type {
  InspectLocalDbOptions,
  LocalDbInspection,
  LocalDbInspectionRow,
  LocalDbInspectionTable,
} from "./dbInspect";

// Registry
export {
  getRegisteredSourceApps,
  getAdapter,
  getAllAdapters,
  registerAdapter,
  hasAdapter,
  getAdapterDisplayNames,
} from "./registry";

// Scan
export {
  scanWithAdapter,
  scanWithDedupe,
  scanClaudeCode,
  scanAllSources,
} from "./scan";
export type {
  ScanWithDedupeResult,
} from "./scan";

// Dedupe
export {
  loadSyncState,
  saveSyncState,
  dedupeSessions,
  markSessionsSent,
  clearSyncState,
  getSyncStats,
  isSessionSent,
} from "./dedupe";
export {
  clearScanCache,
} from "./scanCache";
export type {
  SyncState,
  DedupeResult,
} from "./dedupe";

// Send
export {
  sendSessions,
  checkSendReadiness,
} from "./send";
export type {
  SendOptions,
  SendResult,
} from "./send";

// Transport
export {
  sendIngestionRequest,
  checkBackendHealth,
  formatIngestionResponse,
} from "./transport";
export type {
  TransportConfig,
  TransportResult,
  TransportError,
  TransportErrorType,
} from "./transport";

// Adapter utilities
export {
  BaseSourceAdapter,
  matchesPattern,
  getDefaultClaudeCodePath,
  joinPath,
  extractSessionIdFromFilename,
} from "./adapter";

// Pricing (models.dev)
export {
  fetchPricing,
  clearPricingCache,
  findModelPricing,
  calculateCost,
  calculateCostFromPricing,
  calculateCosts,
  getAvailableModels,
  invalidateAllCaches,
  invalidateLookupIndex,
} from "./pricing";
export type {
  ModelCost,
  TokenCountsForCost,
  CostBreakdown,
  ModelsDevResponse,
} from "./pricing";

// Cost enrichment
export {
  enrichWithCost,
} from "./costEnrichment";
