import { Icon } from '../lib/icons'
import { cx } from '../lib/cx'
import { appConfig } from '../config/appConfig'
import { ShellLoader } from './ShellLoader'

/**
 * Something on this surface that did not load (or did not go through), with «Erneut versuchen»
 * inside the same box – THE form warning (13-incident · .form-warn), amber: the rest still works.
 * `broken` is its red one, for a job that failed.
 *
 * `text` says what is missing, never a cause nobody knows. Leave `onRetry` out when a second try
 * cannot help. `busy` is for a caller whose box stays up while the retry runs; most callers show
 * their loading line in its place instead.
 */
export function NotLoaded({ text, onRetry, busy = false, broken = false }: {
  text: string
  onRetry?: () => void
  busy?: boolean
  broken?: boolean
}) {
  return (
    <div className={cx('form-warn form-warn-compact', !broken && 'form-warn-amber')} role="status">
      <Icon id="warn" /><span className="form-warn-text">{text}</span>
      {onRetry && (
        <button type="button" className="form-warn-act" disabled={busy} aria-busy={busy || undefined} onClick={onRetry}>
          {busy && <><ShellLoader />{' '}</>}{appConfig.copy.capture.retry}
        </button>
      )}
    </div>
  )
}
