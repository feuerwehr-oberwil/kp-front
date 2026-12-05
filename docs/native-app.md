# KP Front on station tablets

The Capacitor 8 shell opens the station deployment as the top-level page of a native
WebView. The site, API and session cookie share one HTTPS origin. Web releases reach the
tablet through the usual server deployment. A change to native plugins or permissions
requires a new tablet build.

## Build and install

Install the frontend dependencies with `pnpm install --frozen-lockfile`. Sync requires
Node and Python 3. Set `KP_NATIVE_SERVER_URL` before sync to target a staging server or
a trusted local HTTPS endpoint reachable from the tablet. The default is
`https://front.fwo.li`. Sync copies the config into each project and sets the iOS
`WKAppBoundDomains` entry to the selected hostname. Restore the default with a fresh
sync before preparing a release.

- `just native-sync` builds the web project and runs Capacitor sync for both platforms.
  Capacitor takes its asset copy from `dist/`. The configured remote URL is the start page.
- On macOS with Xcode 26 or later, `just native-open-ios` opens the iOS project.
  Select the App scheme and a simulator or provisioned iPad.
- For Android, install JDK 21 and Android SDK Platform 36, set `ANDROID_HOME`, then run
  `just native-apk`. The APK is at `android/app/build/outputs/apk/debug/app-debug.apk`.
- The **Native tablet builds** workflow builds an unsigned iOS simulator target and
  uploads the Android debug build as **kp-front-debug.apk**. Open the workflow run to
  download the artifact. Each hosted runner uses its own temporary debug signing key.
  Use a stable signing key for in-place tablet updates.

The tablet app uses PIN sign-in. Microsoft sign-in needs a native browser handoff
and is planned for a later release.

## Offline and shared files

Open the app online first and allow the deployment's service worker to finish caching.
On iPad the WebView limits navigation to the app-bound domain so the worker can operate.
Cold launch with the network off is a physical-device acceptance check.

The shell enables iOS file sharing and opening documents in place. The planned PDF copy
will appear under **Files → On My iPad → KP Front → Einsatzpläne** once populated.
On Samsung the target is **Eigene Dateien → Interner Speicher → Documents → Einsatzpläne**.
Plan sync and its status UI are follow-up work.

For Android 11+, have the operator create or choose that subfolder once through
`ACTION_OPEN_DOCUMENT_TREE`. Persist read/write access with `takePersistableUriPermission`.
The returned tree URI grants access to this folder and its descendants. Use Android's
document provider to create, replace and remove documents through their URIs. Download large
files to app cache with File Transfer, verify them, then stream them into the selected
tree through a small native adapter. Re-request the folder if the grant is revoked.
The file opener can hand a PDF URI to a viewer. To show a folder, open the system picker
at the tree URI using `EXTRA_INITIAL_URI`. This works within scoped storage and requires
no all-files permission. [Android shared documents](https://developer.android.com/training/data-storage/shared/documents-files)

## Release checklist

- [ ] **Owner** – verify the target server and test a signed build on each tablet. Sign in
  online, restart and confirm the session survives. Close the app, enable airplane mode,
  cold-launch it and open previously cached data. After plan sync ships, open a copied PDF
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
