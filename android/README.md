# Personal Agent for Android

Sideloadable app for the owner's Samsung Galaxy S24 Ultra (Android 14). It opens the agent in a WebView and can watch the screen, with an optional microphone, while you use other apps.

The server URL is empty until you type it. Nothing is recorded until you start Look & Listen, the notification stays up until you stop it, and nothing is saved as training until you review the session in the app.

## Install

1. Copy `personal-agent.apk` to the phone (USB, Drive, or any file share).
2. On the phone, open **Settings → Security and privacy → Install unknown apps**. Allow the app you will use to open the file, usually **Files** or **Chrome**.
3. Open the APK and tap **Install**. The home-screen name is **Personal Agent**.
4. Open Personal Agent. On the first screen, enter the server URL. Use the Render URL after deploy, for example `https://your-app.onrender.com`. There is no default.
5. The next screen is the agent. Sign in with the passcode. The session cookie stays in the app.
6. Tap **Look & Listen to learn**, or use the menu and **Start Look & Listen**.
7. Allow notifications (required), the microphone (optional), and the system screen-share prompt. If asked, allow unrestricted battery use so Samsung does not kill the capture.
8. Leave the app and do the task. A notification stays up: **Look & Listen is on**, with **Pause** and **Stop**.
9. Tap **Stop**. Open Personal Agent again. A banner says the session is waiting. Review the title and steps, then **Save to training** or **Delete**. Nothing is stored as a learned task until you save.

To point the app at a different server later, open the menu and choose **Server URL**.

## Phone control (v1.2)

Open the menu and choose **Phone Control**.

1. Tap **Open Accessibility Settings** and turn on Personal Agent. Until you do that, the bot cannot see or touch other apps.
2. Tap **Start phone control**. Allow notifications. A notification stays up the whole time, with **Stop**.
3. Ask the bot, in chat, to open an app, tap something, type, scroll, or press Back, Home, or Recents. The phone polls the server with the same sign-in cookie and does the action.
4. Banking and finance apps, password fields, sending, payments, and deletions wait. A notification (and a prompt if Personal Agent is open) asks you to **Confirm** or **Deny** before anything runs.
5. **Stop** on the notification halts every queued action immediately. **Resume** turns it back on.

Scheduled replies show up as their own notifications while the app is open, and while phone control is running.

This build is `versionName` 1.2.0, `versionCode` 3. If `android/keystore/keystore.properties` is missing, the APK is signed with the debug key, not `personal-agent.jks`. Android will refuse to install it over the 1.1 release. Uninstall Personal Agent 1.1 first, then install 1.2. With the real keystore password in `keystore.properties`, `./gradlew assembleRelease` updates 1.1 in place.

## Rebuild

You need JDK 17 or newer, Android SDK 34, and the signing password in `android/keystore/keystore.properties` (that file is not in git). `android/keystore/personal-agent.jks` is the key future updates should use.

```bash
# android/local.properties
sdk.dir=/path/to/android-sdk

cd android
./gradlew assembleRelease
```

The signed release APK is `android/app/build/outputs/apk/release/app-release.apk`. Without `keystore.properties`, `./gradlew assembleDebug` writes `android/app/build/outputs/apk/debug/app-debug.apk`. That debug APK does not match the 1.1 signature, so uninstall 1.1 before installing it.

`keystore.properties` looks like this, with the real passwords filled in:

```
storePassword=...
keyPassword=...
keyAlias=personal-agent
```

Do not commit that file. The alias is `personal-agent`.
