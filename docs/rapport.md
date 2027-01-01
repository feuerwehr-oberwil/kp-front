# The Rapport

What the printed Einsatzrapport carries (`src/lib/report.ts`, `src/lib/reportPdfDirect.ts`,
`src/lib/auswertung.ts`, `backend/app/report`, `backend/app/kroki.py`). Moved here from AGENTS.md on 2026-10-08,
wording unchanged.

## Offline attachments

Rapport-Beilagen store their prepared photo bytes in the incident's media queue before the
first upload (`useRowMediaUpload`, `mediaQueue · target: 'attachment'`). They contribute to the
shared pending/error/storage status and retry on reconnect. After a reload, the queue restores
a fresh session URL on the existing attachment; after upload it replaces only that row's URL,
keeping its caption. A deleted attachment is never recreated by a late upload or restore. Undo
snapshots learn the uploaded URL too, so undo/redo cannot put back an expired session URL after
the queue has acknowledged its bytes. A queue entry without a target remains journal media.

## «Beilagen › Fotos» lists the Verlauf's photos (25.11.2026)

Owner pick UX journeys B3·13: the section said «keine» while a photo taken in the Verlauf printed
inline in the Einsatzjournal, and both walkers took it a second time. It now lists the Verlauf's
photos first, as their own read-only group (`lib/report · journalPhotos`, on the one print rule
it shares with `journalRows`, so exactly what prints – without building the print rows): thumbnail, the entry's text, «Verlauf 14:43 · druckt im
Einsatzjournal» («Verlauf 14:43» while the Journal section is off). They count in «1 Foto». A tap
opens the row in the Verlauf; closing it comes back to the Rapport. «Foto hinzufügen» stays for
real Beilagen, and the PDF does not change. The glossary's word rule holds (17.11.2026): a
«Beilage» is only the Rapport's – the group says «Verlauf».

## Abschluss – the «Noch offen» sheet (23.10.2026)

`useAbschluss · confirmAndComplete` asks the one closing question over `lib/abschluss`'s
Mindestangaben (`abschlussOpenItems`). **Every row is a link to its field, and only that** (owner,
11.11.2026: «drop the quick action buttons. just open the position»): the one-tap answers the 3am
sweep had put on the rows («Jetzt setzen», «Nichts verwendet», «Entfällt», «Wählen», «Schreiben»)
are gone from all three lists – this sheet, the print's «Angaben fehlen noch» and the Kontrolle
chip's popover. The fast tap was often the wrong answer («Entfällt» for a Rückmeldung ELZ that was
given). An empty **Einsatzende is pre-filled with «jetzt»** on the deployment clock
(`serverNowIso`), shown as a done row in the step's own place on the list (a tap opens the field
and writes nothing – it wrote «jetzt» first until 25.11.2026); the close writes it before the handover, so «Einsatzende» (the step `zeiten`) is only open on a sheet
that may not write the Rapport. **The Kroki's Einsatzleiter is written with it**: opening the
Rapport is read-only (owner, UX journeys sign-off, 25.11.2026 – until then the first look stored
the Kroki's name, with a «Rapportangaben: Einsatzleiter …» Verlauf row, and filed that person on
the Anwesenheit). The field shows the name, the paper prints it and every door counts it as given
(`useAbschluss · shownEinsatzleiter`); a pick, a typed name or the EL's signature stores it earlier.
**The same close puts that person on the Anwesenheit** – a roster person with no row yet, from the
alarm, so for the whole Einsatz, with the Bemerkung «Einsatzleiter» and the Verlauf row «… anwesend –
Einsatzleiter» (`lib/roleAssignment · einsatzleiterToFile`; owner, sign-off of PR #750,
26.11.2026). A name the roster does not know files nobody. No toast: the launcher's Meldeleiste carries the receipt «Einsatz
abgeschlossen» – title · Einsatzende, «Einsatzrapport erstellt 14:30» (or «Rapport noch nicht
erstellt»), «Rapport öffnen» (read-only, on the Rapport) – until «Ausblenden» or until the Einsatz
runs again (`components/ClosedReceiptMeldung`, owner pick UX journeys B2·13, 25.11.2026; it
overturns pick 28 of 17.11.2026, «the screen moving to the launcher says it happened»). The way back
is «Alle Einsätze» → «Wieder öffnen» (docs/undo.md). Close and reopen stamps come off `lib/serverClock`, like the
Rapport's own «Jetzt» buttons. A single lifecycle PATCH commits `report_done_at` and
`is_archived`. Retrying a close preserves its stamp and writes each journal entry once.

**One Einsatzende** (owner pick UX journeys B3·20, 25.11.2026): an Einsatzende the Rapport already
holds stays, and the sheet says so – «Das Einsatzende bleibt 25.11. 14:27 – wie im Rapport.»
(«wieder abgeschlossen» on a re-close) instead of «… festgehalten». «Alle Einsätze» shows that end
too (`IncidentMeta.report_ended_at`, list route only), the close only when the Rapport has none;
`last_closed_at` stays for the audit and the «Zuletzt abgeschlossen» group.

**An open Pendenz is an open point** (owner pick UX journeys B2·9, 25.11.2026): the Pendenzen and
Erinnerungen still open in the Verlauf stand on the sheet after the Trupps as «1 Pendenz offen» /
«{n} Pendenzen offen», their own words on a line under it (`ConfirmItem.sub`). They count as open
(«Trotzdem abschliessen»); the row opens the Verlauf on the first of them – it does not tick it
off (the 11.11.2026 rule above). The print's list does not carry them.

