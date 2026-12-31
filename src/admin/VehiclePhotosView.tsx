import { useRef, useState, type PointerEvent } from 'react'
import { ShellLoader } from '../components/ShellLoader'
import { Chip } from '../components/Chip'
import { BackRow, ListGroup, ListRow } from '../components/ListRow'
import { SearchField } from '../components/SearchField'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { prepareUploadImage } from '../lib/imagePrep'
import { newId } from '../lib/ids'
import { closeUp, fetchInventory, photoUrl, type Frame, type InventoryPlace, type InventorySide, type Spot, type VehicleInventory } from '../lib/inventory'
import { Sheet } from '../lib/overlays'
import { useLeaveGuard } from '../lib/useLeaveGuard'
import { toast } from '../lib/ui'
import { useInventoryEditor } from '../lib/useInventoryEditor'
import { appConfig } from './adminAppConfig'
import { apiErrorText } from './apiErrors'
import { getPath, useConfig } from './ConfigContext'
import { mergeImport, vehicleOfSheet, type ImportChange, type ParsedVehicle } from './inventoryImport'
import { deleteInventory, parseInventoryFile, saveInventory, saveVehiclePhoto } from './stationDataApi'
import { ActionMenu, Card, EmptyState, NotLoaded } from './ui'
import './vehiclePhotos.css'

// Verwaltung › Fahrzeuge & Material › Fahrzeugfotos (owner picks 22.12.2026): what the search
// «Geräte» shows. The LIST comes from the station's own inventory Excel and is only read here; the
// PHOTOS, one per vehicle side, are uploaded here, each compartment gets one frame on its photo and
// a tool, where it helps, its own point – that is where the arrow points (components/inventory).
//
// Every change is saved at once, with a way back (lib/useInventoryEditor).

/** the longest edge a photo is stored with: sharp across a tablet's sheet, and here where a
 *  compartment is enlarged to tap its tools */
const PHOTO_EDGE = 2560

const DOORS = {
  read: fetchInventory, store: saveInventory, erase: deleteInventory,
  onLeftUnsaved: (e: unknown) => toast(apiErrorText(e, appConfig.copy.admin.vehiclePhotos.saveFailed), { icon: 'warn', tone: 'fail' }),
}

export function VehiclePhotosView() {
  const C = appConfig.copy.admin.vehiclePhotos
  const { draft } = useConfig()
  const fleet = (getPath(draft, ['fleet', 'vehicles']) ?? []) as { id: string; label: string }[]
  const { load, reload, lists, save, change, take, send, undo, canUndo, remove } = useInventoryEditor(DOORS)
  const [vehicleId, setVehicleId] = useState('')
  const [photoBusy, setPhotoBusy] = useState(false)
  useLeaveGuard(photoBusy || save !== 'saved')
  const [parsed, setParsed] = useState<ParsedVehicle[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const excelRef = useRef<HTMLInputElement>(null)
  const vehicle = lists.find((v) => v.id === vehicleId) ?? lists[0]

  const readExcel = async (file: File) => {
    setError(null)
    try { setParsed(await parseInventoryFile(file)) } catch (e) { setError(apiErrorText(e, C.readFailed)) }
  }

  return (
    <>
      <Card className="adm-vp-card" title={C.cardTitle} caption={C.cardCaption} tip={C.importTip} action={(
        <>
          {canUndo && <button type="button" className="btn adm-int-btn" onClick={() => setVehicleId(undo() ?? vehicleId)}><Icon id="undo" />{C.undo}</button>}
          <button type="button" className={cx('btn', lists.length ? 'adm-int-btn' : 'adm-save-btn')} disabled={load !== 'ok'} onClick={() => excelRef.current?.click()}>{C.import}</button>
          <input ref={excelRef} type="file" accept=".xlsx" className="file-picker" tabIndex={-1} aria-hidden
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readExcel(f) }} />
        </>
      )}>
        {error && <p className="adm-state adm-state-err" role="alert">{error}</p>}
        {typeof save === 'object' && (
          <div role="alert"><EmptyState tone="err" message={apiErrorText(save.failed, C.saveFailed)}
            action={<button type="button" className="btn adm-int-btn" onClick={send}>{appConfig.copy.admin.common.retry}</button>} /></div>
        )}
        {load === 'loading' && <EmptyState loading message={C.loading} />}
        {load === 'error' && <NotLoaded failed message={C.loadError} onRetry={reload} />}
        {load === 'ok' && !vehicle && <EmptyState message={C.none} hint={C.noneHint} />}
        {load === 'ok' && vehicle && (
          <>
            <div className="adm-vp-vehicles" role="group" aria-label={C.vehicles}>
              {lists.map((v) => <Chip key={v.id} selected={v.id === vehicle.id} onClick={() => setVehicleId(v.id)}>{v.label}</Chip>)}
              <span className="adm-vp-save" role="status">{photoBusy || save === 'saving' ? C.saving : save === 'saved' ? C.saved : ''}</span>
            </div>
            {/* what is picked is a position in the list: an import (or its undo) that changes the list starts afresh */}
            <VehicleEditor key={contents(vehicle)} vehicle={vehicle} photoBusy={photoBusy} setPhotoBusy={setPhotoBusy} onChange={(to) => change(vehicle.id, to)} onRemove={() => remove(vehicle.id)} />
          </>
        )}
      </Card>
      {parsed && (
        <ImportSheet parsed={parsed} lists={lists} fleet={fleet} onClose={() => setParsed(null)}
          onTake={(next) => { setParsed(null); take(next) }} />
      )}
    </>
  )
}

