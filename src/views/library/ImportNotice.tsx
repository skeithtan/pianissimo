import type { ComponentChildren } from 'preact'
import { Icon } from '../../ui/icons'
import styles from './import.module.css'

/** A playing note stays quiet. Only a problem that stops the import raises an alert. */
export function ImportNotice({
  title,
  blocking = false,
  children,
}: {
  title?: string
  blocking?: boolean
  children: ComponentChildren
}) {
  return (
    <div class={styles.notice} role={blocking ? 'alert' : 'status'}>
      <span class={styles.mark} aria-hidden="true">
        {blocking ? (
          <Icon name="alert" size={18} />
        ) : (
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5m0-9v.4" />
          </svg>
        )}
      </span>
      <div>
        {title ? <h4>{title}</h4> : null}
        {children}
      </div>
    </div>
  )
}
