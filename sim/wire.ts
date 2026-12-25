// The REAL transport (src/lib/api/workspace) under the simulator: `SIM_CHANGES=1`.
//
// Without it the fakes of ./world replace the transport, and saves and reads carry whole blobs. With
// it each client is a page with its own instance of the real module, and what is replaced is one
// level lower: the fetch wrapper (src/lib/api). This file is the server's side of that wire: it
// answers `have` with changes, takes `PUT …/workspace/changes`, and hands both to the same fake
// server as whole blobs, so every property and check of the simulator holds the transport too
// (docs/sync-and-offline.md · «The difference instead of the blob»).
//
// The server is made worse than the real one on purpose: a restart loses its record, and at some
// revisions it sends changes that are wrong (the check is right) or refuses a save that is right.
import { ApiError } from '../src/lib/api'
import { applyWorkspaceSteps, checkOf, diffWorkspace, storedText, type Step } from '../src/lib/api/workspaceChanges'
import { caller, count, dead, refToSend, transport, type Blob, type World } from './world'

type Transport = typeof import('../src/lib/api/workspace')
type Read = { workspace: Blob; workspace_rev: number; next_save?: string | null }
/** What a save sends: the whole blob, the Trupps, or changes with their check. */
type Sent = { base_rev: number; save: string } & (
  | { workspace: Blob; changes?: undefined }
  | { trupps: unknown[]; workspace?: undefined; changes?: undefined }
  | { changes: Step[]; check: string; workspace?: undefined })

/** A page that has seen nothing yet asks for this Einsatz first: the empty answer clears what the
 *  module kept of the page before it. */
const NEW_PAGE = 'new-page'

const spoiled = (rev: number) => rev % 7 === 3
const refused = (rev: number) => rev % 5 === 2

/** The server's blob at a revision. */
function blobAt(w: World, rev: number): unknown {
  const text = w.history.get(rev)
  if (text === undefined) w.fail(`the fake wire has no revision ${rev}`)
  return JSON.parse(text ?? '{}')
}

/** The answer to a read, as the backend spells it (api/incidents · get_workspace). */
function answer(read: Read, have: number | null): object {
  if (have === null) return read
  const { w } = caller()
  const { workspace, ...rest } = read
  const revs = Array.from({ length: Math.max(0, read.workspace_rev - have) }, (_, i) => have + 1 + i)
  if (have < 1 || have > read.workspace_rev || !revs.every((r) => w.onRecord.has(r))) {
    count('answers: whole')
    return { ...read, changes: null }
  }
  count('answers: changes')
  const changes = revs.map((r) => JSON.parse(JSON.stringify(diffWorkspace(blobAt(w, r - 1), blobAt(w, r)))) as Step[])
  if (spoiled(read.workspace_rev)) {
    count('answers: wrong changes')
    changes.push([['=', ['timeline'], [{ id: 'ghost', text: 'ghost' }]]])
  }
  return { ...rest, changes, check: checkOf(storedText(workspace)) }
}

const asked = (path: string) => {
  const url = new URL(path, 'http://sim')
  const number = (name: string) => (url.searchParams.has(name) ? Number(url.searchParams.get(name)) : null)
  return { id: url.pathname.split('/')[3], have: number('have'), after: number('after') }
}

/** The answer a follow round got over the simulated network, by client. */
const followed = new Map<number, Read>()

/** A refused save goes out again whole, and the crew may have edited on in between: what the model
 *  held when it left first, by save id. */
const refusedSaves = new Map<string, ReturnType<typeof refToSend>>()

/** What replaces the requests of src/lib/api. */
export const wire = {
  async apiGet(path: string): Promise<object> {
    const { id, have, after } = asked(path)
    if (id === NEW_PAGE) return { workspace: null, workspace_rev: 0 }
    let body: object = {}
    await transport.getWorkspace(id, after ?? undefined, (read) => {
      body = answer(read, have)
      return !('check' in body && spoiled(read.workspace_rev))
    })
    return body
  },
  async apiGetRaw(path: string) {
    const read = followed.get(caller().c.i)
    if (!read) throw new Error('the follow asked for more than the round brought')
    const body = answer(read, asked(path).have)
    return { status: 200, ok: true, headers: new Headers(), json: async () => body }
  },
  async apiPut(path: string, body: Sent): Promise<object> {
    const { id } = asked(path)
    if ('trupps' in body) return transport.putWorkspaceTrupps(id, body.trupps, body.base_rev, body.save)
    if (body.workspace) {
      count('saves: whole')
      const first = refusedSaves.get(body.save)
      refusedSaves.delete(body.save)
      return transport.putWorkspace(id, body.workspace, body.base_rev, body.save, first)
    }
    const { w, c, live } = caller()
    if (!live) return dead()
    count('saves: as changes')
    // a save is stored only on the revision it was made on, so this is the blob the server has then
    const next = storedText(applyWorkspaceSteps(blobAt(w, body.base_rev), body.changes))
    if (checkOf(next) !== body.check) w.fail(`c${c.i}: changes that do not lead to the page's blob`)
    if (refused(body.base_rev)) {
      count('saves: as changes, refused')
      refusedSaves.set(body.save, refToSend(c))
      return w.net(c, 'PUT changes', () => { throw new ApiError(422, 'workspace_changes_mismatch') })
    }
    return transport.putWorkspace(id, JSON.parse(next) as Blob, body.base_rev, body.save)
  },
  apiBeacon(path: string, body: { trupps: unknown[]; base_rev: number; save?: string }): void {
    transport.putWorkspaceTruppsBeacon(asked(path).id, body.trupps, body.base_rev, body.save)
  },
}

/** The pages: one instance of the real module per client. A page that was reloaded or killed starts
 *  with an empty memory. */
export function pagesOf(modules: Transport[]) {
  const seen: string[] = []
  const page = async (): Promise<Transport> => {
    const { c } = caller()
    const key = `${c.incident}/${c.gen}`
    if (seen[c.i] !== key) {
      seen[c.i] = key
      await modules[c.i].getWorkspace(NEW_PAGE)
    }
    return modules[c.i]
  }
  return {
    getWorkspace: async (...args: Parameters<Transport['getWorkspace']>) => (await page()).getWorkspace(...args),
    putWorkspace: async (...args: Parameters<Transport['putWorkspace']>) => (await page()).putWorkspace(...args),
    putWorkspaceTrupps: async (...args: Parameters<Transport['putWorkspaceTrupps']>) => (await page()).putWorkspaceTrupps(...args),
    putWorkspaceTruppsBeacon: (...args: Parameters<Transport['putWorkspaceTruppsBeacon']>) => modules[caller().c.i].putWorkspaceTruppsBeacon(...args),
    follow: async (id: string, since: number, sent: Read): Promise<Read> => {
      followed.set(caller().c.i, sent)
      return (await (await page()).pollWorkspaceSince(id, since)) as Read
    },
  }
}
