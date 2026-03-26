/**
 * Model pricing from models.dev API.
 *
 * Fetches per-model token pricing from https://models.dev/api.json
 * and provides cost calculation based on token counts.
 *
 * Pricing is cached in-memory with a configurable TTL.
 */

// ============================================================================
// Types
// ============================================================================

export interface ModelCost {
  /** Cost per million input tokens (USD) */
  input: number;
  /** Cost per million output tokens (USD) */
  output: number;
  /** Cost per million cache read tokens (USD) */
  cache_read?: number;
  /** Cost per million cache write tokens (USD) */
  cache_write?: number;
  /** Tiered pricing when context exceeds 200k tokens */
  context_over_200k?: {
    input: number;
    output: number;
    cache_read?: number;
    cache_write?: number;
  };
  /** Cost per million reasoning tokens (USD) */
  reasoning?: number;
}

interface ModelsDevModel {
  id: string;
  name: string;
  family: string;
  cost: ModelCost;
  limit?: {
    context?: number;
    output?: number;
  };
  [key: string]: unknown;
}

interface ModelsDevProvider {
  id: string;
  name: string;
  api?: string;
  models: Record<string, ModelsDevModel>;
}

export type ModelsDevResponse = Record<string, ModelsDevProvider>;

export interface TokenCountsForCost {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
}

export interface CostBreakdown {
  inputCost: number;
  outputCost: number;
  cacheReadCost: number;
  cacheWriteCost: number;
  reasoningCost: number;
  totalCost: number;
  matchedModel: string | null;
  matchedProvider: string | null;
  /** Whether tiered (>200k) pricing was applied */
  isTiered: boolean;
}

// ============================================================================
// Constants
// ============================================================================

const MODELS_DEV_URL = "https://models.dev/api.json";
const MILLION = 1_000_000;
const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// ============================================================================
// Pricing Fetcher
// ============================================================================

let cachedPricing: ModelsDevResponse | null = null;
let cacheTimestamp: number | null = null;

/**
 * Fetch pricing data from models.dev API.
 * Results are cached in-memory with a TTL.
 */
