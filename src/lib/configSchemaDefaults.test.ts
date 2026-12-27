import { describe, expect, it } from 'vitest'
import schema from '../../docs/config.schema.json'
import { appConfig } from '../config/appConfig'
import { hoseDefaults } from './hydraulics'

// The station file prints what an unset doctrine value means («# default 5», backend app/station_file).
// That number is `x-shipped` in the config schema; the value the app really uses lives here.
describe('shipped defaults in the config schema', () => {
  const doctrine: Record<string, { 'x-shipped'?: unknown }> = schema.$defs.DoctrineConfig.properties
  const shipped = Object.entries(doctrine).flatMap(([key, prop]) => ('x-shipped' in prop ? [[key, prop['x-shipped']] as const] : []))

  it('names at least the Atemschutz numbers', () => {
    expect(shipped.map(([key]) => key)).toEqual(expect.arrayContaining(['alarmBar', 'contactIntervalMin', 'contactGraceSec']))
  })

  it.each(shipped)('%s is what the app falls back to', (key, value) => {
    const app: Record<string, unknown> = { ...appConfig.atemschutz, defaultRelayHose: hoseDefaults().relay }
    expect(value).toEqual(app[key])
  })
})
