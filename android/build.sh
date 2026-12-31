#!/bin/sh
set -eu
sdk=${ANDROID_HOME:?}
bt=${BUILD_TOOLS:-$sdk/build-tools/35.0.0}
jar=$sdk/platforms/android-35/android.jar
out=.local/android
version=$(node -p "require('./package.json').version")
apk="acp-remote-${version}-android.apk"
mkdir -p "$out/full" "$out/full-dex" "$out/assets"
ACP_MOBILE=1 node_modules/.bin/vite build
sh android/native.sh
cp .local/node-mobile/package/LICENSE "$out/assets/nodejs-mobile-LICENSE.txt"
cp android/*-LICENSE.txt "$out/assets/"
jar cMf "$out/assets/runtime.zip" package.json dist electron/lib electron/preload.cjs host/host.mjs gateway/vendor/ws gateway/mobile.mjs gateway/android-update.mjs gateway/android-blockmap.mjs gateway/native.mjs gateway/local.mjs gateway/local-client.js gateway/handlers.mjs LICENSE THIRD-PARTY-NOTICES.md
"$bt/aapt2" compile --dir android/res -o "$out/res.zip"
"$bt/aapt2" link -I "$jar" --manifest android/AndroidManifest.xml -A "$out/assets" -o "$out/app.apk" "$out/res.zip"
javac --release 8 -encoding UTF-8 -classpath "$jar" -d "$out/full" android/MainActivity.java android/UpdateProvider.java
"$bt/d8" --min-api 26 --lib "$jar" --output "$out/full-dex" "$out"/full/cn/hi55555/acpremote/*.class
jar uf "$out/app.apk" -C "$out/full-dex" classes.dex -C "$out" lib
"$bt/zipalign" -f 4 "$out/app.apk" "$out/aligned.apk"
if [ ! -f "$out/test.jks" ]; then
  keytool -genkeypair -alias debug -keyalg RSA -keysize 2048 -validity 3650 -dname 'CN=ACP Remote Test' -keystore "$out/test.jks" -storepass android -keypass android
fi
"$bt/apksigner" sign --ks "$out/test.jks" --ks-pass pass:android --out "$apk" "$out/aligned.apk"
"$bt/apksigner" verify --verbose "$apk"
"$bt/aapt" dump badging "$apk" | grep -E '^(package|native-code|launchable-activity):'
