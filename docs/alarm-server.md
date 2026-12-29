# KP Alarm – who comes, and an alarm by hand

**KP Alarm** is the station's own alarm server: it rings the phones of the crew and collects their answers. KP
Front is one of its consumers. It asks, and holds no phones, no push and no people of that server.

Optional, off until both values are set. Without them nothing changes: the Divera answers stay
([`divera-connector.md`](divera-connector.md) › Rückmeldungen).

## Connect it

1. In KP Alarm, make a key for KP Front with the rights to read answers with names and to send an alarm.
2. In `/admin` → Verbindungen → «Mannschaft alarmieren», enter the address (without a path) and the key. The
   environment works too: `ALARM_SERVER_URL`, `ALARM_SERVER_KEY`.
3. The row then says how the server runs: «in Ordnung», «Probebetrieb» (no phone rings), «ausgeschaltet», or what
   is wrong: no answer, key refused, wrong address.

The key stays on the backend. The browser asks only `/api/alarm-server` and `/api/divera/responses`.

## What the two apps share

- **An Einsatz finds its alarm by its number**, never by title or time: the number that the alerting system gave
  both apps (`divera_emergencies.divera_number`; for another alarm source the Einsatz's `source_ref`). An alarm by
  hand is tied to the Einsatz by the audit event `alarm.dispatch`.
- **People are matched by an id that both know** (`personnel_external_identities`: provider + external id), never
  by name. Somebody without a shared id is only a count.

## «Anrückend»

The block in the Anwesenheit shows the answers of KP Alarm in the place of the Divera answers, with who has not
answered yet, the alarm groups («verfügbar / gesamt») and the mark **«als Nächstes»** on the group to call next.

- Only a **live, open** alarm of KP Alarm replaces the Divera answers. In the trial run no phone rang, so its
  «nobody answered» says nothing.
- An Einsatz can have several alarms (the first one and each Nachalarm). The newest answer of a person counts; a
  Nachalarm that is not answered yet leaves the earlier answer.
- «als Nächstes» comes from one alarm, which knows only its own groups. When another alarm of the Einsatz has
  already called that group, no group is marked.
- When KP Alarm does not answer, the block says so and shows its last answers, or those of Divera.
- An answer is never presence.

The wall monitor still reads the Divera answers.

## Alarm by hand

«Mannschaft alarmieren» in the menu, for editors, with or without an Einsatz: groups of KP Alarm, people of the own
Mannschaft, a title, an address and a text. A question comes before it goes out.

- **The mode is part of the order.** The page sends the mode it showed. When the server runs in another one, it
  sends nothing, and the page asks again. In the trial run and while the server is off, the page says that no phone
  rings.
- **A repeat is safe.** One order keeps one reference until it is answered, up to a day and over a reload. The
  same order again rings nobody twice.
- **No answer is not a refusal**, and neither is the server's «unknown». The alarm can have gone out: the page says
  «Vielleicht gesendet» and asks for the same order again.
- People without a shared id are named in the result as not known to the alarm server.
- An alarm that rang phones writes the Verlauf row «Von Hand alarmiert: …».
- A staging copy and the public demo refuse every order.

Limit: when the answer to an order is lost and nobody repeats it, the Einsatz does not know that alarm.

Code: `backend/app/alarm_server.py`, `backend/app/api/alarm_server.py`, `src/components/ring/`,
`src/components/AnrueckendBlock.tsx`.
