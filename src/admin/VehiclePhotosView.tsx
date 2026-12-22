import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Chip } from '../components/Chip'
import { BackRow, ListGroup, ListRow } from '../components/ListRow'
import { ShellLoader } from '../components/ShellLoader'
import { SearchField } from '../components/SearchField'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { prepareUploadImage } from '../lib/imagePrep'
import { closeUp, type Frame, type InventoryPlace, type LoadedInventory, type Spot } from '../lib/inventory'
import { Sheet } from '../lib/overlays'
import { appConfig } from './adminAppConfig'
import { apiErrorText } from './apiErrors'
import { getPath, useConfig } from './ConfigContext'
import { inventorySlug, mergeImport, vehicleOfSheet, type ImportChange, type ParsedVehicle } from './inventoryImport'
import { deleteInventory, parseInventoryFile, readInventories, saveInventory, saveVehiclePhoto } from './stationDataApi'
import { ActionMenu, Card, EmptyState } from './ui'
import './vehiclePhotos.css'

// Verwaltung › Fahrzeuge & Material › Fahrzeugfotos (owner picks 22.12.2026): what the search
// «Geräte» shows. The LIST comes from the station's own inventory Excel and is only read here; the
// PHOTOS, one per vehicle side, are uploaded here, each compartment gets one frame on its photo and
// a tool, where it helps, its own point – that is where the arrow points (components/inventory).
//
// Every change saves the vehicle's whole document at once (PUT inventory:<vehicle>), in order; a
// save that fails keeps the change on screen, offers to send it again and goes along with the next
// one. «Rückgängig» walks back through this visit's changes, up to a photo that was replaced.

/** the longest edge a photo is stored with: a compartment enlarged on a phone still shows its boxes */
const PHOTO_EDGE = 2560

type Load = 'loading' | 'error' | 'ok'
type Save = 'saved' | 'saving' | { failed: string }

/** Does `old` show a photo another one has been stored over since? There is no way back to it. */
const outdated = (old: LoadedInventory, now: LoadedInventory) =>
  old.id === now.id && old.sides.some((s) => now.sides.some((n) => n.id === s.id && n.url !== s.url))

