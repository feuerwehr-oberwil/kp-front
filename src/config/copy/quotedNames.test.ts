import { describe, expect, it } from 'vitest'
import { de } from './de'
import { en } from './en'
import { fr } from './fr'
import { it as itLoc } from './it'
import { adminCopy as deAdmin } from './de/admin'
import { adminCopy as enAdmin } from './en/admin'
import { adminCopy as frAdmin } from './fr/admin'
import { adminCopy as itAdmin } from './it/admin'

/* A sentence that sends somebody to a button quotes the button's name: «Zu Einsatz». The overlays
 * translated the sentence and left the quoted name German («dans «Zu Einsatz»»), so it named a
 * button that a French station does not have (polish sweep 22.12.2026). A German name stays quoted
 * only while the app really shows that German name in the locale. */

/** Quoted German that is right in every locale, each with its reason. */
const REALLY_GERMAN = new Map<string, string>([
  ['Neuer Einsatz', 'the push notification, which the server sends in German'],
  ['Mittel', 'a sheet of the workbook'],
  ['Quellen', 'a sheet of the workbook'],
  ['Anzahl', 'a column of the inventory file, which the import looks for in German'],
  ['Kommandant', 'the signature line printed on the Rapport'],
  ['Herkunft', 'the name of the data field on a vehicle symbol'],
  ['Erste Führung', 'the title of the FKS form'],
])

const values = (node: unknown): string[] =>
  typeof node === 'string' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(values) : []

/** «A › B» names two things on the way there. */
const quoted = (text: string) =>
  [...text.matchAll(/«([^«»]+)»/g)].flatMap((m) => m[1].split('›').map((part) => part.trim()))

const german = new Set([...values(de), ...values(deAdmin)])

describe('a quoted name is one the reader finds on the screen', () => {
  it.each([
    ['en', [...values(en), ...values(enAdmin)]],
    ['fr', [...values(fr), ...values(frAdmin)]],
    ['it', [...values(itLoc), ...values(itAdmin)]],
  ])('%s quotes no German name that it shows translated', (_locale, texts) => {
    const shown = new Set(texts)
    const wrong = texts.flatMap((text) => quoted(text)
      .filter((name) => german.has(name) && !shown.has(name) && !REALLY_GERMAN.has(name))
      .map((name) => `«${name}» in: ${text}`))
    expect(wrong).toEqual([])
  })
})
