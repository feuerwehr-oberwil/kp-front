# KP Front as a phone and tablet app

Two Capacitor 8 shells, one web code:

- **iPhone and iPad** carry the web code inside the app. The first start asks for the station's
  address (QR code, typed, or the public demo); from then on the app talks to that one server.
  A new web version reaches the device with a new app version.
- **Android tablets** open the station's site as their top-level page. Web releases reach them
  through the usual server deployment; native changes need a new build.

## iPhone: how the app talks to its station

The page is `capacitor://localhost`. `ios/App/App/Station` answers two kinds of addresses, all
others come out of the app:

- `/api/*` goes to the chosen station over `URLSession` (`KpProxy`). HTTPS only, that one origin
  only, no redirects followed.
- `/__kp/*` is the app itself: the station, the kept copies, map tiles from the known map servers.

**Login.** The station's sign-in and its origin gate (`enforce_request_origin`) are unchanged. The
session cookies live in the app's own cookie storage: `Set-Cookie` never reaches the page, and
`Cookie`, `Origin`, `Referer` and `Sec-*` from the page never reach the station, which therefore
sees one more client that is not a browser. There is no CORS entry and no token in the page.
«Station wechseln» (login screen, app menu) signs out, then deletes cookies, copies and the page's
own data.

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
puts the dev server in front of it. The `AppUITests` scheme walks through the demo on a simulator.

### What the iPhone adds

| Function | Where | Without the app |
| --- | --- | --- |
| Overdue alarm that rings locked and silent, clock on the lock screen | bell on the Trupps board, one device per Einsatz (`useTruppWatch`) | tone in the open app |
| Photo with place and direction | «Foto» in a new entry | the browser's camera, no direction |
| Paper as PDF | «Anhang» → «Dokument scannen» | photo |
| Dictation on the device | microphone in the text field | the keyboard's own |
| Files from other apps | share sheet → KP Front, filed in the open Einsatz (`useSharedIn`) | «Anhang» |
| Running Einsatz on the home screen and in Control Center | widget, control | – |
| Plans in «Dateien» | copied on their own (below) | – |

A permission is asked at the first use of its function. After a refusal the message leads to the
settings page.

## Build and install

`pnpm install --frozen-lockfile` first.

- **iPhone:** macOS with Xcode 26 or later. `just native-open-ios` builds the web code, syncs and
  opens the project. Debug builds are «KP Vorschau» (`ch.kpfront.vorschau`) and can stand beside the
  store app (`ch.kpfront.app`).
- **Android:** JDK 21 and Android SDK Platform 36, `ANDROID_HOME` set, `KP_NATIVE_SERVER_URL` = the
  station (default `https://front.fwo.li`), then `just native-apk`. The APK is at
  `android/app/build/outputs/apk/debug/app-debug.apk`.
- The **Native tablet builds** workflow builds an unsigned iOS simulator target and
  uploads the Android debug build as **kp-front-debug.apk**. Open the workflow run to
  download the artifact. Each hosted runner uses its own temporary debug signing key.
  Use a stable signing key for in-place tablet updates.

Both apps use PIN sign-in. Microsoft sign-in needs a native browser handoff and is planned for a
later release.

## Push

1. In the trial Firebase project, register the Android app `ch.kpfront.app` and enable the Firebase Cloud Messaging API (HTTP v1).
2. Put the downloaded client configuration in `android/app/google-services.json` before Capacitor sync. Set `KP_NATIVE_SERVER_URL` to the intended origin, sync Android and rebuild the APK. Keyless builds omit the push plugin.
3. Give the backend service account the Firebase Cloud Messaging API Admin role on this project. Mount its JSON as a read-only secret and set `FCM_SERVICE_ACCOUNT_FILE` to its path. Restart the backend with the database migration applied. An unset path disables native delivery.
4. Sign in on the device and allow notifications under **Gerät bereit machen → Alarm auf diesem Gerät**. Send **Testalarm**, lock the device, and verify sound, vibration and tap navigation. Check a new dispatch and a reminder with the app in the background.

