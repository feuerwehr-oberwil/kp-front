# KP Front as an app for Android and iPhone

Two Capacitor 8 apps carry the same web code as the browser: `android/` and `ios/`. The web code is
inside the app, so the app starts without a server and an app store can review it. The first screen
(`src/native/StationDoor.tsx`) asks for the station: a QR code, an address or the public demo. After
that the app shows the station's own login. The server needs no change for the app.

A web release reaches the browser at once and the app with its next store version. An Einsatz that
a newer web build saved opens read-only in an older app («Neuere App-Version nötig», with the way to the
store, `src/lib/swUpdate.ts`). So a new kind of data goes into the apps first
([`native-release.md`](native-release.md)).

## How the web code differs in the app

`scripts/native-build.ts` makes three changes in `vite build --mode app` (iPhone, `dist-app/`) and
`--mode android` (`dist-android/`): the app starts at `src/native/main.tsx`, a few modules have a
twin, and the page brings the backend's Content-Security-Policy as a meta tag. Code for the apps only
stands behind `PHONE_APP` (`lib/appOrigin.ts`) or `has(…)` (`lib/native/features.ts`); a browser build
drops the first and never runs the second. A permission is asked at the first use of its function.

## Android: how the app talks to its station

The page runs at the station's own HTTPS address, and `Station.kt` answers every request for a file
from the app's assets. Only `/api` goes to the network. Cookies, the origin check, live updates,
uploads, the service worker and the database are therefore the browser's own.

No code comes from the server: a path without a file answers with the bundled page or 404, an `/api`
answer is never shown as a document, and the page's policy lets scripts come from the app's own
`/assets/` only. ⚠️ A script or worker anywhere else needs its place in `policy()`. Without a station the page runs at `https://localhost`
and `/api` is refused. A station needs HTTPS with a certificate the phone trusts.

«Station wechseln» signs out and deletes what the app holds of the station: databases, cookies,
caches, alarms, shared files that nobody took yet and the plan PDFs the app put into the folder it uses
now. PDFs in a folder that was chosen before, or that the phone no longer lets the app write to, stay. The
web view's part goes at the restart that follows (`StationWipe`), and no station can be chosen before.

### What Android adds

| Part | Android |
| --- | --- |
| Alarm in the Atemschutz-Überwachung | `TruppWatch.kt`: this phone rings at überfällig with the alarm volume, also locked, silent and offline, with «Öffnen» and «Ton aus». The alarms survive a restart of the phone. |
| Running clock | an ongoing notification with the most urgent Trupp |
| Photo with place | the phone's camera app; no direction, because Android's camera app does not pass one on |
| Entries that are not sent | `Unsent.kt`: when the app is left with entries that are still only on this phone, a notification says how many, and once more when the network is back |
| Dictation | on the phone only, Android 12 and later with Google's German speech pack; without it the button is absent |
| Scan papers to PDF | the scanner of the Google Play services; its first use needs a network; without Play services the button is absent |
| «Teilen» into the app | `Inbox.kt` copies the files, the app asks which Einsatz they belong to |
| Widget and launcher shortcuts | ways into the app; they show no data |
| Light vibration | follows the phone's own setting |

### Permissions

A new permission belongs here, in
`scripts/check-android-release.py` and in the store's declarations.

| Permission | Why |
| --- | --- |
| `CAMERA` | photos of an Einsatz, the QR code of a station |
| `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS` | voice notes, dictation |
| `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` | the place of a photo, the own position on the map, «Standort teilen»; only while the app is open |
| `POST_NOTIFICATIONS` | the alarm and the clock of the Überwachung, alarms by push |
| `POST_PROMOTED_NOTIFICATIONS` | the running clock as a live update, Android 16 and later |
| `SCHEDULE_EXACT_ALARM` | the alarm at überfällig: Android delays other alarms by up to an hour in deep sleep. Android has no dialog for it, the app opens the page «Wecker und Erinnerungen» once. |
| `RECEIVE_BOOT_COMPLETED` | set the alarms again after a restart of the phone |

There is no location in the background, no foreground service, no full-screen alarm and no access to
the photo library: files come through the system's picker.

## iPhone: how the app talks to its station

The page is `capacitor://localhost`. `ios/App/App/Station` answers two kinds of addresses, all
others come out of the app:

- `/api/*` goes to the chosen station over `URLSession` (`KpProxy`). HTTPS only, that one origin
  only, no redirects followed.
- `/__kp/*` is the app itself: the station, the kept copies, map tiles from the known map servers.

