import { expect, it } from 'vitest'
import { second } from './parts'

it('covers half of the file', () => { expect(second(true)).toBe('on') })

/** Names the file no test loads, as a lazy import nobody follows: that must not hide the gap. */
export const never = () => import('./untested')