export async function fetchPricing(
  options?: { force?: boolean; ttlMs?: number }
): Promise<ModelsDevResponse> {
  const ttl = options?.ttlMs ?? DEFAULT_CACHE_TTL_MS;

  if (!options?.force && cachedPricing && cacheTimestamp) {
    if (Date.now() - cacheTimestamp < ttl) {
      return cachedPricing;
    }
  }

  const response = await fetch(MODELS_DEV_URL);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch models.dev pricing: ${response.status} ${response.statusText}`
    );
  }

  const data = (await response.json()) as ModelsDevResponse;
  cachedPricing = data;
  cacheTimestamp = Date.now();

  return data;
}

/**
 * Clear the in-memory pricing cache.
 */
export function clearPricingCache(): void {
  cachedPricing = null;
  cacheTimestamp = null;
}

// ============================================================================
// Model Matching
// ============================================================================

/**
 * Normalize a model name for matching.
 * Strips provider prefixes, version suffixes, and normalizes separators.
 */
function normalizeModelName(name: string): string {
  return name
    .toLowerCase()
    .replace(/^(anthropic|openai|google|meta|mistral|azure)\//, "")
    .replace(/^(claude-|gpt-|gemini-|llama-|mistral-)/, "$1")
    .replace(/-\d{8}$/, "") // strip date suffixes like -20241022
    .replace(/-\d{4}-\d{2}-\d{2}$/, "") // strip date suffixes like -2024-10-22
    .replace(/@\d{8}$/, "") // strip @date suffixes
    .replace(/[:/]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Build a lookup index from models.dev data for fast model resolution.
 * Maps normalized model names to { providerId, modelId, cost }.
 */
interface ModelLookupEntry {
  providerId: string;
  modelId: string;
  cost: ModelCost;
}

let cachedLookupIndex: Map<string, ModelLookupEntry> | null = null;

/**
 * Providers that should be preferred when multiple providers have the same model.
 * Canonical providers are checked first during lookup.
 */
const CANONICAL_PROVIDERS = new Set([
  "anthropic",
  "openai",
  "google",
  "meta",
  "mistral",
  "deepseek",
  "xai",
  "cohere",
]);

function buildLookupIndex(data: ModelsDevResponse): Map<string, ModelLookupEntry> {
  const index = new Map<string, ModelLookupEntry>();

  // Sort providers so canonical ones come first
  const sortedProviders = Object.entries(data).sort(([a], [b]) => {
    const aCanonical = CANONICAL_PROVIDERS.has(a) ? 0 : 1;
    const bCanonical = CANONICAL_PROVIDERS.has(b) ? 0 : 1;
    return aCanonical - bCanonical;
  });

  for (const [providerId, provider] of sortedProviders) {
    for (const [modelId, model] of Object.entries(provider.models || {})) {
      if (!model.cost) continue;

      // Index by multiple keys for flexible matching
      const keys = new Set<string>();

      // Exact model ID
      keys.add(normalizeModelName(modelId));

      // Model name (human readable)
      if (model.name) {
        keys.add(normalizeModelName(model.name));
      }

      // Without provider prefix
      const withoutPrefix = modelId.includes("/")
        ? modelId.split("/").pop()!
        : modelId;
      keys.add(normalizeModelName(withoutPrefix));

      for (const key of keys) {
        if (key && !index.has(key)) {
          index.set(key, { providerId, modelId, cost: model.cost });
        }
      }
    }
  }

  return index;
}

/**
 * Find pricing for a model by name.
 * Tries exact match first, then fuzzy matching with provider prefix variants.
 */
export function findModelPricing(
  modelName: string,
  data: ModelsDevResponse
): ModelLookupEntry | null {
  if (!cachedLookupIndex) {
    cachedLookupIndex = buildLookupIndex(data);
  }

  const normalized = normalizeModelName(modelName);

  // Direct lookup
  const direct = cachedLookupIndex.get(normalized);
  if (direct) return direct;

  // Try with common provider prefixes
  const prefixes = ["anthropic/", "openai/"];
  for (const prefix of prefixes) {
    const prefixed = normalizeModelName(prefix + modelName);
    const result = cachedLookupIndex.get(prefixed);
    if (result) return result;
  }

  // Substring match - find the most specific match
  let bestMatch: ModelLookupEntry | null = null;
  let bestMatchLength = 0;

  for (const [key, entry] of cachedLookupIndex) {
    if (key.includes(normalized) || normalized.includes(key)) {
      if (key.length > bestMatchLength) {
        bestMatch = entry;
        bestMatchLength = key.length;
      }
    }
  }

  return bestMatch;
}

/**
 * Invalidate the lookup index (call after clearing cache).
 */
export function invalidateLookupIndex(): void {
  cachedLookupIndex = null;
}

// ============================================================================
// Cost Calculation
// ============================================================================

/**
 * Calculate cost from token counts using models.dev pricing.
 *
 * @param tokens - Token counts (input, output, cache read, cache write)
 * @param modelName - Model name to look up pricing for
 * @param pricingData - Optional pre-fetched pricing data (avoids re-fetch)
 * @returns Cost breakdown or null if model not found
 */
export async function calculateCost(
  tokens: TokenCountsForCost,
  modelName: string,
  pricingData?: ModelsDevResponse
): Promise<CostBreakdown | null> {
  const data = pricingData ?? (await fetchPricing());
  const entry = findModelPricing(modelName, data);

  if (!entry) {
    return null;
  }

  return calculateCostFromPricing(tokens, entry.cost, entry.modelId, entry.providerId);
}

/** Threshold for tiered pricing (200k tokens) */
const TIERED_THRESHOLD = 200_000;

/**
 * Calculate tiered cost for a single token type.
 *
 * If tokens exceed threshold AND tiered pricing exists:
 *   cost = (min(tokens, threshold) * basePricePerToken) + (max(0, tokens - threshold) * tieredPricePerToken)
 * Otherwise:
 *   cost = tokens * basePricePerToken
 *
 * Prices are per-token (NOT per-million).
 */
function calculateTieredCostPerToken(
  tokens: number,
  basePricePerToken: number,
  tieredPricePerToken: number | undefined,
  threshold: number = TIERED_THRESHOLD,
): number {
  if (tokens <= 0) return 0;

  if (tokens > threshold && tieredPricePerToken != null) {
    const belowThreshold = Math.min(tokens, threshold);
    const aboveThreshold = Math.max(0, tokens - threshold);
    return (belowThreshold * basePricePerToken) + (aboveThreshold * tieredPricePerToken);
  }

  return tokens * basePricePerToken;
}

/**
 * Calculate cost from token counts using a known pricing entry.
 *
 * Supports:
 * - Per-token-type tiered pricing (200k threshold per type, like ccusage/LiteLLM)
 * - Reasoning token pricing
 */
export function calculateCostFromPricing(
  tokens: TokenCountsForCost,
  pricing: ModelCost,
  matchedModel: string | null = null,
  matchedProvider: string | null = null
): CostBreakdown {
  const tiered = pricing.context_over_200k;

  // Convert per-million prices to per-token for tiered calculation
  const inputBasePerToken = pricing.input / MILLION;
  const outputBasePerToken = pricing.output / MILLION;
  const cacheReadBasePerToken = (pricing.cache_read ?? 0) / MILLION;
  const cacheWriteBasePerToken = (pricing.cache_write ?? 0) / MILLION;

  const inputTieredPerToken = tiered?.input != null ? tiered.input / MILLION : undefined;
  const outputTieredPerToken = tiered?.output != null ? tiered.output / MILLION : undefined;
  const cacheReadTieredPerToken = tiered?.cache_read != null ? tiered.cache_read / MILLION : undefined;
  const cacheWriteTieredPerToken = tiered?.cache_write != null ? tiered.cache_write / MILLION : undefined;

  // Each token type is split at the 200k threshold independently
  const inputTokens = tokens.inputTokens ?? 0;
  const outputTokens = tokens.outputTokens ?? 0;
  const cacheReadTokens = tokens.cacheReadTokens ?? 0;
  const cacheWriteTokens = tokens.cacheWriteTokens ?? 0;

  const inputCost = calculateTieredCostPerToken(inputTokens, inputBasePerToken, inputTieredPerToken);
  const outputCost = calculateTieredCostPerToken(outputTokens, outputBasePerToken, outputTieredPerToken);
  const cacheReadCost = calculateTieredCostPerToken(cacheReadTokens, cacheReadBasePerToken, cacheReadTieredPerToken);
  const cacheWriteCost = calculateTieredCostPerToken(cacheWriteTokens, cacheWriteBasePerToken, cacheWriteTieredPerToken);
  const reasoningCost = ((tokens.reasoningTokens ?? 0) / MILLION) * (pricing.reasoning ?? 0);

  const anyTokenOverThreshold = inputTokens > TIERED_THRESHOLD
    || outputTokens > TIERED_THRESHOLD
    || cacheReadTokens > TIERED_THRESHOLD
    || cacheWriteTokens > TIERED_THRESHOLD;

  return {
    inputCost,
    outputCost,
    cacheReadCost,
    cacheWriteCost,
    reasoningCost,
    totalCost: inputCost + outputCost + cacheReadCost + cacheWriteCost + reasoningCost,
    matchedModel,
    matchedProvider,
    isTiered: tiered != null && anyTokenOverThreshold,
  };
}

/**
 * Batch calculate costs for multiple sessions.
 * Fetches pricing once and calculates for all.
 */
export async function calculateCosts(
  sessions: Array<{ tokens: TokenCountsForCost; model: string }>
): Promise<Array<CostBreakdown | null>> {
  const data = await fetchPricing();
  return sessions.map((s) => {
    const entry = findModelPricing(s.model, data);
    if (!entry) return null;
    return calculateCostFromPricing(s.tokens, entry.cost, entry.modelId, entry.providerId);
  });
}

/**
 * Get all available models from models.dev, optionally filtered by provider.
 */
export async function getAvailableModels(
  providerFilter?: string
): Promise<Array<{ providerId: string; modelId: string; name: string; cost: ModelCost }>> {
  const data = await fetchPricing();
  const models: Array<{ providerId: string; modelId: string; name: string; cost: ModelCost }> = [];

  for (const [providerId, provider] of Object.entries(data)) {
    if (providerFilter && providerId !== providerFilter) continue;

    for (const [modelId, model] of Object.entries(provider.models || {})) {
      if (model.cost) {
        models.push({
          providerId,
          modelId,
          name: model.name || modelId,
          cost: model.cost,
        });
      }
    }
  }

  return models;
}

/**
 * Invalidate all caches (pricing data and lookup index).
 */
export function invalidateAllCaches(): void {
  clearPricingCache();
  invalidateLookupIndex();
}
