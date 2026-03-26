/**
 * HTTP transport layer for communicating with the Convex backend.
 * 
 * Handles:
 * - API key authentication
 * - Request/response serialization
 * - Error handling with actionable messages
 * 
 * Uses the Convex HTTP Action exposed in convex/http.ts:
 * POST https://<deployment>.convex.site/ingest
 * 
 * Request body:
 * {
 *   "apiSecret": "tu_live_xxx",
 *   "sessions": [{ normalized session payload }, ...]
 * }
 * 
 * Response: IngestionResponse with processed/skipped/failed counts
 */

import type { IngestionResponse, NormalizedSessionPayload } from "@tokenusage/backend/contract";
import { normalizeDeploymentUrl } from "./config";

/**
 * Configuration for the transport layer.
 */
export interface TransportConfig {
  /** Convex deployment URL */
  deploymentUrl: string;
  /** API key secret for authentication */
  apiKey: string;
}

/**
 * Result of a transport operation.
 */
export interface TransportResult<T> {
  success: boolean;
  data?: T;
  error?: string;
  /** HTTP status code if available */
  statusCode?: number;
}

/**
 * Error types that can be returned by the backend.
 */
export type TransportErrorType =
  | "auth_failed"
  | "validation_failed"
  | "network_error"
  | "server_error"
  | "unknown";

/**
 * Parsed error from the backend.
 */
export interface TransportError {
  type: TransportErrorType;
  message: string;
  actionable?: string;
}

/**
 * Call the Convex ingestion HTTP Action.
 * 
 * Uses the Convex HTTP Action format:
 * POST https://<deployment>.convex.site/ingest
 * 
 * Request body:
 * {
 *   "apiSecret": "tu_live_xxx",
 *   "sessions": [{ normalized session payload }, ...]
 * }
 * 
 * The API key is sent as part of the body as "apiSecret".
 * The HTTP Action at /ingest handles authentication and validation.
 */
