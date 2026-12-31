import { Overlays } from '../lib/ui'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { getDeploymentConfig } from '../lib/deploymentConfig'
import { apiErrorText } from './apiErrors'
import { adminLogout } from './adminAuth'
import { IconSprite, Icon } from '../lib/icons'
import { InfoTip } from './InfoTip'
import { ConfirmButton } from './ui'
import { ConfigProvider, ConfigGate, ConfigAutosaveStatus, useConfig } from './ConfigContext'
import { loadPrefs, savePrefs } from '../lib/prefs'
import { ADMIN_NAV, adminAreaOf, adminSectionFromPath, adminSectionHref, resolveAdminSection, type SectionId } from './adminNavigation'
import { appConfig } from './adminAppConfig'
import { IdentitySection, DoctrineSection, AlarmsSection, FleetSection, LayersSection, ModulesSection } from './ConfigSections'
import { MembersView } from './MembersView'
import { RosterView } from './RosterView'
import { ConnectionsView } from './ConnectionsView'
import { StatusView } from './StatusView'
import { SettingsFileView } from './SettingsFileView'
import { StationWorkbookView } from './StationWorkbookView'
import { MaterialView } from './MaterialView'
import { SystemView } from './SystemView'
import { BackupView } from './BackupView'
import { IncidentHistoryView } from './IncidentHistoryView'
import { ChecklistsView } from './ChecklistsView'
import { ObjectVisitsView } from './ObjectVisitsView'
import { BoardTemplatesView } from './BoardTemplatesView'
import { VehiclePhotosView } from './VehiclePhotosView'

/** A nav entry's resolved label/title/lede/tip from the active locale's copy catalogue.
 *  ⚠️ The lede is OPTIONAL: a page whose surfaces already say what they are (Objektpläne) drops
 *  it rather than repeating its own sidebar entry in a sentence — the ⓘ on the h1 keeps the
 *  explanation. Missing must render nothing at all, not an empty paragraph holding its margin. */
function navCopy(id: SectionId): { label: string; title: string; lede?: string; tip?: string } {
  const c = appConfig.copy.admin.nav[id] as { label: string; title: string; lede?: string; tip?: string }
  return c
}

/** Explicit URLs win over the remembered page. Unknown explicit paths land on Status,
 *  never on an unrelated cookie choice; only bare /admin resumes the last visited page. */
function initialSection(): SectionId {
  return adminSectionFromPath(window.location.pathname)
    ?? resolveAdminSection(loadPrefs().adminSection)
    ?? 'status'
}

// Pages that read the shared config document – they get the ConfigGate (draft-loading state).
// 'mannschaft' and 'verbindungen' are on it for the few config fields between their own data.
const CONFIG_SECTIONS = new Set<SectionId>(['status', 'identitaet', 'doktrin', 'alarme', 'fahrzeuge', 'material', 'fahrzeugfotos', 'ebenen', 'objektplaene', 'mannschaft', 'objektbesuche', 'verbindungen'])
// Of those, the ones that EDIT it say whether they saved.
const AUTOSAVE_SECTIONS = new Set<SectionId>(['identitaet', 'doktrin', 'alarme', 'fahrzeuge', 'ebenen', 'mannschaft', 'objektbesuche', 'verbindungen'])

/** `go` takes a page id, or a place on a page (`verbindungen#alarme`). */
function renderSection(id: SectionId, go: (target: string) => void) {
  switch (id) {
    case 'status': return <StatusView onNavigate={go} />
    case 'einsaetze': return <IncidentHistoryView />
    case 'sicherung': return <BackupView />
    case 'system': return <SystemView onNavigate={go} />
    case 'mannschaft': return <RosterView />
    case 'mitglieder': return <MembersView />
    case 'verbindungen': return <ConnectionsView onNavigate={go} />
    case 'objektplaene': return <ModulesSection />
    case 'ebenen': return <LayersSection />
    // reference datasets, not config fields: no draft, outside the ConfigGate
    case 'checklisten': return <ChecklistsView />
    case 'tafel': return <BoardTemplatesView />
    // a viewer: the Mittel catalogue is written by the Arbeitsmappe alone, so it only links there
    case 'material': return <MaterialView onNavigate={go} />
    case 'fahrzeugfotos': return <VehiclePhotosView />
    // parsed and applied SERVER-side: a draft here would be the client-side full-document write
    // the workbook exists to avoid
    case 'arbeitsmappe': return <StationWorkbookView />
    // the module's `objectVisits` config section (autosaved) plus its own admin API
    case 'objektbesuche': return <ObjectVisitsView onNavigate={go} />
    case 'identitaet': return <IdentitySection />
    case 'fahrzeuge': return <FleetSection />
    case 'alarme': return <AlarmsSection />
    case 'doktrin': return <DoctrineSection />
    case 'einstellungen': return <SettingsFileView />
  }
}

