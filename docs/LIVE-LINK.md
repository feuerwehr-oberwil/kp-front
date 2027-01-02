# The live link between KP Front and KP Rück

One Einsatz that runs in both apps is typed once. An Einsatz in KP Front and its card in KP Rück
follow each other while both apps run, and each app works alone when the other one is away.

This page is byte-identical in both repositories, like the contract itself
([`backend/app/live_link.py`](../backend/app/live_link.py)). See
[`shared/README.md`](../shared/README.md) before you change one of them.

## Switch it on

The link is off until **both** apps have it. It uses the addresses that exist: each app posts
beside the alarm intake of the other app. It has a secret of its own, one value for both apps, and that value is the switch.

| | KP Front | KP Rück |
|---|---|---|
| The link's secret, the same in both | `KP_RUECK_LINK` | `KP_FRONT_LINK` |
| Where it sends | `KP_RUECK_ALARM_URL` (+ `/link`) | `KP_FRONT_ALARM_URL` (+ `/link`) |

Make the secret with `openssl rand -hex 32`. It is not an alarm secret: an alarm system that can make an alarm must
not change an Einsatz, and names and the text of the Rapport travel with the link. Each app refuses the alarm secret on
the link and the link's secret on the alarm intake. A value that is too short, or the same as an alarm
secret, leaves the link off, with a warning in the log. An app without the value answers 404 on `…/api/alarms/link`, like an older version, and the other
app asks again after ten minutes.

It never runs on staging or in a demo, and an Übung never connects to a real Einsatz. In KP Rück
it does not run on a standby box either: an Ereignis the box leads is «paused» for KP Front.

## What travels

| | Direction |
|---|---|
| Einsatzleiter, «Vor Ort» (the first vehicle there), Kurzbericht, state of the Rapport, the end | KP Front → KP Rück |
| Number of the card, its end, its vehicles | KP Rück → KP Front |
| People, contact (who called, or the Kontaktperson, with the number), address, photos | both |

Notes, Verlauf, Atemschutz and Trupps, material and priority never travel. Of an
Einsatz that nobody used there, KP Front says only its address and when the first vehicle arrived, so that KP Rück works
as without it.

- **KP Front writes the Rapport** of a connected Einsatz it is used for. KP Rück asks for no second
  one and keeps the card in its list «Rapporte», marked «in KP Front offen», until it is complete. After 15 minutes
  without KP Front, «Eigenen Rapport schreiben» opens KP Rück's own again. A Rapport KP Rück already has stays reachable.
- **The Einsatzleiter** is written to the card when the roster of KP Rück has exactly that person. Else the
  card shows the name only. «Verbindung lösen» brings back the one from before.
- **The end is a question.** KP Front never moves a card: KP Rück shows «Hier auch abschliessen» and «Noch offen
  lassen». Both count for the end that was asked about only. While the Einsatz runs in KP Front, a closed card says so and stays closed.

## What both apps may write

Contact and address have one value in each app, and both may change it. Each value travels with what its author knew:
the version of the other app's state that this app had settled when somebody set it (`Mark`). Both apps decide from the two marks, with the
same rule (`judge`), and come to the matching answer:

| What happened | What counts |
|---|---|
| One author knew the other value | the later one: it was set with knowledge of the one it replaces |
| Neither knew the other | a question in both apps, with both values. Nothing changes before a tap |
| Somebody kept the own value | each app keeps its own. The same value is not asked about again, a new one is |
| One app never had a value | the other one's |
| An app was restored from a backup | a question for each value that differs: nobody knows what the lost days decided |

So a repeated or late message is never taken for a decision, and typing over an open question does not answer it.

- **Empty is a value.** A contact that was cleared, or set to «Entfällt», is cleared in the other app too. Cleared here and changed
  there is a question. An empty address says nothing.
- **The first answer counts.** A second person who answers the same question gets the current state instead. In KP Front the answer and
  the change of the Rapport are one request.
- **An address is its text and its position, and always a question,** also when only one app changed it. A pin that moved more than
  15 m with the same text is one too. An open question shows the newest position. A postcode or a town more is not another address, and a
  position that was only looked up from the text is never a difference (`rough`).
- **A contact enters the Rapport in KP Front only with a tap.** Before that only a session that writes the record can
  read it: a viewer and a link never get the number. KP Rück writes it to the card by itself when it counts.
