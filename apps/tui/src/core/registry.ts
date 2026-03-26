/**
 * Source adapter registry.
 * 
 * Manages available source adapters and provides factory methods.
 */

import type { SourceAdapter, SourceApp } from "./types";
import { createClaudeCodeAdapter } from "../adapters/claudeCode";
import { createCodexAdapter } from "../adapters/codex";
import { createFactoryDroidAdapter } from "../adapters/factoryDroid";
import { createOpenCodeAdapter } from "../adapters/opencode";
import { createKiloAdapter } from "../adapters/kilo";

// Registry of available adapters
const adapters = new Map<SourceApp, () => SourceAdapter>([
  ["claude-code", createClaudeCodeAdapter],
  ["codex", createCodexAdapter],
  ["factory-droid", createFactoryDroidAdapter],
  ["opencode", createOpenCodeAdapter],
  ["kilo", createKiloAdapter],
]);

/**
 * Get all registered source apps.
 */
export function getRegisteredSourceApps(): SourceApp[] {
  return Array.from(adapters.keys());
}

/**
 * Get an adapter instance for a source app.
 */
export function getAdapter(sourceApp: SourceApp): SourceAdapter | null {
  const factory = adapters.get(sourceApp);
  return factory ? factory() : null;
}

/**
 * Get all adapter instances.
 */
export function getAllAdapters(): SourceAdapter[] {
  return Array.from(adapters.values()).map((factory) => factory());
}

/**
 * Register a new adapter.
 */
export function registerAdapter(factory: () => SourceAdapter): void {
  const adapter = factory();
  adapters.set(adapter.sourceApp, factory);
}

/**
 * Check if an adapter is available for a source app.
 */
export function hasAdapter(sourceApp: SourceApp): boolean {
  return adapters.has(sourceApp);
}

/**
 * Get adapter display names for UI.
 */
export function getAdapterDisplayNames(): Record<SourceApp, string> {
  const result: Record<SourceApp, string> = {} as Record<SourceApp, string>;
  
  for (const [sourceApp, factory] of adapters) {
    const adapter = factory();
    result[sourceApp] = adapter.displayName;
  }
  
  return result;
}
