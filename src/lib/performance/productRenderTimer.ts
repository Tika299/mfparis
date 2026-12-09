export function createProductRenderTimer(slug: string) {
  const enabled =
    process.env.DEBUG_PRODUCT_PERF === 'true' &&
    process.env.DEBUG_PRODUCT_PERF_SLUG === slug
  const startedAt = enabled ? performance.now() : 0
  const taskMs: Record<string, number> = {}

  return {
    elapsedMs(): number {
      return enabled ? Math.round(performance.now() - startedAt) : 0
    },
    async measure<T>(name: string, run: () => Promise<T>): Promise<T> {
      if (!enabled) {
        return run()
      }

      const taskStartedAt = performance.now()
      try {
        return await run()
      } finally {
        taskMs[name] = Math.round(performance.now() - taskStartedAt)
      }
    },
    log(productQueryMs: number): void {
      if (!enabled) {
        return
      }

      console.info('[PRODUCT PERF]', JSON.stringify({
        slug,
        productQueryMs,
        ...taskMs,
        dataReadyMs: Math.round(performance.now() - startedAt),
      }))
    },
  }
}
