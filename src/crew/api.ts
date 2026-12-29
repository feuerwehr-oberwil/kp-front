// The member's own requests (docs/crew.md). ⚠️ Not lib/api: a 401 there renews the OPERATOR's login
// and tells the field app that its session is over. A member has another session, and a phone may
// hold both.
import { ApiError, timeoutSignal } from '../lib/api'
import type { In, Out } from '../lib/api/wire'
import { linkSessionHeaders } from '../lib/linkMode'
import { noteServerTime } from '../lib/serverClock'

export type Me = Out<'MeOut'>
export type AlarmGroup = Out<'AlarmGroupOut'>
export type ServerAlarm = Out<'app__crew__schemas__AlarmOut'>
export type CrewEvent = Out<'app__crew__schemas__EventOut'>
export type CrewMessage = Out<'MessageOut'>
export type CrewStatus = Out<'StatusOut'>
export type HomeArea = Out<'HomeAreaOut'>
export type Availability = Out<'AvailabilityOut'>
export type TargetGroup = Out<'TargetGroup'>
export type MessageAnswers = Out<'MessageAnswersOut'>

const TIMEOUT_MS = 15_000

/** Throws an `ApiError`; status 0 = the station was not reached. */
export async function crewRequest(path: string, method: 'GET' | 'PUT' | 'POST' | 'DELETE' = 'GET', body?: unknown): Promise<Response> {
  const sentAt = Date.now()
  const res = await fetch(`${import.meta.env.VITE_KP_RUECK_URL ?? ''}/api/crew${path}`, {
    method, credentials: 'include', cache: 'no-store', signal: timeoutSignal(TIMEOUT_MS),
    headers: { Accept: 'application/json', ...linkSessionHeaders(), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  }).catch(() => { throw new ApiError(0, '') })
  noteServerTime(res.headers.get('X-Server-Time'), Date.now(), sentAt)
  if (!res.ok) {
    const failed = new ApiError(res.status, '')
    const { detail } = await res.json().catch(() => ({})) as { detail?: unknown }
    if (typeof detail === 'string') failed.detail = detail
    if (detail && typeof detail === 'object' && 'code' in detail) failed.code = String(detail.code)
    throw failed
  }
  return res
}
const json = async <T>(answer: Promise<Response>): Promise<T> => (await answer).json() as Promise<T>

export const crewApi = {
  signIn: (invite: string) => crewRequest('/session', 'POST', { invite } satisfies In<'SessionIn'>),
  signOut: () => crewRequest('/session', 'DELETE'),
  me: () => json<Me>(crewRequest('/me')),
  alarms: () => json<ServerAlarm[]>(crewRequest('/alarms')),
  answer: (id: string, body: In<'AnswerIn'>) => json<ServerAlarm>(crewRequest(`/alarms/${encodeURIComponent(id)}/answer`, 'PUT', body)),
  /** ⚠️ Only a sender that is live rings; in another mode it refuses, and nothing goes out. */
  testAlarm: (device: string) => crewRequest(`/devices/${encodeURIComponent(device)}/test`, 'POST', { expected_mode: 'live' }),
  status: (body: In<'StatusIn'>) => json<CrewStatus>(crewRequest('/status', 'PUT', body)),
  addAbsence: (body: In<'AbsenceIn'>) => json<CrewStatus>(crewRequest('/absences', 'POST', body)),
  dropAbsence: (id: string) => json<CrewStatus>(crewRequest(`/absences/${id}`, 'DELETE')),
  homeArea: () => json<HomeArea>(crewRequest('/home-area')),
  availability: () => json<Availability>(crewRequest('/availability')),
  events: () => json<CrewEvent[]>(crewRequest('/events')),
  attachment: async (uid: string, name: string) => (await crewRequest(`/events/${encodeURIComponent(uid)}/attachments/${encodeURIComponent(name)}`)).blob(),
  newCalendar: () => json<Out<'CalendarOut'>>(crewRequest('/calendar-token', 'POST')),
  endCalendar: () => crewRequest('/calendar-token', 'DELETE'),
  messages: () => json<CrewMessage[]>(crewRequest('/messages')),
  messageGroups: () => json<TargetGroup[]>(crewRequest('/messages/groups')),
  send: (body: In<'MessageIn'>) => json<Out<'MessageSentOut'>>(crewRequest('/messages', 'POST', body)),
  messageAnswers: (id: string) => json<MessageAnswers>(crewRequest(`/messages/${id}/answers`)),
  choose: (id: string, choice: string) => crewRequest(`/messages/${id}/answer`, 'PUT', { choice } satisfies In<'ChoiceIn'>),
  read: (id: string) => crewRequest(`/messages/${id}/read`, 'PUT'),
}
export type CrewApi = typeof crewApi