export function VehiclePhotosView() {
  const C = appConfig.copy.admin.vehiclePhotos
  const { draft } = useConfig()
  const fleet = (getPath(draft, ['fleet', 'vehicles']) ?? []) as { id: string; label: string }[]
  const [load, setLoad] = useState<Load>('loading')
  const [lists, setLists] = useState<LoadedInventory[]>([])
  const [vehicleId, setVehicleId] = useState('')
  const [save, setSave] = useState<Save>('saved')
  const [undo, setUndo] = useState<LoadedInventory[]>([])
  const [parsed, setParsed] = useState<ParsedVehicle[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const excelRef = useRef<HTMLInputElement>(null)
  const queue = useRef(Promise.resolve())

  const reload = () => readInventories().then((l) => { show(l); setLoad('ok') }, () => setLoad('error'))
  useEffect(() => { void reload() }, [])

  const vehicle = lists.find((v) => v.id === vehicleId) ?? lists[0]
  /** the lists as last changed: a photo takes seconds to upload, and what was framed meanwhile must
   *  be in the document its answer writes */
  const latest = useRef(lists)
  /** the vehicles whose last change is not stored yet */
  const unsaved = useRef(new Set<string>())
  const show = (next: LoadedInventory[]) => { latest.current = next; setLists(next) }
  const send = () => {
    setSave('saving')
    queue.current = queue.current.then(async () => {
      for (const id of [...unsaved.current]) {
        const doc = latest.current.find((v) => v.id === id)
        unsaved.current.delete(id)
        try { if (doc) await saveInventory(doc) } catch (e) { unsaved.current.add(id); throw e }
      }
    }).then(
      () => setSave(unsaved.current.size ? 'saving' : 'saved'),
      (e: unknown) => setSave({ failed: apiErrorText(e, C.saveFailed) }),
    )
  }
  const put = (next: LoadedInventory) => {
    show(latest.current.map((v) => (v.id === next.id ? next : v)))
    unsaved.current.add(next.id)
    send()
  }
  const change = (id: string, to: (v: LoadedInventory) => LoadedInventory) => {
    const from = latest.current.find((v) => v.id === id)
    if (!from) return
    const next = to(from)
    setUndo((u) => [...u, from].filter((old) => !outdated(old, next)).slice(-50))
    put(next)
  }
  const back = () => { const last = undo[undo.length - 1]; if (last) { setUndo((u) => u.slice(0, -1)); setVehicleId(last.id); put(last) } }

  const readExcel = async (file: File) => {
    setError(null)
    try { setParsed(await parseInventoryFile(file)) } catch (e) { setError(apiErrorText(e, C.readFailed)) }
  }

  return (
    <>
      <Card className="adm-vp-card" title={C.cardTitle} caption={C.cardCaption} tip={C.importTip} action={(
        <>
          {undo.length > 0 && <button type="button" className="btn adm-int-btn" onClick={back}><Icon id="undo" />{C.undo}</button>}
          <button type="button" className={cx('btn', lists.length ? 'adm-int-btn' : 'adm-save-btn')} disabled={load !== 'ok' || save !== 'saved'} onClick={() => excelRef.current?.click()}>{C.import}</button>
          <input ref={excelRef} type="file" accept=".xlsx" className="file-picker" tabIndex={-1} aria-hidden
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void readExcel(f) }} />
        </>
      )}>
        {error && <p className="adm-state adm-state-err" role="alert">{error}</p>}
        {typeof save === 'object' && (
          <p className="adm-state adm-state-err" role="alert">
            {save.failed} <button type="button" className="btn adm-int-btn" onClick={send}>{C.retry}</button>
          </p>
        )}
        {load === 'loading' && <EmptyState loading message={C.loading} />}
        {load === 'error' && <EmptyState tone="err" message={C.loadError} />}
        {load === 'ok' && !vehicle && <EmptyState message={C.none} hint={C.noneHint} />}
        {load === 'ok' && vehicle && (
          <>
            <div className="adm-vp-vehicles" role="group" aria-label={C.vehicles}>
              {lists.map((v) => <Chip key={v.id} selected={v.id === vehicle.id} onClick={() => setVehicleId(v.id)}>{v.label}</Chip>)}
              <span className="adm-vp-save" role="status">{save === 'saving' ? C.saving : save === 'saved' ? C.saved : ''}</span>
            </div>
            <VehicleEditor key={vehicle.id} vehicle={vehicle} onChange={(to) => change(vehicle.id, to)} onGone={() => { setUndo([]); void reload() }} />
          </>
        )}
      </Card>
      {parsed && (
        <ImportSheet parsed={parsed} lists={lists} fleet={fleet} onClose={() => setParsed(null)}
          onDone={() => { setParsed(null); setUndo([]); void reload() }} />
      )}
    </>
  )
}

/** A compartment as the Excel gives it, without frame and points. */
const bare = (p: InventoryPlace): InventoryPlace => ({ label: p.label, items: p.items.map((i) => ({ label: i.label, qty: i.qty })) })