**Login.** The station's sign-in and its origin gate (`enforce_request_origin`) are unchanged. The
app holds the session itself (`KpSession`, in the file of the copies, outside the backup), not in the
system's cookie storage: `Set-Cookie` never reaches the page, and `Cookie`, `Origin`, `Referer` and
`Sec-*` from the page never reach the station, which therefore sees one more client that is not a
browser. There is no CORS entry and no token in the page. The app learns who is signed in from the
station's own answers and takes its cookies in the same step; the page can only end a session.
Sign-in, renewal and sign-out go one after the other. Signing out ends the session in the app at once,
also without a network; an answer that comes later brings no cookie back and does not reach the page.
The station hears of a sign-out also when the page has stopped waiting for it.
Another account finds no copies of the one before. The shared position, the reminders on the lock
screen and what other apps shared into this one belong to the account too (`KpProxy.onAccount`).

An answer of the station is data, never a page: it comes with `Content-Security-Policy: sandbox` and
`nosniff`, and HTML or script as plain text. Capacitor's own `CapacitorHttp`, `CapacitorCookies`
and `WebView` are switched off (`AppFeel.swift`), so the page has no second way out and no other
folder can become the page. Capacitor's `Filesystem` and `Share` are replaced by `AppFiles.swift`: the
page writes only downloads and plans, and only a download reaches the share sheet. Downloads and
photos go at the next start and with the account. `KpSchemeHandler`
gives the page by path only what was photographed, or shared for the account signed in.

«Station wechseln» (login screen, app menu) signs out, stops every call and deletes the session, the
copies, the plan PDFs the app put into «Dateien», files that were shared but not filed, the alarms
and the page's own data. Only then does the app take another station.

**Copies.** WebKit gives an app's page no service worker and no Cache Storage. `KpRules` keeps the
same answers under the same rules as `public/sw-media-cache.js`, in one SQLite file outside the
backup. `src/native/browserParts.ts` gives the page stand-ins for `fetch`, `caches` and
`navigator.serviceWorker`, so the web code is the same in both places. ⚠️ A new cache rule in the
service worker needs its twin in `KpRules.swift`.

**The build.** `pnpm ios:web` builds `dist-app/` (`scripts/native-build.ts`: entry
`src/native/main.tsx`, four module twins, a Content-Security-Policy tag). Then `cap sync ios`.
Code for the phone apps only stands behind `PHONE_APP` (`lib/appOrigin.ts`) or `has(…)`
(`lib/native/features.ts`); a browser build drops the first and never runs the second.

**Tests.** `ios/App/ProxyCheck` runs the same proxy without a phone: `swift run ProxyCheck <port>
<dist-app> <data folder>`, on Linux too. `VITE_API_PROXY=http://localhost:<port> pnpm dev --mode app`
puts the dev server in front of it. `node ios/App/ProxyCheck/session.mjs <ProxyCheck>` asks it the
hard questions about the session: two sign-ins at once, late answers. The `AppUITests` scheme walks through the demo on a simulator.

### What the iPhone adds

| Function | Where | Without the app |
| --- | --- | --- |
| Overdue alarm that rings locked and silent (iOS 26.1), clock on the lock screen and in the Dynamic Island | the clock starts by itself on every device that has the Einsatz open while a Trupp is inside. The alarm is a choice per device and Einsatz (`useTruppWatch`): a row asks for it until it is answered (`TruppWatchMeldung`), and the bell on the Trupps board changes it later. The clock runs without the alarm's permission too. | tone in the open app |
| Wiedervorlage as a notification, also with the app closed | the phone gets the list of all open ones (`lib/native/notices`) | tone in the open app |
| Entries that are not sent, as a silent notification a minute after the app is left | the page says the number while it still runs (`lib/native/useUnsentNotice`); a tap opens the Einsatz | the sync sign in the open app |
| The app opens with Face ID, Touch ID or the phone's code | a switch in «Einstellungen», off at first (`AppLockRow`); it covers the app after a minute in the background and is no sign-in | – |
| Swipe from the left edge: one step back | The app's own gesture over the page's back steps (`SwipeBack.swift`, `lib/native/swipeBack`): only the content follows the finger, over a picture of the page before (`lib/swipePicture`). The bars stand still and fade into the bars of the page before. A sheet or a menu closes without a slide; with nothing open it does nothing. A new page with a head or a foot of its own marks it with `data-bar` | the installed web app has iOS's own swipe, which moves the whole screen |
| Photo with place and direction | «Foto» in a new entry | the browser's camera, no direction |
| Paper as PDF | «Anhang» → «Dokument scannen» | photo |
| Dictation on the device | microphone in the text field | the keyboard's own |
| Files from other apps | share sheet → KP Front, filed in the open Einsatz (`useSharedIn`) | «Anhang» |
| Way into the app on the home screen and in Control Center | widget, control; they show no data | – |
| Plans in «Dateien» | copied on their own (below) | – |

