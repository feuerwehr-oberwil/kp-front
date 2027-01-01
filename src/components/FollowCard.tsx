import { useRef } from 'react'
import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { useBesideChips } from '../lib/useBesideChips'

/** The card of the followed Leitung (lib/followLine), on the Karte and the Plan: its name and facts,
 *  and the one door to its editor. It wears `.sel-bar`, so it stands where the ✥ ⟳ bar of every
 *  selection stands. `readOnly`: the door leads to the read-only panel, and its word says so. */
export function FollowCard({ title, facts, color, readOnly = false, onEdit }: {
  title: string
  facts: string[]
  color: string
  readOnly?: boolean
  onEdit: () => void
}) {
  const card = useRef<HTMLDivElement>(null)
  useBesideChips(card, `${title}${facts.join()}`)
  const word = readOnly ? appConfig.copy.drawingEditor.followDetails : appConfig.copy.edit
  return (
    // a press on the card never reaches the surface below, which would end the follow
    <div ref={card} className="sel-bar follow-card" role="group" aria-label={title} onPointerDown={(e) => e.stopPropagation()}>
      <i className="follow-card-ink" style={{ background: color }} aria-hidden />
      <span className="follow-card-text" role="status">
        <b>{title}</b>
        {facts.length > 0 && <span>{facts.join(' · ')}</span>}
      </span>
      <button type="button" className="follow-card-edit" onClick={(e) => { e.stopPropagation(); onEdit() }}>
        <Icon id={readOnly ? 'info' : 'pen'} />{word}
      </button>
    </div>
  )
}
