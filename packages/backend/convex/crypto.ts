/**
 * Cryptographic utilities for API key handling.
 * 
 * Uses Web Crypto API (available in Convex runtime).
 */

/**
 * Generate a cryptographically secure random string.
 * @param length - Number of bytes to generate (output will be hex-encoded, so 2x length)
 * @returns Hex-encoded random string
 */
export async function generateRandomBytes(length: number): Promise<string> {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Hash a string using SHA-256.
 * @param input - String to hash
 * @returns Hex-encoded hash
 */
export async function hashSha256(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = new Uint8Array(hashBuffer);
  return Array.from(hashArray)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * API key format configuration.
 */
const API_KEY_PREFIX = "tu_live";
const API_KEY_RANDOM_LENGTH = 32; // 32 bytes = 64 hex chars

/**
 * Generate a new API key with the format: tu_live_<random_hex>
 * @returns The full API key secret (shown only once at creation)
 */
export async function generateApiKeySecret(): Promise<string> {
  const randomPart = await generateRandomBytes(API_KEY_RANDOM_LENGTH);
  return `${API_KEY_PREFIX}_${randomPart}`;
}

/**
 * Extract the display prefix from a full API key.
 * Shows first 12 characters of the random part for identification.
 * @param secret - Full API key secret
 * @returns Display prefix (e.g., "tu_live_abc123...")
 */
export function extractKeyPrefix(secret: string): string {
  // Format: tu_live_<64 hex chars>
  // Return: tu_live_<first 12 chars>...
  const prefixLength = API_KEY_PREFIX.length + 1; // +1 for underscore
  const displayLength = 12;
  
  if (secret.length < prefixLength + displayLength) {
    return secret + "...";
  }
  
  return `${secret.substring(0, prefixLength + displayLength)}...`;
}

/**
 * Hash an API key for secure storage.
 * @param secret - Full API key secret
 * @returns SHA-256 hash (hex-encoded)
 */
export async function hashApiKey(secret: string): Promise<string> {
  return hashSha256(secret);
}
