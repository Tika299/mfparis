import type { Payload } from 'payload'
import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getSiteSettings: vi.fn(),
  loadRules: vi.fn(),
  inject: vi.fn(),
  cachedCall: vi.fn(),
}))

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (input: unknown) => unknown) => (input: unknown) => {
    mocks.cachedCall(input)
    return fn(input)
  },
}))
vi.mock('payload', () => ({ getPayload: vi.fn() }))
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('@/data/getSiteSettings', () => ({ getSiteSettings: mocks.getSiteSettings }))
vi.mock('../../src/lib/internal-links/loadRules', () => ({
  loadActiveInternalLinkRules: mocks.loadRules,
}))
vi.mock('../../src/lib/internal-links/htmlLinkInjector', () => ({
  applyInternalLinksToHtml: mocks.inject,
}))

import { applyInternalLinksForRender } from '../../src/lib/internal-links/applyInternalLinks'

const payload = {} as Payload

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSiteSettings.mockResolvedValue({
    internalLinking: { enabled: true, previewOnly: false },
  })
  mocks.loadRules.mockResolvedValue([{ id: 1, title: 'Test rule' }])
  mocks.inject.mockImplementation((input) => ({
    html: String(input.html),
    insertions: [],
    skipped: [],
    stats: { totalInserted: 0, totalSkipped: 0, rulesMatched: 0, uniqueTargetUrls: 0 },
  }))
})

test('normal frontend rendering uses the shared cache', async () => {
  await applyInternalLinksForRender({ html: '<p>Test</p>', currentUrl: '/blog/test', scope: 'posts', payload })

  expect(mocks.loadRules).toHaveBeenCalledOnce()
  expect(mocks.cachedCall).toHaveBeenCalledOnce()
  expect(mocks.inject).toHaveBeenCalledWith(expect.objectContaining({ collectDiagnostics: false }))
})

test('preview with unsaved HTML and diagnostics bypasses the shared cache', async () => {
  await applyInternalLinksForRender({
    html: '<p>Unsaved draft</p>',
    currentUrl: '/blog/test',
    scope: 'posts',
    payload,
    forcePreview: true,
  })

  expect(mocks.loadRules).toHaveBeenCalledOnce()
  expect(mocks.cachedCall).not.toHaveBeenCalled()
  expect(mocks.inject).toHaveBeenCalledWith(expect.objectContaining({ collectDiagnostics: true }))
})

test('preview-only site setting skips loading rules on the frontend', async () => {
  mocks.getSiteSettings.mockResolvedValue({
    internalLinking: { enabled: true, previewOnly: true },
  })

  await applyInternalLinksForRender({ html: '<p>Test</p>', currentUrl: '/blog/test', scope: 'posts', payload })

  expect(mocks.loadRules).not.toHaveBeenCalled()
  expect(mocks.cachedCall).not.toHaveBeenCalled()
  expect(mocks.inject).toHaveBeenCalledWith(expect.objectContaining({ disabled: true, rules: [] }))
})
