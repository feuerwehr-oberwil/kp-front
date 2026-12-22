import { useRef } from 'react'
import { pointAtField } from '../lib/pointAtField'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { Button, IconButton } from './Button'
import { Chip } from './Chip'
import { Overlay } from '../lib/overlays'
import { toast } from '../lib/ui'
import { saveStationDefault, saveStationPlanOverride } from '../lib/stationPlanScale'
import type { PlanScale } from '../lib/planScale'

/**
 * The two surfaces of the Plan-Maßstab flow, split out of Whiteboard so the state (usePlanMeasure)
 * and its UI sit next to each other rather than 1'800 lines apart. Both are rendered by the board
 * in the same slots as before — the order matters, they are stacked overlays.
 */

/** a door is about 0,9 m – the photo page's own quick-pick, ahead of the plans' lengths */
const PHOTO_CHIP_M = 1

/** Metre entry after the two reference endpoints have been tapped. `why`: reached from Messen on a
 *  plan with no scale – the dialog first says so (C9, 17.11.2026), the field opens empty. `photo`:
 *  the sheet is a Tafel photo page – an escape plan rarely has a scale bar, so the why line speaks
 *  of the photo, the example is a door and a 1 m chip comes first. */
export function PlanScalePrompt({ refMInput, setRefMInput, onCommit, onClose, why = false, photo = false }: {
  why?: boolean
  photo?: boolean
  refMInput: string
  setRefMInput: (v: string) => void
  onCommit: (refM: number) => void
  onClose: () => void
}) {
  const C = appConfig.copy.whiteboard.scale
  const step = appConfig.drawing.planScaleStepM
  const chips = photo ? [PHOTO_CHIP_M, ...appConfig.drawing.planScaleDefaultsM] : appConfig.drawing.planScaleDefaultsM
  const val = parseFloat(refMInput) || 0
  const bump = (d: number) => setRefMInput(String(Math.max(0, Math.round((val + d) * 100) / 100)))
  // the metre field is what this dialog is FOR — focus lands there, not on the first quick-pick
  // chip (which is where Base UI's default first-focusable rule would have put it)
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    // ⚠️ Modal, so it goes through lib/overlays like every other modal surface — focus trap +
    // restore, scroll-lock, Esc and backdrop dismissal live there. The old hand-rolled
    // scrim + card had none of them, and the board's own Escape handler fired UNDERNEATH it,
    // clearing the selection behind a dialog that stayed open. (The docs/ui-conventions.md · Overlays carve-out for
    // hand-rolled overlays covers the NON-modal tool docks, not this.)
    <Overlay open onClose={onClose} className="wb-cal-pop ui-dialog" ariaLabel={appConfig.copy.whiteboard.scale.promptTitle} initialFocus={inputRef}>
      <div className="wb-cal-title">{C.promptTitle}</div>
      {why && <div className="wb-cal-body wb-cal-why">{photo ? C.promptWhyPhoto : C.promptWhy}</div>}
      <div className="wb-cal-body">{photo ? C.promptBodyPhoto : C.promptBody}</div>
      <div className="wb-cal-chips">
        {chips.map((m) => (
          <Chip key={m} className="wb-cal-chip" selected={val === m} onClick={() => setRefMInput(String(m))}>{m} m</Chip>
        ))}
      </div>
      <div className="wb-cal-stepper">
        <button className="wb-cal-step" aria-label="−" disabled={val <= 0} onClick={() => bump(-step)}>−</button>
        <div className="wb-cal-num">
          <input ref={inputRef} className="wb-cal-input" type="number" inputMode="decimal" min={0} step="any" value={refMInput}
            onChange={(e) => setRefMInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') onCommit(val) }} />
          <span className="wb-cal-unit">{appConfig.copy.whiteboard.scale.unit}</span>
        </div>
        <button className="wb-cal-step" aria-label="+" onClick={() => bump(step)}>+</button>
      </div>
      <div className="wb-cal-actions">
        <Button onClick={onClose}>{appConfig.copy.whiteboard.scale.cancel}</Button>
        {/* no length yet: the tap points at the metre field (ui-conventions · F2, duck sweep ELEM.4) */}
        <Button variant="primary" aria-disabled={!(val > 0)}
          onClick={() => (val > 0 ? onCommit(val) : pointAtField(inputRef.current?.parentElement, { focus: inputRef.current }))}>{appConfig.copy.whiteboard.scale.confirm}</Button>
      </div>
    </Overlay>
  )
}

/**
 * #3: persist a fresh calibration station-wide so plans measure out of the box next time.
 *
 * ⚠️ This writes the STATION document, not the incident — over the network, to an endpoint that
 * refuses a stale write (backend app/api/plan_scales.py). Both buttons used to announce success
 * synchronously and drop the rejection on the floor: the operator was told «Als Standard-Massstab
 * gespeichert» while nothing of the sort had happened, and offline the claim was simply false. So
 * the save is awaited and its outcome reported, exactly as the Georeferenz's own writer does
 * (lib/georefMode · saySaveFailed). The prompt still closes at once — the operator has
 * answered its question, and a dialog that waits for the network is a dialog in the way. Only
 * the failure is said (toast diet, 17.11.2026): a prompt that closed on its answer needs no echo.
 */
function persisting(save: Promise<void>, onDone: () => void): void {
  const C = appConfig.copy.whiteboard.scale
  void save.catch(() => toast(C.saveFailed, { icon: 'warn', tone: 'fail' }))
  onDone()
}

export function PlanScalePersist({ scale, activeId, onDone }: {
  scale: PlanScale
  activeId: string
  onDone: () => void
}) {
  return (
    <div className="wb-scale-persist" role="group" aria-label={appConfig.copy.whiteboard.scale.persistTitle}>
      <span className="wb-scale-persist-t">{appConfig.copy.whiteboard.scale.persistTitle}</span>
      <button className="btn" onClick={() => persisting(saveStationDefault(scale), onDone)}>
        {appConfig.copy.whiteboard.scale.saveAll}
      </button>
      <button className="btn" onClick={() => persisting(saveStationPlanOverride(activeId, scale), onDone)}>
        {appConfig.copy.whiteboard.scale.saveThis}
      </button>
      <IconButton className="wb-scale-persist-x" label={appConfig.copy.closeDialog} onClick={onDone}><Icon id="close" /></IconButton>
    </div>
  )
}