/** «Abmelden»; asks first while a change of the settings is not stored. */
function LogoutButton({ onLogout }: { onLogout: () => void }) {
  const C = appConfig.copy.admin.shell
  const { dirty } = useConfig()
  return dirty
    ? <ConfirmButton className="btn adm-logout" label={C.logout} question={C.signOutUnsaved} danger onConfirm={onLogout} />
    : <button type="button" className="btn adm-logout" onClick={onLogout}>{C.logout}</button>
}

// Desktop admin chrome: a calm header bar over a left sidebar nav + a content column.
// NOT the 3am-tablet ergonomics of the field app — this is a back-office surface — but
// the controls still respect --tap and the global token palette so day/night both work.
// On narrow widths the sidebar collapses to a toggleable slide-in drawer.
export function AdminShell({ onSignedOut }: { onSignedOut: () => void }) {
  const [signOutError, setSignOutError] = useState<string | null>(null)
  /** «Abmelden» ends the Verwaltung and nothing else: the login of the app stays, so the next alarm
   *  opens on this device. Not confirmed by the server = still open, so it says so. */
  const signOut = async () => {
    setSignOutError(null)
    try { await adminLogout() } catch (e) { setSignOutError(apiErrorText(e)); return }
    onSignedOut()
  }
  const C = appConfig.copy.admin
  const appName = getDeploymentConfig().identity?.appName ?? 'KP Front'
  // Local route state; stable paths and popstate give every page refresh/Back support. Navigation
  // changes only the page: the one ConfigProvider stays mounted, preserving its draft and guards.
  const [section, setSection] = useState<SectionId>(initialSection)
  const mainRef = useRef<HTMLElement>(null)
  // Mobile drawer open state — desktop ignores this (sidebar is always shown).
  const [navOpen, setNavOpen] = useState(false)

  /** Shows a page without touching history – the one place section state and prefs change. */
  const show = (id: SectionId) => {
    setSection(id)
    setNavOpen(false)
    savePrefs({ ...loadPrefs(), adminSection: id })
  }

  useEffect(() => {
    const initial = initialSection()
    savePrefs({ ...loadPrefs(), adminSection: initial })
    // canonical URL for whatever was asked (bare /admin, a single segment, an old id)
    window.history.replaceState(window.history.state, '', adminSectionHref(initial) + window.location.search + window.location.hash)
    const onPop = () => show(initialSection())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => { if (mainRef.current) mainRef.current.scrollTop = 0 }, [section])
  // the phone's sections drawer closes on Escape as on its scrim (S8, 20.10.2026)
  useEffect(() => {
    if (!navOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [navOpen])

  const activeCopy = navCopy(section)
  const area = adminAreaOf(section)
  const isConfig = CONFIG_SECTIONS.has(section)

  const select = (id: SectionId, hash = '') => {
    const href = adminSectionHref(id) + hash
    if (window.location.pathname + window.location.hash !== href) window.history.pushState(null, '', href)
    show(id)
  }
  /** A page's «go there»: pages name their target as plain text, and an unknown one does nothing. */
  const go = (target: string) => {
    const [page, place] = target.split('#')
    const id = resolveAdminSection(page)
    if (id) select(id, place ? `#${place}` : '')
  }

  const follow = (event: MouseEvent<HTMLAnchorElement>, id: SectionId) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    select(id)
  }

  return (
    <ConfigProvider>
      <div className="adm">
        <IconSprite /><Overlays />

        <header className="adm-header">
          <div className="adm-header-left">
            <button
              type="button"
              className="adm-navtoggle"
              aria-label={navOpen ? C.shell.closeSections : C.shell.openSections}
              aria-expanded={navOpen}
              onClick={() => setNavOpen((o) => !o)}
            >
              <Icon id={navOpen ? 'close' : 'menu'} />
            </button>
            <span className="adm-station">{appName}</span>
            <span className="adm-verwaltung">{C.shell.verwaltung}</span>
          </div>
          <div className="adm-header-right">
            {/* docs/ is written for exactly this reader and was linked from nowhere in /admin.
                Persistent rather than per-page: whatever the question is, the answer is in the
                same manual. Address lives in the copy layer so a fork retargets it once. */}
            <a className="adm-link adm-header-out" href={`${C.docs.repo}${C.docs.root}`} target="_blank" rel="noreferrer">
              {C.shell.docs}
            </a>
            <a className="adm-link adm-header-out" href="/">{C.shell.toLageMap}</a>
            {signOutError && <span className="adm-field-hint err" role="alert">{signOutError}</span>}
            <LogoutButton onLogout={() => void signOut()} />
          </div>
        </header>

        <div className="adm-save-alert" role="status">
          <ConfigAutosaveStatus scope="attention" />
        </div>

        <div className="adm-body">
          <nav
            className={`adm-side${navOpen ? ' open' : ''}`}
            aria-label={C.shell.navAria}
          >
            {/* Phone only (admin.css · .adm-side-out): the header's two links move in here, so the
                bar keeps room for the station name and Abmelden — at 390px the four of them had
                squeezed the name down to «F…». On top of the drawer, not under the areas:
                «Zur Karte» is the way out and should not need a scroll to find. */}
            <div className="adm-side-group adm-side-out">
              <ul className="adm-side-list">
                <li>
                  <a className="adm-side-item" href="/">
                    <Icon id="map" className="adm-side-ic" />
                    <span className="adm-side-label">{C.shell.toLageMapNav}</span>
                  </a>
                </li>
                <li>
                  <a className="adm-side-item" href={`${C.docs.repo}${C.docs.root}`} target="_blank" rel="noreferrer">
                    <Icon id="info" className="adm-side-ic" />
                    <span className="adm-side-label">{C.shell.docs}</span>
                  </a>
                </li>
              </ul>
            </div>
            <div className="adm-side-group">
              <ul className="adm-side-list">
                {ADMIN_NAV.map((group) => {
                  const active = group.id === area.id
                  return (
                    <li key={group.id}>
                      <a
                        className={`adm-side-item${active ? ' on' : ''}`}
                        href={adminSectionHref(group.entries[0])}
                        aria-current={active ? 'page' : undefined}
                        onClick={(event) => follow(event, group.entries[0])}
                      >
                        <Icon id={group.icon} className="adm-side-ic" />
                        <span className="adm-side-label">{C.nav[group.heading]}</span>
                      </a>
                    </li>
                  )
                })}
              </ul>
            </div>
          </nav>

          {/* scrim closes the mobile drawer on tap-away */}
          {navOpen && (
            <button
              type="button"
              className="adm-side-scrim"
              aria-label={C.shell.closeSections}
              onClick={() => setNavOpen(false)}
            />
          )}

          <main className="adm-main" ref={mainRef}>
            <div className="adm-col">
              {area.entries.length > 1 && (
                <nav className="adm-tabs" aria-label={C.nav[area.heading]}>
                  {area.entries.map((id) => (
                    <a key={id} className={id === section ? 'on' : undefined} href={adminSectionHref(id)}
                      aria-current={id === section ? 'page' : undefined} onClick={(event) => follow(event, id)}>
                      {navCopy(id).label}
                    </a>
                  ))}
                </nav>
              )}
              {/* Status is its own headline: what is open, or that everything runs */}
              {section !== 'status' && (
                <div className="adm-pagehead">
                  <div>
                    <h1 className="adm-h1">
                      {activeCopy.title}
                      {/* The page's own ⓘ. `tip` had been in the copy catalogue for months and was
                          rendered nowhere, so every page that had more to say than one sentence
                          said it in the lede — which is how a caption becomes a paragraph. The
                          lede is now what the page IS; the tip is how it works. */}
                      {activeCopy.tip && <InfoTip label={activeCopy.title} text={activeCopy.tip} />}
                    </h1>
                    {activeCopy.lede && <p className="adm-lede">{activeCopy.lede}</p>}
                  </div>
                  {AUTOSAVE_SECTIONS.has(section) && <ConfigAutosaveStatus scope="calm" />}
                </div>
              )}

              {isConfig ? (
                <ConfigGate>
                  <div className="adm-editor">
                    {renderSection(section, go)}
                  </div>
                </ConfigGate>
              ) : (
                renderSection(section, go)
              )}
            </div>
          </main>
        </div>
      </div>
    </ConfigProvider>
  )
}
