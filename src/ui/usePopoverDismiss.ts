import { useEffect } from 'preact/hooks'

/** In WebKit a tap on a switch can leave focus outside the open popover. */
export function usePopoverDismiss(
  open: boolean,
  root: { current: HTMLElement | null },
  trigger: { current: HTMLButtonElement | null },
  setOpen: (open: boolean) => void,
) {
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', escape)
    }
  }, [open, root, trigger, setOpen])
}
