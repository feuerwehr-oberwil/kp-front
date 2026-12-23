// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootLocale, onPaper, readDemoLocale, saveDemoLocale } from './demoLocale'
import { applyLocale, getCopy, getLocaleId } from '../config/copy'

const mode = vi.hoisted(() => ({ demo: true }))
vi.mock(import('./deploymentConfig'), async (importOriginal) => ({ ...(await importOriginal()), isDemoMode: () => mode.demo }))

// The demo's language switch is the one exception to «locale is per deployment»: the device's
// pick may win ONLY in demo mode – a station's configured language must never be overridden by
// something left in a browser.
describe('bootLocale', () => {
  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('applies the device pick in demo mode', () => {
    saveDemoLocale('fr')
    expect(bootLocale({ locale: 'de-CH', demoMode: true })).toBe('fr')
  })

  it('keeps the deployment locale in demo mode until the device picks one', () => {
    expect(bootLocale({ locale: 'de-CH', demoMode: true })).toBe('de-CH')
  })

  it('ignores a stored pick on a station that is not a demo', () => {
    saveDemoLocale('fr')
    expect(bootLocale({ locale: 'de-CH', demoMode: false })).toBe('de-CH')
    expect(bootLocale({ locale: 'it' })).toBe('it')
    expect(bootLocale(undefined)).toBeUndefined()
  })

  it('ignores a stored value the demo does not offer', () => {
    localStorage.setItem('kp-demo-locale', 'it')
    expect(readDemoLocale()).toBeNull()
    expect(bootLocale({ locale: 'de-CH', demoMode: true })).toBe('de-CH')
  })

  // the demo signs a visitor in past the login card, so the French website names the language
  it('takes the language of the link once, so a later pick stands', () => {
    window.history.replaceState(null, '', '/?lang=fr&kpn=journal')
    expect(bootLocale({ locale: 'de-CH', demoMode: true })).toBe('fr')
    expect(window.location.search).toBe('?kpn=journal')
    saveDemoLocale('de-CH')
    expect(bootLocale({ locale: 'de-CH', demoMode: true })).toBe('de-CH')
  })

  it('leaves a link\'s language alone on a station that is not a demo', () => {
    window.history.replaceState(null, '', '/?lang=fr')
    expect(bootLocale({ locale: 'de-CH', demoMode: false })).toBe('de-CH')
    expect(readDemoLocale()).toBeNull()
    window.history.replaceState(null, '', '/')
  })

  it('falls back to the deployment locale when storage is refused', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
    expect(bootLocale({ locale: 'de-CH', demoMode: true })).toBe('de-CH')
  })
})

describe('onPaper', () => {
  afterEach(async () => { mode.demo = true; await applyLocale('de-CH') })

  it('composes the French demo\'s paper in German and leaves the screen French', async () => {
    await applyLocale('fr')
    expect(onPaper(() => [getCopy().tafel.name, getLocaleId()])).toEqual(['Tafel', 'de-CH'])
    expect(() => onPaper(() => { throw new Error('no') })).toThrow('no')
    expect([getCopy().tafel.name, getLocaleId()]).toEqual(['Tableau', 'fr'])
  })

  it('keeps a French station\'s paper as it was', async () => {
    mode.demo = false
    await applyLocale('fr')
    expect(onPaper(() => getCopy().tafel.name)).toBe('Tableau')
  })
})
