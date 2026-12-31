# The Atemschutz board

The Trupps page: the phone board, the one card every board wears, the Trupp form and its
questions, and what the record keeps (`components/AtemschutzView`; the card and the phone row in
`components/TruppCard`, the form in `components/TruppForm`). Module rules live in
`lib/truppLeader`, `lib/contactEcho`, `components/TruppSheets`,
`components/AtemschutzAlarmMeldung` and `lib/meldeleisteHost`. Moved here from AGENTS.md on
2026-10-08, wording unchanged.

## The board

- **The Atemschutz phone board of the full app** (`AtemschutzView · phoneMode` = phone and not the
  handed-over Tafel; PR #212 and its follow-up, 24./25.09.2026, Übung 23.09.): sections Drin ·
  Sicherungstrupp · Bereit · Draussen, «Drin» by urgency, the order held 4 s after the last tap
  (a finger down on «Drin» holds it too; 4 s since 29.11.2026, the KP phone), «Druck | Kontakt»
  with words, one `PressureSheet`. The tablet grid and the Tafel are NOT this board, except where
  a rule below says «every board» — their CARD is (see «The opened card …»). The rules:
  - *The opened card is the row grown downwards* (owner, staging 26.09.2026): the same frame and
    tone, the same line (`RowLine`: ring · name · clock) and the same «Druck 240 bar | Kontakt» pair
    (`TruppPair`) in the same place, collapsed or open, in every tier — opening only ADDS the
    Kennzeile (the tier in words where there is one; the ⋯ at its end), the note,
    Rückzug / Raus, the Sockel line and the Verlauf. No band, no second Kontakt, no Druck row. The
    whole first line is the collapse toggle. ONE card on every board since 29.09.2026 (owner:
    «assimilate the tablet / desktop view closer / equal to the mobile view»): the tablet grid, the
    desktop and the handed-over Tafel (grid and phone focus) wear this same card — line · 2×2
    tiles · state words · note · fact chips · one terse foot that ENDS with the ⋯ (29.09.2026, owner
    pick B — as the facts' last chip it wrapped onto a 44px row of its own). What differs is only
    what the board has room for: on the grid every card stands open (the line is not a toggle, no
    chevron), the hand-set order keeps its ‹ › in the ⋯, and a card on a board without state heads
    (the «Wie gesetzt» / «Name» grid, Tafel — `headed` false) says «Bereit» in its state line,
    which on the phone and the grouped grid is the section head. The state line never says what the card's colour already says (29.09.2026,
    owner: «drop the überfällig – if the card is red it's pretty obvious»; «the draussen subtitle
    is probably not even required»): fällig / überfällig live on for a screen reader only
    (`.sr-only`), and an out Trupp's card carries no «Draussen» — it keeps the words colour cannot
    carry (the Alarmdruck with its limit, the stopped clock, «Nicht eingesetzt», «Bereit», a work
    squad's state). An überfällig card has NO red wash since 24.10.2026 (sweep M3, G.7 – red for
    danger, a quiet ground): the red left edge, the red clock and the red «Kontakt» carry it. No
    glyph at the clock for überfällig, the Alarmdruck or fällig (30.10.2026, owner: «we don't need
    the triangle thing. red and notfall is already enough»; before that «remove the ugly clock
    icon» for fällig) — the digits' colour is the tier, on the link's tabs too, and the WORD
    («Überfällig», «Alarmdruck», «Fällig») stays in the row's and the tab's spoken name and the
    card's `role=status` line for a screen reader (`truppCardText · tierMark`); only the Notfall
    banner keeps a red wash. A Trupp still at the
    door has no «–:––» (30.10.2026, owner: «show the next action rather than the empty time»):
    its phone row wears «In den Einsatz» in the clock's place (`TruppCard · RowEnter`, the
    Sicherungstrupp row's button), its opened card leaves that cell empty because the «Im
    Einsatz» tile stands right under the line, and a viewer's cell is empty. The link's tabs
    say «Bereit» instead (see «The Atemschutz-Link board» below). The Druck is the pressure tile → `PressureSheet` everywhere; the
    tablet's ± stepper with «Bestätigen», the band with the 40px clock, the tablet's grey
    Kennzeile with its blue Auftrag, the top status edge and the «Verlauf · zuletzt: … Druck 300
    bar» preview are gone — do not bring any of them back for the tablet. The handed-over phone
    board wears no card at all (see «The Atemschutz-Link board» below).
  - *The Schätzung stays readable on the card's foot* (29.09.2026, owner: «we still need the
    schätzung clearly visible»): the terse foot keeps it in full ink — «drin 1d 11h · ≈ 0 bar ⌄» —
    and its «≈», not a dimmed grey, is what keeps it from being read as a logged Druck (its word
    «Schätzung» went with the one-line foot, 27.11.2026; the opened Verlauf's panel keeps it), and
    it is never red (24.10.2026, sweep M3). Its alarm case is the note under
    the tiles – «Alarmdruck 100 bar (Schätzung)», number included – as a quiet
    outlined box (grey edge, `--ink-dim` 14/700, no tint, no ⚠ of its own): the red clock
    already says the card is in alarm.
  - *A Kontakt from the Atemschutz-Link says so on the tile* (owner pick UX journeys M·12,
    25.11.2026): while the last clock-resetting row of the running deployment was logged on the
    handed-over board (`types · TruppReading.via = 'link'`, stamped by the clock family from the
    address bar – `lib/linkMode · onAtemschutzLink`), the Kontakt tile carries a second line
    «🔗 22:10 · über Link» (`lib/atemschutz · contactViaLink`) – on every board, the card is one. The
    next Kontakt logged anywhere else ends it. The tablet reads the tile before it taps, so a call
    the Eingang already answered is not logged twice. Rows written before 25.11.2026 have no source.
  - *Rückzug and Raus are equal tiles on every board* (29.09.2026): both framed grey, «Rückzug»
    amber only at or under the Trupp's Alarmdruck (`.actAlarm`). A permanently amber «Rückzug
    melden» says «warning» about a Trupp at 300 bar.
  - *«Rückzug» is a badge in the head, not a chip* (31.10.2026, owner: «filled pill in the head,
    but just with an icon»): a Trupp in Rückzug wears a 26px filled amber circle (`--amber`,
    icon `--on-amber`, the Rückzug tile's own `undo` glyph) after its name in `RowLine`, so the
    collapsed row, the opened card and the phone page all show it; `aria-label` and `title` are the
    status word («Rückzug»). `flex: none` – a long name ellipsises before the badge or the clock
    is squeezed. It is not a tier: the side line stays amber only for «Fällig». A Notfall page
    draws its own head (`pageHead`) and so not this badge.
  - *The crew is a line under the name, not a chip* (owner pick A3, 05.11.2026): the members after
    the leader (the Trupp's `name` IS its leader — `truppHeadName`), plain 14px ink,
    «Widmer Lukas · Wyss Urs» (`TruppCard · crewLine`). On the grid and the Tafel it is the static
    head's last row (inside the band); on the phone's opened card it stands under the collapse
    head, so opening a row moves nothing; the closed phone row never shows it. Still the Trupp
    sheet's door: a button drawn as text, 28px with an invisible 8px touch pad above and below.
    The chips are Auftrag / Ziel, the jumps, Kanal and Ausrüstung only. The Ausrüstung is ONE chip,
    box glyph + the form's words «Retthaube · WBK · Multiwarn», never the Kürzel (rare-user M11).
  - *Crew names are never cut* (31.10.2026, owner): the crew line wraps BETWEEN people only – each
    name is an atomic inline-block, the « · » is the break – and grows by a line each time; no
    ellipsis (`.crewName`). One name wider than the whole line wraps inside itself (its space
    first, any letter last) instead of running under the clock (design pass D1, 18.11.2026). The
    chips keep their ellipsis; the part that gives way is `.factTxt` (a chevron stays whole) and
    the chip says its words whole in `title` (D2/D9).
  - *Truppfarbe as a ring* (owner pick C5, 05.11.2026): the identity mark before the name is a
    hollow ring in the Trupp's colour, not a filled disc — a red disc read as an alarm. The palette
    (`appConfig.drawing.teamColors`) holds no state hue since M4 (owner's pick A, 13.11.2026): no
    red, green or amber (nor lime or brown beside them), violet first so the first Trupp never
    wears the «Bereit» edge's blue. A marker stored with a retired hue keeps it in the synced state
    and is SHOWN in a stand-in (lib/teamColors · `shownTeamColor`) on the board, the Lage and the Plan.
  - *A Trupps section head* (Drin · Sicherungstrupp · Bereit · Draussen, and the grid's
    Atemschutz / Weitere Trupps) is the eyebrow and the count badge — no hairline rule to the
    edge (29.09.2026); the boundary is the air above the head — ONE number, 26px (`.sectSecond`),
    and on the phone board ONE adjacency rule gives it to every section after the first, the
    Sicherungstrupp zone included (`.phoneBoard > * + :is(.sect, .safetyZone)`, 30.09.2026:
    Sicherungstrupp and Draussen sat flush on the card above). A head keeps 12px to its first
    card. Never give a section its own top/bottom margins.
  - *The wide grid wears the phone's state heads where its order already reads that way* (hill
    climb r1, 04.11.2026): under «Dringlichkeit» and «Auftrag» the grid stands as Drin · Bereit ·
    Draussen (then Weitere Trupps), each section in the order's own sequence and with the same
    24px air (`.stateBoard`). «Wie gesetzt» stays one slot-keeping grid (a card never jumps when
    its Trupp comes out — 17.08., 23.10.2026) and «Name» an alphabet. No Sicherungstrupp section
    on the grid: a standing «Sichern» crew is a Bereit card with its Auftrag chip.
  - *The wall board* (from a screen 1920px wide, beside the Karte too: only the columns follow the
    page's width; `AtemschutzView · cards`): the crews inside stand first as large
    cards whose contact clock reads across the room, everybody else compact under them – in EVERY
    order, so on such a screen «Wie gesetzt» and «Name» keep their sequence inside each zone, not
    one slot over the whole board. The 4 s hold keeps zone and size of every card too, so nothing
    slides under a second tap; the tiers and the captions are those of the grid;
    ‹ › steps to the next card of the same zone. Sizes follow the card (`cqi`), no card is under
    350px, three large columns at most and six from the seventh crew inside. Not on the
    handed-over Tafel. All cards stay keyed in one grid – large is a class of the card – so a crew
    that comes out keeps its open Verlauf, its menu and the focus.
  - *Quiet facts, one loud action per card* (04.11.2026): the fact chips are quiet fields (no edge,
    `--ink-5` fill, 500) that still open their sheets; the tiles and the head's tiles are 700, 800 is
    kept for Kontakt and the filled primaries. «Wieder in den Einsatz» stays the out card's one
    filled tile (owner, 27.09.2026).
  - *The grid's card names its clock and is denser* (hill climb r2, 04.11.2026): on the tablet /
    desktop grid the caption the link board's page wears names the clock («SEIT KONTAKT»,
    «DRAUSSEN SEIT», «EINSATZZEIT», «ANGEMELDET UM»). Since round 2b (owner, 13.11.2026: «two
    opposing empty spaces») the head is two blocks of one height: the name on the caption's line,
    tops level, and the time's foot on the crew line's foot (`.grid .trowHeadStatic`); under the grouped orders' «Draussen» head the break clock goes
    unnamed (`RowLine · headed`). No separate state word by the name. The phone ROW names its clock
    the same way since M3 (owner's pick B, 13.11.2026: every duration says what it counts — «SEIT
    LETZTEM KONTAKT» became «SEIT KONTAKT» on both form factors so it fits), and its opened card
    since 16.11.2026 (owner: «when opened, the trupp doesn't show the labels … unlike collapsed»;
    it was hidden since 24.09.2026). The card foot is ONE line on every board, the 3-column iPad
    grid and the phone's opened card included (Üben feedback 27.11.2026, owner: «two rows of text …
    feels like this area was an afterthought»): «drin 10:00 · ≈ 263 bar ⌄» inside – «drin» names the
    duration, so it carries no «min» / «h», and the «≈» names the Schätzung – and «drin 12:10 ⌄» on
    an out card. A viewer's card inside says the same, «drin · ≈ 263 bar» (owner pick B, Üben
    feedback 27.11.2026: with the measured «240 bar» too it wrapped on a tablet) – the measured
    Druck stays in the Verlauf, and stands on the line only where no Schätzung does.
    Where the line is still too wide, it wraps between its items, inside the foot's 36 / 44px touch
    height, and an item wider than the whole row breaks between its word and its value, never
    inside «263 bar». On a mouse the wrapped lines are 14px, so the foot stays 28. The ⌄ is the last
    value's last glyph, so a wrapped line ends in it (Sol review, PR #702). «⋯ Mehr» ends the line
    behind a thin vertical rule, no frame – Verlauf | Mehr (Üben feedback 27.11.2026, pick B; the
    owner on the framed chip: «looks a bit ugly») – the glyph beside the word (pick 4C; it was ⋯
    over «Mehr», pick 24), as tall as the foot line: 36px on the touch grid, 44 on the phone, 28 on
    a mouse. Fact chips are compact fields everywhere (28px drawn, 8px pad above/below on
    touch so a chip owns 44px), rows 8px apart on every device since owner pick A2 (05.11.2026).
    Two rows 8px apart cannot both own 44px in 8px of air, so on the grid on touch the strip stands
    16px under the tiles and the first row's pad reaches 16px up; the second row (`.factsEnd`) owns
    the gap. On the grid, touch keeps «Druck | Kontakt» and the filled tile at 48px and sets
    Rückzug | Raus and Notfall at 44px; a mouse gets 36px tiles and a 32px foot line (r13 — 40/36
    left the 1536×864 laptop's second row with its feet under the panel's edge).
    Since owner pick A1/C7 (05.11.2026) the caption is 11px caps with its tracking nearly closed
    and stands ABOVE the time («Draussen seit 4:25:20», `RowLine` draws it first), on one line,
    its cap line 10px under the card's edge and 6px over the digits' cap height (r18 – at r13's
    ~3px the clock block looked jammed into the band's corner; the room came out of the 24px clock
    row, the crew line's top pad, the band's foot and, on a card without the band, the air over its
    first tile, so both iPad rows still fit). The «KON TAKT» gaps in the harness's laptop shots
    are headless Chromium's full hinting at DPR 1 (whole-pixel glyphs), not the copy or the tracking – `--font-render-hinting=none` sets it evenly; «Kanal 11»
    (with the Ausrüstung after it) always opens the facts' last row on the grid (`.factsEnd`), so
    it stands in the same place on every card.
  - *Inside reads louder than outside* (hill climb r3, 04.11.2026): on the grid a crew inside with
    a calm clock (`rowTone` → `.trowIn`) wears a green head band behind its name and contact
    clock, closed by a 3px green rule along its foot (r5); fällig / überfällig wear the same band
    in their tone since 05.11.2026 (owner: «warnings must show there too») — amber wash + amber
    rule, red wash + red rule. A fällig clock is `--amber-strong` on every board (plain amber was
    2.2–2.4:1 by day on the washes), überfällig `--red-strong` as before. Since r18 the three bands
    wash at 22 % by day and 16 % at night (12 % read as the board's quietest block beside the out
    cards' filled tiles), and the calm band's clock is `--green-strong` like its two siblings.
    An out card sinks: its surface is mixed toward the canvas (it was mixed toward the ink, which
    lit it at night), its name AND its crew line are the dim ink (r13: an ink crew under a dim name
    read louder than the Trupp) and its clock the quiet 16px. Since r15 its fact chips and its
    foot's values wear the same dim ink (the phone row's out tone; `--done-opacity` would take the
    text under AA) – only «Wieder in den Einsatz» stays at full strength, so it reads as the card's
    one action. Since r17 the grid's out head sinks one step further: the name at 700 (dim ink),
    the crew in the faint ink of the «Draussen seit» caption, the clock dim 16/700; the phone's
    Draussen row (name and time) keeps its 800. Slots never move.
    Since r11 the grid card's 5px left edge is drawn only for a tone that means something (amber
    fällig, red überfällig, blue angemeldet, green Sicherungstrupp); a calm inside card, an out
    card and a work squad have just the 1px card border — the phone rows too since owner pick C2
    (05.11.2026). An out card's foot says how long the crew was in: «drin 29:00» (owner pick C18;
    its «· raus mit 175 bar» went 27.11.2026 – the head says «Draussen seit», the exit Druck stands
    in the Verlauf; not on a crew stood down at the door, which keeps its Druck), an inside card's
    «drin 10:00 · ≈ 263 bar» — the word «drin» in the dim ink, regular, so the values read first
    (r13 → r27).
  - *The tablet grid shows every foot* (hill climb r4, 04.11.2026): on the 1180×820 iPad the second
    row's foot (duration, Schätzung) met the panel's bottom edge. The space came out of air, never a
    target: the caption row above the digits is reserved on every grid card, so names still line
    up across a row. Tiles, chips and their pads keep their heights on touch.
    Since r16 (05.11.2026) the board starts 16px under the page head on every board (it was 6px on
    touch, 8 on a mouse – tight under the head's rule beside the 22px sides). The room on the iPad
    came from the touch grid's card gap (8px, 12 on a mouse) and its crew line (an 18px line in a
    22px box; 20px since r18, with an invisible pad so it still owns 44px); a mouse has a 26px crew
    box (28 until r18) and ends the board 13px under the last row, so the 1536×864 laptop does not
    scroll. The board's scroller reserves a classic scrollbar's gutter on both edges
    (`scrollbar-gutter: stable both-edges`), so its visible left and right insets are equal; an
    overlay scrollbar (iPad, phone) reserves none.
    Since r17 the iPad's grid also ends 17px over the panel's edge (it stood on it): on touch the
    grid card's foot line is drawn 36px and owns its 44px through an invisible 8px pad under the
    card (the row gap or the board's bottom inset – air nobody owns; the chips over the foot have
    no pixel to give). The touch grid card therefore does not clip; its head band and its foot's
    wash round their own outer corners, and an opened Verlauf keeps the line at 44px.
