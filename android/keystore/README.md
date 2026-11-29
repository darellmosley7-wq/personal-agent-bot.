The release key is `personal-agent.jks`. Its password lives in `keystore.properties` in this directory, which is gitignored, and in the build environment that produced the first APK.

Sign later updates with this same key and alias `personal-agent`. Do not put the password in a committed file.
