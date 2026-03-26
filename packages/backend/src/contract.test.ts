/**
 * Tests for the normalized ingestion contract validation.
 * 
 * Covers:
 * - Valid payload acceptance
 * - Invalid payload rejection with actionable errors
 * - Edge cases and boundary conditions
 * - API key redaction for auth failure paths
 */

import { describe, test, expect } from "bun:test";
import {
  normalizedSessionPayloadSchema,
  ingestionRequestSchema,
  validateSessionPayload,
  validateIngestionRequest,
  formatValidationErrors,
  sanitizeRawMetadata,
  getRedactedKeyPrefix,
  type NormalizedSessionPayload,
} from "./contract";

// ============================================================================
// API Key Redaction Tests
// ============================================================================

/**
 * Tests for API key redaction in auth failure paths.
 * 
 * These tests verify that short invalid API keys are properly redacted
 * when creating debug-safe ingestion run records. This prevents leaking
 * the full submitted secret when the key is shorter than the prefix length.
 * 
 * CRITICAL: These tests import and exercise the REAL production helper from
 * `../src/contract.ts`, which is also used by the backend ingestion action.
 * This ensures the test proves the actual production code path keeps short
 * invalid API keys redacted.
 */
describe("API key redaction for auth failures", () => {
  test("returns full prefix for keys >= 8 characters", () => {
    const key = "tu_live_abc12345";
    const result = getRedactedKeyPrefix(key);
    
    expect(result).toBe("tu_live_");
    expect(result.length).toBe(8);
  });

  test("returns placeholder for keys with exactly 7 characters", () => {
    const key = "tu_live";
    const result = getRedactedKeyPrefix(key);
    
    expect(result).toBe("[short-key-redacted]");
    expect(result).not.toBe(key);
  });

  test("returns placeholder for keys with exactly 1 character", () => {
    const key = "x";
    const result = getRedactedKeyPrefix(key);
    
    expect(result).toBe("[short-key-redacted]");
    expect(result).not.toBe(key);
  });

  test("returns placeholder for empty string", () => {
    const key = "";
    const result = getRedactedKeyPrefix(key);
    
    expect(result).toBe("[short-key-redacted]");
    expect(result).not.toBe(key);
  });

  test("returns placeholder for 5-character keys", () => {
    const key = "sk_123";
    const result = getRedactedKeyPrefix(key);
    
    expect(result).toBe("[short-key-redacted]");
    expect(result).not.toBe(key);
  });

  test("returns full prefix for exactly 8-character keys", () => {
    const key = "sk_12345";
    const result = getRedactedKeyPrefix(key);
    
    expect(result).toBe("sk_12345");
    expect(result.length).toBe(8);
  });

  test("returns placeholder for various short key formats", () => {
    const shortKeys = [
      "a",
      "ab",
      "abc",
      "abcd",
      "abcde",
      "abcdef",
      "abcdefg",
    ];
    
    for (const key of shortKeys) {
      const result = getRedactedKeyPrefix(key);
      expect(result).toBe("[short-key-redacted]");
      expect(result).not.toBe(key);
      // Verify the result doesn't equal the original key
      // (we can't check substring since placeholder may contain letters from the key)
    }
  });

  test("returns full prefix for various long key formats", () => {
    const longKeys = [
      "tu_live_1234567890",
      "sk_test_123456789",
      "api_key_very_long_value_here",
      "tk_live_abc123def456ghi789jkl012",
    ];
    
    for (const key of longKeys) {
      const result = getRedactedKeyPrefix(key);
      expect(result).toBe(key.substring(0, 8));
      expect(result.length).toBe(8);
    }
  });

  test("redaction ensures no original secret in stored debug info", () => {
    // This test verifies that the redaction logic properly prevents
    // the original short key from being stored in debug metadata
    const testKeys = ["x", "ab", "abc", "1234", "short"];
    
    for (const key of testKeys) {
      const result = getRedactedKeyPrefix(key);
      
      // The redacted result should:
      // 1. Not equal the original key
      expect(result).not.toBe(key);
      
      // 2. Be the consistent placeholder for short keys
      const expectedResult = "[short-key-redacted]";
      expect(result).toBe(expectedResult);
      
      // 3. The placeholder clearly indicates redaction happened
      expect(result).toContain("redacted");
    }
  });
});