interface PhotoSend { file: File; label: string; instead?: string; /** kept for the next try: it may have arrived */ id: string }
/** A photo per vehicle whose upload failed: it stays here when the page is left, for «Erneut versuchen». */
const unsentPhotos = new Map<string, PhotoSend>()

/** Which compartments and tools a vehicle has, in their order. */
const contents = (v: VehicleInventory) => JSON.stringify([v.id, v.places.map((p) => [p.label, p.items.map((i) => i.label)])])
/** A compartment as the Excel gives it, without frame and points. */
const bare = (p: InventoryPlace): InventoryPlace => ({ label: p.label, items: p.items.map((i) => ({ label: i.label, qty: i.qty })) })

/** One vehicle: its photos, the photo at work with its frames, the compartments beside it. */
function VehicleEditor({ vehicle, photoBusy, setPhotoBusy, onChange, onRemove }: {
  vehicle: VehicleInventory
  /** a photo is on its way to the server; one at a time */
  photoBusy: boolean
  setPhotoBusy: (busy: boolean) => void
  onChange: (to: (v: VehicleInventory) => VehicleInventory) => void
  onRemove: () => void
}) {
  const C = appConfig.copy.admin.vehiclePhotos
  const [sideId, setSideId] = useState(vehicle.sides[0]?.id ?? '')
  const [placeAt, setPlaceAt] = useState<number | null>(null)
  /** the picked compartment's tools instead of the list of compartments */
  const [inside, setInside] = useState(false)
  const [itemAt, setItemAt] = useState<number | null>(null)
  /** a new photo whose side is still to be named */
  const [photo, setPhoto] = useState<File | null>(null)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(() => (unsentPhotos.has(vehicle.id) ? C.photoFailed : null))
  const fileRef = useRef<HTMLInputElement>(null)
  /** the photo the next one replaces */
  const replaces = useRef<string | null>(null)

  const place = placeAt === null ? undefined : vehicle.places[placeAt]
  // the photo at work can go («Rückgängig» after a replacement): then the one the picked compartment is on
  const side = vehicle.sides.find((s) => s.id === sideId) ?? vehicle.sides.find((s) => s.id === place?.side) ?? vehicle.sides[0]
  const item = place && itemAt !== null ? place.items[itemAt] : undefined
  const setSpot = (at: Spot | null) => place && setPlace({ items: place.items.map((i, k) => (k === itemAt ? { ...i, at } : i)) })
  const setPlace = (patch: Partial<InventoryPlace>) => onChange((v) => ({ ...v, places: v.places.map((p, k) => (k === placeAt ? { ...p, ...patch } : p)) }))
  /** One without a frame is picked to be framed, one with a frame opens. Framing does not open it:
   *  the next compartment is one tap away in the same list. */
  const pickPlace = (k: number) => {
    const { side: on, frame } = vehicle.places[k]
    setPlaceAt(k); setItemAt(null); setInside(!!frame)
    if (on) setSideId(on)
  }
  const pickSide = (id: string) => { setSideId(id); setPlaceAt(null); setItemAt(null); setInside(false) }
  const pickPhoto = (instead: string | null) => { replaces.current = instead; fileRef.current?.click() }
  /** Store a photo under an id of its own. The one it replaces stays stored until the vehicle goes,
   *  for «Rückgängig» and for a device that still holds the older list. Frames and points stay: a new
   *  picture of the same side usually shows them in place. */
  const storePhoto = async (send: PhotoSend) => {
    const { file, label, instead, id } = send
    setPhoto(null); setError(null); setPhotoBusy(true)
    unsentPhotos.set(vehicle.id, send)
    try {
      const small = await prepareUploadImage(file, PHOTO_EDGE)
      const { width: w, height: h } = await createImageBitmap(small)
      const next = { id, label, w, h }
      await saveVehiclePhoto(vehicle.id, next.id, small)
      unsentPhotos.delete(vehicle.id)
      onChange((v) => (instead
        ? { ...v, sides: v.sides.map((s) => (s.id === instead ? next : s)), places: v.places.map((p) => (p.side === instead ? { ...p, side: next.id } : p)) }
        : { ...v, sides: [...v.sides, next] }))
      setSideId(next.id)
    } catch (e) { setError(apiErrorText(e, C.photoFailed)) } finally { setPhotoBusy(false) }
  }
  /** Take a photo out of the list, with the frames and points on it. */
  const removeSide = (id: string) => onChange((v) => ({ ...v, sides: v.sides.filter((s) => s.id !== id), places: v.places.map((p) => (p.side === id ? bare(p) : p)) }))

  const unsent = unsentPhotos.get(vehicle.id)

  const row = (p: InventoryPlace, k: number) => (
    <ListRow key={k} on={k === placeAt} title={p.label || C.noPlace} sub={C.entries(p.items.length)}
      end={p.frame ? <Icon id="check" /> : undefined} chevron={!!p.frame} onClick={() => pickPlace(k)} />
  )
  const here = vehicle.places.map((p, k) => [p, k] as const)
  const framed = here.filter(([p]) => p.side === side?.id && p.frame)
  const open = here.filter(([p]) => !p.frame)

  return (
    <>
      {error && (
        <div role="alert"><EmptyState tone="err" message={error}
          action={unsent && <button type="button" className="btn adm-int-btn" disabled={photoBusy} onClick={() => void storePhoto(unsent)}>{appConfig.copy.admin.common.retry}</button>} /></div>
      )}
      <div className="adm-vp-sides">
        {vehicle.sides.map((s) => (
          <div key={s.id} className={cx('adm-vp-side', s.id === side?.id && 'on')}>
            <button type="button" aria-pressed={s.id === side?.id} onClick={() => pickSide(s.id)}>
              <img src={photoUrl(vehicle.id, s.id)} alt="" /><span>{s.label}</span>
            </button>
            <ActionMenu ariaLabel={s.label} actions={[
              { label: C.replacePhoto, onClick: () => pickPhoto(s.id) },
              { label: C.removePhoto, onClick: () => removeSide(s.id), danger: true },
            ]} />
          </div>
        ))}
        <button type="button" className="adm-vp-add" disabled={photoBusy} aria-busy={photoBusy || undefined} onClick={() => pickPhoto(null)}>{photoBusy ? <ShellLoader /> : <Icon id="plus" />}{photoBusy ? C.saving : C.addPhoto}</button>
        <input ref={fileRef} type="file" accept="image/*" className="file-picker" tabIndex={-1} aria-hidden
          onChange={(e) => {
            const f = e.target.files?.[0]; e.target.value = ''
            const old = vehicle.sides.find((s) => s.id === replaces.current)
            if (f && old) void storePhoto({ file: f, label: old.label, instead: old.id, id: newId('p') })
            else if (f) setPhoto(f)
          }} />
      </div>
      <div className="adm-vp-work">
        <div className="adm-vp-stage">
          {side ? (
            <Board vehicle={vehicle} side={side} placeAt={placeAt} itemAt={itemAt}
              onFrame={(frame) => place && setPlace({ side: side.id, frame, items: place.side === side.id ? place.items : bare(place).items })}
              onSpot={setSpot} />
          ) : <EmptyState message={C.noPhoto} hint={C.noPhotoHint} />}
          {side && (
            <p className="adm-vp-hint" role="status">
              <span>{!place ? C.hintPick
                : item ? fillTemplate(item.at ? C.hintSpotMove : C.hintSpot, { name: item.label })
                  : fillTemplate(place.frame ? C.hintFrameMove : C.hintFrame, { name: place.label || C.noPlace })}</span>
              {item?.at && <button type="button" className="btn adm-int-btn" onClick={() => setSpot(null)}>{C.removeSpot}</button>}
              {!item && place?.frame && (
                <button type="button" className="btn adm-int-btn" onClick={() => { setPlace({ side: null, frame: null, items: bare(place).items }); setInside(false) }}>{C.removeFrame}</button>
              )}
            </p>
          )}
        </div>
        <div className="adm-vp-list">
          {inside && place ? (
            <>
              <BackRow label={C.places} onClick={() => { setInside(false); setItemAt(null) }} />
              <ToolList key={placeAt} place={place} itemAt={itemAt} onPick={(k) => setItemAt(k === itemAt ? null : k)} />
            </>
          ) : (
            <>
              {framed.length > 0 && <ListGroup look="rail" label={C.onThisPhoto} count={framed.length}>{framed.map(([p, k]) => row(p, k))}</ListGroup>}
              {open.length > 0 && <ListGroup look="rail" label={C.unframed} count={open.length}>{open.map(([p, k]) => row(p, k))}</ListGroup>}
            </>
          )}
        </div>
      </div>
      <div className="adm-vp-foot">
        <ActionMenu ariaLabel={C.vehicleMenu} actions={[{ label: C.removeVehicle, onClick: () => setRemoving(true), danger: true }]} />
      </div>
      {photo && <SideSheet taken={vehicle.sides.map((s) => s.label)} onClose={() => setPhoto(null)} onPick={(label) => void storePhoto({ file: photo, label, id: newId('p') })} />}
      {removing && <RemoveSheet name={vehicle.label} onClose={() => setRemoving(false)} onRemove={onRemove} />}
    </>
  )
}

