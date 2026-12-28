// The rules both stores want accepted before somebody writes: above «Verbinden», and under the accounts
// of the login screen, because a tablet of the station has more people than the one who connected it.
import { RULES_URL, stationCopy as C } from '../config/copy/de/station'
import s from './station.module.css'

/** `before`: the words up to the link, which name the button or act that accepts. */
export function RulesLine({ before }: { before: string }) {
  return <p className={s.rules}>{before} <a href={RULES_URL} target="_blank" rel="noopener">{C.rules}</a> {C.rulesAfter}</p>
}
