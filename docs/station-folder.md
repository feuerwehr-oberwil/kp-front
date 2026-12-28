# The station folder – everything a station sets up, in one place

A station folder holds the whole setup of one station: `station.yaml` with every setting, and the
layers, checklists, plans and logos as files beside it. One command, `station`, fetches it, compares
it and sends it. An agent and a person use the same folder.

The Verwaltung (`/admin`) edits the same data. Neither side can overwrite the other in silence: see
[Two sides](#two-sides).

## Start

You need a checkout of this repository, [`uv`](https://docs.astral.sh/uv/), and a key.

1. Open `/admin` → **Verbindungen** → **Agenten** and create a key. «Lesen und ändern» can push.
2. Make an empty folder, best a private git repository.
3. Fetch the station:

```bash
export KP_BASE_URL=https://front.example.ch
export KP_ADMIN_SECRET=kpa_…                       # the agent key, not the Adminschlüssel
alias station='uv run --project ~/kp-front/backend station'
station pull
```

`station pull` remembers the address. Later commands need only the key.

## What is in it

| Path | Holds |
|---|---|
| `station.yaml` | every setting, with its explanation. A line that starts with `#` stands on its default |
| `layers/<name>.geojson` | points and lines of a map layer. `referenceLayers` in `station.yaml` names the file |
| `checklists/<id>.json`, `<id>.p1.png` | checklists, and their pictures by page |
| `tafel/<id>.json` | pages of the Tafel |
| `vehicles/<id>.json`, `<id>.<photo>.jpg` | the tools of a vehicle, and its photos |
| `branding/logo.png` | logos: `logo`, `reportLogo`, `favicon`, `iconPng192`, `iconPng512` |
| `objects.yaml`, `plans/<object id>/<module>.pdf` | objects and their plans |
| `.station/` | what the last pull fetched. Commit it: the comparison needs it |

The chapters of `station.yaml` have the names of the pages in the Verwaltung.

**Not in the folder:**

- Keys and passwords. `station.yaml` says which are set. `station secret set <name>` asks for one.
- Logins, PINs and people. They live in the Verwaltung, or come from Divera.
- Files a connection delivers, such as plans from SharePoint. Change them at their source.
- The secret in a webhook address. `alarms.webhooks` shows `https://host/…#fingerprint`. A push keeps the
  real address. Write a new address in full; the pull after its push masks it. The real addresses of
  before the last push stay on your computer in `.station/undo/`, which git ignores.
- `.env`. It belongs to the server.

`station pull` writes `station.yaml` again. Keep your own notes in a README.

## Commands

| Command | Does |
|---|---|
| `station pull` | fetches the station. Changes you did not push yet stay |
| `station check` | checks the folder itself, offline and without a key, for a CI. Exit code 1 = something is wrong |
| `station status` | names what is broken and which setup steps are open |
| `station diff` | shows what a push would change. Exit code 1 = it could not run |
| `station push` | checks everything, then sends only the changes |
| `station undo` | takes the last push back |
| `station secret list`, `set`, `remove` | keys and passwords. A value is never an argument |

Every command takes `--json` and `-C <folder>`. Exit code 2 = stopped, with the reason.

A push stops, and sends nothing, when:

- a setting or file changed on both sides since the last pull,
- a file or a setting is not valid,
- a connection delivers the file, such as a plan from SharePoint,
- files are gone from the folder. `--remove` deletes them on the station too,
- it would empty a setting in use. `--allow-empty` allows it.

## Two sides

The live station wins. A push compares three states: what the last pull fetched, what the folder says,
and what the station holds now. What only you changed is sent. What only the station changed stays, and
the push fetches it. What both changed is named, one line each, and you decide:

- `station pull --theirs` takes the station's side.
- `station push --mine` takes the folder's side.

A list counts as one setting. Two people who each add a vehicle are a conflict.

## Agent keys

Each tool has its own key. The change list on the Status page names it, and revoking a key ends its
access at once.

| A key can | A key cannot |
|---|---|
| read settings, files, objects, connections, status | read a stored password |
| with «Lesen und ändern»: change those, set a password | reach logins, PINs, people, Einsätze |
| undo a change | see the links the station hands out, or create keys |

⚠️ The API answers a key with the full webhook addresses, because a write replaces the whole document.
Only the folder masks them.

The list of allowed routes is `backend/app/auth/agent_keys.py`. A route that is not on it is closed.

## Where a setting is changed

A setting has a form in the Verwaltung only if a volunteer changes it without help. Everything else is
in `station.yaml`, and readable under **Alle Einstellungen**. Which is which:
[`CONFIGURATION.md` › Where each section is edited](CONFIGURATION.md#where-each-section-is-edited).

## For developers

- `backend/app/station_file.py` writes, reads and compares `station.yaml`. `backend/app/station.py` is
  the command. Both use the public API only.
- A new setting needs a `Field(description=…)` in `backend/app/schemas.py`. The description becomes the
  comment in the file. A test fails without it.
- A new section needs a chapter in `station_file.CHAPTERS`.
- A default that lives in the frontend is `x-shipped` in the schema. `configSchemaDefaults.test.ts`
  compares the two.
- The older commands (`app.admin_config`, `admin_geodata`, `admin_objects`, `admin_checklists`,
  `admin_board_templates`, `admin_branding`, `admin_inventory`) still work. Their `push` accepts an
  agent key. New work uses `station`.
