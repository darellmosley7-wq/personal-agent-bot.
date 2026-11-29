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

## Rebuild

You need JDK 17 or newer, Android SDK 34, and the signing password in `android/keystore/keystore.properties` (that file is not in git). `android/keystore/personal-agent.jks` is the key future updates should use.

```bash
# android/local.properties
sdk.dir=/path/to/android-sdk

cd android
./gradlew assembleRelease
```

The signed APK is `android/app/build/outputs/apk/release/app-release.apk`.

`keystore.properties` looks like this, with the real passwords filled in:

```
storePassword=...
keyPassword=...
keyAlias=personal-agent
```

Do not commit that file. The alias is `personal-agent`.