- ⚠️ *The clocks tick, the board does not* (perf sweep, 27.11.2026): every value that runs with
  time — the contact, break and Einsatzzeit clocks, the Schätzung, the contact times, the Notfall
  clocks, the Tafel's tabs — is a leaf on one second ticker (`lib/boardClock`; `TruppCard ·
  TruppTicking`). `TruppRow` and `TruppCard` are memoised and hold only `TruppSteady`, and the
  board renders on a tick only when `AtemschutzView · boardTickKey` changes: each Trupp's state
  and tier, and the time order its sorts and its badge read. A new value that changes with time
  goes into a leaf or into that key — anywhere else it stands still until something else renders.
  No Trupp with an Eintritt, an Austritt or a Notfall: no timer runs. A closed Einsatz reads a
  stopped clock (`frozenAt`). A replayed board reads one at the replayed instant (`replayAt`, from
  `useReplay · at`), so its clocks and tiers are those of that moment and move with the scrubber;
  a closed Einsatz's replay is frozen only from its Einsatzende on.
  `AtemschutzView.clocks.test.tsx` compares the board with a fresh drawing at every second.
- *A late station config or language* (follow-up of the above): with no clock running nothing
  ticks the board, so it subscribes to the config's and the catalogue's change signals
  (`deploymentConfig · subscribeDeploymentConfig`, `config/copy · subscribeCopy`) and draws again
  the moment either lands. The cards redraw only when the doctrine, the equipment list or the
  catalogue changed (`settingsKey`, carried by the clock's context).

## The Atemschutz-Link board (the handed-over phone board, `lite && compact`)

The person who holds it may see it once or twice in their life. So the board says what to do NOW, one
thing at a time, and nothing it does by itself may put another Trupp under the finger.

**The start page** (`LinkStart`, shown by `LinkHandover`). The QR of an Einsatz opens on it until this
phone has taken over: the job in three sentences, how many are inside and who is next, and one button,
«Ich übernehme». That tap tells the KP when someone took the board, plays the alarm tone once
(`lib/alarm · alarmSample`) and asks for the notifications. It ALWAYS leads to the board. If the
server did not answer, the strip says «Bestätigung unklar – nochmals versuchen», never queued, until a
deliberate retry. The page also shows the board's loud line (not synchronised, clock wrong). The page never comes over a board somebody already touched; the
question goes to the strip then, too. During a Notfall both are quiet. Under the open question «Kein
Sicherungstrupp» is one line, and a tap on it opens the same choice as «Bestimmen».
The open «Trupps teilen» sheet checks every five seconds. It shows the time, without implying that anyone still watches.
Closing the Einsatz or revoking the QR ends the confirmation. The fixed station URL has no handover.

When the screen can sleep, one small line under the head says it (the open question carries it itself).
Back on the page after 20 s or more with a Trupp inside, a message says how long it was not open
(`LinkReturnNote`, `lib/usePageAway`): a locked phone gives no alarm from this page. During a Notfall the emergency controls take priority.
An offline reload waits for connectivity and asks the server to validate the QR again.
See [roles and access](roles-and-access.md) for the access checks.

**Which Trupp the page shows.** A Trupp comes forward by itself only at the moment it BECOMES
überfällig or gets its Notfall, and never in the 4 s after a tap that acts or picks a Trupp (then right after them). From a page
that is red itself it takes the page only if it is the most urgent of all. After «Kontakt» the page
stays: a second tap confirms the same Trupp again. One that was overdue already does not take the page.

**The band under the head** (`LinkGuide`, facts from `lib/linkGuide`), the first that is true:
«Überfällig – sofort rufen» with the three steps without an answer; «Jetzt über Funk rufen»; the
receipt «✓ Kontakt gespeichert · 12:29 Uhr» for 30 s (↶ takes it back); «Jetzt Weber Fabian rufen»
when another Trupp is due, or its name with «Alarmdruck», with «Zeigen» to go there (the receipt stands in it, small); else who is next and when. An Alarmdruck has its
own words, so the band is silent. Under the clock stands its limit, «alle 5 Min.».

Redesigned 30.10.2026 (sweep #20/#21/#24, owner pick R1 on AB after three mock rounds: «r1 is
good but we don't need the triangle thing. red and notfall is already enough»):

- *The head* is a band, like the tab rail under it (field notes 31.10.2026): `--surface` fill and
  a hairline on its inner side (`.head.headCompact`), where Surface.module.css makes the in-app
  phone board's head «the page's first row, not a band» (it sits flat between the app's top bar
  and bottom bars). The link board has no top bar, so head and rail frame the screen
  symmetrically; the notch is the shell's padding (`.as-link-shell`). It is the Einsatz in full on two lines — its title, then its address. No quiet
  save stamp; only a save pending 10 s turns into the red «⚠ Nicht synchronisiert · 12:12» — still the door to the ⌄ popover
  (title, address, the long «Gespeichert um …», and the link's way back «Der Link führt zurück …»
  as one line; it was a once-per-device toast until the link dropped toasts, sweep #23). ↶ ↷ 🔔
  without frames and without words, 44px glyphs (owner pick UX journeys M·18, 25.11.2026: pick 24a's
  worded ↶ ↷ never folded here, because the title is `data-fit-free` and wraps anywhere – «Wohnha /
  us»); a muted or blocked bell keeps its tint. The wide link Tafel keeps the worded, folding pair.
- *No card*: the open Trupp is a flat PAGE — no frame, tint or edge; the tier is on its tab and in
  its clock's colour — and the page scrolls (`.focusCard` is the port; sweep #21 found the card
  clipped). Every page opens with the NAME at 32px (`--fs-6`) and the clock at 40px with what it counts
  above it («SEIT KONTAKT»); a crew at the door says «Bereit» there (`TruppCard · page`).
- *Read at the top, tap at the bottom* (31.10.2026, owner pick «A – Tasten nach unten»: the page
  was top-heavy, the lower half empty where the thumb is): the head, the state words, the note,
  the chips and the foot line («drin 0:21 · ≈ 298 bar ⌄ | ⋯ Mehr») stand on top; the SAME
  tiles stand at the page's foot, right over the tab rail — «Notfall» full width first (reachable,
  but away from the thumb's resting spot), then Rückzug | Raus, then «Druck | Kontakt» lowest and
  64px tall (the others keep 48px). Every state keeps its tiles (Fortsetzen, Notfall beendet,
  Im Einsatz with «Nicht eingesetzt», Wieder in den Einsatz) – only their place moves. The order
  is the DOM's (`TruppCard · page`), so the tab order follows it; the page grows to the port's
  height and `.pageActs` takes the free air with `margin-top: auto`. Taller than the screen, the
  page scrolls behind the tiles, which stay at the port's foot (`sticky`, from 500px of height): on a
  small phone in the browser «Kontakt» stood under the rail. The two tiles of the pair say what they
  are for («Druck», «hat sich gemeldet»), and «Notfall – halten» how it is raised. The Notfall page
  follows the same order under its own head (its «Sicherungstrupp einsetzen» stays in the head).
  The in-app board, the tablet grid and the wide Tafel keep the card's order (tiles under the line).
- *The Notfall Trupp's own page IS the Notfall* (`AtemschutzNotfall · NotfallPageHead`): a red
  rail down the left and a red tint over the whole page, «NOTFALL SEIT 12:12», the name big and
  red, both clocks named («seit Notfall», «seit letztem Kontakt»), then «Sicherungstrupp einsetzen
  <name>» with «Anderer ⌄» beside it (the same candidate menu as «Sicherungstrupp bestimmen»),
  then the Trupp's own tiles. No banner on this board, and no ⚠ in this head.
- *Any other tab during a Notfall*: a solid red strip under the head, «Notfall · Schmid Peter
  0:09 ›» — a tap switches to that Trupp's tab; the strip carries no Sicherung button (its page
  does). One strip per Notfall Trupp up to two, from three on one «3 Notfälle ›» to the first
  (`lib/notfall · notfallStrips`). The page under it stays neutral. The solid red is the red
  darkened to 78 % (`--nf-fill`) so white text reaches AA in both themes.
- *The tab row*: a flat bar — no framed chips — names at 16px (may wrap to two lines), the state
  as a line under the name (`truppCardText · tabState`): «Bereit» green, «Rückzug 0:49» amber,
  the clock otherwise. The open tab wears a soft ink wash; a Notfall (red) tab is red whether
  open or not, filled when open. The tab draws no ⚠ either (owner, 30.10.2026) – a red
  tier's word is `.sr-only` in the tab for a screen reader. «+ Trupp» is a narrow last cell.

## The Trupp form and its questions

- *A door answers the same question the same way* (29.09.2026): the Trupp form and the Auftrag
  sheet share their Ziel and Leitung controls — `TruppSheets · ZielField` for the Ziel, and
  `TruppSheets · LeitungField` («keine · Ltg n · Nr. …») for the Leitung. «Nr. …» turns into
  the stepper in its own place in the chip row, and a typed number lives there only, never as a
  chip as well (28.10.2026, owner). At rest «Nr. …» is an OUTLINED chip (`Chip outlined`); tapped,
  the chip itself is the one lit answer holding «− Ltg n +», opened on the lowest number nobody has
  drawn, so «keine» goes dark in the same tap (owner pick M5b 1, 18.11.2026 – «keine» stayed lit
  beside an empty stepper).
- *The Ziel can be picked on the Karte* (owner pick M5a A, 18.11.2026, `lib/zielPick`): «Karte»
  beside the form's Ziel steps the form away to the surface the operator last stood on – the
  Karte, or the Plan they came from (the button then says «Plan») – with every bar hidden and one
  foot bar «Ziel für den Trupp · Symbol antippen · Abbrechen» (`ZielPickBar`). A tap on a tactical
  symbol brings the form back with its name in the Ziel. On the Karte, a named marker, a
  labelled drawing or a visible symbol point from an Ebene can also answer the pick. ⚠️ TEXT ONLY (M5c): the Trupp is not docked or placed –
  that stays ⋯ › Platzieren. Every other field survives the trip through draftKeep; the store parks
  the form itself. Leaving for another surface mid-pick drops the pick (fields kept, as on any
  switch). The card's Auftrag sheet has the same «Karte», the same pick (owner, 18.11.2026: both
  doors handle the Ziel the same way): ONE field, `TruppSheets · ZielField`, in both places. The
  sheet keeps no drafts, so the store parks its three fields as typed and the board opens the sheet
  again on them, the name in the Ziel; ✕ then saves them like any typed change, «Abbrechen» drops
  them. Leaving for another surface mid-pick drops the sheet's fields too.
- *The form says who leads* (owner pick UX journeys B2·20, 25.11.2026 – both walkers guessed; it
  replaces the field ask of 08.09.2026 «no GF/AdF badge, the amber outline IS the marker»): every
  crew row wears its Dienstgrad chip as the Mannschaft list does («Grfhr», «AdF»), and the top row
  the filled amber pill «Gruppenführer» at its end. On the phone the chips take the Grad only – a
  pill would resize the crowned chip under the finger – and the hint «Oberster Name führt» says it.
- *The phone form opens with the Art* (owner 16.11.2026: «i almost forgot to add people because it
  looked like things were highlighted already»): on the PHONE «Unter / Ohne Atemschutz» is the
  column's first row, and the Mannschaft («Trupp», «Person suchen») comes after it. Under the
  search, the preselected blue chip read as a Trupp already formed. The phone still opens with the
  caret in the search, and with the keys up the search is the screen: the Art goes with the rest
  (`TruppTeam`). The tablet keeps it leading the right column, beside the Mannschaft (owner:
  «can stay on the right side, only on mobile»).
- *On the phone, an answer is a line* (`TruppAnswers`): a re-entry reads the last sortie out («Wie beim
  letzten Mal»), one line per field, and a tap opens the field in place, one at a time; the title
  names the Trupp and how long it is out. A new Trupp and an edit keep Mannschaft, Auftrag and Ziel
  open and list only what has a default (Leitung, Druck, Ausrüstung, Kanal). A blocked save opens the
  line it points at. On the re-entry the ✕ is «Abbrechen» (it drops the draft), so «Wie beim letzten
  Mal» is true each time it opens. The tablet keeps the one screen with every field open.
- *An Auftrag stays with its Art*: a Trupp that goes in under the other Art, or a new one switched to
  it, does not save an Auftrag that Art does not offer – no tile shows it.
- *The form asks Druck and Kanal in the sheets that ask them on the card* (30.09.2026, owner):
  one row each in every mode, «Eingangsdruck 300 bar ›» / «Funkkanal 11 ›», opening the Druck
  sheet (20-bar grid, the form's value filled — `PressureSheet · chosen`) or the Kanal sheet
  (`KanalPickSheet`, pad, or the ± stepper with tap-to-type and «Übernehmen» for a range too
  wide for keys). A tap fills the draft and closes; nothing is written until the form's save.
  The sheets are NESTED in the form's popup (their host stops pointerdown so the form's swipe
  does not move with them); Escape closes the sheet, never the form. The grid and the pad never
  sit inline in the form, and the «Standard: … — Ändern» fold is gone. The low-Eingangsdruck
  «Ändern» opens the Druck sheet; the lock after the Austritt and «Gleiche / Neue Flasche» are
  unchanged. The form's ± steppers are gone — do not bring them back.
- *The due clocks stand above every form that covers the board* (`components/DueTrupps`): at most
  two Trupps, most urgent first, each with a live «Kontakt» that confirms without leaving the
  form. Over the Trupp form due and overdue ones, at every width; over the Eintrag and the symbol
  palette only overdue ones (`OverdueAbove`). The rows hold 4 s after a tap and the one just
  confirmed reads «✓ Bestätigt», disabled — it stays under the finger, and a text field keeps its
  caret. They sit INSIDE the popup (under the scrim they would be outside presses), last in the
  DOM so the form's first field takes the focus; the frame gives them their height (`--due-h`).
- *The Trupp form is a bottom sheet on a phone*. Grab bar + swipe-to-close, which is «not now».
- *A kept draft belongs to ONE state of the Trupp* (`draftKeep`, every width): only «Abbrechen»
  and a save the board CONFIRMED drop it (a «Zurück» on any question in front of the save
  returns to a filled form), but an edit / re-entry draft is keyed on the Trupp as the form
  opened it (sortie + every field the form writes, `truppDraftStamp`) — a new sortie, or a
  Leitung linked on the Karte meanwhile, opens a fresh form. «Gleiche / Neue Flasche» is never
  kept. A door that answers a field (`presetAuftrag`: «Bestimmen» → «Sichern») beats a draft.
- *An edit is a PATCH* (every width, 25.09.2026): only the field groups the form touched
  (`truppFieldGroupsChanged` against the form's own untouched values) are written, onto the
  Trupp as it stands NOW (`truppEditPatch`); a touched group another device changed since the
  form opened is said in one line first, «Zurück zum Formular» focused. A Gast typed into the
  form reaches the Anwesenheit only at the save (`fileGuests`, after every question) — never
  from the picker, and Enter in «Person suchen» only takes a listed person.

- *The crew can be scanned off their Atemschutz tags* (owner, 19.11.2026; picks 1A · 4B, sign-off
  round: manual take, quiet «Scan»).
  Every AdF carries a plastic tag with a QR code that holds `KPF1:` + their roster Person id and
  nothing else – the name and Dienstgrad are printed beside it (`lib/tagCode`). «Scan» at the end of
  «Person suchen» (`TruppTeam`, only with a camera and a synced roster) opens «Tags scannen»
  (`TagScan`): full screen like the MapPicker, the decoder reads every tag in the frame at once
  (`lib/tagDecoder`, zxing-wasm, precached – it works offline). Somebody in another active Trupp
  is taken TOO, ringed amber, «schon in einem Trupp» on a quieter second line (owner, sign-off
  round 2: «don't prevent … just highlight»; the picker still greys them). A take with such a
  person ASKS first: «Verschieben und übernehmen» (out of the old Trupp through the form's own
  move – one Verlauf row and one undo step each – then everyone in), «Nur freie übernehmen (n)»,
  or «Zurück zum Scan» (a stray tag in the frame). Somebody whose old Trupp is still inside is
  never moved silently: they come along («Trotzdem übernehmen» when nobody can be moved) and the
  form shows its conflict row. An unknown tag says so, any other code is ignored. ⚠️ «Taken» is
  read off roster ids, as in the picker: a crew stored by name only (an older build, a device
  offline through a roster sync) is not seen as holding anybody – an open follow-up, app-wide.
  ⚠️ The operator presses «Übernehmen · n» after checking the names – it pressed itself one
  second after the last new tag until the sign-off round, and a tag read late missed the take. A
  wrong read is dropped with its ✕. The crew goes into the form as ONE add, so the form's rank
  rule crowns the leader. «Scan» wears the plain secondary look of «Karte» (not the primary
  fill). The tags come out of admin › Personal › «Tags drucken»: every active person, one PDF in
  the chosen format – 150 × 35 mm per page, A4 sheet with cut lines, Brother tape 36 / 24 mm –
  or «Codes als CSV» (name, Grad, QR text) for whoever makes their own; the sheet states the
  format (QR, `KPF1:<Personen-ID>`, any error correction, Q recommended, ≥ 20 mm)
  (`admin/tagPrint`: the QR drawn as vector squares, the names in an embedded Unicode font).
- *One person in two active Trupps is a band, not a guess* (audit F05; owner pick B, 26.10.2026):
  the form refuses a double assignment on one device, but two offline devices can each make one
  half and the merge keeps both. `DoubleAssignmentBanner` stands above the sections («Müller Hans
  in 2 Trupps», both clocks running), the named cards wear a steady amber ring, and «Bleibt in
  Trupp …» takes the person out of the other crew(s) after the radio check
  (`useTruppActions · keepInOneTrupp`): crew fields only, works on a deployed crew because it
  corrects a record rather than moving anybody, one Verlauf row and one undo step each. A choice
  that would empty a crew is not offered.

## The Sicherungstrupp, the Abschluss and the record

- *The Sicherungstrupp has ONE place* (D1 ⑦): between Drin and the rest while anybody is in or
  waiting — a quiet dashed slot while nobody is inside, amber from the first crew in, gone once
  every Trupp is out. «Bestimmen» = a waiting Trupp's Auftrag becomes «Sichern» (an ordinary
  edit) or a new one registered on «Sichern». Its first Eintritt writes «Sicherungstrupp
  eingesetzt». The Abschluss (every width) asks about every Atemschutz-Trupp still angemeldet
  that was never inside (a Reserve after earlier sorties was — read the log, `entryTime` is
  cleared on a re-park): «Zur Tafel» (focused) / «#2 nicht eingesetzt – weiter», with the line
  «Danach folgt «Einsatz abschliessen» – erst dort schliesst der Einsatz.» over the buttons (owner
  pick UX journeys B2·15, 25.11.2026; it said «Als «nicht eingesetzt» schliessen»). Not while
  a crew is still inside, and the stand-down runs only after the FINAL «Abschliessen», re-checked
  against the Trupps as they stand then — a crew sent in meanwhile never gets an Austritt.
  Crews still INSIDE are the Abschluss's own FIRST question, by name – «2 Trupps sind noch drin:»
  and one line per Trupp, «**Trupp 1** – Muster Leo / Graf Eva» (owner pick mock 4, 06.11.2026) –
  «Abbrechen» + «Trotzdem abschliessen» on one row, «Zur Tafel» focused and full width under them
  on every device (a narrow phone stacks the three, «Zur Tafel» last) — and after
  the Abschluss the app lands on HOME (useIncidentLifecycle · completeRapport, 05.10.2026; home is «Karte &
  Objekte» since 16.10.2026), never opens another: the closed Einsatz is forgotten on the device
  and `prefs.landedAt` keeps a cold start at home too, until one is opened by hand or a NEWER alarm arrives (pickBootIncident).
  A Sicherungstrupp wears «SiTr» on its row and card at every width, sent in or not.
- Closing a different Einsatz from «Alle Einsätze» reads its crew roster first. If it cannot
  be read, the dialog says «Truppstatus unbekannt» and focuses «Truppstatus erneut prüfen».
  The operator can cancel or explicitly close despite the unknown status. The dialog identifies
  the selected incident by its title and alarm time, including an incident another device just opened.

  ![The «Truppstatus unbekannt» dialog with the retry action focused](screenshots/crew-status-unknown.png)

- *The record is kept whole* (staging walk-through r2, 25.09.2026): the Gäste the form files at
  its save are filed QUIETLY and named once in the crew's «Unter AS: …» row — the crew filing
  knows them (`IncidentWorkspace · fileTruppGuest`) instead of reading a render-old Anwesenheit
  and filing them again. A session that cannot write the record (the Atemschutz-Link) files and
  logs nothing; every device that can OBSERVES the Trupps and files a missing crew under derived
  ids (`lib/crewFiling`) — ONCE per (Trupp, person): the Trupp's `crewFiled` marker (grow-only,
  merged as a union, kept by every undo restore; an `el` sends it with the record slice, which
  the server unions onto its Trupps — docs/sync-and-offline.md) records who was filed or already there, so a
  person somebody takes OFF the Anwesenheit is never written back by another device (the
  ghost-trail trap). «Entfernen» on a crew INSIDE asks first («Raus melden» focused), and
  every removal raises the confirm-with-undo toast. «Nicht eingesetzt» is a VISIBLE quiet button
  on its own row — never beside «Im Einsatz», not hidden in the ⋮ (owner review 26.09.2026) —
  answered by a confirm-with-undo toast, and its log row reads «Nicht eingesetzt», never
  «Austritt». A question dialog of the Tafel has a TITLE that states the fact, at most one short
  body line, and the verbs on its buttons (recognition over reading, same review).
  No «#N» on the row or the card (30.09.2026, owner: «the group leader name needs more space …
  drop the number #»): the leader's name is the label, a step larger (17.5px, 16.5 ≤ 760px) with
  12px to the clock; the number stays in the TruppFinder and the Verlauf. The handed-over phone board opens on the most
  urgent crew inside; the Eintrag FAB floats over the phone Trupps page (27.10.2026) and the list
  ends above it with the shared `--fab-safe` foot (28.10.2026); an opened card's foot row keeps the
  FAB's column free while it stands under the circle (`data-az-fab-foot`). The rows' name/clock
  line keeps NO reserve since owner pick A4/C10 (05.11.2026; it did from hill climb r5): clock and
  chevron stand at the row's right edge, the FAB floats over them and scrolling uncovers them.

- *The Eingangsdruck is guarded, once* (item 2, every width): locked in «Bearbeiten» once the
  Trupp is raus (pointing at the exit's Restdruck); below `doctrine.entryPressureMin` (default
  270, `/admin › Doktrin`) the form asks ONE question with the value on the button and «Ändern»
  focused. No upper bound, no second plausibility rule. The same threshold guards the first Druck
  on the card in the 3 min after the Eintritt, which replaces the Eingangsdruck (14.09.2026): under
  the minimum it asks once, «Eingangsdruck 180 bar?», «Als Druckmeldung» filled and focused (a
  reading against the Eingangsdruck), «Eingangsdruck 180 bar» the quiet answer (owner pick UX
  journeys B2·18, 25.11.2026 – a 180 silently became the baseline). At or over the minimum it
  replaces silently, as before. The answer is checked on the Trupp as it stands when it comes
  (`recordPressure` · `as`): past the window, or after a Druck measured meanwhile, «Eingangsdruck»
  is written as the Druckmeldung and the board says so (a refusal) – never a silent switch.
A question whose «yes» WRITES something a reflex must not (these three) puts the safe answer
first: `ConfirmSpec · safeAnswer` ('cancel' | 'alt') fills and focuses it, not red. Every
question MOUNTS FRESH (`Overlays` keys the card per request, staging r3 F5): a chain answered
and re-asked in one render batch kept the node, and the focus of the «Trotzdem abschliessen»
just tapped stood on the next question's same button — Enter closed through «vermisst».
- *One act, one ↶* (staging r3 F1): a Trupp save — create, edit, re-entry — is ONE timeline
  step with the Gäste it files and the Funktion it writes (`undoTimeline · group`,
  `IncidentWorkspace · openTruppSave`, the save's Anwesenheit writes folded into one slice
  step). ↶ reads «Trupp N … angemeldet» and takes the Trupp and its filing back together.
- *Closing over a crew inside is said* (staging r3 F4): the final «Trotzdem abschliessen»
  writes «Trupp N (…) beim Abschluss noch drin» per crew and no Austritt; the Rapport ends
  that sortie at the close with the same words while the Einsatz is closed.

## The Atemschutznotfall (F1, 08.10.2026)

One Trupp in distress, said by a person — never derived from a clock (`types · Trupp.notfallAt`,
`lib/atemschutz · truppInNotfall / safetyReady / notfallFacts`, `components/AtemschutzNotfall`).
Wording mirrors the AS emergency procedure (FwDV 7 / FKS) and is kept neutral and short
(«Notfall», «Sicherungstrupp einsetzen»); the station's AS instructors check it before it is
reworded.

- *Raised and ended by a HOLD* (`NotfallHold`, `lib/nodeHold` — the app's one deliberate hold,
  250 ms arm, fired at 825 ms): «Notfall» is a full-width tile under Rückzug | Raus (on the link
  board's page above them, «Read at the top, tap at the bottom») on an Atemschutz-Trupp that is inside, framed grey like its neighbours (colour is state). While held
  the WHOLE tile fills left→right in step with the hold (red; green for «Notfall beendet»; a
  `scaleX` layer, no reflow, tracking the hold under reduced motion too) and shows full for a beat
  when it fires — not a ring around the glyph (owner feedback 10.10.2026: it read as «loading»). A
  tap only says how: the tile's word becomes «Gedrückt halten» for 1.6 s, in place, no toast; a
  click without a pointer (keyboard) asks one question.
  «Notfall beendet» replaces it on the Trupp in one. Never on a closed Einsatz or a viewer.
- *What it writes* (`truppActions/clock · triggerNotfall / endNotfall`): `notfallAt` on the Trupp
  (the Notfall clock on every device through the trupps slice — a Link-Tafel writes it too), a
  `notfall` / `notfallEnde` row in the Trupp's own log (the Atemschutz page of the Rapport; its
  bar is the last KNOWN value, never printed as measured), ONE Verlauf row with the facts as they
  stood — place (Auftrag/Ziel + the symbol's plan/storey or Karte), last Kontakt, last Druck with
  its time, Kanal — and `atemschutz.notfall` / `.notfallEnde` events. The end row names the
  duration; the status is untouched. «Raus» on a crew in a Notfall ENDS it in the same act (owner,
  10.10.2026: «draussen also means we have the emergency completed»): the `notfallEnde` reading
  joins the exit row, «… Notfall beendet – Dauer … – Trupp draussen» stands beside the Austritt,
  the end event and the server's end push are a held end's (`push · notfall_changes` only sees
  `notfallAt` gone), and ONE ↶ step restores both (`setTruppStatus · endsNotfall`). Both are on the ↶ timeline; the
  trigger also raises the confirm-with-undo toast (same counter-row). A Sicherungstrupp sent in
  while a Notfall runs writes «… Sicherungstrupp eingesetzt – Notfall Trupp N (…), m:ss min nach
  Auslösung».
- *It keeps its watch*: «ohne Atemschutz» and «Entfernen» are refused until «Notfall beendet»
  (`truppActions/lifecycle · editTrupp / deleteTrupp`). Where another device set the Art at the
  same time, banner, tone and push still stand: every reader asks for the Notfall before the Art.
- *It outranks everything*: `truppAlarm` answers tier 2 with reason `notfall` before any clock,
  in the field or not (a crew reported out on an older build keeps it until «beendet»). The tone,
  the OS notification, the TopBar chip («Notfall · name» and the Notfall clock), the hose tone, the
  Trupp's own marker on the Karte and the Plan (red ring and plate, `truppLines · truppMarkerTone` – also
  on no hose, also when reported out),
  `MELDUNG_RANK.notfall = 0` (above the überfällig row and a dispatch) and the server push sweep
  (`push.py · due_trupps`, keyed on the trigger) all read it. The Web Push leaves the moment the
  save commits (`push.py · notify_notfall_changes`, from `apply_workspace_put` — every save path),
  claiming the SAME crossing key the 30 s sweep uses, so the sweep is the fallback and never a
  second push; «Notfall beendet» is pushed once into the same tray entry. Not for an Übung or the
  demo. The überfällig/Alarmdruck
  row never names a Trupp in a Notfall (one emergency, one row). The contact clock runs on under
  the Notfall all the same, and its deadline passing there is a fact of the record: the engine
  writes «Atemschutz-Alarm (Notfall): Trupp … – Überfällig» for it as an alarm of its OWN
  (`atemschutzAlarmLedger`), with its own end («… (Notfall) beendet – Funkkontakt /
  Druckmeldung / Austritt») once the clock is reset or the crew is out — under row ids of its own,
  `azal-/azcl-<trupp>-<turnus>-nf`, and in words of its own, so it never dedupes against the alarm
  lines outside a Notfall, which stay as they were, nor folds into one of them (`verlauf ·
  repeatRuns`). It is the Notfall's only if the Notfall stood at the deadline; its end names the
  first report after its turnus. An Alarmdruck
  still hides it; a deadline already open as an alarm before the Notfall writes no second line; a
  replay owes it like the other lines; a session without a writer neither opens nor ends it. A
  device that learns of the Notfall only after the deadline writes the plain line instead: the
  record then carries both, and the Verlauf and the Rapport show them as ONE line, the Notfall one
  (its end too – `atemschutzAlarmRows · alarmTwinRows`, read in `verlauf · repeatRuns`). A NEW Notfall re-arms a bell
  muted earlier in the Einsatz (`useAtemschutzMute · arm`) — and so does an ended one that ↶
  brings back with its original trigger (`lib/notfall · freshNotfallKeys`); on the server the end
  releases that Notfall's crossing key (and a raise its end key), so the re-raise is pushed at
  once and takes the tray entry back from «beendet» (`push · notify_notfall_changes`).
- *On the Tafel* the strip's row steps aside for a sticky banner at the top of every board but the
  Atemschutz-Link's phone board (its own page and red strips, above):
  who, the clock, the facts, and the first offer «Sicherungstrupp einsetzen» — the ready
  Sicherungstrupp's ordinary Eintritt (several ⇒ a menu, none ⇒ «Sicherungstrupp bestimmen» with
  «Kein Sicherungstrupp bereit» as its second line, one inside ⇒ «… drin seit hh:mm»).
  «Sicherungstrupp bestimmen» names ANY other Atemschutz-Trupp not in a Notfall (30.10.2026,
  owner pick «Becomes Sicherung»: a crew busy in the building may be the closest help), grouped
  Bereit · Drin · Draussen (`lib/atemschutz · safetyCandidates`), then «Neuen Trupp anmelden
  (Sichern)». A crew bereit or inside turns «Sichern» in one act (`designateSafety`: clock
  untouched, its own Verlauf row with the old Auftrag, one ↶) — the banner then offers it or
  names it «drin»; a crew that is out needs a fresh bottle, so its pick opens its re-entry form
  on «Sichern». It is a Trupp CARD in its alarm tone (owner feedback 10.10.2026, four rounds:
  the first banner was a widget of kicker, clock column, wrapped names, facts and two rows of
  buttons, ~270 px on a 390 px phone): the phone card's frame (`.trow.trowCard.trowCrit`) and ⚠
  plus the SAME name the crew's card head shows («Binggeli Michael», `lib/atemschutz ·
  truppHeadName`; «⚠ Trupp 1» over it did not read as the same crew). *Phone*: the card's own
  head line (⚠ name, the card's 25 px clock, ›; the whole line «Zum Trupp», aria «Zum Trupp 1
  (Binggeli Michael / …)») and the one act at the banner's width — no facts line, the card right
  below shows Druck and Kanal. *Wide boards* (tablet / desktop grid): ONE slim row, «⚠ name» with
  the facts («Notfall seit 11:11 · Löschen · 300 bar (Eingangsdruck) · Kanal 11») beside it or
  under the name when they do not fit, never cut, then the act at its own width, then the clock
  and › — name side and clock side both lead to the card. The facts are always in the alert's
  aria label, the Meldeleiste row and the Verlauf. The crew's OWN card wears the same ⚠ in its
  dot's place. A
  viewer gets the head and the note only. All banners share one sticky stack; with several
  Notfälle there are no facts. The board measures the stack (`--nf-h` on the port: its scroll
  padding, and the parking scroll of the phone's opened card), so an opened card lands below the
  banners, never under them. Elsewhere the Meldeleiste row offers
  the same first (exactly one ready ⇒ it goes in and the Tafel opens).
- *Ready* is what the board models: under PA, Auftrag «Sichern», angemeldet. While an
  Atemschutz-Trupp is inside and none is ready, a STANDING Meldeleiste row says «Kein
  Sicherungstrupp bereit · 3 Trupps drin» with «Bestimmen» beside it – the same candidate menu as
  the Notfall's «Sicherungstrupp bestimmen» (`lib/safetyPick`; owner pick UX journeys M·16,
  25.11.2026 – it named the crews inside, which the reader had to map to cards). A pick brings the
  board forward, which answers it: a crew bereit or inside turns «Sichern» (an ordinary edit), a
  crew that is out or a new one opens the form on «Sichern». A viewer gets «Zu den Trupps». The live phone board shows the warning on its amber Sicherungstrupp row. Other
  surfaces, including the tablet grid and Atemschutz-Link, keep the banner. It has no ✕, gone the moment one is ready or the last crew is out, and
  silent while a Notfall runs (its banner is the one row about the Sicherungstrupp). Never a
  question (`atemschutz · safetyMissing`, `SafetyMissingMeldung`; FEEDBACK.1, 17.11.2026 – it was
  a toast at the Eintritt, which vanished and on the link never showed). A refused act on the
  board («Erst «Notfall beendet» halten …») goes through `lib/meldungenRefusal · refuse`: the warn
  toast, and on the link a row until its ✕.
- *Sync*: `notfallAt` merges per field; two devices holding at once raise ONE Notfall from the
  EARLIER hold (`mergeWorkspace · mergeTrupp`); «beendet» on one side survives an unrelated edit
  on the other, and ends only the trigger that device saw – a Notfall the other device raised
  since stays (a LATER trigger; the earlier-hold rule only ever moves it back). A crew sent back
  in on one device keeps its new run when the other device's late «Raus» belongs to the old one
  (`newRunSide`). The save push announces a later trigger as a new Notfall, an earlier one as
  the same Notfall moved (`push · notfall_changes`).
- *Review of #300 (09.10.2026)*: a CLOSED Einsatz pushes no Atemschutz alarm at all, Notfall
  included (sweep and save path — nobody can end it on a frozen Tafel); two simultaneous holds
  keep ONE `notfall` reading (the earlier) and the moved trigger is claimed, never pushed again;
  a Trupp in a Notfall cannot be removed from the board until «Notfall beendet».
- *The Abschluss* asks about a running Notfall first («Zur Tafel» focused); closing anyway writes
  «Notfall beim Abschluss nicht beendet» per Trupp.

## The alarm while another surface is in front (16.10.2026)

The contact clock, the Alarmdruck, the Rückzug line and the Notfall alarm whenever an Einsatz is
open — also while «Karte & Objekte» or the Objektbesuche stand in front of it. `IncidentWorkspace`
stays mounted there with `covered` (App): no screen, no keys, but the same `AtemschutzAlarmHost`
(tone, OS notification with its sound and vibration, the Verlauf rows), the same live poll that
ends an alarm with a Funkkontakt from another device, and the same `AtemschutzAlarmMeldungen` /
`AtemschutzNotfallMeldungen` / `SafetyMissingMeldung` («Kein Sicherungstrupp») rows over
the surface in front, whose «Zum Trupp» (the safety row's pick) brings the Einsatz back on this
board (at that card). Until then the Objektbesuche over an Einsatz unmounted it and
the alarm went silent. Details: docs/karte-objekte.md · «Home»; pinned by
`IncidentWorkspace.harness.lifecycle.test.tsx` · (k); CI Visual `safety-cover-phone`.

## The alarm during a replay (full sweep 03.12.2026)

A replay («Wiedergabe») of a RUNNING Einsatz does not silence its alarm: the crews are still inside
while this device looks at the past. `AtemschutzAlarmHost` reads the live Trupps (`alarmTrupps`,
never the replayed `effTrupps`) on the live clock, so the tone, the OS notification, the TopBar chip
and the NavRail dot run as outside a replay. The Meldeleiste row says «Jetzt ·» before its title
(`AtemschutzAlarmMeldungen · live`; the Notfall row too), stands on the replayed Trupps board too,
and its «Zum Trupp» ends the replay first, then opens the live board on the Trupp
(`WorkspaceMeldungen · toLiveTrupp`; the Notfall row, «Kein Sicherungstrupp» and the TopBar
chip the same – the chip steps aside only on the LIVE board). Its «nur lesend» is judged on the live
board (`canEndAzAlarm`). The replayed Karte and Plan draw their hose tags without the live alarm
(`pictureAlarm`). The device writes no Verlauf row while it replays; a crossing it saw is written
once the replay ends, if the alarm still runs in that turnus, and an alarm ended meanwhile is
closed then (`atemschutzAlarmLedger · logHeld`). An Atemschutz notification tapped during the replay
leaves it too. A
replay of a CLOSED Einsatz stays silent, like every closed view. Pinned by
`IncidentWorkspace.harness.replayAlarm.test.tsx`.

On a phone the row's instruction wraps to a second line instead of «…» (`subLines`). On a phone
held sideways the strip's cap is one short row, so the row goes compact: glyph, title and
«Zum Trupp» on one line, no instruction (08-toasts · the compact alarm row).

## The alarm lines in the record (full sweep 05.12.2026)

Every alarm line is a pair of rows under derived ids, «Atemschutz-Alarm: Trupp … – Überfällig» and
«… beendet – <reason>» (`atemschutzAlarmRows`; the Notfall line the same with `-nf`). The end names
what ended it, read off the Trupp's own readings (`truppActions/clock · logTruppAlarmCleared`). A
SETTING that ends it – a longer Funkkontakt-Intervall or Nachfrist, while the Trupp is still inside
and its clock still runs from the alarm's own contact – is named as such, «Einstellung geändert»
(`atemschutzAlarmLedger · endedBySetting`), never as a Funkkontakt nobody made.
A LATER contact that is overdue again when it reaches a device (no network, so both come in one sync)
ends the old line and opens its own, although the tier never left 2 (`overdueSince`). The ledger
(`lib/atemschutzAlarmLedger`) owns all of these rules; `useAtemschutzAlarm` rings and notifies.

A deadline that no device watched pass still gets its line. A session that finds a crew overdue looks
at it for one minute (sleep does not count), so that the first sync can correct an old copy. Then it writes «Überfällig» if the record
has no line of that turnus (`found`). An Alarmdruck hides «Überfällig». When ↶ takes that Druck back,
the hidden line is written at once.

↶ of the report that ended an alarm makes the same deadline overdue again. The record then gets a
second line of that turnus, «Atemschutz-Alarm läuft wieder: Trupp … – Überfällig», and that line gets
its own end. The row ids carry the run, `<turnus>~2` (`nextRun`). A device that only hears the end row
before the report behind it writes nothing: it is still overdue on its old copy.

A Verlauf row travels faster than the board. After ↶ another device can hear that the alarm runs again
while its board still shows the report that was taken back. So a session that finds an open line and
a report made BEFORE that line waits one minute before it ends the line (`early`). A report that was
only delivered late still ends it, after that minute.

A line opened before its own contact stamp had no contact to count from. It stays open until a report
or the Austritt, also when the station's time reaches the stamp (`unreached`).

A session that may not write opens no line, so it never ends one that nobody opened.

## A contact stamped in the future

A device that never reached the server and whose clock runs ahead writes contacts in the future. No
device believes a stamp more than two minutes ahead of its own clock (`atemschutz · contactStamp`).
The clock then counts from the latest earlier report. Without one, the crew counts as overdue. The
alarm rings too early rather than too late, and the next Funkkontakt ends it. The board, the alarm,
the record, the phone's own alarm and the server's push (`push.py · _contact_ms`) use the same rule.
⚠️ Once the station's time passes such a stamp, it counts as a normal contact. An alarm that nobody
answered then stops for one interval.
⚠️ The `now` handed to `contactStamp` must be read after the board it judges. A stale one turns a
fresh entry into a future stamp (`useAtemschutzAlarm · judged`).

A device on a STALE copy (it, or the Überwacher's tablet, was offline) still rings at the deadline
– that fails safe and stays. But when the report that ended the line was made before the line's
opening row, the alarm's device was missing it: the end row names that report at its own time,
«… beendet: Trupp … – Funkkontakt um 13:37 Uhr, verspätet übermittelt»
(`atemschutzAlarmLedger · lateReport`, hunt 11.12.2026). The report that ended it (`endReport`): on a
Notfall line the first report after its turnus; on a plain line the first one after which no
Alarmdruck stands, or the Austritt. The pair then reads as a connection artefact, not as a crew
out of contact until the reconnect. No deadline is weighed: both halves of the sentence are facts
the record holds.

The engine's memory of the lines it opened is session state, so after a reload or a remount it
recovers them from the Verlauf (`atemschutzAlarmLedger · recover`, `atemschutzAlarmRows ·
openAlarmLines`): an opening row without its end row. A line of the turnus the clock still runs
from is the session's alarm again and ends by the same rules – taken over only once the deadline
has passed on this device too or the crew is out, so neither a device whose clock ran a second
ahead nor one that heard a shorter interval first makes another end a running alarm as
«Einstellung geändert» (a longer interval set while a device was away is not told from those: the
line runs on and ends by its next cause); a line of an EARLIER turnus is over (a later report reset
the clock) and ends at once, named by the first report after its turnus (or the reopen that
replaced it) – except a plain line while the Trupp is still in alarm (a Notfall or an Alarmdruck
kept tier 2 through that report): main keeps its own line open then, so the session holds it as
its alarm until the tier leaves 2, unless the record holds a plain line of a later turnus (a
crossing since, so the tier left 2 in between); a line of a turnus the device has not heard of
yet waits; a line another device ended meanwhile is let go. A line taken
over never stops a row this device would write itself, and once it writes the opening row itself
the line is its own. Only a session that writes the end does this, a replay after it ends. The
workspace hands the engine the Verlauf as this device holds it (`IncidentWorkspace · alarmLog`,
pinned by `IncidentWorkspace.harness.alarmLines.test.tsx`). The ids are derived, so every device that ends a line writes the same row. A Trupp taken off
the board («Entfernen») leaves the engine's input and its line stays open: the «Trupp … entfernt»
row beside it is its end on the record, and ↶ or «Entfernte Trupps» brings the Trupp back with
its alarm still running, to end by its cause. The engine writes nothing off a Trupp merely being
absent from the list.

One deadline is one line for a reader: where two devices wrote the plain and the Notfall line of
the same turnus, the Verlauf and the Rapport show the Notfall one (`atemschutzAlarmRows ·
alarmTwinRows`, read in `verlauf · repeatRuns`).

## Another Einsatz's alarm (FLOW.1, 13.11.2026)

The incident list carries each running Einsatz's Trupps at the alarm tier (`IncidentMeta ·
atemschutz_due`, the push sweep's `due_trupps`, refreshed by the 30 s list watch; dropped from a
cached list offline). The owner's rule (`lib/foreignAlarm`): two real Einsätze in parallel are
run by two teams and must not distract each other. So every other running Einsatz with such a
Trupp gets a red «Atemschutz-Alarm» / «Atemschutz-Notfall» over its row in the Einsatz list
(AppMenuRows), and while such a row exists the SHUT Einsatz pill carries a small red dot at its
chevron – a reason to open the list (owner pick M11 B, 13.11.2026; `IncidentSwitcher`). The dot
is red for a new Divera alarm nobody opened, too, and a quiet grey while another REAL Einsatz merely
runs, never for a parallel Übung alone; its name says which, the alarm winning
(`foreignAlarm · pillDot`) – and that is all while this device works a live Ernstfall. A device standing in an
Übung or a closed Einsatz gets the full alarm of a live Ernstfall: the known red row in the
Meldeleiste with the Einsatz's name in front, and the tone (`ForeignAtemschutzMeldungen`), muted
per Einsatz; its «Zum Trupp» mutes that Einsatz, switches to it and opens the board on the Trupp
(`notifyTarget · handOverNotifyTarget`). An Übung's Trupps never do more than the list mark. Not on
the Atemschutz-Link, and not on «Karte & Objekte» with no Einsatz open behind it. A replay
(«Wiedergabe») on this device changes none of it: the other Einsatz's crews are inside now
(`IncidentWorkspace · foreignLoud`).
