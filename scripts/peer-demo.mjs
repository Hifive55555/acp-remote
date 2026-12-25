#!/usr/bin/env node
// 局域网对等协同（Peer Collaboration）手动演示，零第三方依赖。
//
// 在同一个进程里启动两台“电脑”的真实 Controller：
//   C 电脑（所有者 / 主人）：运行真实的本地 Host + mock Harness，共享工作区与会话。
//   A 电脑（客人）：不落盘保存会话，只做在线镜像；经加密 TCP 请求转发给 C。
//
// 完整走一遍：发现 → 配对码 → C 批准 → 连接 → 只读共享 → 改为可继续 →
// A 发消息 → 工具审批默认由 C 确认 → C 改为由 A 确认 → A 转发审批 →
// 双方消息一致（记录归 C）→ 断开 → 取消配对 → 清理。
//
// 用法：node scripts/peer-demo.mjs
// 所有 HOME/state/工作区都在系统临时目录，随机端口，不触碰真实用户数据。

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { freePort, writeMockHarness } from "../tests/helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const hostScriptPath = fileURLToPath(new URL("../host/host.mjs", import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, label, { timeoutMs = 25000, intervalMs = 80 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${label}`);
}

function step(title) {
  console.log(`\n── ${title} ──`);
}

function info(label, value) {
  console.log(`   ${label}：${value}`);
}

function okMark(label, value = "成功") {
  console.log(`   ✔ ${label}：${value}`);
}

function formatMessages(messages) {
  const lines = [];
  for (const message of messages) {
    if (message.role === "user") {
      lines.push(`user: ${message.text}`);
      continue;
    }
    if (message.role === "assistant") {
      const blocks = message.blocks || [];
      const types = blocks.map((block) => block.type).join(",") || "（空）";
      const text = blocks
        .filter((block) => block.type === "text")
        .map((block) => block.text || "")
        .join("");
      lines.push(`assistant [${types}]: ${text}`);
      continue;
    }
    lines.push(`${message.role}: ${message.text || ""}`);
  }
  return lines;
}

function transcriptKey(messages) {
  return messages
    .map((message) => {
      if (message.role === "user") return `user|${message.text}`;
      if (message.role === "assistant") {
        const types = (message.blocks || []).map((block) => block.type).join(",");
        const text = (message.blocks || [])
          .filter((block) => block.type === "text")
          .map((block) => block.text || "")
          .join("");
        return `assistant|${types}|${text}`;
      }
      return `${message.role}|${message.text || ""}`;
    })
    .join("\n");
}

const previousHome = process.env.HOME;
const previousUserProfile = process.env.USERPROFILE;
const demoHome = mkdtempSync(join(tmpdir(), "acp-remote-peer-demo-home-"));
const controllers = [];
let exitCode = 0;