**The crews question comes first, once** (`useAbschluss`): a Notfall, then Trupps still inside,
then Trupps still angemeldet. «Zur Tafel» is the focused answer only for a closer who can write the
Tafel; the `el` role gets «Trotzdem abschliessen» / «Abbrechen» («Abbrechen» focused) and the line
«Austragen kann nur, wer die Atemschutz-Tafel führt.» (sweep R2, 11.11.2026). The Notfall and the
«noch drin» sheets mark a Trupp in alarm red, in the board's word («Überfällig», «Alarmdruck»,
«Notfall» – the tier from the alarm fold the board reads), and say «Mit dem Abschluss endet die
Überwachung dieser Trupps auf allen Geräten.» – every closer may still close over them, the `el`
included (FLOW.5, owner pick 13.11.2026).

**A crew question answered «Trotzdem abschliessen» IS the confirm** (FLOW.4, owner pick
13.11.2026): the Einsatz closes at once and the toast «Einsatz abgeschlossen · Wieder öffnen» is
the way back – no second «Einsatz abschliessen» sheet. The last question of the chain carries the
confirm's own sentence (the Rapport closes; corrections by reopening), and the Einsatzende is
pre-filled as on the sheet. The FU's «Noch angemeldet» answers with the stand-down, not a
«trotzdem», so the normal sheet still follows it. ⚠️ The skipped sheet's open points (missing
Mindestangaben, pending uploads) are then not shown before the close.

**The print's «Angaben fehlen noch» is the same list (31.10.2026)**: both confirms take rows and
order from ONE builder (`lib/abschlussOpen · abschlussSheet`); only the words around the list are
each one's own. The print lists the Mindestangaben only – a Trupp still out and the pending uploads
are closing questions – and pre-fills nothing.

The Einsatzdaten card has no pencil (31.10.2026): the card is the pointer's target, its heading
«Aus den Einsatzdaten» the keyboard's (a `role="button"` span – a `<button>` would be disabled
with the Rapport's fieldset while the Einsatzdaten may still be edited).
The paper prints the Alarmmeldung as the last line of its Einsatzdaten box, and no line without one. Only
the message prints; the signature covers the whole alarm text, as before (`META_NOT_SIGNED`). The crew
poster's own Rapport leaves the line out.

## The guide under the head, the next step in the head

The guide is a strip (`ReportPreflight · RpStrip`, outside the scrolling body so it stays visible
with the keyboard up); the PDF and the close are buttons of the head:

- **The open points are in page order** (`lib/abschluss · ABSCHLUSS_STEPS`): Kurzbericht ·
  Einsatzleiter · Kontaktperson · Einsatzende · Rückmeldung ELZ, then Anwesenheit · Material ·
  Abweichungen – the «n offen» list, the confirms and the guide all read that order. The step
  `zeiten` is labelled «Einsatzende», the field that is actually missing.
- **A person without a number is amber, not an open point** (owner pick, 01.01.2027): Kontaktperson
  and Verursacher show «Telefon fehlt» in amber while a name stands without a number. «Keine Nummer»
  answers it in one tap: the words are stored in the number's own field, so the paper, the Verlauf
  and an older app show them. No new synced key.
- **The guide**: a jump from the «n offen» list (or the «Angaben fehlen noch» confirm) leaves a
  strip «Nächster offener Punkt · noch N offen / <Punkt>»; a tap is the same jump to it
  (`nextOpenStep`: the next open one down the page, wrapping, never the current one). «Letzter
  offener Punkt» when only that one is left; at the last open point the strip is gone. ✕ puts it
  away until the next jump from the list. It never becomes the PDF button.
- Offline, the operator can edit the form and attach photos. The PDF requires a server connection.
  Its header button says so, and is the filled next step again when the connection returns.
- **One button for the PDF** (owner pick, 01.01.2027): as soon as nothing is open and no PDF exists,
  the head's own PDF button is filled and says «PDF erstellen» (`pdfNext`). No second control under
  the head offers the same PDF. While something is missing, and once the PDF exists, it is the quiet
  tile «Einsatzrapport (PDF)».
- **The close is the head's** (owner picks H1 A + H2 C, 11.11.2026): the head row is «Ausdrucken ·
  PDF ▾» (folded on a phone: «Drucken · PDF ▾», both with a word). Once nothing is open AND a
  rapport exists – a PDF, or a print the relay reported done (both stamp `reportMadeAt`) – the head
  grows a green «Einsatz abschliessen» in the place the «n offen» chip stood (beside the title; on a
  phone the two halves keep the row under it). It
  replaced the «Rapport erstellt · Nächster Schritt» strip and the grey «Abschliessen» tile that led
  the row from the first second (active at «4 offen», the irreversible step first – sweep R9).
  Before that moment the close is the Einsatz ▾ menu's. The ZIP of the Beilagen is in the PDF ▾ menu.
