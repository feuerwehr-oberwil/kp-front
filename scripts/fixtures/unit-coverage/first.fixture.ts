import { expect, it } from 'vitest'
import { first } from './parts'

it('covers half of the file', () => { expect(first(true)).toBe('on') })
