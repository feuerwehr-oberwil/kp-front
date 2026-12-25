// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Brand } from './Brand'

vi.mock('../lib/deploymentConfig', () => ({ deploymentName: () => 'Feuerwehr Musterdorf', deploymentLogo: () => '/api/branding/file/logo.png' }))
afterEach(cleanup)

it('shows the app’s own mark when the station’s logo does not load', () => {
  const { container } = render(<Brand />)
  const logo = container.querySelector('img')!
  expect(logo.getAttribute('src')).toBe('/api/branding/file/logo.png')
  fireEvent.error(logo)
  expect(logo.getAttribute('src')).toBe('/favicon.svg')
})