- **No paper, or old paper, is an open point of the close** (owner pick M5 · A, 17.11.2026): while
  `reportMadeAt` is unset the sheet «Einsatz abschliessen» lists «Rapport noch nicht erstellt» on
  top of its open points (lib/abschlussOpen · `report`), a tap opens the Rapport, and the sheet is
  the «Noch offen» confirm with «Trotzdem abschliessen» – printing never blocks. A finished print
  counts exactly like a PDF. A change by hand of what the paper prints DROPS `reportMadeAt`
  (`lib/reportUndo · withoutOldPaper`: the form, ↶ ↷, the QR-Bogen, the Einsatzleiter a signature
  names; the app's bookkeeping does not count): the row comes back and the head falls back to the
  filled «PDF erstellen» instead of the green close. An edit BETWEEN the press and the answer (a PDF
  takes seconds, a print up to hours) keeps the stamp away: the press remembers what its paper says
  (`lib/reportUndo · reportKey`, on a queued job `printJob.of`), and `useReportOutput` stamps only
  while the Rapport still says the same. Two devices follow the same rule: the merge keeps a new
  stamp only if the paper's side has the merged text (`lib/mergeWorkspace · mergeReportMeta`). What
  the paper does not print (the ticks of «Formulare & Links», «Material: keine», a vehicle's «Vor
  Ort», «Zurück» and GPS zone) changes nothing here. The Einsatzdaten it prints (Stichwort, Art,
  address, Alarmzeit, Übung) count too (owner pick, 23.12.2026): the mark keeps those of its paper
  (`reportEinsatz`), and `lib/reportPaper · paperMadeAt` compares them with the Einsatz of now –
  nothing is dropped, so it works for a change on the start page, on another device or by «Alarm
  aktualisiert», and a change taken back makes the paper current again. A correction made on another
  device reaches the open Einsatz with the list (`lib/openEinsatz`, within 30 s), so
  its next paper has it too. Not compared: the Alarmmeldung and the Einsatz-Nr., which the open
  Einsatz does not hold. While the Einsatz runs, nothing else counts – a Verlauf row, the
  Anwesenheit or Mittel do not make the paper stale.
- **After «Wieder öffnen» every change makes the paper old** (owner pick UX journeys B3·18,
  25.11.2026 – it overturns M5 · A of 17.11.2026 for a REOPENED Einsatz only): a Nachtrag exists to
  change the record, and a walker closed again over the PDF of before it. Any row a hand wrote
  after both the reopen and the paper (the Anwesenheit and the Mittel write their own) counts
  (`lib/reportNachtrag`, derived from the Verlauf, `reportMadeAt` is not dropped). The close lists
  «Rapport von 14:30 – vor dem Nachtrag» in the place of «Rapport noch nicht erstellt» (a tap opens
  the Rapport, «Trotzdem abschliessen» goes on), and the head shows the filled «PDF erstellen», not
  the green close. The server's Verlauf row says «Rapport erneut abgeschlossen (ersetzt frühere Version)» only
  when a paper was made after the close before (`incidents · _paper_since`), else «Rapport erneut
  abgeschlossen».
- **Closed: one strip, the state** (owner, 12.11.2026: «either closed or the next step»). A closed
  Einsatz shows the amber «Einsatz abgeschlossen – zum Bearbeiten wieder öffnen» with «Wieder
  öffnen» beside it (the Einsatz card's action and confirm; «… – nur ansehen» without the button
  for a session that cannot reopen). Nothing asks for a signature: closed means done, and signing
  is the optional card below – open or closed alike (14.11.2026). The closing device lands on the launcher anyway – the strip is what
  «Alle Einsätze» → a closed Einsatz shows. A print still out keeps its own amber band.
  The Anwesenheit shows the same strip above its search (`components/ClosedStrip`, owner pick UX
  journeys B3·24, 25.11.2026): its rows ignored a tap without a word.

## Times – one control, date + time everywhere (12.11.2026)

Owner pick A «Ein Feld» (`components/TimeField · DateTimeField`, header there):

- **Every time of the Rapport is date + time**, on tablet, phone and the QR-Erfassung alike: the
  Zeiten grid (Alarmierung Gruppen, Ausrückzeiten der Fahrzeuge), Ausgerückt, Einsatzende,
  Rückmeldung ELZ, the Anwesenheit's von / bis (`TimeBlockSheet` – the Zeitplan's shift sheet
  shares it) and the Einsatz wizard's Alarmzeit. **No day is guessed**: the picker always shows
  its day column, and what «OK» commits is what it showed (the old clock-only grid rolled a bare
  «00:15» past midnight after the commit – `zeitFromClock`, gone). An empty grid row opens on the
  alarm, every other empty field on «now». Stored values stay ISO (UTC); the form holds ISO too.
- **The read-out is «12.11. 11:26»** – the day quiet, the clock loud; the year only when it is not
  the Einsatz's year («31.12.2025 23:50»), empty «--.--. --:--» (`format · fieldWhen`). The same on
  every read-only rendering (viewer, closed or signed Rapport) and the derived «Ausgerückt». One
  exception: the «Alarmierung» line of the Einsatzdaten block keeps the full date
  («20.09.2026 14:05») – it is the Einsatz's own date, so the year rule would never show its year. A
  vehicle's grey «vor Ort / zurück» line is a server read-out, not a field: a bare clock, with its
  day only when that is not the row's. **The PDF keeps its own formats** (`report · formatDateTime`).
- **The time can be typed on a phone too** (owner pick UX journeys B2·28, 25.11.2026): a tap on the
  hour or minute under the band swaps the wheels for the typed field a keyboard gets – «23:39», OK.
  Day and time stand on ONE line, «Mi 25.11. – 23:39», and the popover opens above its field, so
  it covers nothing under it, the Rückmeldung's «Entfällt» included (owner sign-off, 26.11.2026).
  The typed time is HH:MM («2359 isn't a time, 23:53 is», owner, 26.11.2026), and the colon appears
  as you type, on the phone's digit pad: «2» «3» → «23:», «5» «3» → «23:53» (owner pick «variant
  B», 26.11.2026 – it replaces «the colon must be typed»). Hours take two digits («0930»); backspace
  over the colon takes the digit before it too. «24:00», «23:60» or a half time saves nothing and
  says «Zeit als HH:MM, z. B. 23:53» under the field.
  Swiping the wheel stays as it is. Every time field, not only the
  Einsatzende: they all open `WheelPopover`. Both walkers had missed the minute on the wheel.
