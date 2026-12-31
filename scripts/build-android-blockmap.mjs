import { open, writeFile } from "node:fs/promises";
import { BLOCKMAP_NAME, scanAndroidApk } from "../gateway/android-blockmap.mjs";

const [apk = "ACP-Remote-Android.apk", output = BLOCKMAP_NAME] = process.argv.slice(2);
const file = await open(apk, "r");
try {
  const map = await scanAndroidApk(file);
  await writeFile(output, JSON.stringify(map) + "\n");
  console.log(`Android blockmap: ${map.chunks.length} chunks, ${map.size} APK bytes`);
} finally {
  await file.close();
}
