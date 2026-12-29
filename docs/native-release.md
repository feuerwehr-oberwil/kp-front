# Release of the phone apps

For whoever brings a new version of the Android or iPhone app into the stores. How the apps work:
[`native-app.md`](native-app.md). Pages of Google and Apple read on 24.12.2026.

**What reaches a phone how**

| Change | Browser | Phone app |
| --- | --- | --- |
| server, settings, checklists, plans, map data | at once | at once |
| web code (`src/`) | at the next start | with the next store version |
| phone parts (`android/`, `ios/`) | – | with the next store version |

The apps never load code from a server: both stores forbid it, and an Einsatz must not depend on it.

## Version

- One version name for both apps, three numbers: 1.0.0 → 1.0.1 for repairs, 1.1.0 for new functions.
- One build number per app, plus one for **every upload**, also for a test. A store takes each number once.

| | Name | Build number |
| --- | --- | --- |
| Android, `android/app/build.gradle` | `versionName` | `versionCode` |
| iPhone, `ios/App/App.xcodeproj/project.pbxproj` | `MARKETING_VERSION`, 8 times | `CURRENT_PROJECT_VERSION`, 8 times |

The web code inside reads them at the build (`scripts/native-build.ts` · `storeVersion`) and stops if the
places differ. The app shows «1.0.1 (2)» in its menu.

**Lowest system.** A phone below it keeps the last version it got and is offered no newer one.

| | Lowest | Where | Why |
| --- | --- | --- | --- |
| iPhone, iPad | iOS 17.0, on for example the iPhone XR, XS and SE (2nd generation) and the iPad 6th generation | `project.pbxproj` · `IPHONEOS_DEPLOYMENT_TARGET`, 10 times | the oldest that Xcode 27 simulates, so each version can be tried on it |
| Android | Android 7; WebView 111 for the right colours | `variables.gradle` · `minSdkVersion`, `capacitor.config.ts` · `minWebViewVersion` | `color-mix` came with WebView 111; below it the app runs and says so at each start |

## Build: one command per app

1. Clean checkout of `main`. The numbers go up in a commit of their own.
2. Android: `just native-release` → `android/app/build/outputs/bundle/release/app-release.aab`.
   iPhone, on a Mac: `KP_APPLE_TEAM=<team> just native-release-ios` → `ios/build/release/App.ipa`.
   Both end with a check of the built files (`scripts/check-android-release.py`, `check-ios-release.py`):
   permissions, no debugging, no server address, the right web code inside. A `✗` = no upload.
3. Tag the commit `android-1.0.1-2` and `ios-1.0.1-2`. An urgent repair starts from this tag.
4. An old app calls the server of today for months. What `docs/openapi.json` of a tag names (`git show
   ios-1.0.1-2:docs/openapi.json`) stays until no device has that version: the log shows the ones in use, a tablet
   that lies in the vehicle switched off is not in it. Ask the station.

### Android

- **Upload key.** Gradle reads `~/.config/kp-front-android/keystore.properties` (`storeFile`, `storePassword`,
  `keyAlias`, `keyPassword`), or the file that `KP_ANDROID_KEYSTORE` names. Without it the release comes out
  unsigned. The key never belongs in the repository. Google Play holds the app signing key and replaces a lost
  upload key on request.
- **Signatures.** Google Play signs again with its own key. An APK from this build, a build from Google Play and
  a debug build do not install over each other: uninstall first, which deletes entries that are not sent.
- **R8** shrinks the code of the release build, about 11 MB to 2 MB with a Firebase key. The debug build runs without it, so an
  error of R8 shows only in the release build: try each phone part in that one. A class that is found by its name needs a
  rule in `android/app/proguard-rules.pro`; Capacitor's plugins have theirs. Resources are not shrunk: the alarm sounds are named
  only as text, and `shrinkResources` drops them.
- **Mapping file.** R8 renames classes, and the mapping file turns a crash report back. It lies in the bundle, so Google Play shows
  readable reports. Keep the `.aab` of each upload: a report from elsewhere needs its file
  `BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map` (`retrace proguard.map report.txt`, from the Android
  command-line tools). The one of the last build on this computer: `android/app/build/outputs/mapping/release/mapping.txt`.

### iPhone

- Xcode 26 or later, signed in to the account of the team. Xcode makes the certificate and the profiles.
- Upload `App.ipa` with Apple's app «Transporter». The build shows in App Store Connect some minutes later.
- ⚠️ Before the first upload: put the app's number from App Store Connect into `src/native/storePage.ts`.
  «Aktualisieren» in the app opens that page, and an app without it cannot learn it later.
- The debug build is «KP Vorschau» (`ch.kpfront.vorschau`). The store's ID is never signed with a free Apple ID.

## The way to the people

