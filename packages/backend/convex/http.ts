/**
 * HTTP Action ingestion surface for CLI.
 * 
 * This file exposes a stable POST route for CLI ingestion on the deployment's
 * .convex.site domain. The route reuses existing auth, validation, audit, and
 * deduplication logic from ingestion.ts.
 * 
 * Route: POST /ingest
 * 
 * Request body:
 * {
 *   "apiSecret": "tu_live_xxx",
 *   "sessions": [{ normalized session payload }, ...]
 * }
 * 
 * Response: IngestionResponse with processed/skipped/failed counts
 */

import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { hashApiKey } from "./crypto";
import {
  type IngestionResponse,
  type SessionProcessResult,
  validateIngestionRequest,
  formatValidationErrors,
  getRedactedKeyPrefix,
} from "../src/contract";

const http = httpRouter();

/**
 * HTTP Action for normalized usage ingestion.
 * 
 * This is the canonical public ingestion path for the CLI.
 * It:
 * 1. Accepts JSON request body with apiSecret and sessions
 * 2. Routes through the existing ingestion logic:
 *    - API key authentication (via internal query)
 *    - Payload validation (Zod)
 *    - Ownership derivation from API key
 *    - Deduplication at persistence layer
 *    - Ingestion run tracking for audit/debug
 * 
 * The response is a stable JSON shape suitable for CLI transport.
 */
