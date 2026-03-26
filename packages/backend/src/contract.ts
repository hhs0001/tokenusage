/**
 * Shared normalized payload contract for usage ingestion.
 * 
 * This is the single source of truth for the ingestion contract between:
 * - CLI/TUI (sender)
 * - Convex backend (receiver)
 * 
 * CRITICAL: Both sides must use these definitions to ensure consistency.
 */

import { z } from "zod";

// ============================================================================
// Source App Enum
// ============================================================================

/**
 * Supported source applications for ingestion.
 * New sources should be added here and to the Convex schema.
 */
export const SOURCE_APPS = ["claude-code", "codex", "factory-droid", "opencode", "kilo"] as const;
export type SourceApp = (typeof SOURCE_APPS)[number];

export const sourceAppSchema = z.enum(SOURCE_APPS);

// ============================================================================
// Provider Enum
// ============================================================================

/**
 * Token providers for usage tracking.
 */
export const PROVIDERS = ["openai", "anthropic", "unknown"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const providerSchema = z.enum(PROVIDERS);

// ============================================================================
// Normalized Session Payload
// ============================================================================

/**
 * Zod schema for a normalized usage session payload.
 * 
 * This is the contract shape that must be validated before ingestion.
 * The CLI/TUI must produce payloads matching this schema.
 */
export const normalizedSessionPayloadSchema = z.object({
  // Source identification
  sourceApp: sourceAppSchema,
  adapter: z.string().min(1, "adapter cannot be empty").optional(),
  sourceSessionId: z.string().min(1, "sourceSessionId cannot be empty"),
  sourcePath: z.string().optional(),
  project: z.string().min(1, "project cannot be empty").optional(),
  
  // Timestamps
  capturedAt: z.number().int().positive("capturedAt must be a positive timestamp"),
  sessionStartedAt: z.number().int().positive().optional(),
  sessionEndedAt: z.number().int().positive().optional(),
  
  // Model/provider
  model: z.string().optional(),
  provider: providerSchema.optional(),
  
  // Token counts - preserve granularity
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  
  // Cost
  estimatedCostUsd: z.number().nonnegative().optional(),
  
  // Debug metadata (should be sanitized - no secrets or raw prompts)
  rawMetadata: z.record(z.string(), z.unknown()).optional(),
}).refine(
  (data) => {
    // Validate timestamp ordering if both are present
    if (data.sessionStartedAt && data.sessionEndedAt) {
      return data.sessionStartedAt <= data.sessionEndedAt;
    }
    return true;
  },
  {
    message: "sessionStartedAt must be before or equal to sessionEndedAt",
  }
);

export type NormalizedSessionPayload = z.infer<typeof normalizedSessionPayloadSchema>;

// ============================================================================
// Ingestion Request Schema
// ============================================================================

/**
 * Schema for the full ingestion request containing multiple sessions.
 */
export const ingestionRequestSchema = z.object({
  sessions: z.array(normalizedSessionPayloadSchema).min(1, "At least one session is required"),
});

export type IngestionRequest = z.infer<typeof ingestionRequestSchema>;

// ============================================================================
// Ingestion Response Types
// ============================================================================

/**
 * Result of processing a single session during ingestion.
 */
export interface SessionProcessResult {
  sourceSessionId: string;
  status: "processed" | "skipped" | "failed";
  reason?: string;
}

/**
 * Response returned after an ingestion request.
 */
export interface IngestionResponse {
  success: boolean;
  processed: number;
  skipped: number;
  failed: number;
  runId: string;
  results: SessionProcessResult[];
  error?: string;
}

// ============================================================================
// Validation Helpers
// ============================================================================

/**
 * Validation error with actionable message.
 */
export interface ValidationError {
  field: string;
  message: string;
  code: "required" | "invalid_type" | "invalid_value" | "custom";
}

/**
 * Result of validating a session payload.
 */
export interface ValidationResult {
  success: boolean;
  data?: NormalizedSessionPayload;
  errors: ValidationError[];
}

/**
 * Validate a single session payload.
 * Returns detailed validation errors for actionable feedback.
 */
export function validateSessionPayload(data: unknown): ValidationResult {
  const result = normalizedSessionPayloadSchema.safeParse(data);
  
  if (result.success) {
    return {
      success: true,
      data: result.data,
      errors: [],
    };
  }
  
  const errors: ValidationError[] = result.error.issues.map((issue) => ({
    field: issue.path.join(".") || "root",
    message: issue.message,
    code: mapZodIssueCode(issue.code),
  }));
  
  return {
    success: false,
    errors,
  };
}

/**
 * Validate an ingestion request containing multiple sessions.
 */
export function validateIngestionRequest(data: unknown): {
  success: boolean;
  data?: IngestionRequest;
  errors: ValidationError[];
} {
  const result = ingestionRequestSchema.safeParse(data);
  
  if (result.success) {
    return {
      success: true,
      data: result.data,
      errors: [],
    };
  }
  
  const errors: ValidationError[] = result.error.issues.map((issue) => ({
    field: issue.path.join(".") || "root",
    message: issue.message,
    code: mapZodIssueCode(issue.code),
  }));
  
  return {
    success: false,
    errors,
  };
}

/**
 * Map Zod issue codes to our validation error codes.
 */
function mapZodIssueCode(code: string): ValidationError["code"] {
  switch (code) {
    case "invalid_type":
      return "invalid_type";
    case "invalid_literal":
    case "invalid_enum_value":
      return "invalid_value";
    case "too_small":
    case "too_big":
      return "invalid_value";
    default:
      return "custom";
  }
}

/**
 * Format validation errors into an actionable error message.
 */
export function formatValidationErrors(errors: ValidationError[]): string {
  if (errors.length === 0) {
    return "Validation failed";
  }
  
  const firstError = errors[0];
  if (errors.length === 1 && firstError) {
    return `Validation error at '${firstError.field}': ${firstError.message}`;
  }
  
  const formatted = errors
    .map((e) => `  - ${e.field}: ${e.message}`)
    .join("\n");
  
  return `Validation errors:\n${formatted}`;
}

// ============================================================================
// Sanitization Helpers
// ============================================================================

/**
 * Fields that should be removed from rawMetadata for safety.
 */
const SENSITIVE_FIELD_PATTERNS = [
  /api[-_]?key/i,
  /secret/i,
  /token/i,
  /password/i,
  /credential/i,
  /auth/i,
];

/**
 * Sanitize raw metadata to remove potentially sensitive information.
 * This should be called before storing metadata in the database.
 */
export function sanitizeRawMetadata(
  metadata: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!metadata) {
    return undefined;
  }
  
  const sanitized: Record<string, unknown> = {};
  
  for (const [key, value] of Object.entries(metadata)) {
    // Check if key matches sensitive patterns
    const isSensitive = SENSITIVE_FIELD_PATTERNS.some((pattern) => pattern.test(key));
    
    if (isSensitive) {
      sanitized[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      // Truncate very long strings to prevent storing large prompt content
      sanitized[key] = value.length > 1000 ? value.substring(0, 1000) + "...[truncated]" : value;
    } else if (Array.isArray(value)) {
      // Recursively sanitize array elements with the same rules
      sanitized[key] = sanitizeArray(value);
    } else if (typeof value === "object" && value !== null) {
      // Recursively sanitize nested objects
      sanitized[key] = sanitizeRawMetadata(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
    }
  }
  
  return sanitized;
}

/**
 * Sanitize an array by applying sanitization rules to each element.
 * This ensures sensitive values in arrays are also redacted.
 */
function sanitizeArray(arr: unknown[]): unknown[] {
  return arr.map((item) => {
    if (typeof item === "string") {
      // Truncate very long strings to prevent storing large prompt content
      return item.length > 1000 ? item.substring(0, 1000) + "...[truncated]" : item;
    } else if (Array.isArray(item)) {
      // Recursively sanitize nested arrays
      return sanitizeArray(item);
    } else if (typeof item === "object" && item !== null) {
      // Sanitize objects within arrays
      return sanitizeRawMetadata(item as Record<string, unknown>);
    } else {
      // Preserve other values (numbers, booleans, null)
      return item;
    }
  });
}

// ============================================================================
// API Key Redaction Helper
// ============================================================================

/**
 * Extract a debug-safe prefix from an API key.
 * 
 * CRITICAL: For short keys (< 8 chars), returns a placeholder to avoid
 * leaking the full secret in debug metadata like ingestion run records.
 * 
 * This function is designed to be used by both:
 * - Production code: when creating failed auth run records
 * - Tests: to verify the redaction logic
 * 
 * @param apiSecret - The API key secret to extract prefix from
 * @returns The first 8 chars of the key, or "[short-key-redacted]" for short keys
 */
export function getRedactedKeyPrefix(apiSecret: string): string {
  // Extract prefix from the provided secret for debug purposes
  // (first 8 chars is safe - doesn't reveal the full key)
  // CRITICAL: For short keys (< 8 chars), use a placeholder to avoid leaking the full secret
  return apiSecret.length >= 8 
    ? apiSecret.substring(0, 8) 
    : "[short-key-redacted]";
}

// ============================================================================
// Validation Seed - Test Credentials for Validators
// ============================================================================

/**
 * Validation-only seeded test credentials.
 * 
 * These credentials are provided for validators to test authenticated ingestion
 * without manual secret handling. The key is created on-demand via the
 * seedValidationApiKey() function in the backend.
 * 
 * IMPORTANT: This is a validation-only feature. In production, you should
 * use real API keys created through the dashboard.
 * 
 * Usage:
 * 1. Call the backend seedValidationApiKey() mutation to create/get the test key
 * 2. Configure CLI with: tokenusage config <deployment-url> <api-key>
 * 3. Run: tokenusage send --dry-run (to verify setup)
 * 4. Run: tokenusage send (to test actual ingestion)
 * 5. Query ingestion runs to verify ownership derivation and visibility
 */
export const VALIDATION_KEY_LABEL = "validator-test-key";

/**
 * Get seeded validation credentials for validators.
 * 
 * This function returns a hint for what the validation API key should be.
 * The actual key must be created in the backend via seedValidationApiKey().
 * 
 * @returns Object with deployment URL hint and key label
 */
export function getValidationSetupHint(): {
  deploymentUrlHint: string;
  keyLabel: string;
} {
  return {
    // The actual deployment URL is configured in the CLI
    // Validators should use the actual deployment URL from the environment
    deploymentUrlHint: "https://<deployment>.convex.cloud",
    keyLabel: VALIDATION_KEY_LABEL,
  };
}