/** The one step here without a way back, so it is asked: the list goes with its photos and frames. */
function RemoveSheet({ name, onClose, onRemove }: { name: string; onClose: () => void; onRemove: () => void }) {
  const C = appConfig.copy.admin.vehiclePhotos
  const Cc = appConfig.copy.admin.common2
  return (
    <Sheet open fit onClose={onClose} title={C.removeVehicle} footer={(
      <>
        <button type="button" className="ip-btn" onClick={onClose}>{Cc.cancel}</button>
        <button type="button" className="ip-btn ip-btn-danger" onClick={() => { onClose(); onRemove() }}>{Cc.remove}</button>
      </>
    )}>
      <p className="adm-confirm-body">{fillTemplate(C.removeBody, { name })}</p>
    </Sheet>
  )
}

/** The tools of the compartment at work: a tap picks the one the next tap on the photo is for. */
function ToolList({ place, itemAt, onPick }: { place: InventoryPlace; itemAt: number | null; onPick: (k: number) => void }) {
  const C = appConfig.copy.admin.vehiclePhotos
  const [q, setQ] = useState('')
  const shown = place.items.map((i, k) => [i, k] as const).filter(([i]) => i.label.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <>
      <p className="adm-hint">{C.toolsHint}</p>
      {place.items.length > 8 && <SearchField value={q} onChange={setQ} placeholder={C.toolSearch} aria-label={C.toolSearch} />}
      <ListGroup look="rail" label={place.label || C.noPlace} count={place.items.length}>
        {shown.map(([i, k]) => (
          <ListRow key={k} on={k === itemAt} title={i.label} end={i.at ? <Icon id="pin" /> : undefined} chevron={false} onClick={() => onPick(k)} />
        ))}
      </ListGroup>
    </>
  )
}

