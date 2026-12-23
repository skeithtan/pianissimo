import { msg } from '../../i18n/messages'
/**
 * The mode of the score screen (DECISIONS U141, U192): Listen, Wait, Keep time, Follow or Memorize. A
 * tablet's or desktop's header shows all five (`ModeChoice`). In a narrow window (`useModeFit`) and on a
 * phone one button names the mode (`ModeButton`). While a take runs the mode is not for changing: they
 * step out, and an upright phone's button is dimmed. The button drops `ModeMenu`, where each mode has its
 * description; a phone's is headed by the piece (U217), which its bar does not name. Choosing one closes it and starts nothing.
 */
import { useEffect } from 'preact/hooks'
import type { PracticeMode } from '../../core/model/practice'
import { Changed } from '../../ui/Changed'
import { Segmented } from '../../ui/controls'
import { DropMenu, type AnchorRef } from '../../ui/DropMenu'
import { Icon } from '../../ui/icons'
import { MODES, modeDescription, modeLabel } from '../shared/modes'
import styles from './ModeControl.module.css'

interface ModeProps {
  readonly mode: PracticeMode
  readonly onMode: (mode: PracticeMode) => void
}

/** All five modes, each titled by its description. */
export function ModeChoice({ mode, onMode }: ModeProps) {
  return (
    <Segmented<PracticeMode>
      label={msg('Mode')}
      value={mode}
      options={MODES.map((value) => ({ value, label: modeLabel(value), title: modeDescription(value) }))}
      onChange={onMode}
      quiet
    />
  )
}

interface ModeButtonProps {
  readonly mode: PracticeMode
  readonly open: boolean
  readonly onOpen: () => void
  /** The button, for the menu that drops from it. */
  readonly anchor: AnchorRef
}

function openerProps({ mode, open, onOpen, anchor }: ModeButtonProps) {
  return {
    ref: anchor,
    type: 'button' as const,
    'aria-label': msg('Mode: {0}. Change', modeLabel(mode)),
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    onClick: onOpen,
  }
}

/** The mode with a chevron, in the room of one button. While a take runs it is dimmed, without the chevron (`fixed`). */
export function ModeButton({
  class: extra,
  fixed,
  ...p
}: ModeButtonProps & { readonly fixed?: boolean; readonly class?: string | undefined }) {
  const className = ['glass-under', styles.button, extra].filter(Boolean).join(' ')
  const name = (
    <span class={styles.name} data-long={modeLabel(p.mode).length > 12 || undefined}>
      <Changed value={modeLabel(p.mode)} />
    </span>
  )
  return fixed ? (
    <div class={className} data-fixed>
      {name}
    </div>
  ) : (
    <button {...openerProps(p)} class={className} title={modeDescription(p.mode)}>
      {name}
      <Icon name="down" size={16} />
    </button>
  )
}

/**
 * The five modes as radio rows, in the menu that drops from the button (U217). Arrow keys move the focus,
 * and a choice or playing closes it.
 */
export function ModeMenu({
  mode,
  onMode,
  open,
  setOpen,
  anchor,
  playing,
  piece,
}: ModeProps & {
  open: boolean
  setOpen: (open: boolean) => void
  anchor: AnchorRef
  playing: boolean
  /** Named at the top, where the bar does not. */
  piece?: { readonly title: string; readonly composer?: string | undefined } | undefined
}) {
  useEffect(() => {
    if (playing) setOpen(false)
  }, [playing])
  const move = (event: KeyboardEvent, from: number) => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0
    if (step === 0) return
    event.preventDefault()
    const rows = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')
    rows?.[(from + step + MODES.length) % MODES.length]?.focus()
  }
  return (
    <DropMenu label={msg('Mode')} open={open} setOpen={setOpen} anchor={anchor} class={styles.modes}>
      {piece ? (
        <div class={styles.piece}>
          <h2>{piece.title}</h2>
          {piece.composer ? <p>{piece.composer}</p> : null}
        </div>
      ) : null}
      <div class={styles.rows} role="radiogroup" aria-label={msg('Mode')}>
        {MODES.map((value, i) => (
          <button
            key={value}
            type="button"
            role="radio"
            class={styles.row}
            aria-checked={value === mode}
            aria-label={modeLabel(value)}
            aria-describedby={`mode-${value}`}
            tabIndex={value === mode ? 0 : -1}
            data-menu-focus={value === mode || undefined}
            onClick={() => {
              onMode(value)
              setOpen(false)
              anchor.current?.focus()
            }}
            onKeyDown={(event) => move(event, i)}
          >
            <span class={styles.rowText}>
              <span>{modeLabel(value)}</span>
              <small id={`mode-${value}`}>{modeDescription(value)}</small>
            </span>
            <span class={styles.mark} aria-hidden="true" />
          </button>
        ))}
      </div>
    </DropMenu>
  )
}
