'use client'

import { usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'

const ROUTE_LOADING_FINISH_MS = 180
const ROUTE_LOADING_TIMEOUT_MS = 30_000

function getLocationKey(url: Pick<URL, 'pathname' | 'search'>): string {
  return `${url.pathname}${url.search}`
}

function isModifiedClick(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0
}

function shouldIgnoreAnchor(anchor: HTMLAnchorElement): boolean {
  if (anchor.target && anchor.target !== '_self') return true
  if (anchor.hasAttribute('download')) return true

  const rawHref = anchor.getAttribute('href')
  if (!rawHref || rawHref.startsWith('#')) return true
  if (rawHref.startsWith('mailto:') || rawHref.startsWith('tel:') || rawHref.startsWith('javascript:')) {
    return true
  }

  let url: URL

  try {
    url = new URL(anchor.href, window.location.href)
  } catch {
    return true
  }

  if (url.origin !== window.location.origin) return true

  const ignoredPrefixes = ['/admin', '/api', '/media', '/_next']

  if (ignoredPrefixes.some((prefix) => url.pathname.startsWith(prefix))) {
    return true
  }

  const current = window.location.pathname + window.location.search
  const next = url.pathname + url.search

  return current === next
}

function isInternalLocationChange(nextUrl: string | URL | null | undefined): boolean {
  if (!nextUrl) return false

  let url: URL

  try {
    url = new URL(String(nextUrl), window.location.href)
  } catch {
    return false
  }

  return url.origin === window.location.origin && getLocationKey(url) !== getLocationKey(window.location)
}

export function RouteLoadingIndicator() {
  const pathname = usePathname()
  const search = useSearchParams().toString()
  const [progress, setProgress] = useState<number | null>(null)
  const committedLocation = useRef('')
  const loadingRef = useRef(false)
  const hideTimerRef = useRef<number | null>(null)
  const progressTimerRef = useRef<number | null>(null)
  const timeoutRef = useRef<number | null>(null)

  const clearTimers = useCallback(() => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current)
    if (progressTimerRef.current) window.clearInterval(progressTimerRef.current)
    if (timeoutRef.current) window.clearTimeout(timeoutRef.current)

    hideTimerRef.current = null
    progressTimerRef.current = null
    timeoutRef.current = null
  }, [])

  const reset = useCallback(() => {
    loadingRef.current = false
    clearTimers()
    setProgress(null)
  }, [clearTimers])

  const start = useCallback(() => {
    clearTimers()
    loadingRef.current = true
    setProgress(12)

    progressTimerRef.current = window.setInterval(() => {
      setProgress((current) => {
        if (current === null) return current
        if (current < 45) return current + 8
        if (current < 75) return current + 4
        if (current < 90) return current + 1.5

        return current
      })
    }, 180)

    timeoutRef.current = window.setTimeout(reset, ROUTE_LOADING_TIMEOUT_MS)
  }, [clearTimers, reset])

  const finish = useCallback(() => {
    if (!loadingRef.current) return

    clearTimers()
    loadingRef.current = false
    setProgress(100)
    hideTimerRef.current = window.setTimeout(reset, ROUTE_LOADING_FINISH_MS)
  }, [clearTimers, reset])

  useEffect(() => {
    const originalPushState = window.history.pushState
    const originalReplaceState = window.history.replaceState

    window.history.pushState = function pushStateWithLoading(...args) {
      if (!loadingRef.current && isInternalLocationChange(args[2])) {
        start()
      }

      return originalPushState.apply(this, args)
    }

    window.history.replaceState = function replaceStateWithLoading(...args) {
      if (!loadingRef.current && isInternalLocationChange(args[2])) {
        start()
      }

      return originalReplaceState.apply(this, args)
    }

    const startFromEventTarget = (target: EventTarget | null) => {
      const element = target instanceof Element ? target : null
      const anchor = element?.closest('a')

      if (!anchor || shouldIgnoreAnchor(anchor)) return

      start()
    }

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || isModifiedClick(event)) return

      startFromEventTarget(event.target)
    }

    const onPopState = () => {
      if (getLocationKey(window.location) !== committedLocation.current) {
        start()
      } else {
        reset()
      }
    }

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) reset()
    }

    document.addEventListener('click', onClick, true)
    window.addEventListener('popstate', onPopState)
    window.addEventListener('pageshow', onPageShow)

    return () => {
      window.history.pushState = originalPushState
      window.history.replaceState = originalReplaceState
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('popstate', onPopState)
      window.removeEventListener('pageshow', onPageShow)
      clearTimers()
    }
  }, [clearTimers, reset, start])

  useEffect(() => {
    committedLocation.current = getLocationKey(window.location)
    finish()
  }, [finish, pathname, search])

  if (progress === null) return null

  return (
    <div
      aria-label="Đang tải trang"
      role="progressbar"
      className="pointer-events-none fixed inset-x-0 top-0 z-[2147483646] h-[5px] border-b border-white/60 bg-neutral-950/80 shadow-[0_2px_8px_rgba(0,0,0,0.35)] md:h-[7px]"
    >
      <div
        className="h-full origin-left rounded-r-full bg-amber-300 shadow-[0_0_10px_2px_rgba(252,211,77,0.8)] transition-transform duration-150 ease-out motion-reduce:transition-none"
        style={{ transform: `scaleX(${progress / 100})` }}
      />
    </div>
  )
}
