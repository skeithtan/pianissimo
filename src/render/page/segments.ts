/**
 * The page's mounted systems: found by page y, placed at their `y0`, and only the bar opening each
 * system numbered (`shared/segments.ts`).
 */
import { SegmentStore } from '../shared/segments'
import type { OccurrenceGeometry, SegmentData } from '../types'

export class PageSegmentStore extends SegmentStore {
  protected from(data: SegmentData): number {
    return data.y0 ?? 0
  }

  protected to(data: SegmentData): number {
    return data.y1 ?? 0
  }

  protected numbered(data: SegmentData): readonly OccurrenceGeometry[] {
    return this.layout.occurrences.slice(data.occStart, data.occStart + 1)
  }

  protected override place(el: HTMLElement, data: SegmentData): void {
    el.style.top = `${(data.y0 ?? 0) - this.layout.top}px`
    el.dataset['system'] = String(data.system ?? data.index)
  }
}