A permission is asked at the first use of its function. After a refusal the message leads to the
settings page. The location is asked for in the background only when a member turns «Im Dorf» on, in
two steps: while the app is used, then always.

### Crew alarm on the iPhone

For a member of the crew who signed in on their own phone ([`crew.md`](crew.md)). Until `CrewPhone.register` runs
after that sign-in, nothing of it does: no question, no push, no Google, no place.

| Part | File |
| --- | --- |
| Opens each push with the phone's key and gives it words, tone and buttons, also with the app closed | `Notify/NotifyService.swift`, an extension |
| The rules: what rings, the areas, what waits for the station. Tested on Linux and macOS (`swift test --package-path ios/App/CrewCheck`) | `Crew/` |
| Buttons on the lock screen, taps | `App/CrewNotices.swift` |
| Answers, receipts and status to the station | `App/CrewSender.swift` |
| «Im Dorf» | `App/CrewFence.swift` |
| What the page calls (`CrewPhone`) | `App/CrewPhone.swift` |
| The push token | `KpPush/`, the only place that knows Firebase |

- ⚠️ **In doubt it rings.** The push itself is a visible alarm with a tone. If the extension fails, iOS shows that one;
  the extension sets the tone before it reads anything. Quiet are only: a push older than 10 minutes, an update
  after the alarm rang, a stand-down, the same push twice, a phone that signed out, a phone whose member switched its alarms off.
- **A push that the phone's key does not open** rings with «App öffnen für die Angaben» and changes nothing that is kept: no
  words, no stand-down, no receipt. It has no buttons and no mark of the member, so a tap only opens the app. Before the first unlock after a restart every push is like that, and iOS gives the mute
  setting as little as the key: a muted phone can ring then.
- **«Older than 10 minutes» goes by the station's time** (`CrewClock`): the phone keeps its difference to the `Date` of the
  station's last answer. After a restart or a change of the clock it does not know the time until the next answer, and rings.
- **Two revisions an alarm**: the newest whose words the phone took, and the newest that rang. An `alarm` above the one that
  rang rings, also behind an update that was faster; the newer words stay.
- **«It rang» is noted and reported after iOS has the notice**, one receipt per revision, and one more only if the phone rang
  after all. If iOS ends the extension in between, the next push for the alarm rings again.
- **«Alarme auf diesem Telefon» off** (`setMuted`). It counts on the phone at once and stays until the member switches it on or
  signs in anew. The station then leaves the phone out; a push that still comes goes to the list without a tone, because an
  app cannot drop it. ⚠️ Switched on without a network, `registered` stays false until the station knows it.
- **This phone at the station.** `registered` is true only while the station has taken the present token, mute setting and
  checks; as soon as a new call starts, the older confirmation ends. A call that failed goes again when there is a network, also
  with the app closed: iOS holds a small request without the session and wakes the app for it. If Apple or Google give no token for the moment, the last good one is sent.
- **How loud.** With `KP_ALARM = "-push"` (project.pbxproj, Release) the alarm is *time-sensitive*: it passes a Focus that
  allows it, but ⚠️ **the ring switch on silent mutes it**, and `checks.loud` is false. When Apple has approved Critical
  Alerts for the App ID, `KP_ALARM = "-critical"` is the one line to change: it takes the other entitlements file, and
  the app then asks for the permission. Without Apple's approval such a build cannot be signed.
