/**
 * Cost enrichment for normalized session payloads.
 *
 * Fetches pricing from models.dev and calculates estimatedCostUsd
 * for sessions that don't already have cost data from the source.
 */

import type { NormalizedSessionPayload } from "@tokenusage/backend/contract";
import {
  fetchPricing,
  findModelPricing,
  calculateCostFromPricing,
  type TokenCountsForCost,
  type ModelsDevResponse,
} from "./pricing";

export interface CostEnrichmentResult {
  /** Payloads with cost enrichment applied */
  payloads: NormalizedSessionPayload[];
  /** Number of payloads that had cost calculated */
  enriched: number;
  /** Number of payloads that already had cost */
  skipped: number;
  /** Number of payloads where model pricing was not found */
  notFound: number;
  /** Models that were not found in pricing data */
  missingModels: string[];
}

/**
 * Enrich normalized session payloads with cost data from models.dev.
 *
 * Only calculates cost for sessions that:
 * - Have token data
 * - Have a model name
 * - Don't already have estimatedCostUsd
 *
 * Sessions that already have cost from the source tool are left untouched.
 */
export async function enrichWithCost(
  payloads: NormalizedSessionPayload[]
): Promise<CostEnrichmentResult> {
  const result: CostEnrichmentResult = {
    payloads: [],
    enriched: 0,
    skipped: 0,
    notFound: 0,
    missingModels: [],
  };

  if (payloads.length === 0) return result;

  let pricingData: ModelsDevResponse;
  try {
    pricingData = await fetchPricing();
  } catch {
    // If pricing fetch fails, return payloads unchanged
    result.payloads = payloads;
    result.skipped = payloads.length;
    return result;
  }

  for (const payload of payloads) {
    // Skip if already has cost
    if (payload.estimatedCostUsd != null && payload.estimatedCostUsd > 0) {
      result.payloads.push(payload);
      result.skipped++;
      continue;
    }

    // Skip if no model or no token data
    if (!payload.model || !hasTokenData(payload)) {
      result.payloads.push(payload);
      result.skipped++;
      continue;
    }

    // Try to calculate cost
    const entry = findModelPricing(payload.model, pricingData);
    if (!entry) {
      result.payloads.push(payload);
      result.notFound++;
      if (!result.missingModels.includes(payload.model)) {
        result.missingModels.push(payload.model);
      }
      continue;
    }

    const tokens: TokenCountsForCost = {
      inputTokens: payload.inputTokens,
      outputTokens: payload.outputTokens,
      cacheReadTokens: payload.cacheReadTokens,
      cacheWriteTokens: payload.cacheWriteTokens,
      reasoningTokens: payload.reasoningTokens,
      totalTokens: payload.totalTokens,
    };

    const breakdown = calculateCostFromPricing(tokens, entry.cost);

    if (breakdown.totalCost > 0) {
      result.payloads.push({
        ...payload,
        estimatedCostUsd: roundToMicroUsd(breakdown.totalCost),
      });
      result.enriched++;
    } else {
      result.payloads.push(payload);
      result.skipped++;
    }
  }

  return result;
}

/**
 * Check if a payload has any meaningful token data.
 */
function hasTokenData(payload: NormalizedSessionPayload): boolean {
  return (
    (payload.inputTokens != null && payload.inputTokens > 0) ||
    (payload.outputTokens != null && payload.outputTokens > 0) ||
    (payload.cacheReadTokens != null && payload.cacheReadTokens > 0) ||
    (payload.totalTokens != null && payload.totalTokens > 0)
  );
}

/**
 * Round to 6 decimal places (micro-dollar precision) to avoid float noise.
 */
function roundToMicroUsd(usd: number): number {
  return Math.round(usd * 1_000_000) / 1_000_000;
}