| Step | Google Play | App Store |
| --- | --- | --- |
| 1. Test from the store | Internal testing, up to 100 people, there in minutes. Google reviews the very first one, but not before «App content» is filled in: upload first | TestFlight, internal testers, up to 100, a build lasts 90 days |
| 2. Test **over** the last store version | the list below | the same |
| 3. Review | hours to 7 days | half of them within 24 hours, 90 % within 48 |
| 4. Slow start | Production at 20 %, raise it by hand after a day | «Phased release»: 1, 2, 5, 10, 20, 50, 100 % over 7 days. Anybody can still load it by hand |
| 5. Everybody | 100 % | «Release to All Users» |

- «Managed publishing» (Google) and «Manually release this version» (Apple) stay on: a version that passed the
  review waits until somebody gives it free. Not while an Einsatz runs.
- ⚠️ Google takes «Managed publishing» only for an app that is already available. So the very first Android version
  goes to a **closed test** first (a list of e-mail addresses, with a full review). Then turn «Managed publishing» on,
  and only then send the version to Production. Without that, it is public the minute the review ends.
  Somebody in the internal test does not get the closed one: they leave the internal test first.
- The very first version has no slow start. With a few stations a small share can be nobody: step 2 is the real test.

**The test over the last version.** In an Übung, with the old version: sign in, open the Einsatz, load the area, put
the phone in flight mode, write an entry, take a photo and close the app. Flight mode off, install the new version from
the store, **do not open it**. Flight mode on again, open the app: signed in, the same station, both entries there, map and plans open. Network on: both entries reach the server once. Then one
alarm for an overdue Trupp with the phone locked.

## Which versions are in use

Each start writes one line into the server's log, and error reports name the same build:

```text
boot-timing build=ios-1.0.1+2+3fe001a …     an iPhone or iPad
boot-timing build=android-1.0.1+2+3fe001a …  an Android phone
boot-timing build=3fe001a …                  a browser
```

`grep -o 'boot-timing build=[^ ]*' <log> | sort | uniq -c` counts the starts. Google and Apple show the share per
version too, but only of people who share usage data.

## Stop a bad version

1. **Server at fault:** repair the server. It is live at once for all.
2. **App at fault, slow start still runs:** Google: Production › Manage rollout › Halt rollout. Apple: Phased release ›
   Pause (30 days in all). Phones that have the version keep it.
3. **Tell the phones that have it:** when a store has the repaired version, raise its number in `APPS_MIN`
   (`backend/app/api/config.py`; one number per store, because one is often days ahead). Every older app of that store
   then shows «Neue Version bereit» with the way to it at its next start or sign-in. Nothing is locked.
4. No store installs an older version over a newer one. The way back is a new version with higher numbers.
5. Until the repair is there, people can use KP Front in the browser of the phone: it has the web's repairs at once.

The first version cannot be halted. «Unpublish» (Google) or «Remove from sale» (Apple) stop new installs only.

## An urgent repair

1. Can the server or the web repair it? Then no app version is needed.
2. Stop the slow start (above).
3. Branch from the **tag of the version in the store**, not from `main`: only the repair, no half-finished work. Bring
   the repair to `main` too.
4. Last part of the name and the build number up, build, test over the store version on one phone of each kind.
5. Apple: «Request an expedited review», with the steps to see the fault. Google has no such way.
6. Give it to everybody at once, without a slow start. Then raise `APPS_MIN`.

## A new kind of data: first the apps, then the switch

An app that is older than the saved data opens an Einsatz only to read («Neuere App-Version nötig», with the button to
the store). It cannot be otherwise: its next save would delete what it does not know (`backend/app/data/workspace_manifest.json`).
So a new synced key or kind goes out in this order:

1. The web and both apps get the function **switched off**: it asks `dataOn(5)` (`src/lib/dataVersion.ts`), 5 being the new
   data version. The switched-off build reads the new data and writes none, and the older apps go on writing.
   `workspaceManifest.test.ts` is red without that question.
2. Both app versions are in the stores at 100 %, and the log shows no older ones at the station.
3. Raise `on` in `backend/app/data/workspace_manifest.json` to 5, in a pull request of its own. With that server the
   function is there on every device. It cannot go back: an Einsatz that holds the new data stays closed to older apps.
   A device that is running shows the function at its next start or sign-in.

⚠️ A station updates its server before its phones take a new app. An app with a newer data version on a server from
before this switch makes that station's browsers read-only.

Everything else in the web goes out at once, as before.

## What stays the same for ever

- the IDs `ch.kpfront.app`, `.widgets`, `.share`, and the shared folder of the iPhone app;
- Android's upload key, the Apple team;
- the paths of the API that a store version uses, and the shape of `appsMin` in `GET /api/config`;
- https://kp-front.ch/app-datenschutz/ with `#regeln`: both stores and every installed app link to it.

## When something changes that a store asks about

A new permission, library, outside service or kind of data belongs in five places, in one pull request:
`docs/native-app.md`, `PRIVACY.md`, the privacy page (`site/content/*.json` · `appPrivacy`), the build check of the app
(for the iPhone also `PrivacyInfo.xcprivacy` and `InfoPlist.xcstrings`), and the answers in both store consoles.
