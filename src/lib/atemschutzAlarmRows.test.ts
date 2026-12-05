import { describe, expect, it } from 'vitest'
import { alarmRowId, openAlarmLines } from './atemschutzAlarmRows'
import type { TimelineEvent } from '../types'

describe('openAlarmLines', () => {
  // a real Trupp id carries dashes (lib/ids · newId), and so does its turnus: the row's own
  // `subjectId` says where the Trupp ends
  it('reads the open lines of a Trupp whose id has dashes, the Notfall line apart', () => {
    const trupp = 'tr1764932400123-0kf9'
    const turnus = '2026-12-05T10:00:00.000Z'
    const row = (id: string): TimelineEvent => ({ id, t: '', icon: 'warn', text: '', kind: 'team', subjectId: trupp })
    const rows = [
      row(alarmRowId('open', trupp, turnus, false)),
      row(alarmRowId('open', trupp, turnus, true)),
      row(alarmRowId('open', trupp, '', false)),
      row(alarmRowId('end', trupp, '', false)),
    ]
    expect(openAlarmLines(rows).get(trupp)).toEqual([
      { turnus, notfall: false, id: `azal-${trupp}-${turnus}`, at: undefined },
      { turnus, notfall: true, id: `azal-${trupp}-${turnus}-nf`, at: undefined },
    ])
  })
})
