/** The strip's mounted segments: found by x, every bar numbered (`shared/segments.ts`). */
import { SegmentStore } from '../shared/segments'
import type { OccurrenceGeometry, SegmentData } from '../types'

export class StripSegmentStore extends SegmentStore {
  protected from(data: SegmentData): number {
    return data.x0
  }

  protected to(data: SegmentData): number {
    return data.x1
  }

  protected numbered(data: SegmentData): readonly OccurrenceGeometry[] {
    return this.layout.occurrences.slice(data.occStart, data.occEnd)
  }
}