/** a share of the photo, to a tenth of a pixel on the largest one */
const tidy = (v: number) => Math.round(v * 1e4) / 1e4

/** The photo at work. Without a tool picked: drag a frame around the picked compartment. With one:
 *  the compartment enlarged, and a tap sets the tool's point. */
function Board({ vehicle, side, placeAt, itemAt, onFrame, onSpot }: {
  vehicle: VehicleInventory
  side: InventorySide
  placeAt: number | null
  itemAt: number | null
  onFrame: (f: Frame) => void
  onSpot: (at: Spot) => void
}) {
  const [drag, setDrag] = useState<{ from: Spot; to: Spot } | null>(null)
  const { w, h } = side
  const place = placeAt === null ? undefined : vehicle.places[placeAt]
  /** the picked compartment, while a tap on the photo is for one of its tools */
  const spotting = itemAt !== null && place?.frame && place.side === side.id ? { frame: place.frame, items: place.items } : null
  const view: Frame = spotting ? closeUp(spotting.frame) : [0, 0, 1, 1]
  const unit = (w * view[2]) / 260

  const at = (e: PointerEvent<SVGSVGElement>): Spot => {
    const r = e.currentTarget.getBoundingClientRect()
    const share = (v: number, from: number, size: number, off: number, len: number) => tidy(Math.min(1, Math.max(0, off + ((v - from) / size) * len)))
    return [share(e.clientX, r.left, r.width, view[0], view[2]), share(e.clientY, r.top, r.height, view[1], view[3])]
  }
  const box = ({ from: [ax, ay], to: [bx, by] }: { from: Spot; to: Spot }): Frame => [Math.min(ax, bx), Math.min(ay, by), tidy(Math.abs(ax - bx)), tidy(Math.abs(ay - by))]
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (placeAt === null) return
    if (spotting) { onSpot(at(e)); return }
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setDrag({ from: at(e), to: at(e) })
  }
  const up = (e: PointerEvent<SVGSVGElement>) => {
    if (!drag) return
    const f = box({ from: drag.from, to: at(e) })
    setDrag(null)
    // a tap or a slip of the finger is no frame
    if (f[2] * w > 12 && f[3] * h > 8) onFrame(f)
  }
  const rect = (f: Frame, cls: string, key: string | number) => (
    <g key={key}>
      <rect className="adm-vp-edge" strokeWidth={unit * 1.6} x={f[0] * w} y={f[1] * h} width={f[2] * w} height={f[3] * h} />
      <rect className={cls} strokeWidth={unit * 0.8} x={f[0] * w} y={f[1] * h} width={f[2] * w} height={f[3] * h} />
    </g>
  )
  return (
    <svg className={cx('adm-vp-board', placeAt !== null && 'draw')} viewBox={`${view[0] * w} ${view[1] * h} ${view[2] * w} ${view[3] * h}`}
      style={{ aspectRatio: `${w} / ${h}` }} role="img" aria-label={`${vehicle.label}, ${side.label}`}
      onPointerDown={down} onPointerMove={(e) => drag && setDrag({ ...drag, to: at(e) })} onPointerUp={up} onPointerCancel={() => setDrag(null)}>
      <image href={photoUrl(vehicle.id, side.id)} width={w} height={h} preserveAspectRatio="none" />
      {vehicle.places.map((p, k) => p.side === side.id && p.frame && (!spotting || k === placeAt) && rect(p.frame, cx('adm-vp-frame', k === placeAt && !spotting && 'on'), k))}
      {drag && rect(box(drag), 'adm-vp-frame on', 'drag')}
      {spotting?.items.map((i, k) => i.at && (
        <circle key={k} className={cx('adm-vp-spot', k === itemAt && 'on')} strokeWidth={unit * 0.8} cx={i.at[0] * w} cy={i.at[1] * h} r={unit * (k === itemAt ? 4 : 2.4)} />
      ))}
    </svg>
  )
}

