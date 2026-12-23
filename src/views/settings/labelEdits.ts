/**
 * Edits to the persistent-label settings (spec "Persistent score labels"). Each one applies at once,
 * through `applyLabelSettings`, whose `onBeforeApplyLabels` hook interrupts a scored attempt first
 * (U189) and which does nothing when nothing changed.
 */
import type { ClefKey } from '../../core/model/score'
import type { ClefLabelRule, PersistentLabelMode, PersistentLabelSettings } from '../../core/model/settings'
import { applyLabelSettings, settings } from '../../app/state'

export function setLabelMode(mode: PersistentLabelMode): void {
  applyLabelSettings({ ...settings.peek().labels, mode })
}

export function setTiedContinuations(tiedContinuations: boolean): void {
  applyLabelSettings({ ...settings.peek().labels, tiedContinuations })
}

export function setLabelRules(rules: Readonly<Record<ClefKey, ClefLabelRule>>): void {
  const { labels } = settings.peek()
  applyLabelSettings({ ...labels, rules: { ...labels.rules, ...rules } })
}

/** Clef keys to show a staff for: treble and bass first, then any others in key order. */
export function clefKeysOf(labels: PersistentLabelSettings): ClefKey[] {
  const preferred = ['G2', 'F4']
  const others = Object.keys(labels.rules)
    .filter((k) => !preferred.includes(k))
    .sort()
  return [...preferred, ...others]
}
