import { expect, it } from 'vitest'
import { second } from './parts'

it('covers half of the file', () => { expect(second(true)).toBe('on') })