/** One vehicle: its photos, the photo at work with its frames, the compartments beside it. */
function VehicleEditor({ vehicle, onChange, onGone }: { vehicle: LoadedInventory; onChange: (to: (v: LoadedInventory) => LoadedInventory) => void; onGone: () => void }) {
  const C = appConfig.copy.admin.vehiclePhotos
  const [sideId, setSideId] = useState(vehicle.sides[0]?.id ?? '')
  const [placeAt, setPlaceAt] = useState<number | null>(null)
  /** the picked compartment's tools instead of the list of compartments */
  const [inside, setInside] = useState(false)
  const [itemAt, setItemAt] = useState<number | null>(null)
  /** a photo picked for a side: null = a new one, its name still to be asked */
  const [photo, setPhoto] = useState<{ file: File; side: string | null } | null>(null)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const forSide = useRef<string | null>(null)

  const side = vehicle.sides.find((s) => s.id === sideId) ?? vehicle.sides[0]
  const place = placeAt === null ? undefined : vehicle.places[placeAt]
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
  const pickPhoto = (id: string | null) => { forSide.current = id; fileRef.current?.click() }
  /** Store the photo; frames stay – a new picture of the same side usually shows them in place. */
  const storePhoto = async (file: File, label: string, id = inventorySlug(label)) => {
    setPhoto(null); setError(null)
    try {
      const small = await prepareUploadImage(file, PHOTO_EDGE)
      const size = await createImageBitmap(small)
      const url = await saveVehiclePhoto(vehicle.id, id, small)
      const next = { id, label, w: size.width, h: size.height, url }
      onChange((v) => ({ ...v, sides: v.sides.some((s) => s.id === id) ? v.sides.map((s) => (s.id === id ? next : s)) : [...v.sides, next] }))
      setSideId(id)
    } catch (e) { setError(apiErrorText(e, C.photoFailed)) }
  }
  /** Take a photo out of the list, with the frames and points on it. The picture itself stays stored
   *  until the vehicle goes: «Rückgängig» brings all of it back. */
  const removeSide = (id: string) => onChange((v) => ({ ...v, sides: v.sides.filter((s) => s.id !== id), places: v.places.map((p) => (p.side === id ? bare(p) : p)) }))

  const row = (p: InventoryPlace, k: number) => (
    <ListRow key={k} on={k === placeAt} title={p.label || C.noPlace} sub={C.entries(p.items.length)}
      end={p.frame ? <Icon id="check" /> : undefined} chevron={!!p.frame} onClick={() => pickPlace(k)} />
  )
  const here = vehicle.places.map((p, k) => [p, k] as const)
  const framed = here.filter(([p]) => p.side === side?.id && p.frame)
  const open = here.filter(([p]) => !p.frame)

  return (
    <>
      {error && <p className="adm-state adm-state-err" role="alert">{error}</p>}
      <div className="adm-vp-sides">
        {vehicle.sides.map((s) => (
          <div key={s.id} className={cx('adm-vp-side', s.id === side?.id && 'on')}>
            <button type="button" aria-pressed={s.id === side?.id} onClick={() => pickSide(s.id)}>
              <img src={s.url} alt="" /><span>{s.label}</span>
            </button>
            <ActionMenu ariaLabel={s.label} actions={[
              { label: C.replacePhoto, onClick: () => pickPhoto(s.id) },
              { label: C.removePhoto, onClick: () => removeSide(s.id), danger: true },
            ]} />
          </div>
        ))}
        <button type="button" className="adm-vp-add" onClick={() => pickPhoto(null)}><Icon id="plus" />{C.addPhoto}</button>
        <input ref={fileRef} type="file" accept="image/*" className="file-picker" tabIndex={-1} aria-hidden
          onChange={(e) => {
            const f = e.target.files?.[0]; e.target.value = ''
            const known = vehicle.sides.find((s) => s.id === forSide.current)
            if (f && known) void storePhoto(f, known.label, known.id)
            else if (f) setPhoto({ file: f, side: null })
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
      {photo && <SideSheet taken={vehicle.sides.map((s) => s.label)} onClose={() => setPhoto(null)} onPick={(label) => void storePhoto(photo.file, label)} />}
      {removing && <RemoveSheet vehicle={vehicle} onClose={() => setRemoving(false)} onGone={onGone} />}
    </>
  )
}

/** The one step here without a way back, so it is asked: the list goes with its photos and frames. */
function RemoveSheet({ vehicle, onClose, onGone }: { vehicle: LoadedInventory; onClose: () => void; onGone: () => void }) {
  const C = appConfig.copy.admin.vehiclePhotos
  const Cc = appConfig.copy.admin.common2
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    setBusy(true); setError(null)
    try {
      await deleteInventory((id) => id === `inventory:${vehicle.id}` || id.startsWith(`inventory:${vehicle.id}:`))
      onGone()
    } catch (e) { setError(apiErrorText(e, C.removeFailed)); setBusy(false) }
  }
  return (
    <Sheet open fit onClose={onClose} title={C.removeVehicle} footer={(
      <>
        <button type="button" className="ip-btn" onClick={onClose}>{Cc.cancel}</button>
        <button type="button" className="ip-btn ip-btn-danger" disabled={busy} onClick={() => void submit()}>{busy && <ShellLoader />}{Cc.remove}</button>
      </>
    )}>
      <p className="adm-confirm-body">{fillTemplate(C.removeBody, { name: vehicle.label })}</p>
      {error && <p className="adm-state adm-state-err" role="alert">{error}</p>}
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
  vehicle: LoadedInventory
  side: LoadedInventory['sides'][number]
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
  const view: Frame = spotting ? closeUp(side, spotting.frame, null, w / h) : [0, 0, 1, 1]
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
      <image href={side.url} width={w} height={h} preserveAspectRatio="none" />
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
      footer={<button type="button" className="ip-btn primary" disabled={!inventorySlug(own)} onClick={() => onPick(own.trim())}>{C.sideConfirm}</button>}>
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
function ImportSheet({ parsed, lists, fleet, onClose, onDone }: {
  parsed: ParsedVehicle[]
  lists: LoadedInventory[]
  fleet: { id: string; label: string }[]
  onClose: () => void
  onDone: () => void
}) {
  const C = appConfig.copy.admin.vehiclePhotos
  const Cc = appConfig.copy.admin.common2
  const rows = parsed.map((sheet) => {
    const vehicle = vehicleOfSheet(sheet.title, fleet)
    return { sheet, vehicle, ...mergeImport(lists.find((v) => v.id === vehicle.id), sheet, vehicle) }
  })
  // a second sheet for a vehicle that has one already is left out until somebody ticks it
  const [on, setOn] = useState<ReadonlySet<number>>(() => new Set(rows.flatMap((r, k) => (r.vehicle.id && rows.findIndex((x) => x.vehicle.id === r.vehicle.id) === k ? [k] : []))))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const toggle = (k: number) => setOn((s) => {
    const next = new Set([...s].filter((x) => x === k || rows[x].vehicle.id !== rows[k].vehicle.id))
    if (!next.delete(k)) next.add(k)
    return next
  })
  const submit = async () => {
    setBusy(true); setError(null)
    try {
      for (const k of on) await saveInventory(rows[k].doc)
      onDone()
    } catch (e) { setError(apiErrorText(e, C.saveFailed)); setBusy(false) }
  }
  const lines = (c: ImportChange, isNew: boolean) => [
    !isNew && c.added.length > 0 && `${C.added} ${names(c.added, C.more)}`,
    c.removed.length > 0 && `${C.removed} ${names(c.removed, C.more)}`,
    c.framesLost.length > 0 && `${C.framesLost} ${names(c.framesLost, C.more)}`,
    c.spotsLost.length > 0 && `${C.spotsLost} ${names(c.spotsLost, C.more)}`,
  ].filter((l): l is string => !!l)
  return (
    <Sheet open onClose={onClose} title={C.importTitle} footer={(
      <>
        <button type="button" className="ip-btn" onClick={onClose}>{Cc.cancel}</button>
        <button type="button" className="ip-btn primary" disabled={busy || on.size === 0} onClick={() => void submit()}>{busy && <ShellLoader />}{C.importConfirm}</button>
      </>
    )}>
      <p className="adm-hint">{C.importHint}</p>
      {error && <p className="adm-state adm-state-err" role="alert">{error}</p>}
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
                  <small>{fillTemplate(isNew ? C.newVehicle : C.knownVehicle, { n: r.sheet.places.reduce((n, p) => n + p.items.length, 0), places: r.sheet.places.length })}</small>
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
