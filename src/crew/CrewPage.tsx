import type { ReactNode } from 'react'
import { BackRow } from '../components/ListRow'
import { crewText } from '../config/copy/crew'
import s from './Crew.module.css'

/** The frame of every page behind «Meine Seite»: the way back, the title, what the page holds. */
export function CrewPage({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  return (
    <main className={s.page}>
      <BackRow label={crewText().title} onClick={onBack} bar />
      <div className={s.body}>
        <h1 className={s.pageTitle}>{title}</h1>
        {children}
      </div>
    </main>
  )
}
