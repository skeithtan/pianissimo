import { useEffect } from 'preact/hooks'

/**
 * A press outside the popover closes it, and so does Escape wherever the focus is: in WebKit a tap on a
 * button leaves it outside. Escape in a sheet over the popover is the sheet's; for a popover inside the
 * sheet, it closes the popover first.
 */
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
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const over = [...document.querySelectorAll('dialog[open]')].some((d) => !d.contains(root.current))
      if (over) return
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
