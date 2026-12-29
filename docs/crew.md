# Crew module – members on their own phone

Optional, off by default (`crew.enabled`). The server side is `backend/app/crew/`, everything under
`/api/crew`. While it is off, every route answers 404 and nothing is read or stored.

The member's screens are `src/crew/` (below, «The member's screens»).

## Who is who

A **member** is a person on the roster (`personnel`), never a login (`users`). Seven callers, each
with its own dependency in `backend/app/crew/auth.py`; a route takes exactly one
(writing messages takes an officer or a program):

| Caller | Proof | Opens |
|---|---|---|
| Member | cookie `crew_session` (path `/api/crew`) | what is their own, nothing else |
| Operator | an editor's login or the admin session | the list of members, invitations, who comes, ringing by hand |
| Admin | the admin session | the station's files |
| Sender | `Authorization: Bearer` with `CREW_SENDER_KEY` | the directory of phones, its alarms, messages without a question |
| Reader of the answers | `Authorization: Bearer` with `CREW_ANSWERS_KEY` (or the sender's key) | who comes to one alarm |
| Writer of messages | `Authorization: Bearer` with `CREW_MESSAGES_KEY` | messages to the crew, the answers to its own |
| Writer of notices | `Authorization: Bearer` with `CREW_NOTICES_KEY` | writes messages without a question, reads nothing |

Rules that must hold:

- ⚠️ **A crew session opens no other route.** The cookie holds a random secret whose hash is a row in
  `crew_sessions`, not a token the app signs, so no other dependency can read it as a login.
  `tests/test_crew_access.py` walks every mounted route and proves it. A new route outside
  `/api/crew` is covered without further work.
- ⚠️ **A member reads only what is theirs.** An id from the path is always looked up together with
  the person of the session. What does not belong to them answers 404, like what does not exist.
- **Who leaves the roster is out at once.** The write that takes them off the roster also removes their
  sessions, phones and open links, whoever makes it (`crew/models.py` · `sign_out_who_left`). Somebody
  who comes back needs a new invitation.
- Links, push tokens, text keys and e-mail addresses never reach a log. Links and sessions are stored
  as hashes.
- A page or app that uses a crew session sends `X-Incident-Link: off`, as the app does. Without it a
  leftover incident link in the same browser narrows the request and it is refused.

## Sign-in

`POST /api/crew/invites` makes a personal link `<PUBLIC_URL>/crew#<secret>` for one person, or for
everybody without a phone. It works once and for 14 days. The secret stands after the `#`, so it
reaches no server log on the way. The operator shows the link as a QR code or passes it on.

- `operation_id` (a UUID, required): the page makes one per click. The same one again answers for the same
  people as the first time, also «everybody», and never makes or mails a new link. It is remembered for 400
  days, also when the operator ended the phone or the member left. For another target it answers 409.
- A person has one open link. Whoever asks next, also a second operator, gets that one: ⚠️ every operator can open
  the current invitation again, on purpose.
- `replaces: <invite_id>`, only with `person_id`, is the action «Neuer Link»: it ends that link and
  makes a new one. When it is no longer the open one, the open one is the answer.

The answer per person: `invite_id`, `state`, `url`, `mail`, `expires_at`. `state` is `new` (made by this
click) or `open` (they had one that still works); for a repeated click also `used` (they are signed in with it)
or `ended` (replaced, run out, or taken back). With `used` and `ended`, `url`, `mail` and `expires_at` are null.
The secret is made from the server's `SECRET_KEY` and the `invite_id`, and only its hash is stored. After a
change of that key the next click makes a new link.

`POST /api/crew/session {invite}` exchanges it for the session. ⚠️ The page asks for a tap before it
does that: a mail scanner that opens the link must not use it up. The session lasts 400 days and
`GET /api/crew/me` renews it. `DELETE /api/crew/session` signs out and removes the phone.

### Invitations by e-mail

KP Front sends no mail itself. With `CREW_MAIL_URL` and `CREW_MAIL_KEY`, and a `PUBLIC_URL` that starts
with `https://`, it hands each invitation to a service of the station, for the address in the `contacts` file:

`POST <CREW_MAIL_URL>`, `Authorization: Bearer <CREW_MAIL_KEY>`,
`{external_ref, to, name, link, expires_at}`

- Any 2xx means «taken over»: the service writes the mail and sends it, also later. It answers within
  8 seconds. A redirect is not followed.
- After a timeout or a 5xx the same request comes once more. The same `external_ref` is the same mail:
  send it once.
- ⚠️ `link` signs the person in. The service keeps `to` and `link` out of its logs.

`POST /api/crew/invites` answers per person `mail`: `sent`, `no_address`, `not_sent`, or `off` without a
mail service. It returns the link too, for the QR code. One call waits 45 seconds at most; what is
not taken over by then is `not_sent`.

## Phones

`PUT /api/crew/devices/{device_id}` at every start of the app. `payload_key` is 32 random bytes made on
the phone (base64); the sender encrypts the alarm text with it, so the push services cannot read it.
`checks` is what the phone found out about itself. A phone **rings** when it has a push token and says
that notifications are allowed and loud.

`push_token: null`, or none, keeps the token the server has: the phone could not read it this time. A token goes when
the phone signs out, an operator ends it, or the push service refuses it.

`muted: true` = the member switched the alarms off on this phone. Left out: a new phone is not muted, a known one
stays as it is; for another member it starts as not muted. The directory leaves
the phone out, so it gets no alarm and no message. Who has switched off **all** phones with a push token stands
in the directory with `rings: false`; the station's own switch stays as it is.

A phone belongs to the session that registered it. Somebody else takes over the same `device_id` only
with the same push token, i.e. as the phone itself. The token is a sound proof because nobody gets to see
it: no answer to a member or an operator contains it, no log does, and only the sender reads it.

A phone counts while its session is good. When the session ran out or was ended, the phone is not in the
directory and not in the operator's list.

## Alarms and answers

The sender decides who rings; this app shows the alarm and collects the answers. An alarm of the crew
module **opens no Einsatz** and changes nothing in the incident intake.

- The sender writes `PUT /api/crew/sender/alarms/{alarm_id}` with its own id and a `rev` that only grows
  (it may be a time stamp). The higher `rev` wins; an equal one changes no text, a lower one
  nothing at all.
- `person_ids` are the people whose phones ring, and only they see the alarm. ⚠️ People are only added:
  a restarted sender that names fewer takes the alarm from nobody.
- `mode: "shadow"` is stored for the record. No phone sees it, and it adds nobody to a live alarm. When the same
  id goes from shadow to live, its list of people starts over. At the same `rev` live wins, whichever came first.
- `closed_at` ends the alarm. One that nobody closes waits for answers for 6 hours, a test for 10 minutes.
- `PUT /api/crew/alarms/{id}/answer {answer, at}`: the newest `at` wins in whatever order the phones
  deliver, also after the end. ⚠️ **404 can mean «not yet»:** the push may arrive before the server knows
  the alarm. The phone keeps the answer and tries again.
- A phone's clock that runs ahead counts as the moment its press first arrived, also when the phone sends it
  again. Two answers of the same moment: «not coming» holds. The same rules hold for `PUT /api/crew/status`
  («away» holds).
- `POST /api/crew/receipts` takes up to 200 at once. A receipt counts only for a phone of this member and a `rev`
  the sender told of. `unknown` in the answer lists alarms to send again: not here yet, or not at this `rev`.
  The phone gives up after a day, because a `rev` that was replaced quickly may never arrive here. `refused` lists
  phones that are not this member's; do not send these again.
- ⚠️ **Names of who comes go to officers only.** `coming` is null for every other member; they get the numbers
  (`counts`: coming, not coming, open). The operator
  (`GET /api/crew/alarms/{id}/answers`) and the machines (`GET /api/crew/sender/alarms/{id}/answers`) see
  every person with their answer, `received` (a phone of theirs confirmed the alarm), `rev` (the newest one
  confirmed), `rang` (one made its tone) and `rang_rev` (the newest one with a tone). With the sender's key `name` is null. An answer is never presence.
- `GET /api/crew/station/alarms?days=14` (operator): `{sender, alarms}`. `alarms` are the last ones, newest first
  and at most 200, with `mode`, `counts`, `dispatched_at` and `closed_at`, without names. ⚠️ Shadow alarms stand in
  it too: mark them. `sender` is `{mode, at}`, what the sender said last (null = never). Say it before somebody
  rings by hand: with `off` and `shadow` no phone rings.
- A phone may report a `rev` twice. `rang: true` replaces an earlier `rang: false`, never the other way round; the
  time stays the first one.
- Alarms are deleted after 400 days, with their answers and receipts.

### The next group

On an alarm that runs, an officer also gets `alarm_groups` (every alarm group: `key`, `name`, `short`, `available`,
`total`, `alarmed`) and `next_group`, the key of the group the station would call next. Both are null for every
other member, for a test, and once the alarm is over. ⚠️ `next_group` is a hint: nothing is alarmed by it.

The station chooses the rule in `crew.nextGroup` ([`CONFIGURATION.md`](CONFIGURATION.md)); without one it is null.

- `available`: the group with the most people available that does not have the alarm.
- `order`: 1. `everybody` has the alarm, or nothing is left: null. 2. Inside a window whose group does not have the
  alarm: that group. 3. The group after the last alarmed one in the list, around the end, without those that have it;
  the first when none has it. 4. The whole list has it: `everybody`.

A key that the `groups` file does not have is skipped.

## Ringing by hand, and the test

`CREW_DISPATCH_URL` and `CREW_DISPATCH_KEY` name the sender's `POST …/dispatch`. The address must be `https://`, because
the key goes with it; `http://localhost` works in development only. This app never talks to a push service for the
crew.

- `POST /api/crew/dispatch {expected_mode, external_ref, title, address, text, lat, lng, group_keys, person_ids}` (operator)
  passes an alarm on and answers `{alarm_id, mode, phones, without_phone, not_on_list, repeated, outcome}`. The caller makes
  `external_ref`; the same one is the same alarm, so a repeated call rings nobody twice: it gives the first result with `repeated: true`.
  With other groups or people it answers 409 (`detail: {code: "crew_other_target", message}`) and sends nothing: each
  further group needs its own `external_ref`. ⚠️ Show the
  `outcome` with its numbers. It says to whom the alarm was **sent**, not whom it reached: `all`, `partial`
  (`without_phone` people have no phone, `not_on_list` people have `rings: false`, switched all their phones off, or are not on the roster) or
  `none` (nobody has a phone, or the sender is not `live`). `not_on_list` is the larger of the sender's number and ours.
- `expected_mode` (`off`, `shadow`, `live`; required here and for the test) is the mode the page showed. The sender
  compares it with its own. When it differs, the answer is 409 with `detail: {code: "crew_sender_mode", message, mode}`,
  `mode` being the present one, and nothing was sent.
- `POST /api/crew/devices/{device_id}/test {expected_mode}` rings the member's own phone 10 seconds later, also when they are
  not on the station's list. A muted phone answers 409. Right before it rings, the server checks again that the phone is still theirs, and
  names them as `person_id` beside `device_ids`: the sender refuses when its directory has another owner. A phone that hears nothing after half a minute says so.
  The 409 for another mode comes from what the sender last said (`X-Crew-Mode`), because the order leaves only after
  the answer. The order carries `expected_mode` too, so the sender still refuses a change in between.

## Availability

A planned absence beats what a member set by hand with an end (`until`), that beats the phone's fence
(`source: "location"`), that beats the default: available. Set by hand without an end, the newer of the two
holds. The fence only counts while one of the member's phones reports `checks.location`.

- ⚠️ **The server never gets a place, only in or out.** `PUT /api/crew/status` refuses unknown fields.
- ⚠️ **Availability never decides who rings.** The directory does not contain it.
- `GET /api/crew/availability`: for every member the numbers per alarm group. ⚠️ `people`, the names with `since`
  and `until`, goes to officers only. Who has no phone and never said a word is `unknown`, not available.
- `POST /api/crew/absences {from, to}`, `DELETE /api/crew/absences/{id}`. Past ones are deleted.

### The home area

`crew.homeArea` in the station's configuration is where «at home» is: a GeoJSON `Polygon` or `MultiPolygon` in
WGS84, usually the boundary of the municipality, at most 5000 points and 1 degree wide. The phone decides «in» or
«out» against it. `GET /api/crew/home-area` delivers it with an `ETag`, `/me` says its version
(`home_area_version`), and 404 means there is none: then the phone offers no automatic status until the member
draws an area. ⚠️ A member's own area stays on their phone; there is no route that takes one. A phone that stops
watching sends `available: true` once more, so that its last «out» does not stay.

## Termine and their calendar

A member sees the events of the `agenda` file that name them (`GET /api/crew/events`), cancelled ones too, and
of the notes only their own. `GET /api/crew/events/{uid}/attachments/{name}` fetches the file from the station's
folder with the index's token and checks its checksum; a member who is not in the event gets 404.

`POST /api/crew/calendar-token` answers with an address for calendar programs,
`GET /api/crew/calendar/{token}.ics`. ⚠️ **It works without a session: whoever has the address reads this
member's Termine.** It opens nothing else, is stored as a hash, stands as `<redacted>` in the log, and ends with
a new address, with `DELETE /api/crew/calendar-token`, when the operator ends a lost phone, or when the member
leaves the roster. Show it once, with a word that a new one ends the old one
(`has_calendar` in `/me`). An all-day event ends in the file at 23:59 of its last day; in the calendar `DTEND` is
the day after.

An event that is gone from the file before its day, or no longer names the member, leaves their list at once. The
calendar still shows it as `STATUS:CANCELLED` until its day is over, so that the phone's calendar drops it. The same
holds for the Termine of the old publisher when the station changes to another one. One `uid` stands in the calendar
once, whichever publisher it came from.

## Messages

An officer writes on their phone, a program with its key; both `POST /api/crew/messages {title, text, group_keys,
choices?, answer_until?, quiet?}`. The groups to choose from: `GET /api/crew/messages/groups`.

- The recipients are set when the message is written.
- `choices` (2 to 10) make it a question; the answer can change until `answer_until`.
- Unless it is `quiet`, the sender is asked to push it (kind `message`), to people with `rings` only. ⚠️ The id in
  that push is the sender's own: on a tap, open the list of messages.
- Keys for programs. `CREW_MESSAGES_KEY` writes polls and reads the answers to its own. `CREW_NOTICES_KEY` is for
  a program that only reports, such as monitoring: a message with `choices` and every reading route answer 403.
  The sender's `CREW_SENDER_KEY` has the same rights here, for a message it already pushed itself: with `quiet: true` it
  only stands in the list. Each key has its own `external_ref`s.
- A program also gives `external_ref`, and may name people by `person_external_ids`. The same `external_ref`
  under the same key again changes nothing and answers with the message it made, also for two calls at once. `unknown` lists ids nobody on
  the roster has; the repeated call gets the list of the first one. While the station changes the publisher of its
  files, an id can fit several people: the call answers 422, names it, and writes nothing.
- `GET /api/crew/messages/{id}/answers`: an officer, for a message an officer wrote; a program, with its
  `external_ref`. Messages are deleted after 400 days.

## The station's files

Read through the [station index](CONFIGURATION.md#4d-the-station-index--one-address-for-all-station-data)
at the roster's interval (`roster.snapshotIntervalMin`). ⚠️ Only from the folder of the index: a
redirect to another address or folder is refused. Each file has `schema`, `generated_at`, `provider`,
`complete: true` and `count`. People are named by the `external_id` of the roster file.

- `groups`, `groups-snapshot/1`: `groups: [{key, name, short?, codes, kind, members}]`. `codes` are the
  names an alarm source uses; `kind` is `alarm`, `function` or `test`. The officers are the `function`
  group with the key `officers`.
- `contacts`, `contacts-snapshot/1`: `people: [{external_id, email}]`, only for the invitation.
- `agenda`, `agenda-snapshot/1`: `events: [{uid, title, start, end, all_day, place, text, cancelled, attachments:
  [{name, url_path, sha256}], people, notes: [{external_id, text}]}]`. `url_path` is relative to the index's
  folder and read with the same token. A cancelled event stays in the file until it is over. One that is gone
  counts as removed – unless so many are gone at once that the file is held (below).

A file that cannot be read, is incomplete or comes from the future is refused. One that is older than the
last, would remove more than `roster.snapshotMaxDeactivatePct` of the entries, lose that many coming Termine, or take a
whole group away, is held. A group is taken away when the file does not name it, or when none of its members is on the
roster (also `members: []`). `reason` names the group.
The last good file stays in both cases.

⚠️ **Who an `external_id` is gets decided when the file is taken, and is stored with it.** Later changes of the
ids on the roster (another provider, half an import) take nobody out of a group; only who left the roster
falls out. An id that nobody had is filled in within a minute after the person came. While the roster lacks an
id that the file before had, the person stays who they were.

`GET /api/crew/sync` (admin) says what happened: `files` per kind `{state, reason?, count?, sha256?, released?}`,
and `roster` per kind `{changed, unknown}`. `changed` above 0 is a fault: the roster knows that many people of
the file by other ids now; it stands in `last_error` too. `unknown` = ids nobody on the roster has.
`POST /api/crew/sync {release: {kind, sha256}}` takes the one held file with this checksum. Another kind, or a
newer file, stays held. The answer says in `released` why it was held.

## For the operator

`GET /api/crew/members` lists the roster with groups, phones, last contact and `rings`. Per phone, `registered` =
it has a push token.
`muted` (per phone and per person) = switched off by the member; `phone_ready` is false then.
`PUT /api/crew/members/{person_id} {rings}` decides whether alarms go to this person; the default is no.

A lost phone: `DELETE /api/crew/members/{person_id}/phones/{device_id}` signs this phone out,
`DELETE /api/crew/members/{person_id}/phones` everything the member is signed in on. The session, the push
token and the text key are gone at once, and so is an invitation nobody used yet. The sender stops ringing the
phone when it next reads the directory.

- **Verwaltung › Leute › Telefone** (`src/admin/CrewView.tsx`, only while `crew.enabled` is on) is the screen for
  this: whose phone rings, last contact, the switch, the invitation as link and QR code with what became of its
  mail, a lost phone, and the state of the station's files.
- **«Mannschaft alarmieren»** in the app's menu (`src/crew/RingSheet.tsx`, editors only, a chunk of its own) rings
  groups or people. It counts the phones from the members' list first (registered and not muted: a forecast), sends an
  unchanged order again within ten minutes under the same `external_ref`, also after the sheet was closed or the page loaded again (`ring.ts · sendOrder`), and says after
  that time that it is a new alarm,
  shows the `outcome`, then who comes. The sender's last known mode stands above the button, the station's last alarms under it.
  ⚠️ The confirmed mode goes along as `expected_mode`; when the sender refuses it, the sheet names the present one and asks
  again. A mode nobody knows is said as such and goes out as `live`: only a sender that is live rings then.
- **What the list says about a phone** (`ring.ts · phoneWord`): «klingelt» needs the push token, no mute, notifications, sound and
  battery. An unknown check, or no word from the phone for 30 days, is «nicht geprüft».
  The list loads again each minute and on return to the page.
- **In a running Einsatz** the menu's card says «9 kommen · 2 nicht · 11 offen» (`CrewCount.tsx`). ⚠️ Only where the
  alarm's id is the Einsatz's `source_ref`; an alarm is never matched by its address or time.

⚠️ Everything that gives or takes access (sign-in, phone, invitation, calendar address, ending a phone, leaving the roster)
first locks the person's row (`crew/people.py` · `lock`), and then checks again that the person is on the
roster and the session still exists. New code of this kind does the same, before any other lock.

## For the sender

The header `X-Crew-Mode: off|shadow|live` is optional and says how the sender runs.
`GET /api/crew/sender/directory` with an `ETag`: groups with their codes and members, every person with
`rings` and their provider ids, every phone with a push token. No names and no e-mail addresses.
`POST /api/crew/sender/dead-tokens {devices: [{device_id, push_token}]}` when the push service refused
tokens for good; a newer token of the same phone stays.

## The member's screens

`src/crew/` is a chunk of its own with its own copy (`src/config/copy/crew.ts`). The start file loads it
only while `crew.enabled` is on (`src/crew/start.ts · opensCrew`): at `/crew`, and at `/` on a phone where
a member signed in. Every other device opens the Einsätze as before.

- **The phone does the ringing.** `src/lib/native/crewPhone.ts` is the interface both apps implement:
  text key, push token, queue of answers, areas. In a browser it is absent, the page says that a
  browser does not ring and still works.
- **Alarms off on one phone** (`mute.ts`): the member's own switch, asked once. No alarm and no push for a
  message there; both still stand in the app, and «Meine Seite» says it in red until it is on again.
  «Abwesend» never does this: such a phone rings.
- **An iPhone without Apple's permission for critical alerts** (`checks.loud` false) rings only while its ring
  switch is on. That is amber, «klingelt nur, wenn der Ton an ist», and never «klingelt nicht». A phone with
  `registered` false, by its own word or the station's, always says «klingelt nicht».
- **«nicht geprüft»** (`phoneReady.ts`): nothing speaks against it, but the phone's part or the station did not confirm it
  in the last five minutes, or the station does not list this phone. Never «klingelt» on a guess.
- **A test counts only with this phone's own receipt**, not when the station lists it, and the page says whether the tone sounded.
- **Officers see the alarm groups** under the names of who comes (`AlarmGroups.tsx`): available of total, the
  called ones and the one to call next marked. All of it comes with the alarm, for officers only; the page
  works nothing out, and the mark is a hint: it alarms nobody.
- **An alarm shows at once** from the phone's own list and from what the page kept (`store.ts`); the
  station fills in counts and names. The higher `rev` wins (`alarms.ts`).
- ⚠️ **An answer is never lost.** On a phone it goes through the phone's queue, in a browser the page
  keeps it. A 404 means «not yet» (the station may know the alarm later than the phone): it stays and is
  sent again. The screen says «Noch nicht gesendet» until the station has it. What the station refuses (400, 409, 422) never
  shows as given: the screen says so, and an alarm that runs asks again.
- **An unanswered alarm keeps the screen.** Another one stands above it as «Weiterer Alarm».
- ⚠️ **Everything kept belongs to one sign-in** (`start.ts · SIGN_IN`, the same for every tab). A tab that finds another
  one drops what it holds, and an error counts only for the sign-in that asked.
- **A browser's waiting answers belong to the member**, one storage entry each: only the one the station took goes. They go
  out after `/me` named that member, also after a new sign-in or a 401, and end with «Abmelden» or another member's sign-in.
- **A new sign-in** (`store.ts · signIn`) first tries for up to 12 seconds to send what waits, and asks the member when something is left:
  the phone's queue does not outlive it. The station must answer, or nothing changes. Then the phone lets go, and without that no invite is used. When the invite fails,
  `/me` decides whose phone it is; only the confirmed member before gets their switch, tone and area back, also when the app was closed in between.
- ⚠️ **One request at a time opens or ends a session**, over all tabs (a Web Lock): `DELETE /api/crew/session` ends the
  session of its cookie, so it may never leave after a new sign-in.
- **Signing out counts at once on the phone**, also without a network. The station and the phone's part hear it as soon as
  they can, and until then nobody can sign in.
- ⚠️ **Only the station's own «Nicht angemeldet» from `/me` ends the member's part on this phone** (`store.ts · isSignedOut`):
  what the page kept goes, and `stop()` clears the phone's part. A 401 with other words is a proxy's: like no connection.
- ⚠️ **The member's own area stays on the phone** (`myArea.ts`, editor `AreaEditor.tsx`); the station's boundary is
  only its start. Switching the area off lets the phone say «available» once more.
- **A link tapped in a mail opens the browser**, not the app. The app takes the personal link itself,
  pasted or from the QR code (`Door.tsx`, and the app's first screen for a phone without a station). An opened link comes
  before everything else, and its invite leaves the address before the first screen.
- **An officer's own phone** has both, the member and a KP Front login. Its start opens an alarm without an answer
  first, then the running Einsatz, then «Meine Seite» (`einsatz.ts`). It leaves the page only after the station gave its alarms. From the page «Alle Einsätze» leads to the
  field app, whose menu leads back; there an unanswered alarm shows as a bar (`AlarmBar.tsx`). A device where no
  member signed in, like the station's tablet, has none of it.
- The `message` event, a tap on a message, opens the Mitteilungen, also from the field app.
- The files of this part are in the offline copy of every device, also with the module off: the alarm page must open without
  a network. No page loads them then.

To work on it without a phone or a station with members: the dev server at `/crew?telefon` runs with a
stand-in phone (`src/crew/standIn.ts`; `crewAlarm({…})` in the console rings one). The visual states use
the same one on a canned station (`e2e/visual/crew.ts`).
