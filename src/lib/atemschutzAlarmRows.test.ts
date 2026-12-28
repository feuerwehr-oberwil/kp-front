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
      { turnus, run: 1, notfall: false, id: `azal-${trupp}-${turnus}` },
      { turnus, run: 1, notfall: true, id: `azal-${trupp}-${turnus}-nf` },
    ])
    // the alarm ran again after its end: a line of its own, open until its own end
    rows.push(row(alarmRowId('end', trupp, turnus, true)), row(alarmRowId('open', trupp, turnus, true, 2)))
    expect(openAlarmLines(rows).get(trupp)?.[1]).toEqual({ turnus, run: 2, notfall: true, id: `azal-${trupp}-${turnus}~2-nf` })
  })
})
