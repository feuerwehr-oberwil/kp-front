// The member's own switch for this phone (docs/crew.md · «Alarms off on one phone»).
import { crewText } from '../config/copy/crew'
import { confirmDialog } from '../lib/ui'
import { attempt, type Crew } from './context'

/** Off asks once and says what then happens; on never asks. */
export async function setMuted({ phone, store }: Crew, muted: boolean) {
  const C = crewText().settings
  if (!phone || (muted && !await confirmDialog({ title: C.ringOffTitle, message: C.ringOffAsk, confirmLabel: C.ringOff, danger: true }))) return
  await attempt(async () => { store.setPhone(await phone.setMuted({ muted })); await store.refresh() })
}
