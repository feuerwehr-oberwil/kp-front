// The phone's own «Teilen» sheet for an address or a message. Android's web view has no `navigator.share`, so
// the Android app opens the sheet through its Share plugin. (The iPhone app has it, and its own
// Share plugin takes files only.)
const inPage = () => typeof navigator.share === 'function'

/** False in a desktop browser without a share target: draw no control there. */
export const canShareLink = () => inPage() || import.meta.env.MODE === 'android'

/** A sheet that the person closes is no error. */
async function open(data: { url: string } | { text: string }): Promise<void> {
  try {
    if (inPage()) await navigator.share(data)
    else if (import.meta.env.MODE === 'android') await (await import('@capacitor/share')).Share.share(data)
  } catch { /* closed, or not taken: what was to be sent stays on the screen to copy */ }
}

/** Opens the sheet with an address. */
export const shareLink = (url: string) => open({ url })
/** …with a message, its link inside the text (components/PointShareSheet). */
export const shareText = (text: string) => open({ text })
