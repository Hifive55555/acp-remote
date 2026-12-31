import { open, readFile, writeFile } from "node:fs/promises";
import { androidArtifactNames, scanAndroidApk } from "../gateway/android-blockmap.mjs";

const [input, explicitOutput] = process.argv.slice(2);
const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const names = androidArtifactNames(pkg.version);
const apk = input || names.apk;
const output = explicitOutput || (input ? `${input}.blockmap.json` : names.blockmap);
const file = await open(apk, "r");
try {
  const map = await scanAndroidApk(file);
  await writeFile(output, JSON.stringify(map) + "\n");
  console.log(`Android blockmap: ${map.chunks.length} chunks, ${map.size} APK bytes`);
} finally {
  await file.close();
}
