// Under the accounts of the login screen, in the phone apps only: which station this is, and the
// way to another one, and the rules that come with the sign-in.
import { stationCopy as C } from '../config/copy/de/station'
import { openMyPage } from '../crew/start'
import { getDeploymentConfig } from '../lib/deploymentConfig'
import { fillTemplate } from '../lib/format'
import { Overlays } from '../lib/ui'
import { changeStation, stationHost } from './changeStation'
import { RulesLine } from './RulesLine'
import s from './station.module.css'

export default function StationLine() {
  return (
    <>
      <p className={s.line}>
        <span>{fillTemplate(C.current, { host: stationHost() })}</span>
        <button type="button" className={s.quiet} onClick={() => void changeStation()}>{C.change}</button>
      </p>
      {getDeploymentConfig().crew?.enabled && (
        <p className={s.line}>
          <span>{C.crew}</span>
          <button type="button" className={s.quiet} onClick={openMyPage}>{C.crewIn}</button>
        </p>
      )}
      <RulesLine before={C.rulesLogin} />
      {/* the question's host: the login screen has none */}
      <Overlays />
    </>
  )
}
