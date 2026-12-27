import type { ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon, IconSprite } from '../lib/icons'
import { cx } from '../lib/cx'
import { useLinkRecovery } from '../lib/useLinkRecovery'
import { Button } from './Button'

/**
 * THE page that is only a message, on every surface outside the app itself: the Einsatz-Links, the
 * standing links, the Erfassungs-Poster and the wall monitor.
 *
 *   <NoticePage title={C.invalidTitle} hint={C.invalidHint} />
 *   <NoticePage title={C.offlineTitle} hint={C.offlineHint} onRetry={load} recovers />
 *
 * - `lead` is the sign above the title. Without it: the warning; `null`: none.
 * - `onRetry` shows «Erneut versuchen». Pass it only where asking again can change the answer.
 * - `recovers`: the cause is the connection, so the page also asks again by itself (lib/useLinkRecovery).
 *   ⚠️ That is one attempt per mount: `onRetry` must take the notice down while it asks.
 * - `wall` is for a screen read from across a room: large type, no card. It stands inside the monitor's
 *   own frame, which brings the icon sprite.
 * - `children` stand under the message, outside the part a screen reader announces.
 */
export function NoticePage({ lead, title, hint, role = 'alert', onRetry, recovers = false, wall, children, ...rest }: {
  lead?: ReactNode
  title: string
  /** one line, or several */
  hint?: string | (string | false | null)[]
  role?: 'alert' | 'status'
  onRetry?: () => void
  recovers?: boolean
  wall?: boolean
  children?: ReactNode
  'data-link-closed'?: boolean
}) {
  useLinkRecovery(recovers && !!onRetry, () => onRetry?.())
  return (
    <main className={cx('cv-shell', wall && 'cv-wall')}>
      {!wall && <IconSprite />}
      <div className="cv-card cv-center" {...rest}>
        <div className="cv-notice" role={role}>
          {lead === undefined ? <Icon id="warn" /> : lead}
          <p>{title}</p>
          {[hint].flat().map((line) => line && <p key={line} className="cv-hint">{line}</p>)}
        </div>
        {children}
        {onRetry && <Button onClick={onRetry}>{appConfig.copy.incidentLink.retry}</Button>}
      </div>
    </main>
  )
}
