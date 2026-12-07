import { createContext, useContext, useLayoutEffect, useRef } from 'react'

export interface HeaderTrailSegment {
  /** Stable identifier for PathBar keys and navigation targets. */
  id: string
  /** Display label shown in the top bar. */
  label: string
}

export interface HeaderTrail {
  /** Path from the root page (index 0) to the current top page (last item). */
  readonly segments: readonly HeaderTrailSegment[]
  /** Go back one level (invoked by the leading ← button). */
  pop: () => void | Promise<unknown>
  /** Jump to a specific level index (0 = root, invoked by PathBar segments). */
  popTo: (index: number) => void | Promise<unknown>
}

export interface HeaderTrailRegistration {
  owner: symbol
  trail: HeaderTrail
}

interface HeaderTrailContextValue {
  set: (owner: symbol, trail: HeaderTrail | null) => void
}

const HeaderTrailContext = createContext<HeaderTrailContextValue | null>(null)

export const HeaderTrailProvider = HeaderTrailContext.Provider

export function sameHeaderTrailSegments(a: readonly HeaderTrailSegment[], b: readonly HeaderTrailSegment[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].label !== b[i].label) return false
  }
  return true
}

/**
 * Whether an `AppShell` header host is mounted above this subtree.
 *
 * Inside the shell, sub-pages hand their back action and path segments to the
 * top bar so there is no redundant in-page back row. Rendered standalone (unit
 * tests, playgrounds), pages keep their own back button so they remain usable.
 */
export function useHeaderTrailHost(): boolean {
  return useContext(HeaderTrailContext) !== null
}

/**
 * Publishes a multi-level navigation trail to the `AppShell` header while
 * active, and clears it on unmount without clobbering a sibling that mounted in
 * the same commit.
 *
 * `pop` and `popTo` are routed through a ref so unstable callback identities
 * never trigger re-renders in `AppShell`; only visible segment changes update
 * the header.
 */
export function useRegisterHeaderTrail(trail: HeaderTrail | null): void {
  const host = useContext(HeaderTrailContext)
  const ownerRef = useRef<symbol | null>(null)
  const actionsRef = useRef<Pick<HeaderTrail, 'pop' | 'popTo'> | null>(null)
  const stableActionsRef = useRef<Pick<HeaderTrail, 'pop' | 'popTo'> | null>(null)

  if (ownerRef.current === null) {
    ownerRef.current = Symbol('header-trail')
  }
  if (stableActionsRef.current === null) {
    stableActionsRef.current = {
      pop: () => actionsRef.current?.pop(),
      popTo: (index: number) => actionsRef.current?.popTo(index),
    }
  }

  actionsRef.current = trail ? { pop: trail.pop, popTo: trail.popTo } : null
  const segments = trail?.segments ?? null

  useLayoutEffect(() => {
    if (!host) return
    const owner = ownerRef.current!
    if (segments === null) {
      host.set(owner, null)
      return
    }
    const actions = stableActionsRef.current!
    host.set(owner, { segments, pop: actions.pop, popTo: actions.popTo })
  }, [host, segments])

  useLayoutEffect(() => {
    if (!host) return
    const owner = ownerRef.current!
    return () => {
      host.set(owner, null)
    }
  }, [host])
}