// ============================================================================
// Valid Payload Tests
// ============================================================================

describe("normalizedSessionPayloadSchema - valid payloads", () => {
  test("accepts minimal valid payload with required fields only", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: Date.now(),
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.sourceApp).toBe("claude-code");
      expect(result.data.sourceSessionId).toBe("session-123");
    }
  });

  test("accepts fully populated valid payload", () => {
    const payload: NormalizedSessionPayload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-456",
      sourcePath: "/path/to/session.json",
      capturedAt: Date.now(),
      sessionStartedAt: Date.now() - 3600000,
      sessionEndedAt: Date.now(),
      model: "claude-sonnet-4-20250514",
      provider: "anthropic",
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 200,
      cacheWriteTokens: 100,
      reasoningTokens: 50,
      totalTokens: 1850,
      estimatedCostUsd: 0.015,
      rawMetadata: { version: "1.0" },
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });

  test("accepts all source app types", () => {
    const sourceApps = ["claude-code", "codex", "factory-droid", "opencode"] as const;

    for (const sourceApp of sourceApps) {
      const payload = {
        sourceApp,
        sourceSessionId: "session-test",
        capturedAt: Date.now(),
      };

      const result = normalizedSessionPayloadSchema.safeParse(payload);
      expect(result.success).toBe(true);
    }
  });

  test("accepts all provider types", () => {
    const providers = ["openai", "anthropic", "unknown"] as const;

    for (const provider of providers) {
      const payload = {
        sourceApp: "claude-code",
        sourceSessionId: "session-test",
        capturedAt: Date.now(),
        provider,
      };

      const result = normalizedSessionPayloadSchema.safeParse(payload);
      expect(result.success).toBe(true);
    }
  });
});

// ============================================================================
// Invalid Payload Tests - Required Fields
// ============================================================================

describe("normalizedSessionPayloadSchema - missing required fields", () => {
  test("rejects payload missing sourceApp", () => {
    const payload = {
      sourceSessionId: "session-123",
      capturedAt: Date.now(),
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
    if (!result.success) {
      const fieldErrors = result.error.issues.map(i => i.path.join("."));
      expect(fieldErrors).toContain("sourceApp");
    }
  });

  test("rejects payload missing sourceSessionId", () => {
    const payload = {
      sourceApp: "claude-code",
      capturedAt: Date.now(),
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
    if (!result.success) {
      const fieldErrors = result.error.issues.map(i => i.path.join("."));
      expect(fieldErrors).toContain("sourceSessionId");
    }
  });

  test("rejects payload missing capturedAt", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });

  test("rejects empty sourceSessionId", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "",
      capturedAt: Date.now(),
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map(i => i.message);
      expect(messages.some(m => m.includes("sourceSessionId"))).toBe(true);
    }
  });
});

// ============================================================================
// Invalid Payload Tests - Invalid Values
// ============================================================================

describe("normalizedSessionPayloadSchema - invalid values", () => {
  test("rejects invalid sourceApp", () => {
    const payload = {
      sourceApp: "invalid-app",
      sourceSessionId: "session-123",
      capturedAt: Date.now(),
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map(i => i.message.toLowerCase());
      expect(messages.some(m => m.includes("invalid") || m.includes("expected"))).toBe(true);
    }
  });

  test("rejects invalid provider", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: Date.now(),
      provider: "google",
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });

  test("rejects negative token counts", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: Date.now(),
      inputTokens: -100,
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });

  test("rejects negative estimated cost", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: Date.now(),
      estimatedCostUsd: -0.01,
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });

  test("rejects non-integer token counts", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: Date.now(),
      inputTokens: 100.5,
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });

  test("rejects negative timestamp", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: -1,
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });
});

