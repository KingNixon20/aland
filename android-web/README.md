# Alands (WebView)

Thin Android shell that opens the hosted ALand webapp at
`https://h2swnslr9m.localto.net`.

- **App name:** Alands
- **Package:** `com.alands.web` (installs beside `com.aland.app` server app)
- **Build:** Gradle 8.11 / AGP 8.7.3, `assembleDebug` (same signing path as the server APK)
- **CI:** `.github/workflows/android-web-apk.yml` publishes `Alands-apk-alpha<version>.apk`
  onto the **same GitHub Release** as `Alands-Server-apk-alpha*.apk`

## Build

```bash
cd android-web
export ANDROID_HOME=/path/to/android-sdk
./gradlew :app:assembleDebug
# APK: app/build/outputs/apk/debug/app-debug.apk
```

## Behavior

- Loads the tunnel URL in a WebView with JS, DOM storage, cookies, and zoom
- Back gesture pops WebView history, then exits
- In-app error + Retry if the tunnel is down
- External links stay out of the shell (session cookies never leave the hosted app)
