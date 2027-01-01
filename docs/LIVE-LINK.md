# The live link between KP Front and KP Rück

One Einsatz that runs in both apps is typed once. An Einsatz in KP Front and its card in KP Rück
follow each other while both apps run, and each app works alone when the other one is away.

This page is byte-identical in both repositories, like the contract itself
([`backend/app/live_link.py`](../backend/app/live_link.py)). See
[`shared/README.md`](../shared/README.md) before you change one of them.

## Switch it on

The link is off until **both** apps have it. It uses the two connections that exist and adds no third
one: each app posts to the alarm intake of the other app, with that intake's secret.

| | KP Front | KP Rück |
|---|---|---|
| The switch | `KP_RUECK_LINK=true` | `KP_FRONT_LINK=true` |
| Where it sends | `KP_RUECK_ALARM_URL`, `KP_RUECK_ALARM_SECRET` | `KP_FRONT_ALARM_URL`, `KP_FRONT_ALARM_SECRET` |
| What it accepts | its own `ALARM_WEBHOOK_SECRET` | its own `ALARM_WEBHOOK_SECRET` |

The switch is separate from the two connections because names and the text of the Rapport travel with the
link. An app without the switch answers 404 on `…/api/alarms/link`, like an older version, and the other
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
  lassen». Opened again in KP Front, a closed card stays closed and says so.

## What both apps may write

Contact and address have one value in each app, and both may change it.

- **Only one app changed it** since the two last agreed: that change counts. The value says «aus KP Front» or
  «aus KP Rück» with its time and stays editable.
- **Both changed it to different values:** an amber question with both, in each app. Nothing changes before a tap, and the first
  answer counts for both. «Eigene behalten» is remembered: the same value is not asked about again.
- **An address is always a question**, also when only one app changed it. Kept, each app has its own and says that
  they differ. A postcode or a town more is not another address.
- **A contact enters the Rapport in KP Front only with «Übernehmen».** Before that only a session that writes the record can
  read it: a viewer and a link never get the number.

**People.** Assigned in KP Rück is not present in KP Front: the names stand above the Anwesenheit until somebody taps
«da». Present in KP Front and free in the same Ereignis of KP Rück, a person joins the crew of the card, and leaves it with
the Einsatz. Somebody who stands on another card there is a question on this card, and nobody is moved without the tap. A person
assigned by hand is never taken away, and somebody recorded in KP Front stays recorded.

**Vehicles** are named above the Anwesenheit. They do not fill the Rapport.

**Photos** stand in the other app once each. An app names only its own, so none comes back. The receiver reads each one at
`GET …/api/alarms/link/{incident}/photos/{photo}`, with the same secret. One that is deleted at its source disappears,
unless somebody put it into the Verlauf of KP Front. KP Front sends the photos of the Verlauf and the Beilagen; KP Rück those
of sent Rekos and of its Rapport.

## Which Einsatz belongs to which card

Only KP Front asks: every real Einsatz that runs there, or that ended within 24 hours. KP Rück decides.

- **Certain, it connects by itself:** the Einsatz came to this card from KP Front, was handed over from
  it, or both hold the same alarm.
- **Maybe, it asks on the card:** same address or within 50 m, started within 4 hours. «Gleicher Einsatz?» –
  «Verbinden» or «Eigener Einsatz». A no is remembered.
- **Two Einsätze of KP Front on one card** (after «Zusammenführen»): the card's own connection goes on and the
  card asks which one counts.
- **«Verbindung lösen»** is in both apps, and «Wieder verbinden» too. It takes away what came from the other
  app and keeps what somebody typed or confirmed.

## How it stays correct

- **No action waits for the other app.** A scheduler job looks every 3 seconds, sends what changed, and repeats
  an unchanged state every 30 seconds as a sign of life, or every 10 minutes once the Einsatz is closed in both apps. After a failure it waits 5 s, then up to 60 s.
- **An envelope carries the whole state** and a version the sender counts for this one Einsatz. The
  receiver keeps the newest version only: a repeated, late or lost message changes nothing, and the clocks of
  the two machines are never compared.
- **«Verbindung lösen» is counted too** (`turn`). The later decision wins; decided in both apps at the same
  time, they stay apart.
- **After 100 seconds of silence** the values of the other app turn pale and keep the time they are from. Closed in both
  apps, it is 25 minutes, and with a complete Rapport nothing turns pale: nothing more is to come.
- **Updates in any order:** an unknown field is ignored, and an absent part means «this app does not say»,
  never «empty».

`POST …/api/alarms/link` takes an `Envelope` and answers an `Answer` (both in `live_link.py`). The secret
goes in `X-Webhook-Secret`, over https only. Logs carry ids and status codes, never a name, a number or
the secret.
