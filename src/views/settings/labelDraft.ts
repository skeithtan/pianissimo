/**
 * Edits to the persistent-label settings (spec "Persistent score labels"). Each one applies at once,
 * through `applyLabelSettings`, whose `onBeforeApplyLabels` hook interrupts a scored attempt first
 * (U189). Only an edit that cannot work yet (a threshold without a pitch, reversed bounds) is held
 * here as a draft: the score keeps the last settings that do.
 */
import { batch, signal } from '@preact/signals'
import type { ClefKey } from '../../core/model/score'
import {
  DISABLED_RULE,
  type ClefLabelRule,
  type PersistentLabelMode,
  type PersistentLabelSettings,
} from '../../core/model/settings'
import { clefDisplayName, validateRule } from '../../core/naming'
import { applyLabelSettings, settings } from '../../app/state'
import { deepEqual } from '../../app/settingsMerge'

/** The held copy, or null while the settings screen simply shows what is applied. */
export const labelDraft = signal<PersistentLabelSettings | null>(null)

/** What the label controls show: the held edits if any, otherwise the applied settings. */
export function currentLabels(): PersistentLabelSettings {
  return labelDraft.value ?? settings.value.labels
}

export function isLabelDraftDirty(): boolean {
  const draft = labelDraft.peek()
  return draft !== null && !deepEqual(draft, settings.peek().labels)
}

export function discardLabelDraft(): void {
  labelDraft.value = null
}

function edit(update: (current: PersistentLabelSettings) => PersistentLabelSettings): void {
  const next = update(labelDraft.peek() ?? settings.peek().labels)
  if (labelProblems(next).length > 0) {
    labelDraft.value = next
    return
  }
  batch(() => {
    // The hook interrupts a scored attempt: only for a real change.
    if (!deepEqual(next, settings.peek().labels)) applyLabelSettings(next)
    labelDraft.value = null
  })
}

export function setLabelMode(mode: PersistentLabelMode): void {
  edit((current) => ({ ...current, mode }))
}

export function setTiedContinuations(tiedContinuations: boolean): void {
  edit((current) => ({ ...current, tiedContinuations }))
}

export function setLabelRule(clef: ClefKey, rule: ClefLabelRule): void {
  edit((current) => ({ ...current, rules: { ...current.rules, [clef]: rule } }))
}

/** Clef keys to show rule editors for: treble and bass first, then any others in key order. */
export function clefKeysOf(labels: PersistentLabelSettings): ClefKey[] {
  const preferred = ['G2', 'F4']
  const others = Object.keys(labels.rules)
    .filter((k) => !preferred.includes(k))
    .sort()
  return [...preferred, ...others]
}

export interface LabelProblem {
  readonly clef: ClefKey
  readonly message: string
}

/** Problems that hold an edit back. Rules only matter in Conditional mode (spec: reject invalid pitches and reversed bounds). */
export function labelProblems(labels: PersistentLabelSettings): LabelProblem[] {
  if (labels.mode !== 'conditional') return []
  const naming = settings.value.naming
  return clefKeysOf(labels).flatMap((clef) =>
    validateRule(labels.rules[clef] ?? DISABLED_RULE, naming).issues.map((issue) => ({
      clef,
      message: `${clefDisplayName(clef, naming)}: ${issue.message}`,
    })),
  )
}
