// «Funktionen & Hilfe» as the launcher and the workspace mount it: the lazy overlay
// (./lazySurfaces) with its own fault line, and – for a tap before its chunk is in – the same
// window with the loading line. That window already owns Esc and the ✕, so nothing behind it
// takes the key meanwhile.

import { Suspense } from 'react'
import { SurfaceBoundary } from '../components/SurfaceBoundary'
import { LoadingStatus } from '../components/ShellLoader'
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { Overlay } from '../lib/overlays'
import { HelpOverlay } from './lazySurfaces'

export function HelpSheet({ onClose }: { onClose: () => void }) {
  const { help, loading, closeDialog } = appConfig.copy
  return (
    <SurfaceBoundary surface="help" onToMap={onClose}>
      <Suspense fallback={(
        <Overlay open onClose={onClose} className="help-modal" backdropClassName="help-scrim" ariaLabel={help.menu}>
          <div className="help-head">
            <span className="help-head-ic"><Icon id="info" /></span>
            <div className="help-head-tt"><h2>{help.menu}</h2></div>
            <button className="ip-x" onClick={onClose} aria-label={closeDialog}><Icon id="close" /></button>
          </div>
          <div className="workspace-loading"><LoadingStatus size="surface">{loading}</LoadingStatus></div>
        </Overlay>
      )}>
        <HelpOverlay onClose={onClose} />
      </Suspense>
    </SurfaceBoundary>
  )
}
