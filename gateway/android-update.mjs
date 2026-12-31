import { createHash } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { APK_LIMIT, BLOCKMAP_LIMIT, LEGACY_APK_NAME, LEGACY_BLOCKMAP_NAME, androidArtifactNames, parseAndroidBlockmap, planAndroidUpdate, scanAndroidApk } from "./android-blockmap.mjs";

const base = "https://api.hi55555.cn/dl/acp-remote/beta/";

export function newerVersion(candidate, installed) {
  function parts(version) {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(version);
    if (!match) throw Error("无法识别版本号");
    return [...match.slice(1, 4).map(Number), ["alpha", "beta", "rc", undefined].indexOf(match[4]), Number(match[5] || 0)];
  }
  const a = parts(candidate), b = parts(installed);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

function assetChecksum(sums, name) {
  for (const line of sums.split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(?:dist\/)?(\S+)\s*$/i.exec(line);
    if (match?.[2] === name) return match[1].toLowerCase();
  }
}

export function androidUpdates(dir, currentVersion, notify, request = fetch, sourceApk) {
  const state = { platform: "android", supported: true, status: "idle", currentVersion };
  let expected, mapChecksum, apkName, blockmapName;
  const publish = patch => {
    Object.assign(state, patch);
    notify(state);
  };
  const metadata = async name => {
    const response = await request(base + name, { redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error("更新清单不可用 HTTP " + response.status);
    return response.text();
  };
  const target = join(dir, "update.apk");
  const temp = target + ".part";

  // Use strict byte ranges and an idle timeout. If a server ignores a Range,
  // abort the response immediately so two complete APKs are never consumed.
  const download = async (name, limit, write, range) => {
    const abort = new AbortController();
    let timer;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => abort.abort(), 15000);
    };
    try {
      reset();
      const headers = { "accept-encoding": "identity" };
      if (range) headers.range = `bytes=${range.start}-${range.end}`;
      const response = await request(base + name, { headers, redirect: "error", signal: abort.signal });
      if (range) {
        const encoding = response.headers.get("content-encoding");
        if (response.status !== 206 || (encoding && encoding !== "identity")
            || response.headers.get("content-range") !== `bytes ${range.start}-${range.end}/${range.total}`) {
          throw Error("更新服务器未返回请求的 APK 字节范围");
        }
      } else if (response.status !== 200) throw Error("下载失败 HTTP " + response.status);
      const total = range ? limit : Number(response.headers.get("content-length")) || null;
      if (total > limit) throw Error("更新文件过大");
      let received = 0;
      for await (const chunk of response.body) {
        reset();
        received += chunk.length;
        if (received > limit) throw Error("更新文件过大");
        await write(chunk, total);
      }
      if (range && received !== limit) throw Error("APK 字节范围不完整");
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  };

  async function writeUpdate(writeData) {
    let transferred = 0, last = 0;
    const hash = createHash("sha256");
    const file = await open(temp, "w", 0o600);
    try {
      await writeData(async (chunk, total) => {
        hash.update(chunk);
        await file.writeFile(chunk);
        // Local copies omit total and do not count toward download progress.
        if (total === undefined) return;
        transferred += chunk.length;
        if (Date.now() - last > 200) {
          last = Date.now();
          publish({ transferred, total, percent: total ? 100 * transferred / total : 0 });
        }
      });
    } finally {
      await file.close();
    }
    if (hash.digest("hex") !== expected) throw Error("安装包校验失败，请重新检查更新");
    return transferred;
  }

  async function tryIncremental() {
    if (!sourceApk || !mapChecksum) return null;
    let previous;
    try {
      previous = await open(sourceApk, "r");
      const mapHash = createHash("sha256");
      const buffers = [];
      await download(blockmapName, BLOCKMAP_LIMIT, chunk => {
        mapHash.update(chunk);
        buffers.push(chunk);
      });
      if (mapHash.digest("hex") !== mapChecksum) throw Error("APK blockmap checksum mismatch");
      const next = parseAndroidBlockmap(Buffer.concat(buffers).toString("utf8"));
      const plan = planAndroidUpdate(await scanAndroidApk(previous), next);
      if (!plan) return null;
      publish({ total: plan.downloadSize });
      return await writeUpdate(async write => {
        const buffer = Buffer.allocUnsafe(256 * 1024);
        for (const { offset, size, source } of plan.jobs) {
          if (source === undefined) {
            await download(apkName, size, chunk => write(chunk, plan.downloadSize),
              { start: offset, end: offset + size - 1, total: next.size });
            continue;
          }
          for (let copied = 0; copied < size;) {
            const { bytesRead } = await previous.read(buffer, 0, Math.min(buffer.length, size - copied), source + copied);
            if (!bytesRead) throw Error("APK read ended early");
            await write(buffer.subarray(0, bytesRead));
            copied += bytesRead;
          }
        }
      });
    } catch (error) {
      console.warn("[android-update] Falling back to full APK:", error.message);
      await rm(temp, { force: true }).catch(() => {});
      return null;
    } finally {
      await previous?.close().catch(() => {});
    }
  }

  return {
    "app:updateState": () => state,
    async "app:updateCheck"() {
      if (["checking", "downloading"].includes(state.status)) return { ok: false, error: "正在更新" };
      expected = mapChecksum = apkName = blockmapName = undefined;
      publish({ status: "checking", error: null, availableVersion: null, percent: null });
      try {
        const manifest = await metadata("latest.yml");
        const version = /^version:\s*["']?([^"'\s]+)/m.exec(manifest)?.[1];
        if (!version) throw Error("更新清单缺少版本号");
        const available = newerVersion(version, currentVersion);
        if (available) {
          const sums = await metadata("SHA256SUMS.txt");
          const names = androidArtifactNames(version);
          apkName = names.apk;
          blockmapName = names.blockmap;
          expected = assetChecksum(sums, apkName);
          mapChecksum = assetChecksum(sums, blockmapName);
          if (!expected) {
            // Compatibility for releases built before Android artifacts carried
            // the version in their filename.
            apkName = LEGACY_APK_NAME;
            blockmapName = LEGACY_BLOCKMAP_NAME;
            expected = assetChecksum(sums, apkName);
            mapChecksum = assetChecksum(sums, blockmapName);
          }
          if (!expected) throw Error("此版本暂无可验证的 Android 安装包");
        }
        publish({ status: available ? "available" : "not-available", availableVersion: available ? version : null,
          lastCheckedAt: new Date().toISOString() });
        return { ok: true };
      } catch (e) {
        publish({ status: "error", error: e.message });
        return { ok: false, error: e.message };
      }
    },
    async "app:updateDownload"() {
      if (state.status !== "available" || !expected) return { ok: false, error: "请先检查更新" };
      publish({ status: "downloading", error: null, percent: 0, transferred: 0, total: null });
      try {
        let transferred = await tryIncremental();
        if (transferred === null) {
          publish({ percent: 0, transferred: 0, total: null });
          transferred = await writeUpdate(write => download(apkName, APK_LIMIT, write));
        }
        await rename(temp, target);
        publish({ status: "downloaded", transferred, total: transferred, percent: 100 });
        return { ok: true };
      } catch (e) {
        await rm(temp, { force: true }).catch(() => {});
        publish({ status: "available", error: e.message });
        return { ok: false, error: e.message };
      }
    },
    "app:updateInstall": () => state.status === "downloaded" ? { ok: true } : { ok: false, error: "请先下载更新" },
  };
}
