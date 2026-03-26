import * as React from "react"

// --- Types ---

interface ModelCost {
  input: number
  output: number
  cache_read?: number
  cache_write?: number
}

interface ModelEntry {
  cost?: ModelCost
  [key: string]: unknown
}

interface ProviderEntry {
  models?: Record<string, ModelEntry>
  [key: string]: unknown
}

type ModelsDevApiResponse = Record<string, ProviderEntry>

export interface ModelPricing {
  input: number
  output: number
  cache_read?: number
  cache_write?: number
}

// --- Module-level cache ---

const STALE_TIME_MS = 60 * 60 * 1000 // 1 hour

let cachedPromise: Promise<Map<string, ModelPricing>> | null = null
let cacheTimestamp: number | null = null

function buildPricingMap(data: ModelsDevApiResponse): Map<string, ModelPricing> {
  const map = new Map<string, ModelPricing>()

  for (const provider of Object.values(data)) {
    if (!provider.models) continue
    for (const [modelId, modelEntry] of Object.entries(provider.models)) {
      const key = modelId.toLowerCase()
      if (map.has(key)) continue // keep first found
      if (!modelEntry.cost) continue
      const { input, output, cache_read, cache_write } = modelEntry.cost
      map.set(key, { input, output, cache_read, cache_write })
    }
  }

  return map
}

function fetchPricingMap(): Promise<Map<string, ModelPricing>> {
  const now = Date.now()

  if (cachedPromise !== null && cacheTimestamp !== null && now - cacheTimestamp < STALE_TIME_MS) {
    return cachedPromise
  }

  cachedPromise = fetch("https://models.dev/api.json")
    .then((res) => {
      if (!res.ok) throw new Error(`models.dev fetch failed: ${res.status}`)
      return res.json() as Promise<ModelsDevApiResponse>
    })
    .then((data) => buildPricingMap(data))

  cacheTimestamp = now
  return cachedPromise
}

// --- Hook ---

interface CalculateCostParams {
  model?: string | null
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface UseModelPricingResult {
  isLoading: boolean
  calculateCost: (session: CalculateCostParams) => number | null
  formatCost: (cost: number | null) => string
}

export function useModelPricing(): UseModelPricingResult {
  const [isLoading, setIsLoading] = React.useState(true)
  const [pricingMap, setPricingMap] = React.useState<Map<string, ModelPricing> | null>(null)

  React.useEffect(() => {
    let cancelled = false

    fetchPricingMap()
      .then((map) => {
        if (!cancelled) {
          setPricingMap(map)
          setIsLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setIsLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  const calculateCost = React.useCallback(
    (session: CalculateCostParams): number | null => {
      if (!session.model || !pricingMap) return null

      const modelKey = session.model.toLowerCase()

      // Try exact match first
      let pricing = pricingMap.get(modelKey)

      // Fall back to partial match
      if (!pricing) {
        for (const [key, value] of pricingMap.entries()) {
          if (modelKey.includes(key) || key.includes(modelKey)) {
            pricing = value
            break
          }
        }
      }

      if (!pricing) return null

      const inputTokens = session.inputTokens ?? 0
      const outputTokens = session.outputTokens ?? 0
      const cacheReadTokens = session.cacheReadTokens ?? 0
      const cacheWriteTokens = session.cacheWriteTokens ?? 0

      if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) {
        return 0
      }

      return (
        (inputTokens * pricing.input +
          outputTokens * pricing.output +
          cacheReadTokens * (pricing.cache_read ?? 0) +
          cacheWriteTokens * (pricing.cache_write ?? 0)) /
        1_000_000
      )
    },
    [pricingMap],
  )

  const formatCost = React.useCallback((cost: number | null): string => {
    if (cost === null) return "—"
    if (cost === 0) return "$0.00"
    if (cost < 0.01) return `$${cost.toFixed(4)}`
    return `$${cost.toFixed(2)}`
  }, [])

  return { isLoading, calculateCost, formatCost }
}
