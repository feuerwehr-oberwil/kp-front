import { getIncidentMeta } from './incidents'

// The text the Leitstelle sent with an Einsatz, as the Rapport reads it (ReportPreflight splits it
// with lib/alarmText). It is not part of the list's IncidentMeta, so it costs a read of its own –
// made once the Einsatz is on screen (workspace/useWarmUps), so the Rapport opens with the
// Alarmmeldung in place instead of pushing its form down a second later (22.12.2026).

/** The last text read per Einsatz id, for this page load. The Rapport shows it while a new read
 *  runs or fails (Astra hunt kp-front-6); the text is the server's and never edited here, so a
 *  stale copy is at worst the message before an Einsatzdaten correction. */
export const lastDispatchText = new Map<string, string>()

/** Read it from the server and remember it. Rejects when the read fails – the caller says so. */
export async function readDispatchText(id: string): Promise<string> {
  // without the workspace blob: only `text` is read here
  const text = (await getIncidentMeta(id)).text ?? ''
  lastDispatchText.set(id, text)
  return text
}
