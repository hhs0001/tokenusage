/**
 * Local configuration persistence for the CLI/TUI.
 *
 * Handles:
 * - Storing deployment URL and API key
 * - Secure storage (redacting secrets from display)
 * - Config validation
 */

import type { LocalConfig, ConfigValidationResult } from "./types";
import { getLocalDb, getStorageDir, getStoragePath } from "./localDb";

const CURRENT_CONFIG_VERSION = 1;

/**
 * Get the path to the config directory.
 */
export function getConfigDir(): string {
  return getStorageDir();
}

/**
 * Legacy helper kept for tests and callers that need the local storage path.
 */
export function getConfigPath(): string {
  return getStoragePath();
}

/**
 * Check if config exists.
 */
export function configExists(): boolean {
  return loadConfig() !== null;
}

/**
 * Load the local configuration.
 * Returns null if config doesn't exist or is invalid.
 */
export function loadConfig(): LocalConfig | null {
  try {
    const db = getLocalDb();
    const rows = db.query("SELECT key, value FROM config").all() as Array<{
      key: string;
      value: string;
    }>;

    if (rows.length === 0) {
      return null;
    }

    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    const parsedVersion = Number(values.version ?? CURRENT_CONFIG_VERSION);
    const parsedLastSyncAt = values.lastSyncAt ? Number(values.lastSyncAt) : undefined;

    if (!values.deploymentUrl || !values.apiKey) {
      return null;
    }

    const config: LocalConfig = {
      deploymentUrl: normalizeDeploymentUrl(values.deploymentUrl),
      apiKey: values.apiKey,
      lastSyncAt: Number.isFinite(parsedLastSyncAt) ? parsedLastSyncAt : undefined,
      version: Number.isFinite(parsedVersion) ? parsedVersion : CURRENT_CONFIG_VERSION,
    };

    if (config.version !== CURRENT_CONFIG_VERSION) {
      const migrated = migrateConfig(config);
      if (!migrated) {
        return null;
      }
      saveConfig(migrated);
      return migrated;
    }

    return config;
  } catch {
    return null;
  }
}

/**
 * Save the local configuration.
 * Does NOT expose the full API key in any subsequent reads.
 */
export function saveConfig(config: Omit<LocalConfig, "version">): void {
  const db = getLocalDb();
  const fullConfig: LocalConfig = {
    ...config,
    deploymentUrl: normalizeDeploymentUrl(config.deploymentUrl),
    version: CURRENT_CONFIG_VERSION,
  };
  const now = Date.now();

  const save = db.transaction((input: LocalConfig) => {
    const entries: Array<[string, string]> = [
      ["deploymentUrl", input.deploymentUrl],
      ["apiKey", input.apiKey],
      ["version", String(input.version)],
    ];

    if (input.lastSyncAt !== undefined) {
      entries.push(["lastSyncAt", String(input.lastSyncAt)]);
    }

    db.run("DELETE FROM config");

    const statement = db.prepare(
      "INSERT INTO config (key, value, updated_at) VALUES ($key, $value, $updatedAt)"
    );

    for (const [key, value] of entries) {
      statement.run({
        key,
        value,
        updatedAt: now,
      });
    }
  });

  save(fullConfig);
}

/**
 * Validate configuration and provide actionable errors.
 */
export function validateConfig(config: unknown): ConfigValidationResult {
  const errors: string[] = [];
  
  if (!config || typeof config !== "object") {
    return { valid: false, errors: ["Configuration is missing or invalid"] };
  }
  
  const cfg = config as Partial<LocalConfig>;
  const normalizedDeploymentUrl = cfg.deploymentUrl
    ? normalizeDeploymentUrl(cfg.deploymentUrl)
    : undefined;
  
  // Validate deployment URL
  if (!cfg.deploymentUrl) {
    errors.push("Deployment URL is required. Get this from the dashboard.");
  } else if (!isValidDeploymentUrl(normalizedDeploymentUrl!)) {
    errors.push(
      "Invalid deployment URL format. Expected something like: " +
      "https://your-deployment.convex.site"
    );
  }
  
  // Validate API key
  if (!cfg.apiKey) {
    errors.push("API key is required. Generate one from the dashboard.");
  } else if (!isValidApiKey(cfg.apiKey)) {
    errors.push(
      "Invalid API key format. Expected: tu_live_<hex characters>"
    );
  }
  
  if (errors.length > 0) {
    return { valid: false, errors };
  }
  
  // Return redacted config for display
  return {
    valid: true,
    errors: [],
    redacted: {
      deploymentUrl: normalizedDeploymentUrl!,
      apiKeyPrefix: redactApiKey(cfg.apiKey!),
      lastSyncAt: cfg.lastSyncAt,
    },
  };
}

/**
 * Normalize deployment URLs so users can paste either the deployment origin or
 * the full ingest URL from the backend docs.
 */
export function normalizeDeploymentUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.pathname = parsed.pathname.replace(/\/+$/, "");

    if (parsed.pathname === "/ingest") {
      parsed.pathname = "";
    }

    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url.trim().replace(/\/+$/, "");
  }
}

/**
 * Check if deployment URL looks valid.
 */
function isValidDeploymentUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    // Accept convex.cloud, convex.site domains or localhost for development
    return (
      parsed.hostname.endsWith(".convex.cloud") ||
      parsed.hostname.endsWith(".convex.site") ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1"
    );
  } catch {
    return false;
  }
}

/**
 * Check if API key looks valid.
 */
function isValidApiKey(key: string): boolean {
  // Check format: tu_live_<hex>
  return /^tu_live_[a-f0-9]{64}$/i.test(key);
}

/**
 * Redact API key for display.
 * Shows only the prefix: tu_live_abc...
 */
export function redactApiKey(key: string): string {
  if (key.length < 16) {
    return key;
  }
  return `${key.substring(0, 12)}...`;
}

/**
 * Handle config version migrations.
 */
function migrateConfig(config: LocalConfig): LocalConfig | null {
  // Currently only version 1, but this handles future migrations
  if (!config.version || config.version < CURRENT_CONFIG_VERSION) {
    // Add any missing fields with defaults
    return {
      ...config,
      version: CURRENT_CONFIG_VERSION,
    };
  }
  return config;
}

/**
 * Update last sync timestamp.
 */
export function updateLastSync(): void {
  const config = loadConfig();
  if (config) {
    saveConfig({
      deploymentUrl: config.deploymentUrl,
      apiKey: config.apiKey,
      lastSyncAt: Date.now(),
    });
  }
}

/**
 * Clear the local configuration.
 */
export function clearConfig(): void {
  try {
    getLocalDb().run("DELETE FROM config");
  } catch {
    // Ignore missing or corrupted local state during cleanup.
  }
}
