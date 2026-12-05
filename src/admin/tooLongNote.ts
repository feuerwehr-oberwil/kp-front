// The «too long» reason line of a Station form row – the admin's text for a bound in
// ./configGuards. Its own module because configGuards is also imported by the field app
// (objectVisits/folders, lib/karte/categories), which must not carry the admin's texts.

import { appConfig } from './adminAppConfig'
import { fillTemplate } from '../lib/format'
import { TEXT_MAX_LENGTH, fitsText } from './configGuards'

/** The reason line under a row that its writer holds for a length: the first of `fields`
 *  (bound, the form's label for the box, the value the writer checks) past its bound, as
 *  «<label>: höchstens <n> Zeichen – …». Null when every value fits. `stored`: the values are a
 *  stored original the save keeps (useStoredRows · keptOriginals), which refuses every save of
 *  the config until it is shortened or deleted – the line says that, not «not saved like this». */
export function tooLongNote(
  fields: ReadonlyArray<readonly [field: keyof typeof TEXT_MAX_LENGTH, label: string, value: string | null | undefined]>,
  stored = false,
): string | null {
  const over = fields.find(([field, , value]) => !fitsText(field, value))
  const { textTooLong, textTooLongStored } = appConfig.copy.admin.common
  return over ? fillTemplate(stored ? textTooLongStored : textTooLong, { field: over[1], n: TEXT_MAX_LENGTH[over[0]] }) : null
}