/** Which side a new photo shows: the usual ones to tap, or a word of one's own («Atemschutz-Modul»). */
function SideSheet({ taken, onClose, onPick }: { taken: string[]; onClose: () => void; onPick: (label: string) => void }) {
  const C = appConfig.copy.admin.vehiclePhotos
  const [own, setOwn] = useState('')
  return (
    <Sheet open fit onClose={onClose} title={C.sideTitle}
      footer={<button type="button" className="ip-btn primary" disabled={!own.trim()} onClick={() => onPick(own.trim())}>{C.sideConfirm}</button>}>
      <div className="adm-vp-vehicles">
        {[C.sideLeft, C.sideRight, C.sideRear, C.sideRoof, C.sideCab].filter((l) => !taken.includes(l)).map((l) => <Chip key={l} onClick={() => onPick(l)}>{l}</Chip>)}
      </div>
      <label className="adm-field">
        <span className="adm-field-label">{C.sideOwn}</span>
        <input className="adm-input" value={own} maxLength={40} onChange={(e) => setOwn(e.target.value)} />
      </label>
    </Sheet>
  )
}

const names = (list: string[], more: string) => list.slice(0, 6).join(', ') + (list.length > 6 ? ` ${fillTemplate(more, { n: list.length - 6 })}` : '')