- **«Jetzt» is the deployment's clock** (`lib/serverClock`), on the two form buttons (Einsatzende,
  Rückmeldung ELZ – tablet, phone and QR-Erfassung) and inside every picker. Grid rows have no form
  button. The QR-Erfassung learns the clock from its own answers (`captureClient · req`) and stamps
  every save with it (`saveAction`); a time somebody types stays as typed.
- **The QR-Erfassung behaves like the tablet** for the same field: one control, and «Leeren» clears
  an Einsatzende or a Rückmeldung there too (a null commit used to be ignored).
- **The QR-Erfassung's Personen rows wear the stacked face** (owner pick A «Gestapelt», 13.11.2026,
  `DateTimeField · stacked`): «von 12.11.» small above a loud «23:37», ≈ 84px wide, so a name keeps
  one line at 390px; the von/bis word moved into the field (its accessible name: «von, <Name>»).
  Every other field keeps the one-line read-out.

## Partnerorganisationen – called, reported, on site

A ticked organisation has two optional times, «Aufgeboten» and «Vor Ort». The data is on its row in
`reportMeta.partnerContacts` (`calledAt`, `onSiteAt`, `expectedAt` + `reportedAt`, `calledOffAt`, `call`):
optional fields inside an existing value, so no data version guards them. An older app keeps them and does
not show them; but it merges the list as one value, so when it edits a partner at the same moment as another
device, one of the two edits is lost, and a time can be part of it.

- **Who is on the way** (`lib/partnerOrgs · partnersOnTheWay`: called, not there, not called off) also
  stands in the Verlauf's «Pendenzen» and counts as open there and on the Verlauf button
  (`components/PinnedPartners`). «Vor Ort» fills the Rapport's time; the row's sheet records a reported
  arrival, corrects the call and says «Abbestellt». The Wiedergabe shows none of it.
- ⚠️ **A reported arrival is never an arrival.** Nothing sets «Vor Ort» but a hand, however late it is.
- Setting «Aufgeboten» or «Vor Ort» ends «Abbestellt» (`patchPartnerTimes`).
- Each time is a Verlauf row and a ↶ step of its own. Two devices merge per organisation and field
  (`mergeWorkspace · mergeReportMeta`); «Vor Ort» beats «Abbestellt». A new call after «Abbestellt» keeps its
  first time as `call`: what another device said about the call before it is not taken over. A correction of
  the time is the same call.
- ⚠️ The name is the row's identity. A typed organisation renamed on one device while another sets a time on
  it is a removed row and a new one: that time is lost.
- **Paper**: called, on site and called off print on a line over the remark (`report · partnersForPdf`),
  the reported arrival stands only in the Einsatzjournal, as what was said. A row without times travels
  exactly as before, so a signature on an older Rapport still holds. A signature covers the line as it
  prints; an app that does not know the times signs the raw row, so the two show each other's signature
  as «ungültig» on a Rapport with partner times.

## QR entry and the Einsatzjournal

The QR page opens Anwesenheit first. The four destinations stay at the bottom on phones.
A wide screen puts them next to the open fields and the output buttons. Each missing step
opens its field. Only the steps the poster can answer appear here. The tablet still checks
all of them. An incomplete report can be printed, with confirmation for both PDF and print.

For a first arrival, choose Magazin or Vor Ort directly. The proposed time is the alarm time.
A recorded name opens the available actions. A move changes only the location. Gegangen ends
the current block and Wieder da opens another at server time. A return keeps prior times and
remarks. The tablet's default for a missing location remains Vor Ort.

Selecting a unique roster name for Einsatzleiter or Rückmeldung ELZ saves the role,
any new attendance and the optional role remark in one write. A handwritten remark
takes priority. The [attendance undo](undo.md) restores the affected fields together.

The default Einsatzjournal leaves attendance and material changes to the Personalblatt and
Material sections, regardless of which device recorded them. The detailed audit includes
these rows. The filter runs at print time, including on older incidents. Stored rows and
existing PDFs are unchanged. See [Verlauf coverage](verlauf-coverage.md).

## Unterschriften – signing on the screen (15.10.2026, open or closed since 14.11.2026)

