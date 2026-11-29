import { useEffect, useLayoutEffect, useRef } from 'react'

/** Run `onHide` when the page goes away – the tab closed, a reload, the phone's browser putting the
 *  page in the background for good (`pagehide`; no unmount runs then). For a value a gesture holds
 *  that is only saved once the gesture ends (LayerPanel · RadarOpacity): a page left mid-drag keeps
 *  it. The latest `onHide` is used, so callers need not memoise it. */
export function usePageHide(onHide: () => void): void {
  const latest = useRef(onHide)
  useLayoutEffect(() => { latest.current = onHide })
  useEffect(() => {
    const hide = () => latest.current()
    window.addEventListener('pagehide', hide)
    return () => window.removeEventListener('pagehide', hide)
  }, [])
}
