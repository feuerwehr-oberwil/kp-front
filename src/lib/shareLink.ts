// The phone's own «Teilen» sheet for an address. Android's web view has no `navigator.share`, so
// the Android app opens the sheet through its Share plugin. (The iPhone app has it, and its own
// Share plugin takes files only.)
const inPage = () => typeof navigator.share === 'function'

/** False in a desktop browser without a share target: draw no control there. */
export const canShareLink = () => inPage() || import.meta.env.MODE === 'android'

/** Opens the sheet with `url`. A sheet that the person closes is no error. */
export async function shareLink(url: string): Promise<void> {
  try {
    if (inPage()) await navigator.share({ url })
    else if (import.meta.env.MODE === 'android') await (await import('@capacitor/share')).Share.share({ url })
  } catch { /* closed, or not taken: the address stays on the screen to copy */ }
}
