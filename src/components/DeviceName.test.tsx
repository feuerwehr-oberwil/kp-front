// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DeviceNameAsk, DeviceNameField } from './DeviceName'
import { deviceName, deviceNameAskOpen, setDeviceName } from '../lib/deviceName'
import { loadPrefs, savePrefs } from '../lib/prefs'
import { appConfig } from '../config/appConfig'

afterEach(() => { cleanup(); savePrefs({}) })

const cp = appConfig.copy.settings
const field = () => screen.getByRole('textbox', { name: cp.deviceName }) as HTMLInputElement

// UX pattern sweep 29.11.2026: «Name dieses Geräts» is THE one-line field – its ✕ empties it
describe('DeviceNameField – the field ✕', () => {
  it('stands while a name is there, and empties the name', () => {
    setDeviceName('Tablet 2')
    render(<DeviceNameField />)
    expect(field().value).toBe('Tablet 2')
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.clear }))
    expect(field().value).toBe('')
    expect(deviceName()).toBeUndefined()
    expect(screen.queryByRole('button', { name: appConfig.copy.clear })).toBeNull()
  })
})

// block 5: the Einstellungen closing around the focused field (a swipe down) took no blur
describe('DeviceNameField – a close without a blur', () => {
  it('saves the typed name', () => {
    const { unmount } = render(<DeviceNameField />)
    fireEvent.change(field(), { target: { value: 'Tablet KP' } })
    unmount()
    expect(deviceName()).toBe('Tablet KP')
  })
})

// block 26: a tap beside the first-login ask dropped the typed name AND the ask for good
describe('DeviceNameAsk – any close', () => {
  it('saves a typed name', () => {
    render(<DeviceNameAsk />)
    fireEvent.change(field(), { target: { value: 'Tablet KP' } })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(deviceName()).toBe('Tablet KP')
  })

  it('is «Später» with nothing typed', () => {
    render(<DeviceNameAsk />)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(deviceName()).toBeUndefined()
    expect(deviceNameAskOpen()).toBe(false)
    expect(loadPrefs().deviceNameAsked).toBe(true)
  })
})

// 24.12.2026, owner's iPhone: the sheet could not be closed at all
describe('DeviceNameAsk – in the iPhone app, whose page keeps no cookie', () => {
  afterEach(() => { vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'cookie'); localStorage.clear() })

  it.each([cp.deviceNameLater, cp.deviceNameSave])('«%s» closes it, and it stays answered', (button) => {
    vi.stubGlobal('location', { protocol: 'capacitor:' })
    Object.defineProperty(document, 'cookie', { configurable: true, get: () => '', set: () => undefined })
    render(<DeviceNameAsk />)
    if (button === cp.deviceNameSave) fireEvent.change(field(), { target: { value: 'iPhone KP' } })
    fireEvent.click(screen.getByRole('button', { name: button }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(deviceNameAskOpen()).toBe(false)
    expect(deviceName()).toBe(button === cp.deviceNameSave ? 'iPhone KP' : undefined)
  })
})