/** What the Excel would change, per vehicle and by name – nothing is saved before «Übernehmen». */
function ImportSheet({ parsed, lists, fleet, onClose, onTake }: {
  parsed: ParsedVehicle[]
  lists: VehicleInventory[]
  fleet: { id: string; label: string }[]
  onClose: () => void
  onTake: (lists: VehicleInventory[]) => void
}) {
  const C = appConfig.copy.admin.vehiclePhotos
  const Cc = appConfig.copy.admin.common2
  const rows = parsed.map((sheet) => {
    const vehicle = vehicleOfSheet(sheet.title, fleet)
    return { sheet, vehicle, ...mergeImport(lists.find((v) => v.id === vehicle.id), sheet, vehicle) }
  })
  // a second sheet for a vehicle that has one already is left out until somebody ticks it
  const [on, setOn] = useState<ReadonlySet<number>>(() => new Set(rows.flatMap((r, k) => (r.vehicle.id && rows.findIndex((x) => x.vehicle.id === r.vehicle.id) === k ? [k] : []))))
  const toggle = (k: number) => setOn((s) => {
    const next = new Set([...s].filter((x) => x === k || rows[x].vehicle.id !== rows[k].vehicle.id))
    if (!next.delete(k)) next.add(k)
    return next
  })
  const lines = (c: ImportChange, isNew: boolean) => [
    !isNew && c.added.length > 0 && `${C.added} ${names(c.added, C.more)}`,
    c.removed.length > 0 && `${C.removed} ${names(c.removed, C.more)}`,
    c.recounted.length > 0 && `${C.recounted} ${names(c.recounted, C.more)}`,
    c.framesLost.length > 0 && `${C.framesLost} ${names(c.framesLost, C.more)}`,
    c.spotsLost.length > 0 && `${C.spotsLost} ${names(c.spotsLost, C.more)}`,
  ].filter((l): l is string => !!l)
  return (
    <Sheet open onClose={onClose} title={C.importTitle} footer={(
      <>
        <button type="button" className="ip-btn" onClick={onClose}>{Cc.cancel}</button>
        <button type="button" className="ip-btn primary" disabled={on.size === 0} onClick={() => onTake([...on].map((k) => rows[k].doc))}>{C.importConfirm}</button>
      </>
    )}>
      <p className="adm-hint">{C.importHint}</p>
      <ul className="adm-vp-import">
        {rows.map((r, k) => {
          const isNew = !lists.some((v) => v.id === r.vehicle.id)
          const what = lines(r.change, isNew)
          return (
            <li key={k}>
              <label>
                <input type="checkbox" checked={on.has(k)} onChange={() => toggle(k)} />
                <span>
                  <b>{r.vehicle.label}</b>{r.vehicle.label !== r.sheet.title && <> · {fillTemplate(C.fromSheet, { name: r.sheet.title })}</>}
                  <small>{isNew && `${C.added} `}{C.size(r.sheet.places.reduce((n, p) => n + p.items.length, 0), r.sheet.places.length)}</small>
                  {!isNew && what.length === 0 && <small>{C.unchanged}</small>}
                  {what.map((l) => <small key={l}>{l}</small>)}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
    </Sheet>
  )
}