export async function sendIngestionRequest(
  config: TransportConfig,
  sessions: NormalizedSessionPayload[]
): Promise<TransportResult<IngestionResponse>> {
  // Validate inputs
  if (!sessions || sessions.length === 0) {
    return {
      success: false,
      error: "No sessions to send",
    };
  }

  // Convert deployment URL from .convex.cloud to .convex.site
  // The HTTP Action is exposed on .convex.site, not .convex.cloud
  let baseUrl = normalizeDeploymentUrl(config.deploymentUrl);
  
  // Convert .convex.cloud to .convex.site
  if (baseUrl.includes(".convex.cloud")) {
    baseUrl = baseUrl.replace(".convex.cloud", ".convex.site");
  } else if (baseUrl.includes(".convex.site")) {
    // Already using .convex.site, keep as is
  } else if (baseUrl.includes("localhost") || baseUrl.includes("127.0.0.1")) {
    // Local development - use as is (might need different port mapping)
    // For local dev, Convex typically runs on port 3000 for HTTP actions
    if (!baseUrl.includes(":") && !baseUrl.includes("/")) {
      baseUrl = `${baseUrl}:3000`;
    }
  }

  // Build the HTTP Action endpoint URL
  // Format: https://<deployment>.convex.site/ingest
  const actionUrl = `${baseUrl}/ingest`;

  // Build the request payload for the HTTP Action
  // Direct JSON body format expected by convex/http.ts
  const payload = {
    apiSecret: config.apiKey,
    sessions,
  };

  try {
    const response = await fetch(actionUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    // Handle non-OK HTTP responses (network/server level errors)
    if (!response.ok) {
      // Try to parse error response
      let errorMessage = `HTTP ${response.status}: ${response.statusText}`;
      
      try {
        const errorBody = await response.json() as { errorMessage?: string; error?: string; message?: string };
        if (errorBody.errorMessage) {
          errorMessage = errorBody.errorMessage;
        } else if (errorBody.error) {
          errorMessage = errorBody.error;
        } else if (errorBody.message) {
          errorMessage = errorBody.message;
        }
      } catch {
        // Response wasn't JSON, use status text
      }
      
      // Special handling for common HTTP Action errors
      if (response.status === 400 && errorMessage.includes("Bad Request")) {
        // Likely a malformed request or invalid deployment URL
        return {
          success: false,
          error:
            "Invalid request or deployment URL. Please verify:\n" +
            "1. Your deployment URL is correct (e.g., https://your-deployment.convex.site)\n" +
            "2. The deployment exists in your Convex dashboard",
          statusCode: response.status,
        };
      }

      if (response.status === 404) {
        return {
          success: false,
          error:
            `HTTP 404: Not Found\n\n` +
            `The Convex HTTP action was not found at ${actionUrl}.\n` +
            "Please verify:\n" +
            "1. The CLI is configured with the .convex.site URL\n" +
            "2. packages/backend/convex/http.ts was deployed successfully\n" +
            "3. convex dev is running without errors, or the deployment was pushed\n" +
            "4. The /ingest route exists in the Convex dashboard Functions view",
          statusCode: response.status,
        };
      }
      
      const error = parseBackendError(errorMessage, response.status);
      return {
        success: false,
        error: error.message + (error.actionable ? `\n\n${error.actionable}` : ""),
        statusCode: response.status,
      };
    }

    // Parse HTTP Action response - direct JSON response from /ingest endpoint
    const data = await response.json() as IngestionResponse;

    // The HTTP Action returns IngestionResponse directly
    // Check for success field in the response
    if (!data.success) {
      return {
        success: false,
        error: data.error || "Ingestion failed with unknown error",
        data,
        statusCode: response.status,
      };
    }

    return {
      success: true,
      data,
      statusCode: response.status,
    };
  } catch (error) {
    // Handle network errors
    if (error instanceof TypeError && error.message.includes("fetch")) {
      return {
        success: false,
        error: `Network error: Could not connect to ${config.deploymentUrl}. ` +
               "Please check your internet connection and deployment URL.",
      };
    }

    // Handle JSON parsing errors
    if (error instanceof SyntaxError) {
      return {
        success: false,
        error: `Invalid response from backend: ${error.message}. ` +
               "The deployment URL may be incorrect.",
      };
    }

    return {
      success: false,
      error: `Unexpected error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Parse an error from the backend response.
 * Accepts either a string message or an object with error/message fields.
 */
function parseBackendError(data: unknown, statusCode: number): TransportError {
  // Extract message from either string or object
  let message: string;
  if (typeof data === "string") {
    message = data;
  } else if (data && typeof data === "object") {
    const errorData = data as { error?: string; message?: string; errorMessage?: string };
    message = errorData.errorMessage || errorData.error || errorData.message || "Unknown error";
  } else {
    message = "Unknown error";
  }

  // Authentication errors
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    message.toLowerCase().includes("authentication") ||
    message.toLowerCase().includes("invalid api key") ||
    message.toLowerCase().includes("api key is revoked")
  ) {
    return {
      type: "auth_failed",
      message: "Authentication failed",
      actionable:
        "Your API key may be invalid or revoked. " +
        "Please verify your API key in the dashboard and update your CLI config with:\n" +
        "  tokenusage config <deployment-url> <new-api-key>",
    };
  }

  // Validation errors
  if (statusCode === 400 || message.toLowerCase().includes("validation")) {
    return {
      type: "validation_failed",
      message: "Validation failed",
      actionable: message,
    };
  }

  // Server errors
  if (statusCode >= 500) {
    return {
      type: "server_error",
      message: "Server error",
      actionable:
        "The backend encountered an error. Please try again later. " +
        "If the problem persists, check the Convex dashboard for issues.",
    };
  }

  return {
    type: "unknown",
    message,
    actionable: message,
  };
}

/**
 * Check if the backend is reachable.
 * Uses a simple health check endpoint if available.
 */
export async function checkBackendHealth(
  deploymentUrl: string
): Promise<boolean> {
  const baseUrl = normalizeDeploymentUrl(deploymentUrl);
  
  // Try to hit the deployment URL
  // Convex deployments respond to GET requests at the root
  try {
    const response = await fetch(baseUrl, {
      method: "GET",
    });
    return response.ok || response.status === 404; // 404 is okay, means deployment exists
  } catch {
    return false;
  }
}

/**
 * Format an ingestion response for display.
 */
export function formatIngestionResponse(response: IngestionResponse): string {
  const lines: string[] = [];

  if (response.success) {
    lines.push("Ingestion successful!");
  } else {
    lines.push("Ingestion failed!");
    if (response.error) {
      lines.push(`Error: ${response.error}`);
    }
  }

  lines.push("");
  lines.push(`  Processed: ${response.processed}`);
  lines.push(`  Skipped (duplicates): ${response.skipped}`);
  lines.push(`  Failed: ${response.failed}`);
  
  if (response.runId) {
    lines.push(`  Run ID: ${response.runId}`);
  }

  // Show per-session results if available
  if (response.results && response.results.length > 0) {
    lines.push("");
    lines.push("Session results:");
    
    for (const result of response.results.slice(0, 10)) {
      const status = result.status === "processed" ? "✓" :
                     result.status === "skipped" ? "○" : "✗";
      const reason = result.reason ? ` (${result.reason})` : "";
      lines.push(`  ${status} ${result.sourceSessionId.substring(0, 20)}...${reason}`);
    }
    
    if (response.results.length > 10) {
      lines.push(`  ... and ${response.results.length - 10} more`);
    }
  }

  return lines.join("\n");
}
