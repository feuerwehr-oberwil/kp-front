// Imported into the workbox-generated service worker (vite.config workbox.importScripts).
// Handles taps on system notifications: focus the existing app window (or open one) and tell
// the page which tab to show via postMessage. Without this, tapping a PWA notification did
// nothing — it didn't even bring the app to the front.

// Only these top-level pages mount the dispatch banner (src/App.tsx). A QR board can be
// the most recently focused window on the same origin, but it cannot show another Einsatz.
function showsDispatch(client) {
  const path = new URL(client.url).pathname
  return client.frameType !== 'nested' && (path === '/' || /^\/(karte|besuche)(\/|$)/.test(path))
}

// Older servers and notifications already in the tray identify the intake only by tag.
function isDispatch(tag, data) {
  return data?.newAlarm ?? /^(divera|alarm|firehub)-/.test(tag)
}

// Server Web Push (killed-app alarms: Atemschutz überfällig, Wiedervorlage fällig). The
// backend sends {title, body, tag, target, newAlarm, incidentId?}; the tag matches the in-app notification's tag
// so a foregrounded app's own notification and the push coalesce into one tray entry.
self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch { /* non-JSON push — show generic */ }
  const tag = data.tag || 'kp-front'
  // A killed-app «Neuer Einsatz» looked like any tray item (3am sweep §1.6, 23.10.2026): the
  // options mirror the in-app notify() (src/lib/alarm.ts) — icon, badge, the same vibration —
  // and the dispatch stays on the lock screen until somebody acts (requireInteraction). The
  // home-screen badge marks a fresh alarm until the app is next in front (src/main.tsx clears
  // it on every visibilitychange; the tap below clears it too) – and is not set at all while a
  // window is already on screen, which shows the alarm itself.
  const alarm = isDispatch(tag, data)
  // ⚠️ A dispatch says «Neuer Einsatz» and nothing else (owner, 21.12.2026). A lock screen shows
  // a notification to whoever holds the phone, and the tray keeps it. So the Stichwort and the
  // address stay in the app, behind the login. The tap below opens the alarm there. The server
  // sends neither (backend/app/push.py · NEW_ALARM_TITLE). An older server still sends both, and
  // so does a push that waited at the push service. So for a dispatch the worker reads neither
  // the payload's `title` nor its `body`. The Atemschutz alarms and the Wiedervorlagen keep theirs.
  const title = alarm ? 'Neuer Einsatz' : data.title || 'KP Front'
  const body = alarm ? '' : data.body || ''
  event.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body,
      tag,
      renotify: true,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      vibrate: alarm ? [300, 100, 300, 100, 300] : [200, 100, 200],
      requireInteraction: alarm,
      data: { target: data.target || null, newAlarm: !!alarm, ...(data.incidentId ? { incidentId: data.incidentId } : {}) },
    })
    if (alarm && self.navigator && self.navigator.setAppBadge) {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const onScreen = all.some((c) => c.visibilityState === 'visible' && showsDispatch(c))
      if (!onScreen) {
        try { await self.navigator.setAppBadge(1) } catch { /* not supported */ }
      }
    }
    await renewOnPush()
  })())
})

// ⚠️ A phone that RECEIVES alarms stays able to OPEN them (hunt 11.12.2026, kp-front-3). The
// login lives 90 days and the push registration 180, both renewed only when somebody opens the
// app: a member who had not opened it for three months tapped «Neuer Einsatz» onto a PIN pad, and
// from day 180 the server stopped sending to the phone at all, telling nobody. So every delivered
// push renews both, AFTER the notification is up (a renewal never delays or blocks an alarm), side
// by side – a stalled one must not use up the push's short run time before the other starts:
//   · the registration, by its own endpoint + keys (POST /api/push/subscriptions/renew, which
//     needs no session — a dead browser profile receives nothing and still expires);
//   · the login, by the refresh cookie (POST /api/auth/refresh rotates it for another 90 days),
//     under the page's cookie lock (src/lib/authLock.ts, same name): a refresh answer cannot land
//     after a sign-out or a sign-in there and set the old cookies again. `X-Incident-Link: off`: a
//     link cookie left in the browser does not make it link traffic. An answer lost on the way is
//     asked for once more – the server answers a repeat within its rotation grace with the same
//     successor. A PIN reset or a deactivated account still ends the session at once (401).
// ONE deadline over all of it – the wait for the lock included – so a stalled request or a page
// holding the lock never keeps the push event open past its short run time.
// Fail-silent: offline, logged out or refused, nothing here is worth an error.
const AUTH_LOCK = 'kp-auth-cookies'
const RENEW_DEADLINE_MS = 10000

async function renewOnPush() {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), RENEW_DEADLINE_MS)
  try {
    await Promise.allSettled([renewRegistration(deadline.signal), renewLogin(deadline.signal)])
  } finally { clearTimeout(timer) }
}

async function renewRegistration(signal) {
  const sub = await self.registration.pushManager.getSubscription()
  if (!sub) return
  // sessionless – no cookie, so no session (or link) can get in its way
  await fetch('/api/push/subscriptions/renew', {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sub),
    signal,
  })
}

async function renewLogin(signal) {
  const refresh = () => fetch('/api/auth/refresh', {
    method: 'POST', credentials: 'same-origin', headers: { 'X-Incident-Link': 'off' }, signal,
  })
  const twice = async () => {
    try { await refresh() } catch (e) {
      if (signal.aborted) throw e
      await refresh() // the answer was lost, not refused
    }
  }
  const locks = self.navigator && self.navigator.locks
  await (locks ? locks.request(AUTH_LOCK, { signal }, twice) : twice())
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = (event.notification.data && event.notification.data.target) || null
  // the Einsatz the alarm is of: the app opens it before it shows the Trupp or the Verlauf
  const incidentId = (event.notification.data && event.notification.data.incidentId) || null
  event.waitUntil((async () => {
    if (self.navigator && self.navigator.clearAppBadge) {
      try { await self.navigator.clearAppBadge() } catch { /* not supported */ }
    }
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    // only the app itself can change its Einsatz, not a shared board or the Verwaltung
    const needsApp = isDispatch(event.notification.tag, event.notification.data) || !!incidentId
    const client = all.find((c) => 'focus' in c && (!needsApp || showsDispatch(c)))
    if (client) {
      try { await client.focus() } catch { /* focus can reject if not allowed */ }
      if (target) client.postMessage({ type: 'kp-notification-click', target, ...(incidentId ? { incidentId } : {}) })
    } else {
      // Cold start (app was killed — the case server push exists for): a postMessage would
      // arrive before the page mounts its listener and be lost, so carry the target in the
      // URL instead; the app consumes ?kpn= once at boot (src/lib/notifyTarget.ts).
      // «Neuer Objektbesuch» (target 'besuch:<id>') has an address of its own: the visit's
      // page, which the app opens as a deep link (objectVisits/route).
      const visit = target && target.indexOf('besuch:') === 0 ? target.slice(7) : null
      await self.clients.openWindow(visit ? '/besuche/' + encodeURIComponent(visit)
        : target ? '/?kpn=' + encodeURIComponent(target) + (incidentId ? '&einsatz=' + encodeURIComponent(incidentId) : '') : '/')
    }
  })())
})
