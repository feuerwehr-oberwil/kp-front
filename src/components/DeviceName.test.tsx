// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DeviceNameField } from './DeviceName'
import { deviceName, setDeviceName } from '../lib/deviceName'
import { appConfig } from '../config/appConfig'

afterEach(() => { cleanup(); setDeviceName('') })

// UX pattern sweep 29.11.2026: «Name dieses Geräts» is THE one-line field – its ✕ empties it
describe('DeviceNameField – the field ✕', () => {
  it('stands while a name is there, and empties the name', () => {
    setDeviceName('Tablet 2')
    render(<DeviceNameField />)
    const input = screen.getByLabelText(appConfig.copy.settings.deviceName) as HTMLInputElement
    expect(input.value).toBe('Tablet 2')
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.clear }))
    expect(input.value).toBe('')
    expect(deviceName()).toBeUndefined()
    expect(screen.queryByRole('button', { name: appConfig.copy.clear })).toBeNull()
  })
})
