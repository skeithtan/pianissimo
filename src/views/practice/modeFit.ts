/**
 * What a tablet's or desktop's header has room for (DECISIONS U141, U192). All five modes are shown
 * wherever they fit beside Back, a few letters of the title, the connection's dot and Settings: every
 * iPad, either way up, in every language. Only a narrower window names the mode in one button. A take
 * never changes that: it runs in the modes' own place, and what it leaves behind stands at the end.
 *
 * The saved take's pill takes the room the end has. Settings steps aside where the modes would have to
 * move for it; then its Recordings button, where even Back would have no room. The connection chip has
 * its words where a piano's name would show, and in a little less room where something is wrong with
 * the connection; else it is its dot.
 *
 * Measured when the header, the modes (the language) or the pill change size or come and go, never on
 * a render. Nothing measured depends on the answer, so it cannot flip back.
 */
import type { RefObject } from 'preact'
import { useLayoutEffect, useState } from 'preact/hooks'

/** The title's readable minimum (px). */
export const TITLE_MIN_PX = 72
/** The narrowest chip that says which piano, and one that says there is none; the dot below that. */
export const CHIP_NAME_PX = 200
export const CHIP_TROUBLE_PX = 148
/** Back, the connection chip as its dot, and Settings (`--touch`). */
const TOUCH_PX = 48
/** Between the chip or the pill and Settings (`--space-2`). */
const TOOL_GAP_PX = 8
/** Between the three parts of the header (`--space-3`), and Back and the title. */
const GAP_PX = 12
const BACK_GAP_PX = 6
/** A button in the saved take's pill (`.saved .icon`). */
const PILL_BUTTON_PX = 44
const PILL_EDGES_PX = 2
/** The mode's one button, about. */
const MODE_BUTTON_PX = 120

/** Do all five modes (`choice` wide) fit in a header this wide without its padding? */
export function choiceFits(inner: number, choice: number): boolean {
  const start = TOUCH_PX + BACK_GAP_PX + TITLE_MIN_PX
  return start + GAP_PX + choice + GAP_PX + TOUCH_PX + TOOL_GAP_PX + TOUCH_PX <= inner
}

/** What the chip has room to say in tools this wide: anything, only trouble, or nothing (its dot). */
export type ChipRoom = 'name' | 'trouble' | 'dot'
export function chipRoom(tools: number): ChipRoom {
  const room = tools - TOOL_GAP_PX - TOUCH_PX
  return room >= CHIP_NAME_PX ? 'name' : room >= CHIP_TROUBLE_PX ? 'trouble' : 'dot'
}

export interface PillRoom {
  /** Settings stays beside the pill. */
  readonly settings: boolean
  /** The pill keeps its Recordings button. */
  readonly list: boolean
}

/** What stands beside the modes (`center` wide) with a saved take's pill this wide without its words. */
export function pillRoom(inner: number, center: number, pill: number): PillRoom {
  const side = (inner - center) / 2 - GAP_PX
  return {
    settings: pill + TOOL_GAP_PX + TOUCH_PX <= side,
    list: TOUCH_PX + GAP_PX + center + GAP_PX + pill <= inner,
  }
}

export interface HeaderFit extends PillRoom {
  /** All five modes are shown, not the one button. */
  readonly modes: boolean
  readonly chip: ChipRoom
  /** The least the end of the header needs (px). */
  readonly end: number
}

const ROOMY: HeaderFit = { modes: true, chip: 'name', settings: true, list: true, end: 0 }

/** A saved take's pill in `tools`, without its words and with its Recordings button; 0 without one. */
function pillWidth(tools: Element): number {
  const pill = tools.querySelector<HTMLElement>('[data-saved-take]')
  if (!pill) return 0
  // Its parts, not the pill: that is squeezed while the header has not made room for it.
  const parts = Array.from(pill.children, (part) => part.getBoundingClientRect().width || PILL_BUTTON_PX)
  const words = pill.querySelector('[data-pill-words]')?.getBoundingClientRect().width ?? 0
  return Math.ceil(parts.reduce((sum, width) => sum + width, PILL_EDGES_PX) - words)
}

/**
 * `mounted`: the header is on screen (a phone has none). In it, `[data-mode-choice]` wraps the five
 * modes at their natural width (also while hidden), and `[data-header-tools]` holds the saved take.
 */
export function useModeFit(header: RefObject<HTMLElement | null>, mounted: boolean): HeaderFit {
  const [fit, setFit] = useState(ROOMY)
  useLayoutEffect(() => {
    const el = header.current
    const tools = el?.querySelector<HTMLElement>('[data-header-tools]')
    if (!mounted || !el || !tools) return
    if (typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return
    const check = () => {
      const style = getComputedStyle(el)
      const inner = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const choice = el.querySelector<HTMLElement>('[data-mode-choice] > *')?.offsetWidth ?? 0
      if (!(inner > 0) || choice <= 0) return
      const modes = choiceFits(inner, choice)
      const pill = pillWidth(tools)
      const room = pill > 0 ? pillRoom(inner, modes ? choice : MODE_BUTTON_PX, pill) : ROOMY
      const beside = room.settings ? TOOL_GAP_PX + TOUCH_PX : 0
      const next: HeaderFit = {
        modes,
        chip: chipRoom(tools.clientWidth),
        settings: room.settings,
        list: room.list,
        end: pill > 0 ? pill + beside - (room.list ? 0 : PILL_BUTTON_PX) : 0,
      }
      setFit((now) => ((Object.keys(next) as (keyof HeaderFit)[]).every((k) => now[k] === next[k]) ? now : next))
    }
    const resize = new ResizeObserver(check)
    const follow = () => {
      resize.disconnect()
      for (const part of [el, tools, ...Array.from(el.querySelectorAll('[data-mode-choice] > *, [data-saved-take]'))])
        resize.observe(part)
      check()
    }
    const changes = new MutationObserver(follow)
    changes.observe(tools, { childList: true, subtree: true })
    follow()
    return () => {
      resize.disconnect()
      changes.disconnect()
    }
  }, [header, mounted])
  return fit
}