// ============================================================================
// Timestamp Validation Tests
// ============================================================================

describe("normalizedSessionPayloadSchema - timestamp validation", () => {
  test("rejects sessionStartedAt after sessionEndedAt", () => {
    const now = Date.now();
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: now,
      sessionStartedAt: now + 1000, // Started after it ended
      sessionEndedAt: now,
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map(i => i.message.toLowerCase());
      expect(messages.some(m => m.includes("sessionstartedat") || m.includes("ended"))).toBe(true);
    }
  });

  test("accepts sessionStartedAt equal to sessionEndedAt", () => {
    const now = Date.now();
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: now,
      sessionStartedAt: now,
      sessionEndedAt: now,
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });

  test("accepts sessionStartedAt before sessionEndedAt", () => {
    const now = Date.now();
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: now,
      sessionStartedAt: now - 1000,
      sessionEndedAt: now,
    };

    const result = normalizedSessionPayloadSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });
});

// ============================================================================
// Ingestion Request Validation Tests
// ============================================================================

describe("ingestionRequestSchema", () => {
  test("accepts request with one or more sessions", () => {
    const request = {
      sessions: [
        {
          sourceApp: "claude-code",
          sourceSessionId: "session-1",
          capturedAt: Date.now(),
        },
      ],
    };

    const result = ingestionRequestSchema.safeParse(request);
    expect(result.success).toBe(true);
  });

  test("rejects empty sessions array", () => {
    const request = {
      sessions: [],
    };

    const result = ingestionRequestSchema.safeParse(request);
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map(i => i.message.toLowerCase());
      expect(messages.some(m => m.includes("at least one") || m.includes("session"))).toBe(true);
    }
  });

  test("rejects missing sessions field", () => {
    const request = {};

    const result = ingestionRequestSchema.safeParse(request);
    expect(result.success).toBe(false);
  });
});

// ============================================================================
// Validation Helper Tests
// ============================================================================

describe("validateSessionPayload", () => {
  test("returns success with data for valid payload", () => {
    const payload = {
      sourceApp: "claude-code",
      sourceSessionId: "session-123",
      capturedAt: Date.now(),
    };

    const result = validateSessionPayload(payload);
    expect(result.success).toBe(true);
    expect(result.data).toBeDefined();
    expect(result.errors).toHaveLength(0);
  });

  test("returns failure with actionable errors for invalid payload", () => {
    const payload = {
      sourceApp: "invalid",
      capturedAt: -1,
    };

    const result = validateSessionPayload(payload);
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(result.errors.length).toBeGreaterThan(0);
    
    // Each error should have actionable information
    for (const error of result.errors) {
      expect(error.field).toBeDefined();
      expect(error.message).toBeDefined();
      expect(error.code).toBeDefined();
    }
  });
});

