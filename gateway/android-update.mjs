import { createHash } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { join } from "node:path";

const base = "https://api.hi55555.cn/dl/acp-remote/beta/";
const apk = "ACP-Remote-Android.apk";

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

export function androidUpdates(dir, currentVersion, notify, request = fetch) {
  const state = { platform: "android", supported: true, status: "idle", currentVersion };
  let expected;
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
  return {
    "app:updateState": () => state,
    async "app:updateCheck"() {
      if (["checking", "downloading"].includes(state.status)) return { ok: false, error: "正在更新" };
      publish({ status: "checking", error: null, availableVersion: null, percent: null });
      try {
        const manifest = await metadata("latest.yml");
        const version = /^version:\s*["']?([^"'\s]+)/m.exec(manifest)?.[1];
        const available = newerVersion(version, currentVersion);
        if (available) {
          const sums = await metadata("SHA256SUMS.txt");
          expected = /^([a-f0-9]{64})\s+\*?(?:dist\/)?ACP-Remote-Android\.apk\s*$/im.exec(sums)?.[1].toLowerCase();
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
      publish({ status: "downloading", error: null, percent: 0, transferred: 0 });
      const abort = new AbortController();
      let timer;
      const reset = () => {
        clearTimeout(timer);
        timer = setTimeout(() => abort.abort(), 15000);
      };
      try {
        reset();
        const response = await request(base + apk, { redirect: "error", signal: abort.signal });
        if (!response.ok) throw Error("下载失败 HTTP " + response.status);
        const total = Number(response.headers.get("content-length")) || null;
        const hash = createHash("sha256");
        let transferred = 0, last = 0;
        const file = await open(temp, "w", 0o600);
        try {
          for await (const chunk of response.body) {
            reset();
            transferred += chunk.length;
            if (transferred > 256 * 1024 * 1024) throw Error("安装包过大");
            hash.update(chunk);
            await file.writeFile(chunk);
            if (Date.now() - last > 200) {
              last = Date.now();
              publish({ transferred, total, percent: total ? 100 * transferred / total : 0 });
            }
          }
        } finally {
          await file.close();
        }
        if (hash.digest("hex") !== expected) throw Error("安装包校验失败，请重新检查更新");
        await rename(temp, target);
        publish({ status: "downloaded", transferred, total: transferred, percent: 100 });
        return { ok: true };
      } catch (e) {
        await rm(temp, { force: true }).catch(() => {});
        publish({ status: "available", error: e.message });
        return { ok: false, error: e.message };
      } finally {
        clearTimeout(timer);
        abort.abort();
      }
    },
    "app:updateInstall": () => state.status === "downloaded" ? { ok: true } : { ok: false, error: "请先下载更新" },
  };
}