- **AlarmKit is no way round that.** It rings on silent, but it is made for alarms that a person sets. A push reaches
  a closed app only in the extension, and Apple's engineers say AlarmKit is
  [not supported there](https://developer.apple.com/forums/thread/863185).
- **A tone is at most 30 seconds** and plays once. iOS does not let an app ring longer or again by itself.
- **The session.** `KpProxy` alone gets and ends the member's session (cookie `crew_session`), beside the account's and
  independent of it. It lies in the keychain of the app group and in no file: this phone only, readable after the first
  unlock, gone with the sign-out. `KpProxy` and `CrewCall` put it only on `/api/crew/…` of the chosen station, over HTTPS. The page never sees
  it. The app's own calls follow no redirect. ⚠️ What is handed to iOS to send later is different: iOS follows a redirect of the station there
  without asking, and the app ignores such an answer.
- **One sign-in, one device id, one key.** Every kept alarm, answer, notice and transfer carries the device id of its sign-in.
  A new sign-in, also of the same person, starts empty; what an older one left is dropped and never sent.
  In `KpProxy` a counter does the same for what is still on its way: an answer from before a new session changes nothing.
  ⚠️ No answer ends a session on the phone, a 401 neither, because it can come from a proxy. The page ends it (`stop`).
- **What waits** (`CrewBox`) survives a restart. The app tries for some seconds, then iOS sends it when there is a network.
  404 and `unknown` mean «not yet». Answers and receipts older than a day are dropped. An answer is `sent` only when the
  station took it, and `refused` when it never will. The last press counts: it gets the station's time, an
  older one that iOS still holds is taken back first, and the page shows the answer that the station returned.
  ⚠️ Only the station's own JSON settles something that waits; a page or a bare refusal of a proxy means «later».
- **Areas.** iOS wakes the app at the edge of circles only: one round each area, and one round the phone that reaches to
  the nearest edge. The app then asks for one position, checks the polygon and forgets it. Out counts from 100 m
  past the edge, so ⚠️ somebody who stops within about 150 m outside can stay «Verfügbar». The station hears «available» or not; no position is stored, logged or sent.
- **A build without `ios/App/App/GoogleService-Info.plist`** has no push, and `registered` stays false.
  `check-ios-release.py` refuses it for the store. The signature itself it checks only on a Mac. A store build without the crew alarm has `KP_ALARM = ""`.
- **Preview builds** have no push (`debug.xcconfig`), because a free Apple ID cannot sign it.

## Build and install

Install the frontend dependencies with `pnpm install --frozen-lockfile`. Android needs JDK 21 and
the Android SDK Platform 36 with `ANDROID_HOME` set; iOS needs macOS with Xcode 26 or later.

- `just native-apk` builds the web code and a debug APK:
  `android/app/build/outputs/apk/debug/app-debug.apk`.
- `just native-sync` builds the web code for both apps and runs Capacitor sync.
- `just native-open-ios` does the same for iOS and opens the Xcode project. Debug builds are
  «KP Vorschau» (`ch.kpfront.vorschau`) and can stand beside the store app (`ch.kpfront.app`).
- The **Native tablet builds** workflow builds the iPhone app as for the App Store but unsigned, checks it, and
  uploads the Android debug build as **kp-front-debug.apk**. Each hosted runner signs with its own temporary
  key, so such a build does not install over another one.

The apps use PIN sign-in. Microsoft sign-in needs a hand-over from the system browser and is not
built.

## Release

One command per app, the way through the stores, a bad version, an urgent repair:
[`native-release.md`](native-release.md).

## Push

1. In the trial Firebase project, register the Android app `ch.kpfront.app` and enable the Firebase Cloud Messaging API (HTTP v1).
2. Put the downloaded client configuration in `android/app/google-services.json` and build again. A build without it has no push plugin, and the app says so in «Dieses Gerät».
3. Give the backend service account the Firebase Cloud Messaging API Admin role on this project. Mount its JSON as a read-only secret and set `FCM_SERVICE_ACCOUNT_FILE` to its path. Restart the backend with the database migration applied. An unset path disables native delivery.
4. Sign in on the device and allow notifications on the first start's card, or under **Dieses Gerät → Alarme**. Send **Testalarm**, lock the device, and verify sound, vibration and tap navigation. Check a new dispatch and a reminder with the app in the background.

For new dispatches, the Android notification shows only **Neuer Einsatz**.
The sender omits the incident title and address from the Firebase message.
Web Push also shows only **Neuer Einsatz** for a dispatch. Open KP Front to read the details.

New dispatches and test alarms use the high-importance **Alarm** channel with vibration and public lock-screen notifications. Its original tone, `res/raw/kp_alarm.wav`, is three synthesized sine pulses at 660, 880 and 1100 Hz, recorded as mono PCM at 22050 Hz. The recording contains no third-party samples and is distributed under the repository license. Other pushes, including Atemschutz and reminders, use **Hinweise** at default importance. Android controls lock-screen display and Do Not Disturb.

Each station deploying the open-source app needs its own Firebase project and matching Android client configuration.
The station keeps the sender's service-account key on its backend.
A distribution using a shared push relay can replace the sender at `app.fcm.send`.

**iPhone, for the crew alarm:** register the app `ch.kpfront.app` in the same project, upload an APNs key of the Apple
team there, and put the client file into `ios/App/App/GoogleService-Info.plist` before the build. It is not in the repository.

## Offline and shared files

The app starts without a network from its first launch. An Einsatz, the map and the registers are
there offline once the app loaded them online (Android: the service worker; iPhone and iPad: the
proxy's copies, above). Cold launch with the network off is a physical-device acceptance check.

The native app copies the manifest's PDFs into **Files → On My iPad → KP Front → Einsatzpläne**.
On Samsung, tap **Ordner wählen** and choose or create **Documents → Einsatzpläne** under internal
storage. Android remembers the folder grant. **Anderen Ordner wählen** changes it between sync runs. If access is revoked, choose the folder again.
**In Dateien zeigen** opens the system folder picker at the copy where the OS supports it.

The copy runs on launch, after sign-in, on resume, every six hours in the foreground and
on **Jetzt abgleichen**. Each transfer uses its own cache file. Before publishing a PDF,
the app checks the response's plan version, byte count and any manifest SHA-256 digest.
Both platforms hash on disk in chunks, including files over 4 MiB.

Android keeps the displaced PDF visible as `<name> (alt).pdf` during replacement. Before the
next manifest request the app tries to restore each missing indexed file from its backup. It
cleans up replacement backups after verifying the main files. An unindexed file at a manifest
path is adopted if its size and any supplied SHA-256 match. Otherwise the app keeps a separate
visible copy before installing the plan.

Only indexed paths qualify for retirement. If the number of obsolete paths exceeds the greater
of three and 10% of indexed datasets, all old paths stay in place and the device screen reports the retained files.
Downloads continue. A move releases the old path after the new file is verified.
A plan whose destination still belongs to another plan waits for a later run. A complete run writes
`_STAND YYYY-MM-DD HHMM.txt` with the plan count, bytes and server. The PDFs open in the system
file manager with the app closed and the tablet offline.

Open **Dieses Gerät** from the home or Einsatz menu, the device settings, or the sign in the Karte head,
which stands there only while something is not ready. The page shows verified PDF progress, station tile coverage,
local register counts and the available WebView storage quota. The page and the sign
check the alarm connection first, then device alarm readiness, then the offline data. Plan readiness counts the distinct
dataset IDs from the last valid manifest with a journalled PDF present in the folder, including
during a routine sync. The progress bar measures bytes of changed PDFs or the number of pending tiles. Each completed
check records its time, updated items and downloaded payload bytes. Removed plans are counted separately.
A manual refresh checks plans, map and registers in parallel. Address and building registers compare
publication dates. The object catalogue compares its object list because every response gets a fresh timestamp.
The home map can show the last dated weather reading for its current area offline.
New readings need a connection. **Speicher** lists the space used by plan files,
tile payloads, cached station GeoJSON and serialized registers. **mind.** marks an incomplete total. **Pausieren** stops the current PDF run at a file boundary.
The first native launch opens on the Karte with one card: the offline data that loads by itself, the
folder to choose on Android, and the alarm's one tap. It goes for good once data and alarm are ready, or with
**Später**. While an Einsatz runs the app opens that Einsatz, and the card waits. An alarm that is still off then comes back as the Karte's alarm card after 30 days. **Bereit** requires
a healthy alarm, a complete plan copy, full station raster coverage and the configured registers.

## Release checklist

- [ ] Raise the version, run `just native-release` (Android) or archive in Xcode (iOS).
- [ ] Install the signed build on a phone and a tablet. Sign in online, restart, confirm that the
  session survives. Close the app, switch on airplane mode, open it and open the last Einsatz. Open
  a copied PDF from the system's file app while the app is closed.
- [ ] Set the alarm in the Überwachung, lock the phone on silent and let a Trupp get überfällig.
- [ ] Check the store's data and permission answers against this page and
  [`PRIVACY.md`](../PRIVACY.md).
- [ ] Give the reviewer the public demo: it needs no account. It only plays the shared position.
- [ ] iPhone, as a member of the crew, locked and an hour untouched, the app swiped away: a test alarm shows its address and
  sounds; again with the ring switch on silent (without Critical Alerts it stays quiet). «Ich komme» on the lock screen
  reaches the station, also after flight mode. Walk out of the area and back.
- [ ] **Owner, iPhone and iPad** – enrol in the Apple Developer Program, register `ch.kpfront.app`,
  its three extensions (`.share`, `.widgets`, `.notify`), the capabilities Push Notifications and Time Sensitive Notifications for the app, and the app group `group.ch.kpfront.app`, configure
  signing in Xcode and create the App Store Connect record. Increment the build number (the same in
  all four targets), archive for a physical device and upload. Complete the privacy disclosures and
  submit for review. The app is public in the store: any fire station with its own server can use it.
