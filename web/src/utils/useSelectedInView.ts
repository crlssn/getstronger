import type { RefObject } from 'react'

import { useEffect } from 'react'

import { usePrefersReducedMotion } from '@/utils/usePrefersReducedMotion'

const selected = '[aria-pressed="true"], [aria-current="page"]'

/**
 * Scrolls a horizontal scroller so its selected child is in view.
 *
 * Runs on mount and whenever `selection` changes. Scrolls the row itself rather
 * than calling scrollIntoView, which would also scroll the page to a row below
 * the fold.
 */
export const useSelectedInView = (ref: RefObject<HTMLElement | null>, selection: unknown) => {
  const reducedMotion = usePrefersReducedMotion()

  useEffect(() => {
    const track = ref.current
    const option = track?.querySelector(selected)
    if (!track || !option) return

    const row = track.getBoundingClientRect()
    const box = option.getBoundingClientRect()
    const offset = box.left < row.left ? box.left - row.left : Math.max(0, box.right - row.right)
    if (offset === 0) return

    track.scrollTo({
      left: track.scrollLeft + offset,
      behavior: reducedMotion ? 'auto' : 'smooth',
    })
  }, [ref, selection, reducedMotion])
}
