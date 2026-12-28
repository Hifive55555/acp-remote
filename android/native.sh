#!/bin/sh
set -eu
CLANG=${CLANG:-clang}
src=.local/node-mobile
obj=.local/android
mkdir -p "$obj/include"
# Only stdarg is needed from the C runtime headers by jni.h.
touch "$obj/include/stdio.h"
for abi in arm64-v8a x86_64; do
  dir=$obj/lib/$abi
  mkdir -p "$dir"
  cp "$src/package/android/libnode/bin/$abi/libnode.so" "$src/jni/$abi/libc++_shared.so" "$dir/"
  case $abi in
    arm64-v8a) target=aarch64-linux-android26; emu=aarch64linux;;
    x86_64) target=x86_64-linux-android26; emu=elf_x86_64;;
  esac
  "$CLANG" --target="$target" -c -fPIC -ffreestanding -fno-stack-protector -O2 -I"$obj/include" -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/linux" android/node-entry.c -o "$obj/entry.o"
  "$src/ziglang/zig" ld.lld -m "$emu" -z max-page-size=16384 --shared --soname=libacp.so -o "$dir/libacp.so" "$obj/entry.o" -L"$dir" -lnode
done