const httpIngestHandler = httpAction(async (ctx, request): Promise<Response> => {
  // Set CORS headers to allow cross-origin requests from CLI
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };

  // Handle preflight requests
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  // Only accept POST requests
  if (request.method !== "POST") {
    return new Response(
      JSON.stringify({
        success: false,
        error: "Method not allowed. Use POST for ingestion.",
      }),
      {
        status: 405,
        headers: {
          "Content-Type": "application/json",
          ...corsHeaders,
        },
      }
    );
  }

  try {
    // Parse request body
    let body: unknown;
    const contentType = request.headers.get("content-type") || "";
    
    if (contentType.includes("application/json")) {
      body = await request.json();
    } else {
      // Try to parse anyway (CLI might not set content-type)
      const text = await request.text();
      try {
        body = JSON.parse(text);
      } catch {
        return new Response(
          JSON.stringify({
            success: false,
            error: "Invalid JSON body. Expected { apiSecret: string, sessions: array }",
          }),
          {
            status: 400,
            headers: {
              "Content-Type": "application/json",
              ...corsHeaders,
            },
          }
        );
      }
    }

    // Validate request structure
    if (!body || typeof body !== "object") {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Invalid request body. Expected { apiSecret: string, sessions: array }",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            ...corsHeaders,
          },
        }
      );
    }

    const bodyObj = body as Record<string, unknown>;
    const apiSecret = bodyObj.apiSecret;
    const sessions = bodyObj.sessions;

    // Validate required fields
    if (typeof apiSecret !== "string" || apiSecret.length === 0) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Missing or invalid 'apiSecret' field. Expected a non-empty string.",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            ...corsHeaders,
          },
        }
      );
    }

    if (!Array.isArray(sessions)) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Missing or invalid 'sessions' field. Expected an array of session payloads.",
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            ...corsHeaders,
          },
        }
      );
    }

    // Step 1: Authenticate with API key to derive user context
    const secretHash = await hashApiKey(apiSecret);
    
    // Look up the API key (even if revoked, for failed run recording)
    const keyLookupResult = await ctx.runQuery(
      internal.ingestion.lookupApiKeyForAuth,
      { secretHash }
    );
    
    // If key not found at all, we cannot record a failed run with user context
    if (!keyLookupResult.found) {
      // Use shared helper to get debug-safe key prefix
      const keyPrefix = getRedactedKeyPrefix(apiSecret);
      
      // Create a failed run record without user/key context
      await ctx.runMutation(
        internal.ingestion.createFailedAuthRunWithoutContext,
        {
          keyPrefix,
          sourceApp: inferSourceApp(sessions),
          errorMessage: "Authentication failed: Invalid API key. " +
                       "Please verify your API key is correct.",
        }
      );
      
      return new Response(
        JSON.stringify({
          success: false,
          processed: 0,
          skipped: 0,
          failed: 0,
          runId: "",
          results: [],
          error: "Authentication failed: Invalid API key. " +
                 "Please verify your API key is correct.",
        }),
        {
          status: 401,
          headers: {
            "Content-Type": "application/json",
            ...corsHeaders,
          },
        }
      );
    }
    
    const { userId, apiKeyId, keyStatus } = keyLookupResult;
    
    // If key is revoked, record failed attempt and return error
    if (keyStatus !== "active") {
      await ctx.runMutation(
        internal.ingestion.createFailedIngestionRun,
        {
          userId,
          apiKeyId,
          sourceApp: "claude-code", // Default for failed auth
          sessionsProcessed: 0,
          sessionsSkipped: 0,
          eventsProcessed: 0,
          errorMessage: `Authentication failed: API key is ${keyStatus}. ` +
                       "Please use an active API key.",
        }
      );
      
      return new Response(
        JSON.stringify({
          success: false,
          processed: 0,
          skipped: 0,
          failed: 0,
          runId: "",
          results: [],
          error: `Authentication failed: API key is ${keyStatus}. ` +
                 "Please use an active API key.",
        }),
        {
          status: 401,
          headers: {
            "Content-Type": "application/json",
            ...corsHeaders,
          },
        }
      );
    }
    
    // Step 2: Validate payload structure using Zod
    const validation = validateIngestionRequest({ sessions });
    
    if (!validation.success) {
      const errorMessage = formatValidationErrors(validation.errors);
      const sourceApp = inferSourceApp(sessions);
      
      // Record failed validation attempt
      await ctx.runMutation(
        internal.ingestion.createFailedIngestionRun,
        {
          userId,
          apiKeyId,
          sourceApp,
          sessionsProcessed: 0,
          sessionsSkipped: 0,
          eventsProcessed: 0,
          errorMessage,
          debugInfo: {
            validationErrors: validation.errors,
            sessionCount: Array.isArray(sessions) ? sessions.length : 0,
          },
        }
      );
      
      return new Response(
        JSON.stringify({
          success: false,
          processed: 0,
          skipped: 0,
          failed: Array.isArray(sessions) ? sessions.length : 0,
          runId: "",
          results: [],
          error: errorMessage,
        }),
        {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            ...corsHeaders,
          },
        }
      );
    }
    
    // At this point, validation.success is true and validation.data is defined
    const validatedSessions = validation.data!.sessions;
    
    // Step 3: Process ingestion with ownership derived from API key
    const result = await ctx.runMutation(
      internal.ingestion.ingestSessionsAuthenticated,
      {
        userId,
        apiKeyId,
        sessions: validatedSessions,
        sourceApp: validatedSessions[0]?.sourceApp || "claude-code",
      }
    );
    
    // Build results array
    const results: SessionProcessResult[] = validatedSessions.map((session) => {
      const wasProcessed = result.processedSessionIds?.includes(session.sourceSessionId);
      return {
        sourceSessionId: session.sourceSessionId,
        status: wasProcessed ? "processed" : "skipped",
        reason: wasProcessed ? undefined : "Duplicate session already exists",
      };
    });
    
    const response: IngestionResponse = {
      success: true,
      processed: result.processed,
      skipped: result.skipped,
      failed: 0,
      runId: result.runId,
      results,
    };

    // Return the result with CORS headers
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        ...corsHeaders,
      },
    });
  } catch (error) {
    // Handle unexpected errors
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    
    console.error("HTTP ingestion error:", errorMessage);
    
    return new Response(
      JSON.stringify({
        success: false,
        error: `Internal server error: ${errorMessage}`,
      }),
      {
        status: 500,
        headers: {
          "Content-Type": "application/json",
          ...corsHeaders,
        },
      }
    );
  }
});

/**
 * Infer source app from session data for failed run recording.
 * Returns a default if sessions are malformed or empty.
 */
function inferSourceApp(sessions: unknown): "claude-code" | "codex" | "factory-droid" | "opencode" | "kilo" {
  if (Array.isArray(sessions) && sessions.length > 0) {
    const first = sessions[0];
    if (first && typeof first === "object" && "sourceApp" in first) {
      const app = first.sourceApp;
      if (app === "claude-code" || app === "codex" || app === "factory-droid" || app === "opencode" || app === "kilo") {
        return app;
      }
    }
  }
  return "claude-code";
}

// Register the HTTP action route
http.route({
  path: "/ingest",
  method: "POST",
  handler: httpIngestHandler,
});

// Convex expects the router to be the default export of `convex/http.js`.
export default http;
