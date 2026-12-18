import type { Payload } from 'payload'
import { getPayload } from 'payload'
import { unstable_cache } from 'next/cache'
import configPromise from '@payload-config'
import { getSiteSettings } from '@/data/getSiteSettings'
import { loadActiveInternalLinkRules } from './loadRules'
import { applyInternalLinksToHtml } from './htmlLinkInjector'
import type {
    ApplyInternalLinksInput,
    ApplyInternalLinksResult,
    InternalLinkScope,
} from './types'

// Cache the rendered content so repeated page requests do not rescan all text nodes.
// The existing Payload hooks invalidate both tags after relevant edits.
const getCachedLinkedContent = unstable_cache(
    async (input: ApplyInternalLinksInput): Promise<ApplyInternalLinksResult> =>
        applyInternalLinksToHtml(input),
    ['mfparis-rendered-internal-links-v1'],
    { revalidate: 300, tags: ['internal-link-rules', 'site-settings'] },
)

type ApplyForRenderInput = {
    html: unknown
    currentUrl: string
    scope: InternalLinkScope
    disabled?: boolean
    maxLinksOverride?: number | null
    excludeKeywords?: string[]
    payload?: Payload
    forcePreview?: boolean
}

export async function applyInternalLinksForRender({
    html,
    currentUrl,
    scope,
    disabled,
    maxLinksOverride,
    excludeKeywords,
    payload,
    forcePreview,
}: ApplyForRenderInput): Promise<ApplyInternalLinksResult> {
    const startedAt = performance.now()
    const settings = await getSiteSettings()
    const isDisabled = Boolean(
        disabled ||
        settings.internalLinking?.enabled !== true ||
        (settings.internalLinking?.previewOnly === true && !forcePreview),
    )

    const rules = isDisabled
        ? []
        : await loadActiveInternalLinkRules(
            payload || (await getPayload({ config: configPromise })),
        )

    const loadedAt = performance.now()

    const input: ApplyInternalLinksInput = {
        collectDiagnostics: forcePreview === true,
        html,
        currentUrl,
        scope,
        rules,
        settings: settings.internalLinking,
        disabled: isDisabled,
        maxLinksOverride,
        excludeKeywords,
    }
    // Previews may include unsaved HTML and diagnostics; keep them out of the shared cache.
    const result = isDisabled || forcePreview === true
        ? applyInternalLinksToHtml(input)
        : await getCachedLinkedContent(input)

    const finishedAt = performance.now()

    if (process.env.DEBUG_INTERNAL_LINK_PERF === 'true') {
        console.log('[INTERNAL LINK PERF]', JSON.stringify({
            url: currentUrl,
            rules: rules.length,
            htmlCharacters: typeof html === 'string' ? html.length : null,
            loadMs: Math.round(loadedAt - startedAt),
            injectMs: Math.round(finishedAt - loadedAt),
            totalMs: Math.round(finishedAt - startedAt),
        }))
    }

    return result
}