The two Visum lines (Einsatzleiter, Kommandant) can be signed with a finger instead of a pen.
**Optional**, never asked for: the «Unterschriften» card in the right-hand column, after the
Partnerorganisationen (the paper's order; on a phone in «Personal & Material»). Owner decisions and
the three mockup rounds: `docs/planning/signature-2026-10-15/` (local, gitignored).

- **What is signed** is the signed part of the paper form – Haupt-Rapport + Personal + Material –
  as SHA-256 over a canonical JSON of the SAME payload the PDF is composed from, with every
  Beilage left out (`reportPdfDirect · signedPartOf`, `reportSignature · signatureScope`). The
  Journal is a Beilage: a late Funk row is a Nachtrag and does not touch a signature. Times,
  Personal, Material, Kurzbericht, Einsatzleiter … do.
- **Open or closed, the hash decides** (owner, 14.11.2026: «signing is just the current state
  independent of the open/close state» – closing usually means leaving the screen). The same roles
  sign a running Einsatz and a closed one (`workspace/access · canSignRapport`: editor / `el`). A
  signature holds while the signed part hashes as it did at signing: closing, «Wieder öffnen» and
  closing again without an edit keep it; a content change makes it «ungültig», open or closed. An
  open, signed Rapport stays editable – an edit is what invalidates. ⚠️ An Einsatzende left empty
  is part of what was signed: the close then writes «jetzt» into it (Abschluss above), which is a
  content change and voids a signature made before it. So the signing sheet of an open Rapport
  without an Einsatzende says «Einsatzende fehlt» with «Jetzt eintragen» above the pad (owner,
  14.11.2026) – a hint, signing is not blocked.
- **Closed = locked, signed or not** (owner, 12.11.2026). The form of a closed Einsatz is
  read-only (`workspace/access · canEditRapport` is the running record's); what the keeper of the
  Rapport still writes is the signing and what goes with it (`canSignRapport`: the signature, the
  Einsatzleiter it names, «Rapport erstellt», a print job). The way to a correction is «Wieder
  öffnen». The «Ändern» that voided signatures by hand is gone with that; voided ones from before
  stay in `Saved.reportSignatures` with `voidedAt`/`voidReason` and in the Verlauf. Signing writes
  the Einsatzleiter back only while no other signature holds – that change would break it.
- **The station roster is frozen with the signature** (hunt 24.11.2026). The Personal sheet lists
  the whole active roster, so a member deactivated after the close would drop off the reprint and
  take every signature with it. Each signature stores the roster it signed (`ReportSignature.roster`),
  and a CLOSED Rapport prints that one (`reportSignature · signedRoster`); an open one follows the
  station roster. Signatures from before 24.11.2026 carry none and keep today's roster.
- **The server never refuses a save to keep a signature valid.** An offline tablet's Anwesenheit
  must still arrive. Validity is COMPUTED on every device (hash of now vs hash at signing); a
  signature that no longer holds shows «ungültig ›» and a tap signs anew.
- **The server checks once more before it prints** (23.12.2026, `backend/app/report/signed_part.py`):
  it printed whatever strokes a request carried, so a changed Rapport could come out signed. Now the
  one composer (PDF, station printer, poster, Einsatz-Ablage) hashes the signed part of the request
  itself and prints a role's signature only if the Einsatz's STORED live one was made for that hash –
  name, place, time and strokes from the record. Otherwise the line prints empty and the app says
  «Rapport ohne Unterschrift …» (`useReportOutput · sayLeftOff`); a print is never refused because a
  signature no longer matches. The poster's Rapport carries no signature: its token does not read
  them, so a poster request that asks for one is refused (`capture · _asset_scope`). The app
  saves before a signed paper goes out (it waits 5 s at most), so a signature of a second ago is
  known there. The printed Alarmmeldung is not in the hash (that would break every signature from
  before 22.12.2026), so the server takes the message out of the signed alarm text itself and compares
  (`alarmText.ts · parseAlarmText` and `signed_part.py · _message` – change the two together). What is
  left out of the hash is one list for both sides (`backend/app/data/report_signed_part.json`, tested from both). It is
  no protection from an editor who writes a false signature into the record: that leaves its audit
  event, and a key per person is what would stop it.
- **A Rapport link's reader sees only the people with a record at the Einsatz**, so its page cannot
  hash the whole Personal sheet. It sends its signed part to `POST …/signature-check`; the server
  puts the rows of the absent members back – from the signature's own roster where it froze one –
  and answers with the hash a live signature was made for, or null (`app/link_people ·
  reader_scope`, `useReportSignatures · useServerScope`). No stored signature is touched.
- **Who signs**: name + drawn strokes, the same trust as a pen (the login is a shared station
  account). The Einsatzleiter's name IS the Rapport's Einsatzleiter (written back when signing);
  the Kommandant's defaults to `identity.kommandant`, and a deputy picks themselves.
- **Stored**: the SHAPE of the strokes only (integers in a 1000-wide box) – no timing, no pressure
  (PRIVACY.md). Each signing writes a Verlauf row («Rapport unterschrieben: …, Prüfsumme …») and a
  hash-chained audit event (`report.signature.add` / `.void`).
- **On paper** (`app/report · _draw_signature`): the strokes sit on the line beside the name,
  «Ort, Datum» is filled in (`map.geocoder.defaultLocality` without its postcode), and a small line
  says «Am Bildschirm unterschrieben … · Prüfsumme …», on the print of an open Einsatz as on a
  closed one. A signature that no longer holds is not sent; its line prints empty. **Decision E stands**: the printed paper is the record – the
  strokes are only how its signature got onto it. No PDF is stored, no PDF seal. (One exception,
  off by default: while the Einsatz-Ablage is on, the server keeps the newest composed Rapport-PDF
  of each Einsatz to file it – [`incident-archive.md`](incident-archive.md).)
- **Legal standing (19.10.2026)**: a *simple* electronic signature – not an advanced or qualified
  one under ZertES (SR 943.03), so it does not satisfy a statutory written form (OR Art. 14). Of
  the advanced signature's four criteria it misses «sole control» and «uniquely linked to the
  signer» (shared login, no key), and the Prüfsumme detects a change only inside the app (no key,
  no outside timestamp). Hence «Am Bildschirm», never «digital», on the paper. A recipient who
  needs the written form gets a printout signed by hand.

## Übergabe Einsatzort – the handover of the site (24.12.2026)

When the work is done the Einsatzleiter hands the site back – to an owner, a Verwaltung, the
police. The Rapport records to whom, when, in which state, and which dangers stay.
**Optional**: nothing asks for it, the close does not wait for it, there is no «Entfällt».
One handover per Einsatz, one receiver.

- **Where**: the section «Übergabe Einsatzort» between «Zeiten» and «Nachbearbeitung»
  (`components/ReportHandover`), on every station. Whoever keeps the Rapport writes it (editor,
  `el`).
- **The fields** are four flat keys of the Rapport data, the Kontaktperson pattern
  (`workspace · ReportMeta`): `uebergabeAn` («Übergeben an», grows to several lines, a Return
  is a space), `uebergabeTelefon`, `uebergabeAt` («Zeit der Übergabe», the Rapport's date-time
  control with «Jetzt» on the server clock – its own time, not the Einsatzende) and
  `uebergabeZustand` («Zustand und offene Gefahren», ONE free text: no rows, no ticks, nothing
  offered from the Karte or from the Kontaktperson). They sync, merge and log as every Rapport
  field does (`report.ts · META_SHORT / META_PROSE`).
- **Words**: «Übergabe», never «Übernahme» (the station hands over; it does not take over).
  «Offene Gefahren», never «Sicherheit» («Lehren / Sicherheit» is the crew's own note and stays
  inside the station). «Empfänger» for whoever takes the site.
- **Part of what the Einsatzleiter signs.** The four values print in the Rapport's block
  «Übergabe Einsatzort» ABOVE «Unterschriften» (`backend/app/report/handover.py ·
  handover_story`), so they are in the signed part: none of them is on a not-signed list. A
  change of one makes the Einsatzleiter's and the Kommandant's signature «ungültig». An Einsatz
  without a handover sends none of the keys and prints no block, so its signed part hashes as
  before the handover existed. A block with a receiver but no time or text prints write-in lines.
- **The receiver signs alone**, with a finger, on the tablet: the line «Unterschrift» ·
  «Empfänger» · name · «Unterschreiben» under the fields, shown once a receiver is named. The
  sheet «Übergabe unterschreiben» (`components/HandoverSignSheet`) shows what is signed (to
  whom, the phone, when, the text), the signer's name (the receiver's, changeable) and the pad.
  What it shows, the ink it keeps and the hash it signs are ONE string: a handover that changes
  under the open sheet clears the ink and says so. The
  Einsatzleiter does not sign the handover itself: the Rapport's signature covers it.
- **The receiver's signature is a record of its own** (`lib/handover · HandoverSignature`, the
  workspace key `handoverSignatures`), not a third role of the Rapport's signatures: an outsider
  signs another statement, and the Rapport may still be written after they left. It follows the
  Rapport signature in everything else: the same strokes and pad, appended and only ever voided
  (a new one marks the old `replaced`), a SHA-256 over what it covers – the four values exactly
  as the papers' payloads carry them (`reportPdfDirect · handoverPartOf`, `handover ·
  handoverScope`) – and validity COMPUTED, never stored. A changed handover shows the line as
  «ungültig»; a tap signs anew. It locks nothing: the section stays open. The sessions that take
  the Rapport's signatures take it, open or closed (`canSignRapport`). Signing writes one
  Verlauf row («Übergabe Einsatzort unterschrieben: Empfänger … (Prüfsumme …)») and the audit
  event `report.handover.sign`.
- **The server asks the same question again** before a paper carries the strokes
  (`report/signed_part · held_handover_signature`): the Einsatz's own stored record, the newest
  that was not voided, made for exactly the handover of this request. Else the line prints empty
  for a pen and the answer names `handover` in `X-Signatures-Left-Off` (the toast says
  «Empfänger»). The list of keys and two example hashes are shared by both sides
  (`backend/app/data/report_signed_part.json · handoverSigned / handoverExamples`).
- **The receiver's copy** is the sheet «Übergabeprotokoll»: ONE page for somebody outside the
  station – the station's logo, the Einsatz (what, where, when), the Einsatzleiter by name, the
  receiver, the time, the text, the receiver's line (`handover.py · compose_handover_pdf`,
  `POST /api/incidents/{id}/handover/pdf`). No Personal, no crew names, no «Lehren /
  Sicherheit», no Alarmmeldung: the payload has no field for them
  (`report/schema · HandoverSheetPayload`), and the client cuts the Rapport's own payload down to
  six values (`reportPdfDirect · handoverSheetPayload`). The door is one item
  «Übergabeprotokoll (PDF)» in the Rapport's PDF menu, shown once «Übergeben an» is filled. A
  download only: no station-printer job, no copy in the Einsatz-Ablage, no share sheet, no link.
  The sessions of the Rapport-PDF; an Einsatz-Link is refused. A text longer than the sheet runs
  on to a second one; it is never cut and the download never refused. Each page says «Seite n von
  m», and the last lines of the text stay on the page the receiver signs.
- **On paper it says «Am Bildschirm unterschrieben … · Prüfsumme …»**, never «digital» – the
  legal standing is the Rapport signature's (above). The strokes of the receiver:
  [`PRIVACY.md`](../PRIVACY.md).

## The Einsatzjournal on paper

- **Zeit and Bereich are as wide as their widest label** (`app/report` · journal `col_w`, capped at
  29 / 38 mm): ReportLab breaks a word that does not fit its cell, and the fixed 24 mm Bereich
  printed «Sofortmassna / hme» on every such row (23.10.2026).
- **A one-day Einsatz prints the time alone** («07:03»); the date stands once in the heading,
  «Einsatzjournal · 23.10.2026» (`reportPdfDirect · oneDay` → `ReportPayload.journalDay`). Rows
  across midnight keep «Datum Zeit» on every row.
- **The Pendenzen follow the sheet's one midnight rule** (`report · pendenzRows` → `spanAwareClock`,
  25.11.2026): sorted by the instant, not the printed «HH:MM» (00:10 printed above 23:50), and
  every clock carries its day once the Einsatz spans days. An old row with only its «HH:MM» keeps
  its place and prints no day.

## Messungen (10.11.2026)

A Messpunkt's gas readings print as their own section (owner pick 1B), a Beilage after the
Einsatzjournal and the Pendenzen (`lib/readingLog · readingsForReport` → `ReportPayload.messungen`
→ `app/report/messungen`):

- **One block per Messpunkt**: a head row – room, Geschoss («UG»), how often it was measured, and
  at the right edge the LAST reading («zuletzt 19:04 · CO 0 ppm», with its Stufe when it has one) –
  then the history, oldest first, the newest row bold. One row per radio report (the panel's
  `readingRows` fold); it leads with the gas the map's pill wore for those values (`worstGas`), the
  other gases beside the Stufe. Points worst first by their last reading (`compareReadings`).
  A row that holds no gas the station config still measures (one removed since) is no reading
  here or in the panel's history, so it cannot fold the measured row before it away
  (`readingRows`). The stored data and the Verlauf keep it.
- **The Stufe is a word** – «A1 Voralarm», «A2 Hauptalarm», «über Messbereich, A2 Hauptalarm»,
  «unlesbar». The square before it and the colour only repeat it: a monochrome print says the
  same. Worded by the composer (`labels.py`), the client sends the state.
- **The limits print once above the table** («Grenzwerte dieses Einsatzes: …», `readingLimitsText`):
  they are the station's setting, and the paper outlives it.
- **No switch.** The section prints whenever a point has a reading and is absent otherwise – heading
  included. It is not part of the signed scope (`reportSignature · NOT_SIGNED`).
- ⚠️ **The Journal carries none of the reading rows** (owner: «in the verlauf everything but in the
  pdf just in the separate table»): `report · journalRows` drops a reading row and the ↶ / ↷ of one
  (`readingLog · isReadingRow` – by the row's icon, never by its words: «Messung im Keller
  angeordnet» is somebody's entry and prints).
- «O₂» / «H₂S» print through `<sub>` (`messungen · _gas`): Helvetica has no subscript digits.

## What the figure pages carry

- **What the Rapport's figure pages carry (18.09.2026).** The **Kroki is the picture**; everything
  else is opt-in or earns its page. Four rules, each from a printed review:
  - **Objektpläne are OFF by default** (`report · defaultReportOptions.annotatedPlans`). A linked
    sheet counts as «annotated» the moment the Karte's objects project onto it, so «on when there
    are any» stapled every linked plan to every rapport. They are reference material the station already owns.
  - **The Gebäude is its own section** (`options.gebaeude`, on), not one of the «Pläne»: it
    carries the Einsatz's own work. Only storeys with content print
    (`reportPdfDirect · usedStackFloors`); an untouched stack prints no page.
  - **A legend line says what the thing IS** – «Art · Bezeichnung · Status»
    (`symbols · symbolLegendText`), for every symbol. ⚠️ Not `symbolCaptionText`: the screen's
    value-only caption is an answer without its question once lifted into a legend. A symbol's own
    `caption: 'off'` is a screen declutter and is not read; only «Beschriftungen aus» silences it.
    A «Gelöscht / erledigt» symbol ends its line on that Status with its time («Feuer · gelöscht
    20:40», 24.09.2026) and prints grey, never absent. A vehicle's Herkunft is keyed – «Fahrzeug ·
    TLF · Meier · Herkunft: Stützpunkt» (05.11.2026) – because a bare «Stützpunkt» beside a name
    reads as a place; a live GPS vehicle prints its name and the same «Herkunft: …». The Erste
    Führung «Mittel» table seeds a placed vehicle as «TLF (Stützpunkt)» (`boardSeed`).
  - **A Tafel photo page is the Tafel's, not a «Plan»** (05.12.2026): it prints after the Skizze
    under the print menu's «Fotos», never in «Pläne» (`report · annotatedPlans` skips `photo`
    sheets). Details: [`board-templates.md`](board-templates.md) · «Foto-Seiten».
  - **One figure-page template** (`app/report · figure_pages`): heading, then the muted «Einsatz ·
    Stand …» line, picture, legend – for the Kroki, a plan sheet and a Gebäude page alike. A new
    kind of figure page joins that list; it does not get a layout block of its own. Orientation is
    per kind ON PURPOSE: the Kroki is a free crop (the operator's choice), a plan sheet has the
    shape its author gave it (the bitmap decides).
  - **The Kroki's line names who prints** (24.12.2026): «Einsatz · Stand … · erstellt von
    Führungsunterstützung, Tablet 2» – the Anzeigename of the login, then «Name dieses Geräts»; a
    device with no name leaves the login alone (`reportPdfDirect · printedBy`, copy
    `report.krokiStateBy`). The Kroki page only: the login that prints did not make a plan, and the
    Tafel has its own stamp. Nothing is stored with the Einsatz, so a reprint names the login and
    the device that print then – also under a «Kroki-Stand» in the past. The tablet writes the
    line and the server prints it as it comes; a line that wraps takes its second line off the picture.
  - **A sheet the renderer throws on keeps its place** (23.10.2026): heading plus «Seite «…»
    konnte nicht gedruckt werden.», logged at ERROR. It used to be skipped with a warning – and
    from 22.07. to 23.10.2026 that silently dropped every Tafel-Skizze with a Linie or Fläche,
    because plan points are `[x, y, floor]` and `kroki · _overlay_board_annos` unpacked two. The
    renderer reads `p[0], p[1]`; the client sends the points as stored.
  - **An attached Leitung end is coupled by the SERVER** (`kroki · _snap_attached_ends`, fed by
    `startAt` / `endAt` + the entity `id`; a branch off a Teilstück by `startAtLine` / `endAtLine`
    onto the fork's prong tip – `_snap_line_joints`, one geometry with the glyph: `_fork_dims`). The client has no projection and ends the line on a
    fixed ground footprint; the glyph is sized in pixels, so only the sheet's own view can land the
    end on it. ⚠️ And the fallback fit mirrors the PANEL: the ceiling is
    `report · krokiFitMaxZoom` (20; 21 for a COMPACT Lage under 30 m – one level past the basemap's
    last sharp one, so a single-building cluster is not 15 % of the sheet). That is a MapLibre
    camera zoom, one level tighter than the 256-px projection: `app/report · _kroki_fit_max_z` = +1.
    On paper the count badge is a WHITE chip like the storey badge – the numbered legend discs are
    the only dark marks on the sheet.

## The Auswertung sheet (09.10.2026, F7)

- **A debrief lives on paper, not on a screen** (owner: «maybe just on the pdf export?»). The
  optional «Auswertung» is the LAST sheet of the Rapport, landscape: key figures, swimlanes, and a
  pointer «Lehren / Sicherheit: siehe unter den Unterschriften» – the Lehren themselves print once,
  below the signatures, because these do not cover them. It is internal – the signed part above it is what leaves the station, so it is the sheet
  that comes off the stack. `ReportOptions.auswertung` is **off by default** (owner, 10.10.2026 – it
  was seeded «ticked when a crew went in under Atemschutz» on 2026-10-09): the operator ticks
  «Auswertung (intern)» in the PDF ▾ menu, and that pick is kept for the Einsatz. It is OFF for the
  QR-Erfassung's own PDF too; a viewer link cannot make a PDF at all.
- **Derived on the client, printed by the server.** `lib/auswertung` reads the record where the
  ISO stamps are and sends minute offsets + finished strings in the deployment's language
  (`app/report · AuswertungIn`) – the same split as `personalSummary`. Nothing is estimated: a
  figure without its data prints «—», a vehicle that never reported vor Ort gets a dot, not a bar.
- **«Funkkontakte eingehalten» is the board's own rule.** An interval runs from the Eintritt or a
  contact (Kontakt, Druck, Alarm, Rückzug, Wiedereinstieg) to the next one or the Austritt;
  fällig past the interval, überfällig past interval + grace (`atemschutz · contactSeverity`). An
  interval still open counts only once it was already overdue. Watched = under PA, read per run
  off `paOn`/`paOff`. ⚠️ The clock also restarts at a REOPEN with no reading in the log
  (`reopenClocks · closedPauses`): the closed stretch is cut out, or it reads as an overrun. A
  Trupp taken off the Tafel ends at its `removedAt`; one that never went in is not drawn.
- **The axis is clamped** to alarm − 2 h … Einsatzende (or now) + 2 h, at most a week: one
  mistyped date must not squeeze the whole picture into a hairline. The figures still read the
  record as it is.
- **Greyscale first.** Most station printers are mono: fällig carries a sparse hatch, überfällig a
  dense cross-hatch on top of their amber/red, and the chart is canvas strokes (never a bitmap).
  Milestones are numbered diamonds with the words in a list underneath – the Kroki's rule, numbers
  on the picture and words in the legend.

## The empty Erfassungsblatt

The PDF ▾ menu's last row, «Leeres Erfassungsblatt (PDF)», makes the paper form for a hand-filled Einsatz
(`lib/blankSheet`). The device makes it from the roster it last held, so it works offline.

## The Karte as GeoJSON (04.12.2026)

Owner pick, full sweep 03.12.2026 block 31: the PDF ▾ menu's row «Karte herunterladen
(GeoJSON)» saves the Karte as an RFC 7946 FeatureCollection for Zivilschutz, Polizei or Kanton
(`lib/lageGeojson`). It is built on the device from what the Karte shows now (visible Ebenen, the
live Lage – not the Kroki's Stand), so it works offline and holds edits not yet sent; the top-level
`metadata` says so («Stand dieses Geräts …») with the Einsatz, its id and `exportedAt`, and `name`
is the layer name GDAL/QGIS shows. Symbols, vehicles, notes, Formen and Trupp markers are Points;
a Linie is a LineString (attached ends where the screen draws them), a Fläche a counter-clockwise
Polygon, an Absperrkreis the Polygon of its outline with `radiusM` (every GIS draws a polygon, few
read a radius off a Point). Each feature's `description` is the Kroki's legend line. **Names stay
in** (owner, mock round 04.12.2026, question 7 B): a Trupp marker as the screen names it, a
Leitung's `person`, a symbol's Name field. Left out: photo markers (their picture needs the station
login), live crew positions (personal, never part of the record), a Trupp's Spur, and what the
screen derives (a Leitung's drawn pumps, ERG rings), and a Fläche whose closed ring has fewer than four positions (RFC 7946's Polygon minimum). An
empty Karte downloads an empty FeatureCollection. During a Wiedergabe the row is off: the Karte then
shows the past, and the file would call it this device's Stand (`scene.replay`, `RapportSurface`).
