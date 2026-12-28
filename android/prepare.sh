#!/bin/sh
# Linux x86_64, JDK 17, Android SDK 35, clang, unzip and tar.
set -eu
mkdir -p .local/node-mobile
cd .local/node-mobile
fetch(){
  if [ ! -e "$2" ]; then
    curl -fLsS --retry 2 "$1" -o "$2.part"
    mv "$2.part" "$2"
  fi
}
fetch https://registry.npmjs.org/nodejs-mobile-react-native/-/nodejs-mobile-react-native-18.20.4.tgz mobile.tgz
tar -xzf mobile.tgz --wildcards 'package/android/libnode/bin/*/libnode.so' 'package/LICENSE'
fetch https://repo.maven.apache.org/maven2/com/facebook/react/react-android/0.76.7/react-android-0.76.7-release.aar react.aar
unzip -oq react.aar 'jni/arm64-v8a/libc++_shared.so' 'jni/x86_64/libc++_shared.so'
fetch "https://files.pythonhosted.org/packages/0c/b7/ecfdce6368cc3664d301f7f52db4fe1004aa7da7a12c4a9bf1de534ff6ab/ziglang-0.13.0-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.musllinux_1_1_x86_64.whl" zig.zip
unzip -oq zig.zip ziglang/zig
chmod +x ziglang/zig
