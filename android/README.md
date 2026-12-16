# ALand Android Server App

Minimal native control app that packages the ALand webapp + autonomous agent
runtime behind an Android **foreground service**, so the local server keeps
running when the screen is off or the app is backgrounded.

## What it does

| Surface | Behavior |
| --- | --- |
| Start / Stop | Toggles the foreground service and the in-process ALand server |
| Live log | Auto-scrolling stdout/stderr (pause + scroll-lock), capped at 2000 lines |
| Agents in the world | Live roster from `/api/local/status` (name, state, last activity) |
| Notification | Ongoing notification with Start / Stop actions |
| Battery | Detects optimization and opens the whitelist screen when needed |
| Users | Registered accounts: identity, hashed password summary, agent, residents, chat, logs, create / reset / delete |

## Lifecycle

1. `ServerService` calls `startForeground` (type `specialUse`).
2. Acquires `PowerManager.PARTIAL_WAKE_LOCK` + `WifiManager` wifi lock.
3. Extracts the bundled ALand tree (if needed) and starts `server.run_server()` on
   a daemon thread inside the app via Chaquopy's CPython — no external `python3`.
4. Captures stdout/stderr into a ring buffer and polls `/api/local/status`.
5. On unexpected exit: logs the exit code and restarts with exponential back-off (max 5).
6. Stop: shuts the in-process server down, releases locks, dismisses the notification.

## Layout

```
android/
  app/src/main/java/com/aland/app/
    MainActivity.java           # Start/Stop, logs, agent list
    SettingsActivity.java       # Host/port + optional server code path
    UsersActivity.java          # Admin: list of registered accounts
    UserDetailActivity.java     # Admin: chat, logs, create/reset/delete
    AdminApi.java               # Loopback /api/admin/users client
    ServerService.java          # Foreground service + locks + notification
    ServerProcessManager.java   # Launch bundled runtime, restart back-off
    BundledPython.java          # Chaquopy (CPython 3.12) façade
    BundledRuntime.java         # Extract ALand tree from APK assets
    LocalStatusClient.java      # HTTP client for /api/local/status
    LogBuffer.java              # Capped in-memory log ring
    AgentSnapshot.java          # Agent list row model
  app/src/main/python/
    android_entry.py            # In-process server bootstrap
```

## Build

Requires JDK 17+, Android SDK (platform 36 / build-tools 36).

```bash
cd android
export ANDROID_HOME=/path/to/android-sdk
./gradlew :app:assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk
```

## Run on device

1. Install the APK.
2. Open **ALand Server**.
3. (Recommended) tap **Allow unrestricted battery** if shown.
4. Tap **Start**. The notification appears and `http://127.0.0.1:8080` starts.
5. Confirm logs stream and agents list fills in.
6. Screen-off for several minutes — server should stay alive.
7. Tap **Stop** — process dies, locks release, notification clears.

## Bundled runtime (no path setup)

The APK ships everything the server needs — the user never picks a directory:

- **CPython 3.12** via [Chaquopy](https://chaquo.com/chaquopy/) (in-process, no
  Termux and no system `python3`).
- **The ALand tree** (`server.py` + web UI, `talents/`, `guidance/`, `icons/`,
  `docs/`, `vendor/`) staged into assets by the Gradle `stageAlandBundle` task.

On first launch `BundledRuntime` extracts the tree to
`filesDir/aland-app` and stamps `bundle.version`; later launches reuse the
extracted copy until the APK version changes (then the tree is wiped and
restaged, so files removed in a new build cannot linger). Live data goes to
`filesDir/aland-data`. Settings store **host**, **port**, and an optional
**server code path**.

**Server code path** (Settings) overrides the bundled tree: if set to a folder
that contains `server.py`, that copy is used instead of `filesDir/aland-app`.
The folder is chosen with the **system document picker** (Storage Access
Framework) and resolved to a real filesystem path. Leave it empty for the
packed ALand code. An invalid path is ignored (logged) and the bundled tree is
used.

**Data path** (Settings) controls where accounts, chats, and images live:

| Setting | Data location | Survives reinstall? |
| --- | --- | --- |
| empty, no code path | `filesDir/aland-data` (app private) | No |
| empty, code path set | `<code path>/data` | Yes |
| explicit path | that folder | Yes |

So a custom code path also moves the data out of app-private storage (matching
the external `python3` fallback). Set an explicit data path when you want code
and data in different places.

`android_entry.py` is the in-process bootstrap: it puts the chosen root on
`sys.path`, calls `server.run_server()`, and serves on a daemon thread.
`run_server()` returns `(http_server, tunnel_or_none)` — the entry unpacks that
pair (and tolerates a bare server object) before `serve_forever()`.

If the bundled interpreter is somehow unavailable, the service falls back to an
external `python3` (`ALAND_PYTHON` / `ALAND_ROOT` env vars, then common Termux
paths). That path is a rescue hatch, not the supported setup.

Bind is **127.0.0.1** by default so only local clients (webview, tunnels, adb
forward) can reach the server.

## Local status bridge

`GET http://127.0.0.1:<port>/api/local/status?logLines=80`

Loopback-only (direct socket peer, ignores `X-Forwarded-For`). Returns health,
uptime, data dir, and the full `world_agents_payload` roster for the UI.
