import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { cx } from '../lib/cx'
import { Icon } from '../lib/icons'
import type { BuildingInfo } from '../lib/api/building'
import { buildingChips, buildingSources, hasBuildingContent, noteLines, objectCaption, visitLine } from '../lib/buildingCard'
import { EarlierIncident } from './EarlierIncident'
import { RegisterHintBody, RegisterHintButton, RegisterSection, StationNotes } from './BuildingFacts'
import s from './BuildingCard.module.css'

/**
 * «Gebäude» — the building at the Einsatzort (KP Front card F5). Opened from its chip on the Karte
 * and in the plan's chip row (BuildingFloat); `onClose` draws the card's ✕.
 *
 * Two steps, one heading style (owner, 27.10.2026: «a clear two-step thing: first
 * "Sofortmassnahmen" then "Gebäude"»): the Einsatzobjekt's Sofortmassnahmen and Bemerkungen when
 * the station wrote some (named only when they are a neighbour's, `objectCaption`), then «Gebäude»
 * – the hazard lines first (the warn glyph as the bullet), then the register facts, all one size
 * and weight – then the last Objektbesuch and an earlier Einsatz here. No head row: the ✕ stands at the first heading's right
 * end (pinned there, so it stays put while a long card scrolls), the «Gebäude» heading carries
 * «Register-Hinweis». The
 * pieces are the Karte panel's own (BuildingFacts), so the two surfaces cannot drift apart.
 * Nothing to say → nothing drawn (lib/buildingCard).
 *
 * «Register-Hinweis» stands FOLDED each time the card opens, as on the peacetime Karte panel
 * (KartePanel): the facts come first, where they come from is one tap away (Manuel 09.11.2026 –
 * open, the disclaimer stood between Sofortmassnahmen and the facts; it was open since sweep
 * 30.10.2026 #6). BuildingFloat mounts the card only while open, so every open starts here.
 */
export function BuildingCard({ info, onClose, pvSaid = false }: {
  info: BuildingInfo | null
  onClose?: () => void
  /** the cell under the card names the PV with its power (BuildingFloat): no line of its own here,
   *  unless it would be the card's only fact */
  pvSaid?: boolean
}) {
  const [hint, setHint] = useState(false)
  if (!info || !hasBuildingContent(info)) return null
  const C = appConfig.copy.building
  const all = buildingChips(info)
  const rest = pvSaid ? all.filter((c) => c.key !== 'pv') : all
  const chips = rest.length ? rest : all
  // the hazards first inside «Gebäude», then the facts
  const lines = [...chips.filter((c) => c.hazard), ...chips.filter((c) => !c.hazard)]
  const sources = buildingSources(info)
  const measures = noteLines(info.object?.measures)
  const remarks = noteLines(info.object?.remarks)
  const notes = measures.length > 0 || remarks.length > 0
  const caption = notes ? objectCaption(info) : ''
  const visit = visitLine(info)
  // THE sheet ✕ (`.ip-x`, docs/ui-conventions · «The ✕ that closes a sheet»; r35, 06.11.2026 – it
  // was a bare 44px IconButton with a 20px glyph, the one ✕ without the grey plate)
  const close = onClose && (
    <button type="button" className={cx('ip-x', s.close)} onClick={onClose} aria-label={appConfig.copy.closeDialog} title={appConfig.copy.closeDialog}>
      <Icon id="close" />
    </button>
  )
  // …pinned: the ✕ stands in a sticky dock at the card's top, so it stays put while a long card
  // scrolls under it (owner, 14.11.2026); the heading row keeps an invisible slot of its size
  // where it used to stand, so at rest nothing moves
  const slot = close && <span className={cx('ip-x', s.slot)} aria-hidden />
  return (
    // No head row of its own (owner, 27.10.2026: an empty «Register-Hinweis ✕» row was wasted): the
    // FIRST section's heading carries the ✕ at its right end, and «Register-Hinweis» always sits on
    // the «Gebäude» heading's row, its body opening right under it. «Gebäude» stays the card's name.
    <section className={s.card} aria-label={C.title}>
      {close && <div className={s.dock}>{close}</div>}
      <StationNotes measures={measures} remarks={remarks} source={caption} end={slot} />
      <RegisterSection title={C.title} chips={lines} className={notes ? s.facts : undefined}
        end={<>
          <RegisterHintButton stand={info?.areaRegister ? info.gwr?.stand : null} className={cx(s.hint, s.hintBtn)} open={hint} onToggle={() => setHint((o) => !o)} />
          {!notes && slot}
        </>}
        below={hint && <RegisterHintBody className={s.hintBody} textClassName={s.sources}>{sources && <div className={s.sources}>{sources}</div>}</RegisterHintBody>} />
      {/* neither section (a last Objektbesuch or an earlier Einsatz alone): the ✕ needs a row of its own */}
      {!notes && !lines.length && slot && <div className={s.head}>{slot}</div>}
      {visit && <p className={s.visit}><Icon id="clipboard" /><span>{visit}</span></p>}
      {info.earlier && <EarlierIncident earlier={info.earlier} />}
    </section>
  )
}