For new dispatches, the Android notification shows only **Neuer Einsatz**.
The sender omits the incident title and address from the Firebase message.
Web Push also shows only **Neuer Einsatz** for a dispatch. Open KP Front to read the details.

New dispatches and test alarms use the high-importance **Alarm** channel with vibration and public lock-screen notifications. Its original tone, `res/raw/kp_alarm.wav`, is three synthesized sine pulses at 660, 880 and 1100 Hz, recorded as mono PCM at 22050 Hz. The recording contains no third-party samples and is distributed under the repository license. Other pushes, including Atemschutz and reminders, use **Hinweise** at default importance. Android controls lock-screen display and Do Not Disturb.

Each station deploying the open-source app needs its own Firebase project and matching Android client configuration.
The station keeps the sender's service-account key on its backend.
A distribution using a shared push relay can replace the sender at `app.fcm.send`.
For iOS, register the future iOS client in the same project and provision APNs separately.

## Offline and shared files

Open the app online first and let it finish caching (Android: the deployment's service worker;
iPhone and iPad: the proxy's copies, above). Cold launch with the network off is a physical-device
acceptance check.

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

Open **Offline & Abgleich** from the home or Einsatz menu, the device settings, or **Details**
in the Karte readiness sheet. The screen shows verified PDF progress, station tile coverage,
local register counts and the available WebView storage quota. Its verdict and the Karte sheet
check the alarm connection first, then device alarm readiness, then the offline data. Plan readiness counts the distinct
dataset IDs from the last valid manifest with a journalled PDF present in the folder, including
during a routine sync. The progress bar measures bytes of changed PDFs or the number of pending tiles. Each completed
check records its time, updated items and downloaded payload bytes. Removed plans are counted separately.
A manual refresh checks plans, map and registers in parallel. Address and building registers compare
publication dates. The object catalogue compares its object list because every response gets a fresh timestamp.
The home map can show the last dated weather reading for its current area offline.
New readings need a connection. **Speicher & Abgleich** lists the space used by plan files,
tile payloads, cached station GeoJSON and serialized registers. **mind.** marks an incomplete total. **Pausieren** stops the current PDF run at a file boundary.
The first native launch shows the folder, download, alarm and offline-check steps. **Gerät bereit
machen** in **Speicher & Abgleich** opens them again. **Bereit – offline und für Alarme** requires
a healthy alarm, a complete plan copy, full station raster coverage and the configured registers.

## Known limits

Capacitor File Transfer on iOS allocates a session per transfer. The plan downloader uses
a shared URLSession to read the version header. Revisit the plugin lifecycle if another
feature starts using it.

## Release checklist

- [ ] **Owner** – verify the target server and test a signed build on each tablet. Sign in
  online, restart and confirm the session survives. Close the app, enable airplane mode,
  cold-launch it and open previously cached data. Open a copied PDF
  from Files or Eigene Dateien while the app is closed and the tablet is offline.
- [ ] **App Review** – wait until the app copies plan PDFs before the first submission.
  A WebView alone risks rejection under guideline 4.2 (Minimum Functionality). Provide
  a working demo account and PIN in App Review Notes. Tell the reviewer how to sign in,
  cache a demo incident and copy a sample plan, then enable airplane mode, restart,
  reopen the incident and read the copied PDF in Files → On My iPad → KP Front → Einsatzpläne.
- [ ] **Owner, iPad** – enrol in the Apple Developer Program, register `ch.kpfront.app`,
  configure signing in Xcode and create the App Store Connect record. Increment the build
  number, archive for a physical device and upload. Complete the privacy disclosures and
  submit for review. State the unlisted distribution intent in the review notes and
  submit Apple's unlisted-app request. Share the direct link after approval.
  [Apple unlisted distribution](https://developer.apple.com/support/unlisted-app-distribution/)
- [ ] **Owner, Android** – keep the release keystore and passwords outside the repository.
  Increase the app version code, sync with the intended origin and generate a signed
  release APK in Android Studio. Verify the signature with `apksigner verify`, transfer
  the APK to the tablet, allow installation from that source and install. Retain the same
  signing key for updates.
