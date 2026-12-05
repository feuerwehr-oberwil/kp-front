// Native boot registers once. Capture also sees journal links that stop propagation.
import { shareUrl } from './downloads'

document.addEventListener('click', (event) => {
  const link = event.target instanceof Element && event.target.closest('a[download][href]')
  if (!(link instanceof HTMLAnchorElement) || event.defaultPrevented) return
  event.preventDefault()
  void shareUrl(link.href, link.download)
}, true)
