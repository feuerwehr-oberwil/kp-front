import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { useRailLabels } from '../lib/useDevicePrefs'
import { unfoldMeldungen, useMeldungenAside } from '../lib/useMeldung'
import { handFocus } from '../lib/useSwipeFold'

/** The messages this device put aside (lib/meldungenFold), as ONE button in the top bar: glyph and
 *  colour of the most important one, «Meldungen», and how many there are. The message's own words made
 *  it too long on a tablet (owner, 24.12.2026): a hold names it (lib/holdTooltip). A tap brings all of
 *  them back. Without any it renders nothing, but it stays mounted: the strip offers its arrow only
 *  where a sign can take the rows. `bare` leaves the word out; a full bar takes it too
 *  (lib/useHeadFit · 'sign-word'). */
export function MeldungenSign({ bare = false }: { bare?: boolean }) {
  const rows = useMeldungenAside()
  const worded = useRailLabels() === 'short' && !bare
  const C = appConfig.copy.meldeleiste
  const [top] = rows
  if (!top) return null
  // the visible word first: voice control finds a button by what stands on it
  const name = `${C.region} (${rows.length}): ${top.title}`
  return (
    <button type="button" className={cx('tb-act tb-sign', `t-${top.tone}`)} aria-label={name} title={name}
      data-holdname onClick={(e) => { unfoldMeldungen(); handFocus(e, '.ml-fold') }}>
      <Icon id={top.icon ?? 'info'} />
      {worded && <span className="tb-sign-word">{C.region}</span>}
      <span className="tb-rem-count">{rows.length}</span>
    </button>
  )
}
