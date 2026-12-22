import { useConfig } from './ConfigContext'
import { FIRST_READS_MAX_MS } from '../lib/firstReads'
import { useLate } from '../lib/useLate'
import { Card, EmptyState, SettingsNote, SettingsSheet } from './ui'
import { ConfigBackup } from './ConfigBackup'
import { ConfigHistory } from './ConfigHistory'
import { appConfig } from './adminAppConfig'

// System › Sicherung. Reuses the loaded config document from ConfigContext as the export
// source; an import re-seeds every Station page through applyServerConfig.
export function BackupView() {
  const { draft: cfg, loadError, applyServerConfig } = useConfig()
  const C = appConfig.copy.admin
  // One loading line for the page: the rows of the sheet are taller than a line, so the card
  // under it would move down when the document lands. Bounded like every admin page of cards
  // (lib/firstReads), and the history is mounted meanwhile: it reads on its own, and it is what
  // somebody whose configuration does not load has come for.
  const reading = !cfg && !loadError
  const late = useLate(reading, FIRST_READS_MAX_MS)
  const waiting = reading && !late
  // The export/import block is a SHEET of settings rows — «Letzte Änderung» and «Konfiguration»
  // — not prose with two buttons under it (ConfigBackup renders the rows). The page head (h1 +
  // lede) already names the page, so the sheet carries no title of its own; its caption is the
  // sentence that used to stand above the buttons.
  return (<>
    {waiting && <EmptyState loading message={C.common.configLoading} />}
    <div className="adm-editor" hidden={waiting}>
      <SettingsSheet caption={C.backup.caption}>
        {cfg
          ? <ConfigBackup config={cfg} onImported={applyServerConfig} />
          : loadError
            ? <EmptyState tone="err" message={loadError} />
            : <SettingsNote><EmptyState loading message={C.common.configLoading} /></SettingsNote>}
      </SettingsSheet>
      {/* The kept configurations, under the file export they belong with: both answer «how do I
          get the old one back». Until now this page offered only the half that requires having
          thought ahead — the history is the half that works after the fact, and it was
          reachable only over SSH. */}
      <Card title={C.backup.histTitle} caption={C.backup.histCaption}>
        <ConfigHistory onRestored={applyServerConfig} />
      </Card>
    </div>
  </>)
}
