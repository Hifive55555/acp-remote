#!/usr/bin/env node
// 局域网对等协同（Peer Collaboration）双向演示，零第三方依赖。
//
// 在同一个进程里启动两台“电脑”的真实 Controller：
//   A 电脑 / C 电脑：双方都开启监听与共享（双向对等，没有 owner / guest 角色）。
//   各自拥有本地工作区、会话与记录；配对后双向自动连接，并自动同步对方的目录与历史。
//
// 完整走一遍：双方各建本地会话并完成一轮本机对话 → 双方开启监听（C 可被发现，
// A 扫描发现）→ 配对码 → C 批准 → 配对即双向自动连接 → 双方互相看到对方工作区
// 与会话历史 → C 只读共享：A 不能写 C，但 C 仍可访问 A（单向只读互不影响）→
// C 改为可继续 → C 授权 A 代审批，A 在 C 的会话里发消息并远程审批 →
// 校验双方镜像与本地记录一致、记录各自归所有者 → 分别断开/恢复两个方向 →
// 取消配对（双方信任记录与共享镜像清空，本地记录保留）→ 清理。
//
// 用法：node scripts/peer-demo.mjs
// 所有 HOME/state/工作区都在系统临时目录，随机端口，不触碰真实用户数据。

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { freePort, freeUdpPort, writeMockHarness } from "../tests/helpers.mjs";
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
  console.log("ACP Remote 双向对等协同演示（A 电脑 ↔ C 电脑：双方都可监听、可被连接、可共享）");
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
  const { controller: a } = makeController("a");
  const { controller: c } = makeController("c");

  /** One side creates a local workspace conversation and completes a local turn. */
  async function createLocalConversation({ label, controller, title, prompt }) {
    const ws = mkdtempSync(join(tmpdir(), `acp-remote-peer-demo-ws-${label}-`));
    const created = await controller.createConversation({ harnessId: "mock", localWorkspace: ws, title });
    assert.equal(created.ok, true, `${label} 创建会话失败：${created.error}`);
    const sent = await controller.sendPrompt(created.id, prompt);
    assert.equal(sent.ok, true, `${label} 发送消息失败：${sent.error}`);
    // mock Harness 的 permission 场景会请求一次工具审批；本机回合由本机用户点允许。
    const pending = await waitFor(() => {
      const conv = controller.getSnapshot().conversations.find((item) => item.id === created.id);
      return conv?.pendingPermission || null;
    }, `${label} 本机回合的权限请求`);
    const allowed = await controller.replyPermission(created.id, pending.requestId, "allow_once");
    assert.equal(allowed.ok, true, `${label} 本机审批失败：${allowed.error}`);
    const conv = await waitFor(() => {
      const current = controller.getSnapshot().conversations.find((item) => item.id === created.id);
      return current && current.status === "idle" && !current.pendingPermission && current.messages.length >= 2
        ? current
        : null;
    }, `${label} 的本机回合结束`);
    return { ws, conversationId: created.id, conv };
  }

  step("0. 两台电脑各自连接本机 Host（真实 Host 进程 + mock Harness）");
  for (const [label, controller] of [
    ["A 电脑", a],
    ["C 电脑", c],
  ]) {
    const connected = await controller.connectProfile({ mode: "local" });
    assert.equal(connected.ok, true, `${label} 连接本机 Host 失败：${connected.error}`);
    const harnesses = (controller.getSnapshot().connection.info?.harnesses || []).map(
      (h) => `${h.id}(${h.available ? "可用" : "不可用"})`,
    );
    info(label, `在线（local），Harness：${harnesses.join(", ")}`);
  }

  step("1. A、C 各自建一个本地工作区会话，并先完成一轮本机对话");
  const cLocal = await createLocalConversation({
    label: "C",
    controller: c,
    title: "C 的工作区会话",
    prompt: "来自 C 的问候：先开个头",
  });
  const aLocal = await createLocalConversation({
    label: "A",
    controller: a,
    title: "A 的工作区会话",
    prompt: "来自 A 的问候：也开个头",
  });
  const cConvId = cLocal.conversationId;
  const aConvId = aLocal.conversationId;
  info("C 的工作区", `${cLocal.ws}（目录名：${basename(cLocal.ws)}）`);
  info("A 的工作区", `${aLocal.ws}（目录名：${basename(aLocal.ws)}）`);
  info("C 本机消息", `${cLocal.conv.messages.length} 条`);
  for (const line of formatMessages(cLocal.conv.messages)) console.log(`     ${line}`);
  info("A 本机消息", `${aLocal.conv.messages.length} 条`);
  for (const line of formatMessages(aLocal.conv.messages)) console.log(`     ${line}`);

  step("2. 双方都开启监听与共享：C 允许被发现且先设为只读（read），A 可继续（continue）但不被发现");
  const discoveryPort = await freeUdpPort();
  const tcpC = await freePort();
  let tcpA = await freePort();
  while (tcpA === tcpC) tcpA = await freePort();
  const cSettings = await c.setPeerSettings({
    enabled: true,
    discoverable: true,
    shareMode: "read",
    port: tcpC,
    discoveryPort,
    name: "C电脑",
  });
  assert.equal(cSettings.ok, true, `C 开启共享失败：${cSettings.error}`);
  const aSettings = await a.setPeerSettings({
    enabled: true,
    discoverable: false,
    shareMode: "continue",
    port: tcpA,
    discoveryPort,
    name: "A电脑",
  });
  assert.equal(aSettings.ok, true, `A 开启共享失败：${aSettings.error}`);
  info("C 的共享设置", "enabled=true, discoverable=true, shareMode=read, 名称=C电脑");
  info("A 的共享设置", "enabled=true, discoverable=false, shareMode=continue, 名称=A电脑");
  info(
    "监听端口",
    `C TCP ${c.getSnapshot().peerSettings.port}，A TCP ${a.getSnapshot().peerSettings.port}，UDP 发现 ${discoveryPort}`,
  );

  step("3. A 扫描附近电脑（UDP 探测 + 单播应答），发现 C 并发起配对");
  const scan = await a.scanPeers({ discoveryPort, timeoutMs: 2000 });
  assert.equal(scan.ok, true, `A 扫描失败：${scan.error}`);
  const discovered = a.getSnapshot().discoveredPeers;
  assert.ok(discovered.length > 0, "A 没有发现任何电脑（本机回环应当能收到 announce）");
  info("A 发现", `${discovered.length} 台电脑`);
  for (const entry of discovered) {
    console.log(`     - ${entry.name}（${entry.platform}）${entry.address}:${entry.port}`);
  }
  const found = discovered.find((entry) => entry.name === "C电脑") || discovered[0];
  const begin = await a.beginPeerPair({ address: found.address, port: found.port });
  assert.equal(begin.ok, true, `A 发起配对失败：${begin.error}`);
  info("A 发起配对", `pairingId=${begin.pairingId}`);
  const pending = await waitFor(() => {
    const list = c.getSnapshot().pendingPeerPairings;
    return list.find((entry) => entry.pairingId === begin.pairingId) || list[0] || null;
  }, "C 端看到 A 的配对请求");
  info("C 端收到配对请求", `来自「${pending.peerName}」`);
  info("配对码（在 C 的弹窗中显示）", pending.code);
  const approved = c.approvePeerPairing(pending.pairingId);
  assert.equal(approved.ok, true, `C 批准配对失败：${approved.error}`);
  okMark("C 已批准配对（模拟用户在 C 上点“允许”）");
  const confirmed = await a.confirmPeerPair({ pairingId: begin.pairingId, code: pending.code });
  assert.equal(confirmed.ok, true, `A 输入配对码确认失败：${confirmed.error}`);
  assert.equal(confirmed.connected, true, `配对成功但自动连接失败：${confirmed.connectError}`);
  okMark("A 用配对码确认配对", `对端名称「${confirmed.peerName}」（配对即自动连接 A→C）`);

  step("4. 配对后双向自动连接：A→C 由配对直接建立，C 看到 A 的监听地址后自动回连 C→A（无需手动点连接）");
  const linked = await waitFor(() => {
    const aPeer = a.getSnapshot().peers[0];
    const cPeer = c.getSnapshot().peers[0];
    if (!aPeer || !cPeer) return null;
    const bothUp =
      aPeer.outgoing.online &&
      aPeer.incoming.online &&
      cPeer.outgoing.online &&
      cPeer.incoming.online;
    return bothUp ? { aPeer, cPeer } : null;
  }, "双方双向自动连接");
  const cId = linked.aPeer.id; // A 记录的 C 身份（A→C 目标）
  const aId = linked.cPeer.id; // C 记录的 A 身份（C→A 目标）
  assert.equal(cId, found.peerId, "A 记录的 C 身份与发现结果不一致");
  assert.notEqual(aId, cId, "双方各自用对方的身份作为对端 id");
  info(
    "A 看到的 C",
    `outgoing.online=${linked.aPeer.outgoing.online}，incoming.online=${linked.aPeer.incoming.online}（A 访问 C / C 访问 A）`,
  );
  info(
    "C 看到的 A",
    `outgoing.online=${linked.cPeer.outgoing.online}，incoming.online=${linked.cPeer.incoming.online}（C 访问 A / A 访问 C）`,
  );
  okMark("配对后无需手动连接", "A→C 与 C→A 同时在线");

  step("5. 双方自动同步对方的共享工作区与会话历史");
  const aSharedOfC = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations.find((item) => item.id === `peer:${cId}:${cConvId}`);
    return conv && conv.shared.online && conv.messages.length >= cLocal.conv.messages.length ? conv : null;
  }, "A 同步 C 的共享会话");
  const cSharedOfA = await waitFor(() => {
    const conv = c.getSnapshot().sharedConversations.find((item) => item.id === `peer:${aId}:${aConvId}`);
    return conv && conv.shared.online && conv.messages.length >= aLocal.conv.messages.length ? conv : null;
  }, "C 同步 A 的共享会话");
  info("A 看到 C 的工作区", `${aSharedOfC.shared.workspaceName}（路径 ${aSharedOfC.shared.workspacePath}）`);
  info("C 看到 A 的工作区", `${cSharedOfA.shared.workspaceName}（路径 ${cSharedOfA.shared.workspacePath}）`);
  info("A 端 C 的共享模式", `mode=${aSharedOfC.shared.mode}，readOnly=${aSharedOfC.shared.readOnly}`);
  info(
    "C 端 A 的共享模式",
    `mode=${cSharedOfA.shared.mode}，readOnly=${cSharedOfA.shared.readOnly}，canApprove=${cSharedOfA.shared.canApprove}`,
  );
  assert.equal(
    transcriptKey(aSharedOfC.messages),
    transcriptKey(cLocal.conv.messages),
    "A 端镜像的 C 会话历史与 C 本地不一致",
  );
  assert.equal(
    transcriptKey(cSharedOfA.messages),
    transcriptKey(aLocal.conv.messages),
    "C 端镜像的 A 会话历史与 A 本地不一致",
  );
  okMark("双方自动同步了对方的共享工作区与会话历史", "无需逐个会话手动同步");

  step("6. 只读只影响 A→C 方向：A 不能写入 C 的共享会话；C→A 仍可继续（由 A 本机审批）");
  const aTry = await a.sendPrompt(aSharedOfC.id, "只读模式下这条消息不应该发出去");
  info("A 向 C 的共享会话发送", `ok=${aTry.ok}，error=${aTry.error}`);
  assert.equal(aTry.ok, false, "C 为只读时 A 的消息不应被接受");
  okMark("只读限制只挡住了 A 访问 C");

  const promptFromC = "来自 C 的问候：先访问 A 的共享会话";
  const sentFromC = await c.sendPrompt(cSharedOfA.id, promptFromC);
  assert.equal(sentFromC.ok, true, `C 向 A 的共享会话发送失败：${sentFromC.error}`);
  const cPendingOnA = await waitFor(() => {
    const conv = c.getSnapshot().sharedConversations.find((item) => item.id === cSharedOfA.id);
    return conv?.pendingPermission ? conv : null;
  }, "C 端镜像出现 A 的权限请求");
  const aLocalPending = await waitFor(() => {
    const conv = a.getSnapshot().conversations.find((item) => item.id === aConvId);
    return conv?.pendingPermission ? conv : null;
  }, "A 本机出现权限请求");
  const requestForC = aLocalPending.pendingPermission.requestId;
  assert.equal(cPendingOnA.pendingPermission.requestId, requestForC, "双方看到的权限 requestId 不一致");
  info("双方 requestId", `C 端镜像=${cPendingOnA.pendingPermission.requestId}，A 本机=${requestForC}`);
  const cPeerView = c.getSnapshot().peers[0];
  info("C 访问 A 的审批方式", `outgoing.approve=${cPeerView.outgoing.approve}（owner=由 A 确认）`);
  const deniedC = await c.replyPermission(cSharedOfA.id, requestForC, "allow_once");
  info("C 直接审批结果", `ok=${deniedC.ok}，error=${deniedC.error}`);
  assert.equal(deniedC.ok, false, "A 的策略为 owner 时 C 不应能直接审批");
  okMark("C→A 方向仍由 A 确认");
  const allowForC = aLocalPending.pendingPermission.options.find(
    (o) => o.kind === "allow_once" || o.optionId === "allow_once",
  );
  assert.ok(allowForC, "权限选项缺少 allow_once");
  const aLocalAllowed = await a.replyPermission(aConvId, requestForC, allowForC.optionId);
  assert.equal(aLocalAllowed.ok, true, `A 本机审批失败：${aLocalAllowed.error}`);
  const aLocalAfterC = await waitFor(() => {
    const conv = a.getSnapshot().conversations.find((item) => item.id === aConvId);
    return conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === promptFromC) &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
      ? conv
      : null;
  }, "A 本机回合结束");
  const cMirrorAfterC = await waitFor(() => {
    const conv = c.getSnapshot().sharedConversations.find((item) => item.id === cSharedOfA.id);
    return conv && conv.status === "idle" && !conv.running && conv.messages.length === aLocalAfterC.messages.length
      ? conv
      : null;
  }, "C 端镜像同步 A 的回合结果");
  assert.equal(
    transcriptKey(cMirrorAfterC.messages),
    transcriptKey(aLocalAfterC.messages),
    "C 端 A 会话镜像与 A 本地不一致",
  );
  okMark("C 访问 A 的方向不受只读影响", `A 本机审批后回合完成，C 端镜像与 A 本地一致（${aLocalAfterC.messages.length} 条）`);

  step("7. C 把共享模式改为「可继续」（continue），A 通过 catalog.changed 自动刷新");
  const changedC = await c.setPeerSettings({ shareMode: "continue" });
  assert.equal(changedC.ok, true, `C 修改共享模式失败：${changedC.error}`);
  const aMirrorContinue = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations.find((item) => item.id === aSharedOfC.id);
    return conv && conv.shared.mode === "continue" && conv.shared.readOnly === false && conv.blockedReason === null
      ? conv
      : null;
  }, "A 端看到 C 的共享模式变为 continue");
  okMark("A 端 C 的共享模式已更新", `mode=${aMirrorContinue.shared.mode}（readOnly=${aMirrorContinue.shared.readOnly}）`);

  step("8. C 把审批方式设为「由对方确认」（peer），只影响 A 访问 C 的方向");
  const cPeerBefore = c.getSnapshot().peers[0];
  const approveChanged = c.setPeerApprove(cPeerBefore.id, "peer");
  assert.equal(approveChanged.ok, true, `C 修改审批方式失败：${approveChanged.error}`);
  await waitFor(() => a.getSnapshot().peers[0]?.outgoing.approve === "peer", "A 端看到 C 的审批方式变为 peer");
  assert.equal(a.getSnapshot().peers[0].incoming.approve, "owner", "A 对 C 的审批策略不应改变");
  await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations.find((item) => item.id === aSharedOfC.id);
    return conv && conv.shared.canApprove === true ? conv : null;
  }, "A 端可以代 C 审批");
  assert.equal(c.getSnapshot().peers[0].outgoing.approve, "owner", "C 访问 A 的审批策略不应被 C 自己的设置改变");
  okMark("A 端已获代 C 审批权", "outgoing.approve=peer，canApprove=true；C→A 方向仍为 owner（由 A 确认）");

  step("9. A 向 C 的共享会话发消息；权限请求由 A 代为审批，回合在 C 上执行");
  const promptFromA = "你好，我是 A 电脑，请帮我看看 mock.txt";
  const sentFromA = await a.sendPrompt(aSharedOfC.id, promptFromA);
  assert.equal(sentFromA.ok, true, `A 发送消息失败：${sentFromA.error}`);
  okMark("A 发送成功", `ok=${sentFromA.ok}（异步回合，立即返回）`);
  const aPending = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations.find((item) => item.id === aSharedOfC.id);
    return conv?.pendingPermission ? conv : null;
  }, "A 端出现权限请求");
  const cLocalPending = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return conv?.pendingPermission ? conv : null;
  }, "C 端出现同一权限请求");
  const requestForA = aPending.pendingPermission.requestId;
  assert.equal(cLocalPending.pendingPermission.requestId, requestForA, "双方看到的权限 requestId 不一致");
  info(
    "工具调用",
    `${aPending.pendingPermission.toolCall?.title || "Mock tool"}（kind=${aPending.pendingPermission.toolCall?.kind || "read"}）`,
  );
  info("可选项", aPending.pendingPermission.options.map((o) => o.optionId).join(" / "));
  info("双方 requestId", `A=${aPending.pendingPermission.requestId}，C=${cLocalPending.pendingPermission.requestId}`);
  const allowForA = aPending.pendingPermission.options.find(
    (o) => o.kind === "allow_once" || o.optionId === "allow_once",
  );
  assert.ok(allowForA, "权限选项缺少 allow_once");
  const repliedByA = await a.replyPermission(aSharedOfC.id, requestForA, allowForA.optionId);
  assert.equal(repliedByA.ok, true, `A 转发审批失败：${repliedByA.error}`);
  okMark("A 转发审批成功", `optionId=${allowForA.optionId}（由 C 的 Controller 权威执行）`);
  const cLocalAfterA = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === promptFromA) &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
      ? conv
      : null;
  }, "C 端回合结束且消息齐全");
  const aMirrorAfterA = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations.find((item) => item.id === aSharedOfC.id);
    return conv && conv.status === "idle" && !conv.running && conv.messages.length === cLocalAfterA.messages.length
      ? conv
      : null;
  }, "A 端镜像同步 C 的回合结果");
  assert.equal(
    transcriptKey(aMirrorAfterA.messages),
    transcriptKey(cLocalAfterA.messages),
    "A 端 C 会话镜像与 C 本地不一致",
  );
  console.log("\n   A 端 C 会话镜像（在线镜像，不落盘）：");
  info("   状态", `${aMirrorAfterA.status}，消息 ${aMirrorAfterA.messages.length} 条`);
  for (const line of formatMessages(aMirrorAfterA.messages)) console.log(`     ${line}`);
  console.log("\n   C 端本地会话（事实来源，记录归 C）：");
  info("   状态", `${cLocalAfterA.status}，消息 ${cLocalAfterA.messages.length} 条`);
  for (const line of formatMessages(cLocalAfterA.messages)) console.log(`     ${line}`);
  okMark("双方消息一致", "角色、用户文本、assistant 块类型与文本完全相同");
  for (const [label, controller, ownConvId] of [
    ["A", a, aConvId],
    ["C", c, cConvId],
  ]) {
    const localConvs = controller.getSnapshot().conversations;
    assert.equal(localConvs.length, 1, `${label} 端本地会话应只有自己的 1 个会话`);
    assert.equal(localConvs[0].id, ownConvId);
    assert.ok(
      localConvs.every((conv) => !String(conv.id).startsWith("peer:")),
      `${label} 端本地会话列表不应包含 peer: 镜像`,
    );
  }
  info(
    "记录归属",
    `A 端本地会话 ${a.getSnapshot().conversations[0].messages.length} 条（自己的会话），C 端本地会话 ${c.getSnapshot().conversations[0].messages.length} 条；共享会话记录归各自所有者`,
  );

  step("10. 两个方向的连接互不影响：分别断开并恢复 A→C 与 C→A");
  assert.equal(a.disconnectPeer(cId).ok, true, "A 断开 A→C 失败");
  const cutOutgoing = await waitFor(() => {
    const aPeer = a.getSnapshot().peers[0];
    const cPeer = c.getSnapshot().peers[0];
    return aPeer &&
      cPeer &&
      aPeer.outgoing.online === false &&
      aPeer.outgoing.paused === true &&
      aPeer.incoming.online === true &&
      cPeer.outgoing.online === true &&
      cPeer.incoming.online === false
      ? { aPeer, cPeer }
      : null;
  }, "A 断开 A→C 后 C→A 仍在线");
  info(
    "A 断开「我访问 C」",
    `A.outgoing.online=${cutOutgoing.aPeer.outgoing.online}（paused=${cutOutgoing.aPeer.outgoing.paused}），A.incoming.online=${cutOutgoing.aPeer.incoming.online}；C.outgoing.online=${cutOutgoing.cPeer.outgoing.online}，C.incoming.online=${cutOutgoing.cPeer.incoming.online}`,
  );
  okMark("断开的只是 A→C 方向", "C→A 仍在线");
  const restoredOutgoing = await a.connectPeer(cId);
  assert.equal(restoredOutgoing.ok, true, `重新连接 A→C 失败：${restoredOutgoing.error}`);
  await waitFor(() => {
    const aPeer = a.getSnapshot().peers[0];
    const cPeer = c.getSnapshot().peers[0];
    return aPeer.outgoing.online &&
      aPeer.outgoing.paused === false &&
      aPeer.incoming.online &&
      cPeer.outgoing.online &&
      cPeer.incoming.online
      ? true
      : false;
  }, "connectPeer 恢复 A→C");
  okMark("connectPeer 已恢复 A→C 方向", `paused=false，双向在线`);

  assert.equal(a.disconnectIncomingPeer(cId).ok, true, "A 断开 C→A 失败");
  const cutIncoming = await waitFor(() => {
    const aPeer = a.getSnapshot().peers[0];
    const cPeer = c.getSnapshot().peers[0];
    return aPeer &&
      cPeer &&
      aPeer.incoming.online === false &&
      aPeer.outgoing.online === true &&
      cPeer.outgoing.online === false &&
      cPeer.outgoing.paused === true &&
      cPeer.incoming.online === true
      ? { aPeer, cPeer }
      : null;
  }, "A 断开 C→A 后 A→C 仍在线");
  info(
    "A 断开「C 访问 A」",
    `A.incoming.online=${cutIncoming.aPeer.incoming.online}，A.outgoing.online=${cutIncoming.aPeer.outgoing.online}；C.outgoing.online=${cutIncoming.cPeer.outgoing.online}（paused=${cutIncoming.cPeer.outgoing.paused}），C.incoming.online=${cutIncoming.cPeer.incoming.online}`,
  );
  okMark("断开的只是 C→A 方向", "A→C 仍在线");
  const reconnectedIncoming = await a.reconnectIncomingPeer(cId);
  assert.equal(reconnectedIncoming.ok, true, `重新建立 C→A 失败：${reconnectedIncoming.error}`);
  assert.equal(reconnectedIncoming.connected, true, "reconnectIncomingPeer 应让对端回连成功");
  await waitFor(() => {
    const aPeer = a.getSnapshot().peers[0];
    const cPeer = c.getSnapshot().peers[0];
    return aPeer.incoming.online &&
      aPeer.outgoing.online &&
      cPeer.outgoing.online &&
      cPeer.outgoing.paused === false &&
      cPeer.incoming.online
      ? true
      : false;
  }, "reconnectIncomingPeer 恢复 C→A");
  okMark("reconnectIncomingPeer 已恢复双向", `connected=${reconnectedIncoming.connected}（对端自动回连暂停已解除）`);

  step("11. A 取消配对：双方对端记录与共享镜像都清空，各自本地记录保留");
  const aUnpair = a.unpairPeer(cId);
  assert.equal(aUnpair.ok, true, "A 取消配对失败");
  await waitFor(
    () => a.getSnapshot().peers.length === 0 && a.getSnapshot().sharedConversations.length === 0,
    "A 端清理完成",
  );
  await waitFor(
    () => c.getSnapshot().peers.length === 0 && c.getSnapshot().sharedConversations.length === 0,
    "C 端收到 peer.revoked 并清理完成",
  );
  info("A 取消配对后", `peers=${a.getSnapshot().peers.length}，sharedConversations=${a.getSnapshot().sharedConversations.length}`);
  info("C 收到 peer.revoked 后", `peers=${c.getSnapshot().peers.length}，sharedConversations=${c.getSnapshot().sharedConversations.length}`);
  assert.equal(a.getSnapshot().peerSettings.enabled, true, "取消配对不应关闭 A 的监听");
  assert.equal(c.getSnapshot().peerSettings.enabled, true, "取消配对不应关闭 C 的监听");
  const aLocalFinal = a.getSnapshot().conversations;
  const cLocalFinal = c.getSnapshot().conversations;
  assert.equal(aLocalFinal.length, 1, "A 端应保留自己的本地会话");
  assert.equal(cLocalFinal.length, 1, "C 端应保留自己的本地会话");
  assert.ok(aLocalFinal[0].messages.length >= 4, "A 端本地历史消息应保留");
  assert.ok(cLocalFinal[0].messages.length >= 4, "C 端本地历史消息应保留");
  okMark(
    "双方对端记录与共享镜像已清空",
    `A 本地会话 ${aLocalFinal[0].messages.length} 条、C 本地会话 ${cLocalFinal[0].messages.length} 条（记录保留在各自电脑）`,
  );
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
