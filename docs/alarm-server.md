# KP Alarm – who comes, and an alarm by hand

**KP Alarm** is the station's own alarm server: it rings the phones of the crew and collects their answers. KP
Front is one of its consumers. It asks, and holds no phones, no push and no people of that server.

Optional, off until both values are set. Without them nothing changes: the Divera answers stay
([`divera-connector.md`](divera-connector.md) › Rückmeldungen).

## Connect it

1. In KP Alarm, make a key for KP Front with the rights to read answers with names and to send an alarm.
2. In `/admin` → Verbindungen → «Mannschaft alarmieren», enter the address (without a path) and the key. The
   environment works too: `ALARM_SERVER_URL`, `ALARM_SERVER_KEY`. The address is https; plain http is only for a test
   server on this machine.
3. The row then says how the server runs: «in Ordnung», «Probebetrieb» (no phone rings), «ausgeschaltet», or what
   is wrong: no answer, key refused, wrong address, not https. When KP Alarm tells the
   rights of the key and one is missing, the row names it. When it does not tell them, the row says «verbunden» only.

The key stays on the backend. The browser asks only `/api/alarm-server` and `/api/divera/responses`.

## What the two apps share

- **An Einsatz finds its alarm by its number**, never by title or time: the number that the alerting system gave
  both apps (`divera_emergencies.divera_number`; for another alarm source the Einsatz's `source_ref`). An alarm by
  hand is tied to the Einsatz by the audit event `alarm.dispatch`.
- **People are matched by an id that both know** (`personnel_external_identities`: provider + external id), never
  by name. Somebody without a shared id is only a count.
- **An order names a person by one id**: the one of the published roster, else of Divera, else any other. Two ids
  could belong to two people of KP Alarm, and both would ring.

## «Anrückend»

The block in the Anwesenheit shows the answers of KP Alarm in the place of the Divera answers, with who has not
answered yet, the alarm groups («verfügbar / gesamt») and the mark **«als Nächstes»** on the group to call next.

- Only the **Einsatz's own alarm**, found by its number, **live and open** in KP Alarm, replaces the Divera answers. In
  the trial run no phone rang, so its «nobody answered» says nothing.
- The answers to an alarm **by hand** are added to the Divera answers. Then no groups are shown: which ones Divera
  called is not known.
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
- **A repeat is safe, from every device.** The backend names the order (`alarm_orders`): the same Einsatz, people,
  groups and words have one reference while nobody knows whether it went out, up to a day, and for 10 minutes after
  it rang. KP Alarm rings nobody twice for one reference. A trial run or a refusal does not hold the reference.
- **Only KP Alarm's own refusal, or no connection at all, means that nothing went out.** After every other answer (a
  timeout, a page of a proxy, also a 200 that is not its own) the page says «Vielleicht gesendet» and asks for the
  same order again. A later refusal, KP Alarm's or our own, does not take that away: only a confirmed answer does.
  The doubt belongs to that one order: the page names it, also beside a new one.
- The result says «Geht an N Telefone». Who got it, the answers show.
- While KP Alarm does not answer, the window says from when its numbers are.
- The page and the log say our own sentences for the server's codes, never its words.
- People without a shared id are named in the result as not known to the alarm server.
- An alarm that rang phones writes the Verlauf row «Von Hand alarmiert: …».
- A staging copy and the public demo refuse every order.

Limit: when the answer to an order is lost and nobody repeats it, the Einsatz does not know that alarm.

Code: `backend/app/alarm_server.py`, `backend/app/api/alarm_server.py`, `src/components/ring/`,
`src/components/AnrueckendBlock.tsx`.
