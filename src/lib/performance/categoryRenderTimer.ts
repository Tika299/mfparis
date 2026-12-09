export function createCategoryRenderTimer(slug: string) {
  const enabled =
    process.env.DEBUG_CATEGORY_PERF === 'true' &&
    process.env.DEBUG_CATEGORY_PERF_SLUG === slug
  const startedAt = enabled ? performance.now() : 0
  const taskMs: Record<string, number> = {}

  return {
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
    logProducts(productCount: number, totalDocs: number): void {
      if (!enabled) {
        return
      }

      console.info('[CATEGORY PERF]', JSON.stringify({
        slug,
        ...taskMs,
        productCount,
        totalDocs,
        dataReadyMs: Math.round(performance.now() - startedAt),
      }))
    },
    logFilterOptions(): void {
      if (!enabled) {
        return
      }

      console.info('[CATEGORY FILTER PERF]', JSON.stringify({
        slug,
        filterOptionsMs: taskMs.filterOptions,
      }))
    },
  }
}