- **Each value shows the time it was set,** not the time of the last contact. After 100 seconds of silence a question is pale too.

**People** are matched by an id both apps have (from Divera), never by name: a name alone assigns and removes nobody, a guest stays a
guest, and two people with one name stay two. Assigned in KP Rück is not present in KP Front: the names stand above the Anwesenheit
until somebody taps «da». Present in KP Front and free in the same Ereignis of KP Rück, a person joins the crew of the card once per
stay. A corrected time is the same stay. Somebody taken off the card stays off until a person puts them back, or they arrive again. The link
ends only a crew row that it wrote and nobody touched: picked as leader, moved or edited, it belongs to the desk. Somebody who stands on
another card there is a question on this card, and nobody is moved without the tap. Somebody recorded in KP Front stays recorded.

**Vehicles** are named above the Anwesenheit. They do not fill the Rapport.

**Photos** stand in the other app once each, with the time they were taken. An app names only its own, so none comes back. The server of
KP Front names the photos of the Verlauf and the Beilagen itself, so no device with an old list can take one away; KP Rück names those of sent
Rekos and of its Rapport. The receiver reads each one at `GET …/api/alarms/link/{incident}/photos/{photo}`, with the same secret, in
a job of its own: a slow photo holds up no state. One that is deleted at its source disappears, unless somebody put it into the
Verlauf of KP Front.

## Which Einsatz belongs to which card

Only KP Front asks: every real Einsatz that runs there, or that ended within 24 hours. KP Rück decides.

- **Certain, it connects by itself:** the Einsatz came to this card from KP Front, was handed over from
  it, or both hold the same alarm.
- **Maybe, it asks on the card:** same address or within 50 m, alarms within 4 hours of each other. «Gleicher Einsatz?» –
  «Verbinden» or «Eigener Einsatz». A no is remembered. One question per card at a time, and the first answer counts.
- **Opened by hand in both apps:** the Einsatz of KP Front is a card at once, like every alarm, and that card asks
  «Gleicher Einsatz wie …?». «Verbinden» joins it into the older card, and the link goes along.
- **Never a card that is deleted, in an archived Ereignis or in an Übung.**
- **Two Einsätze of KP Front on one card** (after «Zusammenführen»): the card's own connection goes on and the
  card asks which one counts.
- **«Verbindung lösen»** is in both apps, and «Wieder verbinden» too. It takes away what came from the other
  app and keeps what somebody typed, accepted or answered. What was kept is still decided after «Wieder verbinden». The Einsatzleiter of the card is the one from before again.
- **Deleted on one side, or an Übung after all,** ends the link on the other side in the same way. A real Einsatz again, it asks again.

## How it stays correct

- **No action waits for the other app.** A scheduler job looks every 3 seconds, sends what changed, and repeats
  an unchanged state every 30 seconds as a sign of life, or every 10 minutes once the Einsatz is closed in both apps. After a failure it waits 5 s, then up to 60 s.
  At most 20 go at once, each answer is written by itself, and an Einsatz is claimed before it goes, so two workers never send it twice.
- **An envelope carries the whole state,** a version the sender counts for this one Einsatz, and a fingerprint of the
  state. The receiver keeps the newest version only: a repeated, late or lost message changes nothing, and the clocks of
  the two machines are never compared.
- **The answer says what the receiver holds,** version and fingerprint. When that is not what was sent, the sender counts on above it
  and sends again. So a backup restored in one of the apps heals by itself.
- **«Verbindung lösen» is counted too** (`turn`), and so is a withdrawal (deleted, or an Übung). The later decision
  wins; decided in both apps at the same time, they stay apart. A message from before the decision changes nothing, whatever it says.
- **Each side keeps the other one's id.** A message that names another one than the connected one is refused.
- **After 100 seconds of silence** the values of the other app turn pale and keep the time they are from. Closed in both
  apps, it is 25 minutes, and with a complete Rapport nothing turns pale: nothing more is to come. Without a complete Rapport the signs of life go on, so that its completion arrives however late.
- **Updates in any order:** an unknown field is ignored, and an absent part means «this app does not say»,
  never «empty».

`POST …/api/alarms/link` takes an `Envelope` and answers an `Answer` (both in `live_link.py`). The secret
goes in the header `X-Webhook-Secret`, over https only. Logs carry ids and status codes, never a name, a number or
the secret.
