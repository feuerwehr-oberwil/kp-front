import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { useRailLabels } from '../lib/useDevicePrefs'
import { unfoldMeldungen, useMeldungenAside } from '../lib/useMeldung'
import { handFocus } from '../lib/useSwipeFold'

/** The messages this device put aside (lib/meldungenFold), as ONE button in the top bar: glyph and
 *  colour of the most important one, its words where the bar has room, else «Meldungen», and how many
 *  there are. A tap brings all of them back. Without any it renders nothing, but it stays mounted: the
 *  strip offers its arrow only where a sign can take the rows. `bare` leaves the words out; a full bar
 *  takes them too (lib/useHeadFit · 'sign-word'), so a hold always names it (lib/holdTooltip). */
export function MeldungenSign({ bare = false }: { bare?: boolean }) {
  const rows = useMeldungenAside()
  const worded = useRailLabels() === 'short' && !bare
  const C = appConfig.copy.meldeleiste
  const [top] = rows
  if (!top) return null
  const name = `${rows.length === 1 ? C.showOne : fillTemplate(C.show, { n: rows.length })}: ${top.title}`
  return (
    // keyed by the message: other words are another width, and the bar refits when a child comes (useHeadFit)
    <button key={top.id} type="button" className={cx('tb-act tb-sign', `t-${top.tone}`)} aria-label={name} title={name}
      data-holdname onClick={(e) => { unfoldMeldungen(); handFocus(e, '.ml-fold') }}>
      <Icon id={top.icon ?? 'info'} />
      {worded && <><span className="tb-sign-what">{top.title}</span><span className="tb-sign-word">{C.region}</span></>}
      <span className="tb-rem-count">{rows.length}</span>
    </button>
  )
}