describe("validateIngestionRequest", () => {
  test("returns success for valid request", () => {
    const request = {
      sessions: [
        {
          sourceApp: "claude-code",
          sourceSessionId: "session-1",
          capturedAt: Date.now(),
        },
      ],
    };

    const result = validateIngestionRequest(request);
    expect(result.success).toBe(true);
    expect(result.data).toBeDefined();
  });

  test("returns failure with actionable errors for invalid request", () => {
    const request = {
      sessions: [],
    };

    const result = validateIngestionRequest(request);
    expect(result.success).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

describe("formatValidationErrors", () => {
  test("formats single error clearly", () => {
    const errors = [
      { field: "sourceApp", message: "Invalid enum value", code: "invalid_value" as const },
    ];

    const formatted = formatValidationErrors(errors);
    expect(formatted).toContain("sourceApp");
    expect(formatted).toContain("Invalid enum value");
  });

  test("formats multiple errors as list", () => {
    const errors = [
      { field: "sourceApp", message: "Required", code: "required" as const },
      { field: "capturedAt", message: "Must be positive", code: "invalid_value" as const },
    ];

    const formatted = formatValidationErrors(errors);
    expect(formatted).toContain("Validation errors:");
    expect(formatted).toContain("sourceApp");
    expect(formatted).toContain("capturedAt");
  });

  test("handles empty errors array", () => {
    const formatted = formatValidationErrors([]);
    expect(formatted).toBe("Validation failed");
  });
});

// ============================================================================
// Sanitization Tests
// ============================================================================

describe("sanitizeRawMetadata", () => {
  test("returns undefined for undefined input", () => {
    const result = sanitizeRawMetadata(undefined);
    expect(result).toBeUndefined();
  });

  test("preserves safe fields", () => {
    const metadata = {
      version: "1.0",
      model: "claude-sonnet-4-20250514",
      timestamp: 1234567890,
    };

    const result = sanitizeRawMetadata(metadata);
    expect(result).toEqual(metadata);
  });

  test("redacts sensitive field names", () => {
    const metadata = {
      apiKey: "sk-12345",
      secret: "my-secret",
      token: "auth-token",
      password: "user-password",
      credential: "user-cred",
      auth: "auth-value",
    };

    const result = sanitizeRawMetadata(metadata);
    
    expect(result?.apiKey).toBe("[REDACTED]");
    expect(result?.secret).toBe("[REDACTED]");
    expect(result?.token).toBe("[REDACTED]");
    expect(result?.password).toBe("[REDACTED]");
    expect(result?.credential).toBe("[REDACTED]");
    expect(result?.auth).toBe("[REDACTED]");
  });

  test("redacts case-insensitive sensitive field names", () => {
    const metadata = {
      API_KEY: "sk-12345",
      ApiSecret: "my-secret",
      api_token: "auth-token",
    };

    const result = sanitizeRawMetadata(metadata);
    
    expect(result?.API_KEY).toBe("[REDACTED]");
    expect(result?.ApiSecret).toBe("[REDACTED]");
    expect(result?.api_token).toBe("[REDACTED]");
  });

  test("truncates very long strings", () => {
    const longString = "x".repeat(2000);
    const metadata = {
      prompt: longString,
    };

    const result = sanitizeRawMetadata(metadata);
    
    expect(result?.prompt).toHaveLength(1000 + "...[truncated]".length);
    expect(result?.prompt).toContain("[truncated]");
  });

  test("recursively sanitizes nested objects", () => {
    const metadata = {
      nested: {
        apiKey: "nested-secret",
        safe: "safe-value",
      },
    };

    const result = sanitizeRawMetadata(metadata);
    
    expect(result?.nested?.apiKey).toBe("[REDACTED]");
    expect(result?.nested?.safe).toBe("safe-value");
  });

  test("preserves non-string values", () => {
    const metadata = {
      count: 42,
      enabled: true,
      items: [1, 2, 3],
    };

    const result = sanitizeRawMetadata(metadata);
    
    expect(result?.count).toBe(42);
    expect(result?.enabled).toBe(true);
    expect(result?.items).toEqual([1, 2, 3]);
  });

  // ========================================================================
  // Array Sanitization Tests (regression tests for nested array handling)
  // ========================================================================

  describe("array sanitization", () => {
    test("truncates long strings within arrays", () => {
      const longString = "x".repeat(2000);
      const metadata = {
        prompts: [longString, "short string"],
      };

      const result = sanitizeRawMetadata(metadata);
      
      const prompts = result?.prompts as string[];
      expect(prompts[0]).toHaveLength(1000 + "...[truncated]".length);
      expect(prompts[0]).toContain("[truncated]");
      expect(prompts[1]).toBe("short string");
    });

    test("sanitizes objects with sensitive fields inside arrays", () => {
      const metadata = {
        entries: [
          { apiKey: "sk-12345", safe: "value1" },
          { secret: "my-secret", data: "value2" },
        ],
      };

      const result = sanitizeRawMetadata(metadata);
      
      const entries = result?.entries as Array<Record<string, unknown>>;
      expect(entries[0]?.apiKey).toBe("[REDACTED]");
      expect(entries[0]?.safe).toBe("value1");
      expect(entries[1]?.secret).toBe("[REDACTED]");
      expect(entries[1]?.data).toBe("value2");
    });

    test("recursively sanitizes nested arrays", () => {
      const longString = "x".repeat(2000);
      const metadata = {
        nestedArrays: [
          ["short", longString],
          [{ apiKey: "nested-secret" }, "safe-value"],
        ],
      };

      const result = sanitizeRawMetadata(metadata);
      
      const nestedArrays = result?.nestedArrays as unknown[][];
      // First nested array
      expect(nestedArrays[0]?.[0]).toBe("short");
      expect(nestedArrays[0]?.[1]).toContain("[truncated]");
      // Second nested array
      const secondObj = nestedArrays[1]?.[0] as Record<string, unknown>;
      expect(secondObj?.apiKey).toBe("[REDACTED]");
      expect(nestedArrays[1]?.[1]).toBe("safe-value");
    });

    test("handles deeply nested array structures", () => {
      const metadata = {
        deep: [
          [
            [
              { password: "deeply-nested-secret", safe: "ok" },
            ],
          ],
        ],
      };

      const result = sanitizeRawMetadata(metadata);
      
      const deep = result?.deep as unknown[][][];
      const deepObj = deep[0]?.[0]?.[0] as Record<string, unknown>;
      expect(deepObj?.password).toBe("[REDACTED]");
      expect(deepObj?.safe).toBe("ok");
    });

    test("preserves non-string primitives in arrays", () => {
      const metadata = {
        mixed: [42, true, null, undefined, { nested: "object" }],
      };

      const result = sanitizeRawMetadata(metadata);
      
      const mixed = result?.mixed as unknown[];
      expect(mixed[0]).toBe(42);
      expect(mixed[1]).toBe(true);
      expect(mixed[2]).toBe(null);
      expect(mixed[3]).toBe(undefined);
      expect((mixed[4] as Record<string, unknown>)?.nested).toBe("object");
    });

    test("sanitizes all sensitive field patterns in array objects", () => {
      const metadata = {
        // Use "entries" instead of "credentials" because "credential" is a sensitive pattern itself
        entries: [
          { api_key: "value1" },
          { APIKEY: "value2" },
          { token: "value3" },
          { authToken: "value4" },
          { credential: "value5" },
        ],
      };

      const result = sanitizeRawMetadata(metadata);
      
      const entries = result?.entries as Array<Record<string, unknown>>;
      expect(entries[0]?.api_key).toBe("[REDACTED]");
      expect(entries[1]?.APIKEY).toBe("[REDACTED]");
      expect(entries[2]?.token).toBe("[REDACTED]");
      expect(entries[3]?.authToken).toBe("[REDACTED]");
      expect(entries[4]?.credential).toBe("[REDACTED]");
    });

    test("handles empty arrays", () => {
      const metadata = {
        emptyArray: [],
      };

      const result = sanitizeRawMetadata(metadata);
      
      expect(result?.emptyArray).toEqual([]);
    });
  });
});

// ============================================================================
// Edge Cases for Actionable Error Messages
// ============================================================================

/**
 * These tests cover edge cases that would previously have been rejected by
 * Convex argument validators with generic type errors. With the permissive
 * Convex validators (v.any()), these cases now reach our Zod validation layer
 * and produce actionable error messages.
 */
describe("actionable error messages for malformed payloads", () => {
  describe("completely malformed sessions", () => {
    test("rejects sessions as non-array with actionable error", () => {
      const request = {
        sessions: "not-an-array",
      };

      const result = ingestionRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
      if (!result.success) {
        // Should have actionable message about expecting an array
        const messages = result.error.issues.map(i => i.message.toLowerCase());
        expect(messages.some(m => m.includes("array") || m.includes("expected"))).toBe(true);
      }
    });

    test("rejects sessions as null with actionable error", () => {
      const request = {
        sessions: null,
      };

      const result = ingestionRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
    });

    test("rejects sessions with completely wrong types", () => {
      const request = {
        sessions: [
          {
            sourceApp: 123, // Should be string
            sourceSessionId: {}, // Should be string
            capturedAt: "not-a-number", // Should be number
          },
        ],
      };

      const result = ingestionRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
      if (!result.success) {
        // Should have multiple actionable errors
        expect(result.error.issues.length).toBeGreaterThan(0);
        
        // Each error should identify the problematic field
        const fields = result.error.issues.map(i => i.path.join("."));
        expect(fields.some(f => f.includes("sourceApp"))).toBe(true);
      }
    });
  });

  describe("partially valid sessions", () => {
    test("identifies all missing required fields in single error report", () => {
      const request = {
        sessions: [
          {
            // Missing all required fields
          },
        ],
      };

      const result = ingestionRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
      if (!result.success) {
        const fields = result.error.issues.map(i => i.path.join("."));
        expect(fields).toContain("sessions.0.sourceApp");
        expect(fields).toContain("sessions.0.sourceSessionId");
        expect(fields).toContain("sessions.0.capturedAt");
      }
    });

    test("validates each session independently in batch", () => {
      const request = {
        sessions: [
          {
            sourceApp: "claude-code",
            sourceSessionId: "valid-session",
            capturedAt: Date.now(),
          },
          {
            sourceApp: "invalid-app", // Invalid enum value
            sourceSessionId: "invalid-session",
            capturedAt: Date.now(),
          },
        ],
      };

      const result = ingestionRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
      if (!result.success) {
        // Should identify the problem in the second session
        const paths = result.error.issues.map(i => i.path.join("."));
        expect(paths.some(p => p.includes("sessions.1"))).toBe(true);
      }
    });
  });

  describe("type coercion attempts", () => {
    test("rejects string numbers where integers expected", () => {
      const request = {
        sessions: [
          {
            sourceApp: "claude-code",
            sourceSessionId: "session-1",
            capturedAt: Date.now(),
            inputTokens: "1000", // String instead of number
          },
        ],
      };

      const result = ingestionRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
    });

    test("rejects floating point where integers expected", () => {
      const request = {
        sessions: [
          {
            sourceApp: "claude-code",
            sourceSessionId: "session-1",
            capturedAt: Date.now(),
            inputTokens: 1000.5, // Float instead of integer
          },
        ],
      };

      const result = ingestionRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
    });
  });

  describe("validateIngestionRequest with malformed input", () => {
    test("returns actionable errors for completely malformed sessions", () => {
      const result = validateIngestionRequest({
        sessions: "totally wrong",
      });

      expect(result.success).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      
      // Each error should be actionable
      for (const error of result.errors) {
        expect(error.field).toBeDefined();
        expect(error.message).toBeDefined();
        expect(typeof error.message).toBe("string");
        expect(error.message.length).toBeGreaterThan(0);
      }
    });

    test("provides field path for nested errors", () => {
      const result = validateIngestionRequest({
        sessions: [
          {
            sourceApp: "claude-code",
            sourceSessionId: "test",
            capturedAt: Date.now(),
            rawMetadata: {
              nested: {
                deeply: {
                  apiKey: "should-be-redacted-later",
                },
              },
            },
          },
        ],
      });

      // This should pass validation (redaction happens later)
      expect(result.success).toBe(true);
    });
  });
});
