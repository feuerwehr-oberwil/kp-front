# Crew module – members on their own phone

Optional, off by default (`crew.enabled`). The server side is `backend/app/crew/`, everything under
`/api/crew`. While it is off, every route answers 404 and nothing is read or stored.

## Who is who

A **member** is a person on the roster (`personnel`), never a login (`users`). Four callers, each
with its own dependency in `backend/app/crew/auth.py`; a route takes exactly one:

| Caller | Proof | Opens |
|---|---|---|
| Member | cookie `crew_session` (path `/api/crew`) | what is their own, nothing else |
| Operator | an editor's login or the admin session | the list of members, invitations |
| Admin | the admin session | the station's files |
| Sender | `Authorization: Bearer` with `CREW_SENDER_KEY` | the directory of phones |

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
everybody without a phone. It works once and for 14 days; a new link replaces an unused older one.
The secret stands after the `#`, so it reaches no server log on the way. The operator shows the link
as a QR code or passes it on.

`POST /api/crew/session {invite}` exchanges it for the session. ⚠️ The page asks for a tap before it
does that: a mail scanner that opens the link must not use it up. The session lasts 400 days and
`GET /api/crew/me` renews it. `DELETE /api/crew/session` signs out and removes the phone.

KP Front has no way to send mail. `backend/app/crew/mail.py` is the one place to plug one in: with it,
`POST /api/crew/invites` sends each link to the address in the station's `contacts` file.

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

## The station's files

Read through the [station index](CONFIGURATION.md#4d-the-station-index--one-address-for-all-station-data)
at the roster's interval (`roster.snapshotIntervalMin`). ⚠️ Only from the folder of the index: a
redirect to another address or folder is refused. Each file has `schema`, `generated_at`, `provider`,
`complete: true` and `count`. People are named by the `external_id` of the roster file.

- `groups`, `groups-snapshot/1`: `groups: [{key, name, short?, codes, kind, members}]`. `codes` are the
  names an alarm source uses; `kind` is `alarm`, `function` or `test`. The officers are the `function`
  group with the key `officers`.
- `contacts`, `contacts-snapshot/1`: `people: [{external_id, email}]`, only for the invitation.

A file that cannot be read, is incomplete or comes from the future is refused. One that is older than the
last, would remove more than `roster.snapshotMaxDeactivatePct` of the entries, or take a whole group away, is
held. A group is taken away when the file does not name it, or when none of its members is on the roster
(also `members: []`). `reason` names the group.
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

⚠️ Everything that gives or takes access (sign-in, phone, invitation, ending a phone, leaving the roster)
first locks the person's row (`crew/people.py` · `lock`), and then checks again that the person is on the
roster and the session still exists. New code of this kind does the same, before any other lock.

## For the sender

`GET /api/crew/sender/directory` with an `ETag`: groups with their codes and members, every person with
`rings` and their provider ids, every phone with a push token. No names and no e-mail addresses.
`POST /api/crew/sender/dead-tokens {devices: [{device_id, push_token}]}` when the push service refused
tokens for good; a newer token of the same phone stays.
