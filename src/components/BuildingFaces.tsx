import { appConfig } from '../config/appConfig'
import { Segmented } from './Segmented'
import s from './BuildingFaces.module.css'

/** «Blätter | 3D»: the two faces of a Gebäude whose storeys fit over each other (lib/house · houseOf). */
export function BuildingFaces({ house, onHouse, top }: {
  house: boolean
  onHouse: (house: boolean) => void
  top: number
}) {
  const C = appConfig.copy.whiteboard.house
  return (
    <div className={s.faces} style={{ top }}>
      <Segmented tabs ariaLabel={C.faces} value={house} onChange={(next) => { if (next !== house) onHouse(next) }}
        options={[{ value: false, label: C.sheets }, { value: true, label: C.house }]} />
    </div>
  )
}