try {
  console.log("ACP Remote 对等协同演示（C 电脑 = 所有者，A 电脑 = 客人）");
  console.log("临时 HOME 与状态目录都在系统临时目录，使用随机端口。");

  process.env.HOME = demoHome;
  process.env.USERPROFILE = demoHome;
  writeMockHarness(demoHome, { scenario: "permission" });

  const makeController = (name) => {
    const dir = mkdtempSync(join(tmpdir(), `acp-remote-peer-demo-${name}-`));
    const controller = new Controller({
      statePath: join(dir, "state.json"),
      hostScriptPath,
    });
    controller.load();
    controllers.push(controller);
    return { controller, dir };
  };
  const { controller: c } = makeController("c");
  const { controller: a } = makeController("a");

  step("0. 两台电脑各自连接本机 Host（真实 Host 进程 + mock Harness）");
  for (const [label, controller] of [
    ["C 电脑", c],
    ["A 电脑", a],
  ]) {
    const connected = await controller.connectProfile({ mode: "local" });
    if (!connected.ok) throw new Error(`${label} 连接本机 Host 失败：${connected.error}`);
    const snapshot = controller.getSnapshot();
    const harnesses = (snapshot.connection.info?.harnesses || []).map((h) => `${h.id}(${h.available ? "可用" : "不可用"})`);
    info(label, `在线（local），Harness：${harnesses.join(", ")}`);
  }

  step("1. C 在自己的电脑上建一个工作区和会话，先完成一轮本机对话");
  const wsC = mkdtempSync(join(tmpdir(), "acp-remote-peer-demo-wsC-"));
  const created = await c.createConversation({
    harnessId: "mock",
    localWorkspace: wsC,
    title: "C 的工作区会话",
  });
  if (!created.ok) throw new Error(`C 创建会话失败：${created.error}`);
  const cConvId = created.id;
  info("工作区", `${wsC}（目录名：${basename(wsC)}）`);
  info("会话", `${cConvId}「C 的工作区会话」`);

  const sentOnC = await c.sendPrompt(cConvId, "来自 C 的问候：先开个头");
  if (!sentOnC.ok) throw new Error(`C 发送消息失败：${sentOnC.error}`);
  // mock Harness 的 permission 场景会请求一次工具审批；所有者在自己的界面里点允许。
  const cPendingOnC = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return conv?.pendingPermission ? conv.pendingPermission : null;
  }, "C 本机回合的权限请求");
  info("C 本机权限请求", `工具 ${cPendingOnC.toolCall?.title || cPendingOnC.toolCall?.kind || "mock"}，选项 ${cPendingOnC.options.map((o) => o.optionId).join(" / ")}`);
  const cAllowed = await c.replyPermission(cConvId, cPendingOnC.requestId, "allow_once");
  if (!cAllowed.ok) throw new Error(`C 本机审批失败：${cAllowed.error}`);
  okMark("C 在本机批准 allow_once");

  const cAfterFirstTurn = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return conv && conv.status === "idle" && !conv.pendingPermission ? conv : null;
  }, "C 的本机回合结束");
  info("C 本机消息", `${cAfterFirstTurn.messages.length} 条`);
  for (const line of formatMessages(cAfterFirstTurn.messages)) console.log(`     ${line}`);

  step("2. C 开启共享并允许被发现（先设为只读 read）");
  const discoveryPort = await freePort();
  const tcpPort = await freePort();
  const settings = await c.setPeerSettings({
    enabled: true,
    discoverable: true,
    shareMode: "read",
    port: tcpPort,
    discoveryPort,
    name: "C电脑",
  });
  if (!settings.ok) throw new Error(`C 开启共享失败：${settings.error}`);
  info("C 的共享设置", `enabled=true, discoverable=true, shareMode=read, 名称=C电脑`);
  info("监听端口", `TCP ${tcpPort}，UDP 发现 ${discoveryPort}`);

  step("3. A 在局域网里扫描附近电脑（UDP 探测 + 单播应答）");
  const scan = await a.scanPeers({ discoveryPort, timeoutMs: 2000 });
  if (!scan.ok) throw new Error(`A 扫描失败：${scan.error}`);
  const discovered = a.getSnapshot().discoveredPeers;
  if (!discovered.length) throw new Error("A 没有发现任何电脑（本机回环应当能收到 announce）");
  info("A 发现", `${discovered.length} 台电脑`);
  for (const entry of discovered) {
    console.log(`     - ${entry.name}（${entry.platform}）${entry.address}:${entry.port}`);
  }
  const found = discovered.find((entry) => entry.name === "C电脑") || discovered[0];

  step("4. A 发起配对请求，C 端出现 6 位配对码并批准");
  const begin = await a.beginPeerPair({ address: found.address, port: found.port });
  if (!begin.ok) throw new Error(`A 发起配对失败：${begin.error}`);
  info("A 发起配对", `pairingId=${begin.pairingId}`);
  const pending = await waitFor(() => {
    const list = c.getSnapshot().pendingPeerPairings;
    return list.find((entry) => entry.pairingId === begin.pairingId) || list[0] || null;
  }, "C 端看到 A 的配对请求");
  info("C 端收到配对请求", `来自「${pending.peerName}」`);
  info("配对码（在 C 的弹窗中显示）", pending.code);
  const approved = c.approvePeerPairing(pending.pairingId);
  if (!approved.ok) throw new Error(`C 批准配对失败：${approved.error}`);
  okMark("C 已批准配对（模拟用户在 C 上点“允许”）");

  const confirmed = await a.confirmPeerPair({ pairingId: begin.pairingId, code: pending.code });
  if (!confirmed.ok) throw new Error(`A 输入配对码确认失败：${confirmed.error}`);
  okMark("A 用配对码确认配对", `对端名称「${confirmed.peerName}」`);

  step("5. A 连接 C，拉取共享工作区和会话历史");
  const connected = await a.connectPeer(found.peerId);
  if (!connected.ok) throw new Error(`A 连接 C 失败：${connected.error}`);
  okMark("A 已连接 C");
  const aPeer = a.getSnapshot().peers[0];
  info("A 看到的对端", `${aPeer.name}（role=${aPeer.role}，online=${aPeer.online}，默认审批方式=${aPeer.approve}）`);

  const sharedRead = await waitFor(() => {
    const list = a.getSnapshot().sharedConversations;
    return list.length && list[0].messages.length >= cAfterFirstTurn.messages.length ? list[0] : null;
  }, "A 拉取到共享会话历史");
  info("共享工作区", `${sharedRead.shared.workspaceName}（路径 ${sharedRead.shared.workspacePath}）`);
  info("共享会话", `「${sharedRead.title}」（id=${sharedRead.id}）`);
  info("共享模式", `${sharedRead.shared.mode}（readOnly=${sharedRead.shared.readOnly}，online=${sharedRead.shared.online}）`);
  info("已拉取历史消息", `${sharedRead.messages.length} 条`);
  for (const line of formatMessages(sharedRead.messages)) console.log(`     ${line}`);
  console.log(`   提示：${sharedRead.blockedReason}`);

  step("6. 只读模式下 A 尝试发消息 → 被拒绝");
  const readOnlyAttempt = await a.sendPrompt(sharedRead.id, "只读模式下这条消息不应该发出去");
  info("A 发送结果", `ok=${readOnlyAttempt.ok}，error=${readOnlyAttempt.error}`);
  if (readOnlyAttempt.ok) throw new Error("只读模式下 A 的消息不应被接受");
  okMark("只读限制生效");

  step("7. C 把共享模式改为「可继续」（continue），A 通过 catalog.changed 自动刷新");
  const changed = await c.setPeerSettings({ shareMode: "continue" });
  if (!changed.ok) throw new Error(`C 修改共享模式失败：${changed.error}`);
  const sharedContinue = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv && conv.shared.mode === "continue" && conv.shared.readOnly === false ? conv : null;
  }, "A 端看到共享模式变为 continue");
  okMark("A 端共享模式已更新", `mode=${sharedContinue.shared.mode}（readOnly=${sharedContinue.shared.readOnly}）`);

  step("8. A 向共享会话发消息（立即返回，回合在 C 上执行）");
  const promptText = "你好，我是 A 电脑，请帮我看看 mock.txt";
  const sentFromA = await a.sendPrompt(sharedContinue.id, promptText);
  if (!sentFromA.ok) throw new Error(`A 发送消息失败：${sentFromA.error}`);
  okMark("A 发送成功", `ok=${sentFromA.ok}（异步回合，立即返回）`);
  info("A 端即时状态", a.getSnapshot().sharedConversations[0].status);

  step("9. 回合在 C 上触发工具审批请求；默认由 C 确认，A 不能直接审批");
  const aPending = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv?.pendingPermission ? conv : null;
  }, "A 端出现权限请求");
  const cPending = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return conv?.pendingPermission ? conv : null;
  }, "C 端出现同一权限请求");
  const requestId = aPending.pendingPermission.requestId;
  info("工具调用", `${aPending.pendingPermission.toolCall?.title || "Mock tool"}（kind=${aPending.pendingPermission.toolCall?.kind || "read"}）`);
  info("可选项", aPending.pendingPermission.options.map((o) => o.optionId).join(" / "));
  info("双方 requestId", `A=${requestId}，C=${cPending.pendingPermission.requestId}（一致：${requestId === cPending.pendingPermission.requestId}）`);
  info("C 端会话状态", "等待审批（pendingPermission 已出现）");

  const denied = await a.replyPermission(sharedContinue.id, requestId, "allow_once");
  info("A 直接审批结果", `ok=${denied.ok}，error=${denied.error}`);
  if (denied.ok) throw new Error("默认审批方式为 owner 时 A 不应能直接审批");
  okMark("默认由 C 确认生效");

  step("10. C 把审批方式改为「由对方确认」（peer），A 刷新后转发审批");
  const cPeer = c.getSnapshot().peers[0];
  const approveChanged = c.setPeerApprove(cPeer.id, "peer");
  if (!approveChanged.ok) throw new Error(`C 修改审批方式失败：${approveChanged.error}`);
  await waitFor(() => a.getSnapshot().peers[0]?.approve === "peer", "A 端看到审批方式变为 peer");
  const canApprove = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv && conv.shared.canApprove === true ? conv : null;
  }, "A 端可以审批");
  okMark("A 端审批方式已更新", `approve=peer，canApprove=true`);
  const allowOption = canApprove.pendingPermission.options.find(
    (o) => o.kind === "allow_once" || o.optionId === "allow_once",
  );
  const replied = await a.replyPermission(sharedContinue.id, requestId, allowOption.optionId);
  if (!replied.ok) throw new Error(`A 转发审批失败：${replied.error}`);
  okMark("A 转发审批成功", `optionId=${allowOption.optionId}（由 C 的 Controller 权威执行）`);

  step("11. 等待回合结束，核对 A 端镜像与 C 端本地记录");
  const aIdle = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === promptText) &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
      ? conv
      : null;
  }, "A 端回合结束且消息齐全");
  const cIdle = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === promptText) &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
      ? conv
      : null;
  }, "C 端回合结束且消息齐全");

  console.log("\n   A 端共享会话（在线镜像，不落盘）：");
  info("   状态", `${aIdle.status}，消息 ${aIdle.messages.length} 条`);
  for (const line of formatMessages(aIdle.messages)) console.log(`     ${line}`);
  console.log("\n   C 端本地会话（事实来源，记录归 C）：");
  info("   状态", `${cIdle.status}，消息 ${cIdle.messages.length} 条`);
  for (const line of formatMessages(cIdle.messages)) console.log(`     ${line}`);

  if (transcriptKey(aIdle.messages) !== transcriptKey(cIdle.messages)) {
    throw new Error("A 端镜像消息与 C 端本地消息不一致");
  }
  okMark("双方消息一致（角色、用户文本、assistant 块类型与文本完全相同）");
  const aLocalConversations = a.getSnapshot().conversations;
  if (aLocalConversations.length !== 0) throw new Error("A 端不应持有本地会话记录");
  info("记录归属", `A 端本地会话列表为空（${aLocalConversations.length} 条），共享会话记录只在 C 的 state.json 里`);
  okMark("记录归所有者 C");

  step("12. 断开连接：A 只能查看已缓存历史，不能继续发送");
  const disconnected = a.disconnectPeer(found.peerId);
  if (!disconnected.ok) throw new Error(`A 断开连接失败：${disconnected.error}`);
  const offline = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv && conv.shared.online === false && conv.blockedReason ? conv : null;
  }, "A 端共享会话变为离线");
  info("A 端共享会话", `online=${offline.shared.online}，readOnly=${offline.shared.readOnly}，缓存消息=${offline.messages.length} 条`);
  info("提示", offline.blockedReason);
  const offlineAttempt = await a.sendPrompt(offline.id, "断开后这条消息不应该发出去");
  info("A 离线发送结果", `ok=${offlineAttempt.ok}，error=${offlineAttempt.error}`);
  if (offlineAttempt.ok) throw new Error("断开连接后 A 不应还能发送消息");
  okMark("离线保护生效（缓存历史仍可查看）");

  step("13. 取消配对：双方清理对端记录与会话镜像");
  const cPeerId = c.getSnapshot().peers[0]?.id;
  const aUnpair = a.unpairPeer(found.peerId);
  if (!aUnpair.ok) throw new Error("A 取消配对失败");
  info("A 取消配对后", `peers=${a.getSnapshot().peers.length}，sharedConversations=${a.getSnapshot().sharedConversations.length}`);
  if (a.getSnapshot().peers.length !== 0 || a.getSnapshot().sharedConversations.length !== 0) {
    throw new Error("A 取消配对后仍有残留");
  }
  const cUnpair = c.unpairPeer(cPeerId);
  if (!cUnpair.ok) throw new Error("C 取消配对失败");
  info("C 取消配对后", `peers=${c.getSnapshot().peers.length}，sharedConversations=${c.getSnapshot().sharedConversations.length}`);
  if (c.getSnapshot().peers.length !== 0) throw new Error("C 取消配对后仍有残留");
  okMark("双方对端记录与共享镜像已清空");
  info("C 端会话仍在", `C 的本地会话 ${c.getSnapshot().conversations.length} 条，历史消息 ${c.getSnapshot().conversations[0].messages.length} 条（记录保留在所有者）`);
} catch (error) {
  exitCode = 1;
  console.error(`\n✖ 演示失败：${error?.stack || error}`);
} finally {
  for (const controller of controllers) {
    try {
      controller.dispose();
    } catch {
      /* ignore */
    }
  }
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = previousUserProfile;
  await sleep(200);
}

if (exitCode === 0) console.log("\n演示完成");
process.exit(exitCode);
