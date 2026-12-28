// The licences of the open software in the app: both stores and the licences themselves want them shown.
import { useState } from 'react'
import { Modal } from '../components/panels/_shared'
import { ListRow } from '../components/ListRow'
import { stationCopy as C } from '../config/copy/de/station'
import s from './station.module.css'

/** The row in «Einstellungen» and its sheet. The build writes the text (scripts/native-build.ts · licenses). */
export default function LicensesRow() {
  const [text, setText] = useState<string | null>(null)
  const open = async () => {
    const answer = await fetch('/licenses.txt').catch(() => null)
    setText(answer?.ok ? await answer.text() : C.licensesFailed)
  }
  return (
    <>
      <ListRow title={C.licenses} sub={C.licensesSub} onClick={() => void open()} />
      {text != null && <Modal title={C.licenses} onClose={() => setText(null)}><pre className={s.licenses}>{text}</pre></Modal>}
    </>
  )
}
