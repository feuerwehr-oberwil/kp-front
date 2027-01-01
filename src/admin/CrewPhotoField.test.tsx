// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { apiUpload, apiDelete } = vi.hoisted(() => ({ apiUpload: vi.fn(async () => {}), apiDelete: vi.fn(async () => {}) }))
vi.mock('../lib/api', async () => ({ ...await vi.importActual<typeof import('../lib/api')>('../lib/api'), apiUpload, apiDelete }))
vi.mock('../lib/imagePrep', () => ({ prepareUploadImage: async (file: Blob) => file }))

import { CrewPhotoField } from './CrewPhotoField'
import { appConfig } from './adminAppConfig'

const C = appConfig.copy.admin.roster
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('sends a chosen picture, and removes one only after the question', async () => {
  const onChanged = vi.fn(async () => {})
  const { rerender } = render(<CrewPhotoField personId="p1" onChanged={onChanged} />)
  expect(screen.queryByText(C.photoRemove)).toBeNull()
  fireEvent.change(screen.getByLabelText(C.photo, { selector: 'input' }), { target: { files: [new File(['x'], 'x.png', { type: 'image/png' })] } })
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
  expect(apiUpload).toHaveBeenCalledWith('/api/personnel/p1/photo', expect.any(FormData), 'PUT')

  rerender(<CrewPhotoField personId="p1" photo="data:," onChanged={onChanged} />)
  fireEvent.click(screen.getByText(C.photoRemove))
  expect(apiDelete).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(C.photoRemove))
  await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/api/personnel/p1/photo'))
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2))
})
