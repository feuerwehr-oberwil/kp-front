import { type ChangeEvent, useEffect, useRef } from 'react'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { Menu, type MenuActionItem } from '../lib/overlays'
import { labelText, offeredPages, type BoardTemplate, type TemplatePage } from '../lib/boardTemplate'
import { SKIZZE } from '../lib/tafelPages'
import { isPhotoPage } from '../lib/tafelPhoto'
import type { FormAnno } from '../lib/boardForm'
import { Button, IconButton } from './Button'
import { Segmented } from './Segmented'

/**
 * The Tafel's page strip (10.10.2026): «Skizze» (the free board) · the pages added to this Einsatz
 * · «+ Seite». The pages are the app's ONE segmented control in its `tabs` form (they are pages of
 * one surface), on a floating bar of the top bar's own make, standing right under it — same left
 * edge, same corner, same 44px controls (owner, staging round 2). A tap switches; PageUp /
 * PageDown do the same when no field has the keyboard (Whiteboard). No swipe: a swipe pans the
 * board. A new Tafel shows only «Skizze» and «+ Seite» — no page is forced on anybody, and the
 * dropped «Womit beginnen?» cards stay dropped. Pages are named by their titles only; the FKS
 * sheet numbers stay in the template's metadata (owner, round 2).
 *
 * A PHOTO page (lib/tafelPhoto, owner 05.12.2026) is added from the same «+ Seite»: «Foto
 * aufnehmen» (the camera), «Foto aus der Mediathek» (the library, or a file on a desktop) and «Foto
 * aus dem Verlauf». It has no header of its own, so while one is open its «Seite entfernen» stands
 * at the end of the strip.
 */
export function TafelPageStrip({ pages, titles, current, templates, readOnly, onPick, onAdd, photo, onRemove }: {
  pages: FormAnno[]
  /** what each page is called — «Konzept 2» for a second Konzept (lib/boardForm · pageTitles) */
  titles?: ReadonlyMap<string, string>
  current: string
  templates: readonly BoardTemplate[]
  readOnly: boolean
  onPick: (page: string) => void
  /** add a template page — or, when it is already on the Tafel, go to it */
  onAdd: (tpl: BoardTemplate, page: TemplatePage) => void
  /** the photo items of «+ Seite»: a picked camera or library file, and «Foto aus dem Verlauf».
   *  Absent: no photo items (no Verlauf to write the picture to) */
  photo?: { file: (f: File) => void; verlauf: () => void }
  /** «Seite entfernen» for the open photo page */
  onRemove?: () => void
}) {
  const T = appConfig.copy.tafel
  // a photo page is no template page, whatever its ids (a station template may be «kp-foto» too)
  const added = new Set(pages.filter((p) => !isPhotoPage(p)).map((p) => `${p.form.tpl.id}/${p.form.page.id}`))
  // just the pages, by their titles (owner, 10.10. evening: «they are just our templates that
  // could be done in any other way» — no template name heading them). A repeatable page stays on
  // offer after it is added (each tap a page of its own); any other is marked «schon da», and a
  // tap goes to it.
  const items: MenuActionItem[] = templates.flatMap((tpl) => [
    ...offeredPages(tpl).map((p) => {
      const there = !p.repeatable && added.has(`${tpl.id}/${p.id}`)
      return {
        label: (
          <span className="tps-item">
            <span className="tps-name">{labelText(p.title)}</span>
            {there ? <span className="tps-there"><Icon id="check" />{T.alreadyThere}</span> : null}
          </span>
        ),
        onClick: () => onAdd(tpl, p),
      }
    }),
  ])
  // the photos: one picture each, through the quick photo's own path (the Verlauf row first).
  // ⚠️ `.file-picker`, never `hidden`: iOS opens no chooser for a display:none input (02-base)
  const camera = useRef<HTMLInputElement>(null)
  const library = useRef<HTMLInputElement>(null)
  const picked = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = '' // the same file twice in a row must still fire
    if (f) photo?.file(f)
  }
  const photoItems = photo ? [
    { kind: 'sep' as const },
    { label: <span className="tps-item"><Icon id="cam" /><span className="tps-name">{T.photoTake}</span></span>, onClick: () => camera.current?.click() },
    { label: <span className="tps-item"><Icon id="photo" /><span className="tps-name">{T.photoLibrary}</span></span>, onClick: () => library.current?.click() },
    { label: <span className="tps-item"><Icon id="verlauf" /><span className="tps-name">{T.photoVerlauf}</span></span>, onClick: photo.verlauf },
  ] : []
  const photoOpen = pages.some((p) => p.id === current && isPhotoPage(p))
  // the open page is always in view: on a phone the pages scroll sideways, and a page opened
  // from «+ Seite» (or restored on load) may sit past the edge
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const on = ref.current?.querySelector<HTMLElement>('.useg-btn.on')
    on?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [current, pages.length])
  return (
    <nav ref={ref} className="tps" aria-label={T.strip} onPointerDown={(e) => e.stopPropagation()} data-testid="tafel-strip">
      <Segmented
        tabs
        scroll
        ariaLabel={T.strip}
        value={current}
        onChange={onPick}
        options={[
          { value: SKIZZE, label: <><Icon id="pen" />{T.skizze}</> },
          ...pages.map((p) => ({ value: p.id, label: <><Icon id={isPhotoPage(p) ? 'photo' : 'doc'} />{titles?.get(p.id) ?? labelText(p.form.page.title)}</> })),
        ]}
      />
      {!readOnly && photoOpen && onRemove && (
        <IconButton label={T.removePage} title={T.removePage} onClick={onRemove}><Icon id="trash" /></IconButton>
      )}
      {!readOnly && photo && <>
        <input ref={camera} type="file" accept="image/*" capture="environment" className="file-picker" tabIndex={-1} aria-hidden onChange={picked} data-testid="tafel-photo-camera" />
        <input ref={library} type="file" accept="image/*" className="file-picker" tabIndex={-1} aria-hidden onChange={picked} data-testid="tafel-photo-library" />
      </>}
      {!readOnly && (
        <Menu
          side="top"
          align="start"
          // THE Add: framed «+ Seite» (Small roles (1), button sweep HEADS.10, 17.11.2026 – it was a
          // frameless quiet button and read as one more tab); on a phone the word goes UNDER the ＋
          // (09-whiteboard · .tps-add), never away
          trigger={<Button className="tps-add" icon={<Icon id="plus" />} aria-label={T.addPageTitle} title={T.addPageTitle}><span className="tps-add-word">{T.addPage}</span></Button>}
          items={[...items, ...photoItems]}
        />
      )}
    </nav>
  )
}
