#!/usr/bin/env node
// ACP Remote host agent. Runs on the remote server (invoked over SSH) and
// speaks newline-delimited JSON-RPC on stdio with the desktop client.
//
// It owns remote harness processes (ACP agents such as DSH), exposes the
// harness instances installed on this server, and proxies ACP session events,
// approval requests and form questions (ACP elicitation) back to the client.
// Each ACP session also gets a
// localhost MCP endpoint ("acp_remote") whose tools run on the user's own
// computer (the desktop client) over the same stdio channel. When files live
// on A while the harness runs on B, B mounts A's workspace via sshfs through
// the reverse tunnel opened by the client's SSH connection.
//
// Zero dependencies. Node.js >= 18.

import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  mkdir as mkdirAsync,
  open as openAsync,
  readFile as readFileAsync,
  readdir as readdirAsync,
  realpath as realpathAsync,
  stat as statAsync,
} from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, hostname, tmpdir } from "node:os";
import {
  basename,
  dirname,
  extname,
  join,
  isAbsolute,
  posix as pathPosix,
  relative,
  resolve,
  sep,
  win32 as pathWin32,
} from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Inline i18n. This file is uploaded and executed as a standalone script on
// remote servers, so it cannot import the client's locale/i18n modules. The
// rules mirror electron/lib/locale.mjs: any Chinese base language maps to
// Simplified Chinese, any English base language maps to English, and anything
// else falls back to English. ACP_REMOTE_LOCALE (set by the client per
// connection) wins over the Intl system locale. English is the source language
// and the fallback; the dictionary maps the English keys back to the original
// Chinese copy.
// ---------------------------------------------------------------------------

function matchHostLocale(tag) {
  if (typeof tag !== "string") return null;
  const normalized = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) return null;
  const base = normalized.split("-")[0];
  if (base === "zh") return "zh-CN";
  if (base === "en") return "en";
  return null;
}

function resolveHostLocale() {
  const override = matchHostLocale(process.env.ACP_REMOTE_LOCALE);
  if (override) return override;
  let systemLanguage = null;
  try {
    systemLanguage = Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    /* use the fallback */
  }
  return matchHostLocale(systemLanguage) || "en";
}

// Resolve once at startup, before any t() call can run.
let hostLocale = resolveHostLocale();

// Keys are the English source strings; values are the original Chinese copy.
const ZH_CN = {
  "Plugin harness registry exceeds {max} entries; ignored the remaining {ignored}":
    "插件 Harness 注册表超过 {max} 项，已忽略其余 {ignored} 项",
  "Failed to parse the plugin harness registry {file}: {error}": "无法解析插件 Harness 注册表 {file}: {error}",
  "Invalid plugin harness registry entry (pluginId), skipped": "插件 Harness 注册表项无效（pluginId），已跳过",
  "Plugin {pluginId} has an invalid harness entry, skipped": "插件 {pluginId} 的 Harness 项无效，已跳过",
  "Plugin {pluginId} has an invalid harness id/kind, skipped": "插件 {pluginId} 的 Harness id/kind 无效，已跳过",
  "Plugin {pluginId} harness {id} (kind={kind}) conflicts with an existing harness, skipped":
    "插件 {pluginId} 的 Harness {id}（kind={kind}）与已有 Harness 冲突，已跳过",
  "Plugin {pluginId} harness {id} has an invalid adapter entry path, skipped":
    "插件 {pluginId} 的 Harness {id} 适配器入口路径无效，已跳过",
  "Plugin {pluginId} harness {id} is missing adapter entry file {entry}, skipped":
    "插件 {pluginId} 的 Harness {id} 缺少适配器入口文件 {entry}，已跳过",
  "Plugin {pluginId} harness {id} is missing a command, skipped": "插件 {pluginId} 的 Harness {id} 缺少命令，已跳过",
  "Command not found: {command}": "未找到命令 {command}",
  "Command not found in {environment}: {command}": "在 {environment} 中未找到命令 {command}",
  "ACP Remote managed tools": "ACP Remote 托管环境",
  "Host PATH or ACP Remote managed tools": "Host PATH 或 ACP Remote 托管环境",
  "harness {id} environment must be auto, system, or managed":
    "Harness {id} 的 environment 必须是 auto、system 或 managed",
  "Command is a directory, not an executable: {command}": "命令是目录，不是可执行文件：{command}",
  "Command is not executable (missing execute permission): {command}":
    "命令没有执行权限：{command}",

  "{label} must be an array of strings": "{label} 必须是字符串数组",
  "{label} must contain at most {max} items": "{label} 最多 {max} 项",
  "Each entry of {label} must be a string": "{label} 的每一项必须是字符串",
  "Each entry of {label} must be at most {max} characters": "{label} 的每一项不能超过 {max} 个字符",
  "{label} must be an object": "{label} 必须是对象",
  "{label} contains an invalid environment variable name {key}": "{label} 包含无效的环境变量名 {key}",
  "The value of {label}.{key} must be a string, number, or boolean":
    "{label}.{key} 的值必须是字符串、数字或布尔值",
  "harness.secrets.{name} must be a valid secret name": "harness.secrets.{name} 必须是有效的密钥名",
  "harness.adapter.entry must be a safe relative path": "harness.adapter.entry 必须是安全的相对路径",
  "harness.adapter.files must be an array of paths": "harness.adapter.files 必须是路径数组",
  "harness.adapter.files contains an invalid path {path}": "harness.adapter.files 包含无效路径 {path}",
  "An adapter harness must provide files": "adapter Harness 必须提供 files",
  "files must be an array": "files 必须是数组",
  "files must contain at most {max} files": "files 最多 {max} 个文件",
  "Each entry of files must be an object": "files 的每一项必须是对象",
  "files contains an invalid path {path}": "files 包含无效路径 {path}",
  "files contains a duplicate path {path}": "files 包含重复路径 {path}",
  "The content of file {path} must be a string": "文件 {path} 的 content 必须是字符串",
  "Invalid sha256 for file {path}": "文件 {path} 的 sha256 无效",
  "File {path} exceeds the per-file limit of {max} bytes": "文件 {path} 超过单文件上限 {max} 字节",
  "Harness files exceed the total size limit of {max} bytes": "Harness 文件总大小超过上限 {max} 字节",
  "The sha256 of file {path} does not match its content": "文件 {path} 的 sha256 与内容不一致",
  "harness.adapter.entry must appear in files: {entry}": "harness.adapter.entry 必须出现在 files 中: {entry}",
  "{path} from harness.adapter.files is not provided in files":
    "harness.adapter.files 中的 {path} 未在 files 中提供",
  "harnesses[{index}].harness must be an object": "harnesses[{index}].harness 必须是对象",
  "harnesses[{index}].harness.id is invalid": "harnesses[{index}].harness.id 无效",
  "harnesses[{index}].harness.kind is invalid": "harnesses[{index}].harness.kind 无效",
  "harness {id} name must be a non-empty string of at most {max} characters":
    "harness {id} 的 name 必须是非空字符串且不超过 {max} 个字符",
  "harness {id} description must be a string": "harness {id} 的 description 必须是字符串",
  "harness {id} supportsOnlyA must be a boolean": "harness {id} 的 supportsOnlyA 必须是布尔值",
  "harness {id} creatable must be a boolean": "harness {id} 的 creatable 必须是布尔值",
  "harness {id} {field}": "harness {id} 的 {field}",
  "harness {id} version must be a valid string": "harness {id} 的 version 必须是有效字符串",
  "harness {id} declares supportsOnlyA=true and must provide non-empty onlyA.args or onlyA.env":
    "harness {id} 声明 supportsOnlyA=true 时必须提供非空的 onlyA.args 或 onlyA.env",
  "adapter harness {id} cannot also provide command": "adapter Harness {id} 不能同时提供 command",
  "harness {id} command must be a non-empty string": "harness {id} 的 command 必须是非空字符串",
  "harness {id} pluginConnectionId is invalid": "harness {id} 的 pluginConnectionId 无效",
  "Missing harnesses array": "缺少 harnesses 数组",
  "harnesses must be an array": "harnesses 必须是数组",
  "Too many plugin harnesses: the limit is {max}": "插件 Harness 数量超过上限 {max}",
  "harnesses[{index}] must be an object": "harnesses[{index}] 必须是对象",
  "harnesses[{index}].pluginId is invalid": "harnesses[{index}].pluginId 无效",
  "harnesses[{index}].pluginVersion is invalid": "harnesses[{index}].pluginVersion 无效",
  "Duplicate harness id: {id}": "harness id 重复: {id}",
  "Duplicate harness kind: {kind}": "harness kind 重复: {kind}",
  "Failed to deploy plugin harnesses: {error}": "部署插件 Harness 失败: {error}",
  "harness.install params must be an object": "harness.install 的 params 必须是对象",
  "harness.install pluginId is invalid": "harness.install 的 pluginId 无效",
  "harness.install harnessId is invalid": "harness.install 的 harnessId 无效",
  "harness.install.packages must contain between {min} and {max} items":
    "harness.install.packages 必须包含 {min} 到 {max} 项",
  "harness.install.packages contains an invalid package spec: {spec}":
    "harness.install.packages 包含无效的包名: {spec}",
  "harness.install command is invalid or too long": "harness.install 的安装命令无效或过长",
  "harness.install requires packages or an installer command": "harness.install 必须提供包或安装命令",
  "harness.install minNodeVersion is invalid": "harness.install 的 minNodeVersion 无效",
  "harness.auth params must be an object": "harness.auth 的 params 必须是对象",
  "harness.auth pluginId is invalid": "harness.auth 的 pluginId 无效",
  "harness.auth harnessId is invalid": "harness.auth 的 harnessId 无效",
  "harness.auth methodId is invalid": "harness.auth 的 methodId 无效",
  "harness.auth profileId is invalid": "harness.auth 的 profileId 无效",
  "harness.auth loginId is invalid": "harness.auth 的 loginId 无效",
  "credentialRef is invalid": "credentialRef 无效",
  "Sign-in command is invalid or too long": "登录命令无效或过长",
  "Sign-in command arguments must be an array of strings": "登录命令参数必须是字符串数组",
  "Each sign-in argument must be a string of at most {max} characters":
    "每个登录命令参数必须是长度不超过 {max} 个字符的字符串",
  "Each sign-in argument must not contain NUL, CR, or LF characters":
    "每个登录命令参数都不能包含 NUL、CR 或 LF 字符",
  "Sign-in command not found on the Host: {command}": "Host 上找不到登录命令：{command}",
  "Too many sign-in jobs are already running; wait for one to finish or cancel it":
    "正在运行的登录任务过多，请等待一个完成或取消它",
  "Failed to start sign-in command: {error}": "无法启动登录命令：{error}",
  "Sign-in timed out": "登录超时",
  "Sign-in command was terminated": "登录命令已终止",
  "Sign-in command exited with code {code}": "登录命令退出，退出码为 {code}",
  "Sign-in job is not running": "登录任务未在运行",
  "Enter the verification code or confirmation text": "请输入验证码或确认文本",
  "Sign-in input is invalid": "登录输入无效",
  "Sign-in stdin is invalid": "登录标准输入无效",
  "Sign-in timeout is invalid": "登录超时时间无效",
  "harnesses[{index}].minNodeVersion is invalid": "harnesses[{index}].minNodeVersion 无效",
  "harness {id} minNodeVersion is invalid": "harness {id} 的 minNodeVersion 无效",
  "npm is not available on this Host; install Node.js/npm first":
    "Host 上没有可用的 npm，请先安装 Node.js/npm",
  "npm is not available on this Host and the ACP Remote managed runtime could not be prepared":
    "Host 上没有可用的 Node.js/npm，且 ACP Remote 托管运行时无法准备，请先安装 Node.js/npm",
  "ACP Remote does not provide a Node.js runtime for this platform":
    "ACP Remote 尚未为此平台提供 Node.js 运行时",
  "Failed to download the ACP Remote Node.js runtime: {error}":
    "下载 ACP Remote Node.js 运行时失败：{error}",
  "Failed to unpack the ACP Remote Node.js runtime: {error}":
    "解压 ACP Remote Node.js 运行时失败：{error}",
  "System Node.js/npm was not found on the Host": "Host 上未找到系统 Node.js/npm",
  "System Node.js runtime {version} is not supported": "系统 Node.js 运行时 {version} 不受支持",
  "System Node.js runtime {version} does not satisfy the required Node.js {minimum}":
    "系统 Node.js 运行时 {version} 不满足所需的 Node.js {minimum}",
  "ACP Remote managed Node.js runtime {version} does not satisfy the required Node.js {minimum}":
    "ACP Remote 托管 Node.js 运行时 {version} 不满足所需的 Node.js {minimum}",
  "ACP Remote managed Node.js runtime is not available on this Host":
    "此 Host 上无法使用 ACP Remote 托管 Node.js 运行时",
  "System Node.js runtime is not available for this Harness": "此 Harness 没有可用的系统 Node.js 运行时",
  "The system Node.js / Electron runtime is not compatible with this Harness CLI. ACP Remote's managed Node.js runtime is required; open Harness settings and run Check health or Recheck.":
    "系统 Node.js / Electron 运行时与该 Harness CLI 不兼容。需要使用 ACP Remote 托管 Node.js 运行时；请打开 Harness 设置并运行“检查健康状态”或“重新检测”。",
  "The Harness ACP bridge failed to activate: {detail}. Update or reinstall the Harness plugin, then try again.":
    "Harness ACP 桥接入口未能激活：{detail}。请更新或重新安装 Harness 插件后重试。",
  "Harness unavailable: {reason}": "Harness 不可用：{reason}",
  "Failed to run npm ({command}): {error}": "无法运行 npm（{command}）: {error}",
  "npm install timed out after {seconds} seconds": "npm install 在 {seconds} 秒后超时",
  "npm install exited with code {code}": "npm install 退出码为 {code}",
  "npm install was terminated by signal {signal}": "npm install 被信号 {signal} 终止",
  "Failed to install Harness packages into {dir}: {detail}": "安装 Harness 依赖到 {dir} 失败: {detail}",
  "Failed to install Harness components into {dir}: {detail}": "安装 Harness 组件到 {dir} 失败: {detail}",
  "Harness installer timed out after {seconds} seconds": "Harness 安装器在 {seconds} 秒后超时",
  "Harness installer was terminated by signal {signal}": "Harness 安装器被信号 {signal} 终止",
  "Harness installer exited with code {code}": "Harness 安装器退出码为 {code}",

  "Mount point must be an absolute path": "挂载点必须是绝对路径",
  "Mount point must be inside ~/.acp-remote/workspaces": "挂载点必须位于 ~/.acp-remote/workspaces 内",
  "Mount point already has a mount that cannot be unmounted: {mountPoint}":
    "挂载点已有无法卸载的挂载: {mountPoint}",
  "Failed to mount computer A's workspace: {detail}": "挂载电脑 A 的工作区失败: {detail}",
  "Failed to mount computer A's workspace (sshfs did not finish mounting before the timeout)":
    "挂载电脑 A 的工作区失败（sshfs 未在超时内完成挂载）",
  "Failed to unmount the mount point (still mounted): {mountPoint}":
    "卸载挂载点失败（仍处于挂载状态）: {mountPoint}",
  "Server does not have sshfs installed; install it first (for example apt-get install sshfs)":
    "服务器上没有安装 sshfs，请先在服务器安装（例如 apt-get install sshfs）",
  "The SFTP private key has not been installed (call sftp.installKey first)":
    "尚未安装 SFTP 私钥（请先调用 sftp.installKey）",
  "Invalid SFTP private key": "无效的 SFTP 私钥",
  "Invalid SFTP username": "无效的 SFTP 用户名",
  "The workspace path on computer A must be an absolute path": "电脑 A 上的工作区路径必须是绝对路径",
  "Invalid reverse tunnel port": "无效的反向隧道端口",

  "{method} was not sent: too many bridge requests": "{method} 未被发送：桥接请求过多",
  "{method} timed out while running on computer A": "{method} 在电脑 A 上执行超时",
  "Bridge session closed": "桥接会话已关闭",
  "Connection closed": "连接已关闭",
  "Failed to start {command}: {error}": "无法启动 {command}: {error}",
  "Harness process exited (code={code}, signal={signal})": "harness 进程已退出 (code={code}, signal={signal})",
  "Harness process exited (code={code}, signal={signal}): {reason}":
    "harness 进程已退出 (code={code}, signal={signal})：{reason}",
  "Harness output frame exceeds {max} bytes; session closed":
    "harness 输出单帧超过 {max} 字节，已关闭会话",
  "Harness connection closed": "harness 连接已关闭",
  "Request permission": "请求权限",
  "Your answer is needed": "需要你的回答",
  "Harness is not running": "harness 未运行",
  "{method} timed out": "{method} 超时",
  "{method} timed out: {detail}": "{method} 超时：{detail}",
  "This session is already running a turn": "当前会话正在执行一个回合",
  "Generation continuation is not available for this session": "当前会话无法继续上次请求",
  "session/prompt timed out (cancellation requested; the harness has not acknowledged)":
    "session/prompt 超时（已请求取消，Harness 尚未确认）",
  "harness session/new did not return a sessionId": "harness 的 session/new 未返回 sessionId",
  "This harness does not support resuming sessions": "该 harness 不支持恢复会话",
  "Session closed": "会话已关闭",
  "Session not found": "会话不存在",

  "\n… (content truncated; original length {length} characters)":
    "\n…（内容过长已截断，原文 {length} 字符）",
  "Terminal {id}": "终端 {id}",

  "The message must be text": "消息必须是文本",
  "Each message can include at most {max} files": "每条消息最多附带 {max} 个文件",
  "Invalid attachment name": "附件名称无效",
  "Attachment content must not be empty": "附件内容不能为空",
  "Total attachment size cannot exceed 2 MiB": "附件总大小不能超过 2 MiB",
  "Invalid attachment encoding": "附件编码无效",
  "The current Harness does not support image attachments": "当前 Harness 不支持图片附件",
  "The current Harness does not support audio attachments": "当前 Harness 不支持音频附件",
  "Total text attachment size cannot exceed 256 KiB": "文本附件总大小不能超过 256 KiB",
  "Text attachments must be UTF-8 encoded and contain no null characters":
    "文本附件必须为 UTF-8 编码且不含空字符",
  "The current Harness does not support PDF attachments": "当前 Harness 不支持 PDF 附件",
  "Unsupported attachment type": "不支持的附件类型",
  "The message cannot be empty": "消息不能为空",

  "File or directory does not exist": "文件或目录不存在",
  "No permission to read the file or directory": "没有权限读取该文件或目录",
  "The path is not a valid directory": "路径不是有效的目录",
  "Invalid workspace directory": "工作区目录无效",
  "The path must be a string": "路径必须是字符串",
  "The path cannot be the workspace root": "路径不能是工作区根目录",
  "The path is outside the workspace": "路径超出工作区范围",
  "The path escapes the workspace through a symbolic link": "路径通过符号链接超出了工作区范围",
  "Unknown size": "未知大小",
  "The path is not a directory": "路径不是目录",
  "The path is a directory and cannot be previewed as a file": "路径是目录，不能作为文件预览",
  "Previewing this file type is not supported": "不支持预览此类型的文件",
  "PDF file is too large ({size}); only files up to {limit} can be previewed":
    "PDF 文件过大（{size}），仅支持预览不超过 {limit} 的文件",
  "Image file is too large ({size}); only files up to {limit} can be previewed":
    "图片文件过大（{size}），仅支持预览不超过 {limit} 的文件",
  "File is too large ({size}); only text files up to {limit} can be previewed":
    "文件过大（{size}），仅支持预览不超过 {limit} 的文本文件",
  "Path must be a string": "路径必须是字符串",
  "Path is not a file": "路径不是文件",
  "Git is not installed or not found in PATH": "未安装 Git 或 PATH 中找不到 git",
  "Unable to run Git: {detail}": "无法运行 Git：{detail}",
  "This folder is not a Git repository": "当前文件夹不是 Git 仓库",
  "Bare Git repositories are not supported": "暂不支持裸 Git 仓库",
  "Git command failed: {detail}": "Git 命令失败：{detail}",
  "Git request timed out": "Git 请求超时",
  "Git output is too large": "Git 输出过大",
  "Invalid commit hash": "无效的提交哈希",
  "Commit not found": "提交不存在",
  "Invalid Git diff scope": "无效的 Git 差异范围",
  "Invalid Git file path": "无效的 Git 文件路径",
  "Invalid Git ref filter": "无效的 Git 引用过滤条件",
  "Git ref not found": "Git 引用不存在",
  "This turn's changes are no longer available": "本轮改动记录已不可用",
  "Git repository location not found": "未找到 Git 仓库位置",
  "Git location": "Git 位置",

  "The answer content must be an object": "回答内容必须是对象",
  "Answer content is too long: {key}": "回答内容过长: {key}",
  "Answer content is not a valid number: {key}": "回答内容不是有效数字: {key}",
  "Answer content has too many items: {key}": "回答内容项过多: {key}",
  "Answer content lists may only contain strings: {key}": "回答内容的列表只能包含字符串: {key}",
  "Answer content type is not supported: {key}": "回答内容类型不支持: {key}",

  "Missing harnessId": "缺少 harnessId",
  "Missing cwd": "缺少 cwd",
  "env must be an object": "env 必须是对象",
  "The session limit ({max}) has been reached; close some sessions first":
    "会话数量已达上限（{max}），请先关闭部分会话",
  "The specified harness instance is unavailable": "指定的 harness 实例不可用",
  "This Harness cannot run while hiding server B's native tools; the A-only environment is not supported":
    "该 Harness 不能在隐藏服务器 B 原生工具的情况下运行，不支持“仅 A 环境”",
  "Failed to create workspace directory {cwd}: {error}": "无法创建工作区目录 {cwd}: {error}",
  "Session is disconnected": "会话已断开",
  "The permission request does not exist or has already ended": "权限请求不存在或已结束",
  "The question request does not exist or has already ended": "提问请求不存在或已结束",
  "Invalid question reply action: {action}": "无效的提问回复动作: {action}",
  "Missing configId": "缺少 configId",
};

/** Translate an English message key with the Host's active locale. */
function t(key, vars) {
  const template = hostLocale === "zh-CN" ? ZH_CN[key] ?? key : key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name) => {
    const value = vars[name];
    return value === undefined || value === null ? whole : String(value);
  });
}

export const HOST_PROTOCOL = 2;
export const HOST_VERSION = "0.8.0";

// Protocol/behavior limits. Keep in sync with docs/protocol.md.
const MAX_FRAME_BYTES = positiveIntFromEnv(process.env.ACP_REMOTE_MAX_FRAME_BYTES, 16 * 1024 * 1024);
const DISCOVERY_TTL_MS = 60_000;
const MAX_HARNESS_ENV_ENTRIES = 100;
const MAX_PLUGIN_HARNESSES = 32;
const MAX_PLUGIN_HARNESS_FILES = 16;
const MAX_PLUGIN_HARNESS_FILE_BYTES = 1_048_576;
const MAX_PLUGIN_HARNESS_TOTAL_BYTES = 8_388_608;
const MAX_HARNESS_ARG_ITEMS = 64;
const MAX_HARNESS_ARG_CHARS = 1000;
const MAX_PLUGIN_HARNESS_NAME_CHARS = 120;
const MAX_PLUGIN_HARNESS_VERSION_CHARS = 200;
const MAX_PLUGIN_HARNESS_CONNECTION_ID_CHARS = 200;
const MAX_PLUGIN_SECRET_KEY_CHARS = 200;
const MAX_PLUGIN_RELATIVE_PATH_CHARS = 200;
const MAX_INSTALL_PACKAGES = 8;
const MAX_INSTALL_PACKAGE_CHARS = 200;
const MAX_INSTALL_COMMAND_CHARS = 16_000;
const NPM_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_NPM_OUTPUT_CHARS = 1024 * 1024;
const MAX_NPM_ERROR_CHARS = 2000;
const MAX_AUTH_JOBS = 4;
const AUTH_JOB_TIMEOUT_MS = positiveIntFromEnv(process.env.ACP_REMOTE_AUTH_TIMEOUT_MS, 15 * 60 * 1000);
const MAX_AUTH_OUTPUT_CHARS = 16_000;
const MAX_AUTH_CHUNK_CHARS = 8000;
const MAX_AUTH_INPUT_CHARS = 4000;
const AUTH_METHOD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NPM_PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const NPM_PACKAGE_VERSION_RE = /^[A-Za-z0-9^~<>=*][A-Za-z0-9._+~^<>=*-]*$/;
const HARNESS_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_PENDING_PERMISSIONS = 128;
const MAX_SESSIONS = 64;
const MAX_INITIAL_COMMAND_SESSIONS = 4;
const MAX_AVAILABLE_COMMANDS = 256;
const MAX_PROMPT_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_ATTACHMENT_BYTES = 256 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const AUDIO_TYPES = new Set(["audio/wav", "audio/mpeg", "audio/ogg", "audio/mp4"]);
const MCP_MAX_BODY_BYTES = 4 * 1024 * 1024;
const MOUNT_CMD_TIMEOUT_MS = 4000;
const MOUNT_TIMEOUT_MS = 20_000;
const MOUNT_POLL_INTERVAL_MS = 200;
// Idle timeout for a prompt turn: reset whenever the harness reports progress.
const PROMPT_IDLE_TIMEOUT_MS = positiveIntFromEnv(process.env.ACP_REMOTE_PROMPT_TIMEOUT_MS, 30 * 60 * 1000);
const PROMPT_CANCEL_GRACE_MS = positiveIntFromEnv(process.env.ACP_REMOTE_PROMPT_CANCEL_GRACE_MS, 30_000);
// Extension error code returned by the bundled DSH bridge when a session's
// last turn cannot be retried upstream without a new user message.
const CONTINUATION_UNAVAILABLE_CODE = -32010;
const CLOSE_TIMEOUT_MS = 3000;
const KILL_GRACE_MS = 1500;

function positiveIntFromEnv(raw, fallback) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** Capabilities advertised to the client in the hello handshake. */
export function hostCapabilities({ platform = process.platform, hasSshfs } = {}) {
  return {
    localExec: { shell: platform === "win32" ? "powershell" : "bash" },
    clientBridge: true,
    promptAttachments: true,
    harnessInstall: true,
    harnessAuth: true,
    harnessCredentials: true,
    sessionContinue: true,
    processTreeKill: true,
    mount: platform === "linux" && Boolean(hasSshfs),
    workspaceGit: true,
    workspaceGitRefs: true,
    workspaceGitTurns: true,
    workspaceGitLocations: true,
  };
}

export const HOST_WORKSPACE_ROOT = () => join(homedir(), ".acp-remote", "workspaces");

const HOST_WORKSPACE_TEXT_PREVIEW_LIMIT = 4 * 1024 * 1024;
const HOST_WORKSPACE_PDF_PREVIEW_LIMIT = 25 * 1024 * 1024;
const HOST_WORKSPACE_IMAGE_PREVIEW_LIMIT = 25 * 1024 * 1024;
const HOST_WORKSPACE_IMAGE_MIME_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

const log = (...parts) => {
  try {
    process.stderr.write(`[host] ${parts.join(" ")}\n`);
  } catch {
    /* ignore */
  }
};

// ---------------------------------------------------------------------------
// Outgoing frames: newline-delimited JSON on stdout, with a queue and drain
// handling. When the client stops reading, queued output grows; past the high
// water mark we pause stdin and every harness stdout so the backpressure
// propagates to the senders instead of buffering without bound in this process.
// ---------------------------------------------------------------------------

const OUTBOX_HIGH_WATER_BYTES = 8 * 1024 * 1024;
const outbox = {
  queue: [],
  queuedBytes: 0,
  waitingDrain: false,
  backpressured: false,
};
let outboxBackpressureHandler = null;

function setOutboxBackpressure(paused) {
  if (outbox.backpressured === paused) return;
  outbox.backpressured = paused;
  try {
    outboxBackpressureHandler?.(paused);
  } catch (error) {
    log("backpressure handler failed", error?.message || error);
  }
}

function handleStdoutDrain() {
  outbox.waitingDrain = false;
  flushOutbox();
}

function writeRawLine(line, cb) {
  try {
    const ok = process.stdout.write(line, typeof cb === "function" ? cb : undefined);
    if (!ok) {
      outbox.waitingDrain = true;
      process.stdout.once("drain", handleStdoutDrain);
    }
  } catch {
    if (typeof cb === "function") {
      try {
        cb();
      } catch {
        /* ignore */
      }
    }
  }
}

function flushOutbox() {
  while (!outbox.waitingDrain && outbox.queue.length) {
    const item = outbox.queue.shift();
    outbox.queuedBytes -= item.bytes;
    writeRawLine(item.line, item.cb);
  }
  if (outbox.queuedBytes < OUTBOX_HIGH_WATER_BYTES / 2) {
    setOutboxBackpressure(false);
  }
}

function writeOutgoing(message, cb) {
  let line;
  try {
    line = JSON.stringify(message) + "\n";
  } catch {
    if (typeof cb === "function") cb();
    return;
  }
  const bytes = Buffer.byteLength(line);
  if (outbox.waitingDrain || outbox.queue.length) {
    outbox.queue.push({ line, bytes, cb });
    outbox.queuedBytes += bytes;
    if (outbox.queuedBytes >= OUTBOX_HIGH_WATER_BYTES) setOutboxBackpressure(true);
    return;
  }
  writeRawLine(line, cb);
}

function send(message) {
  writeOutgoing(message);
}

/** Write one frame and resolve once it has been handed to the OS pipe. */
function sendAndFlush(message) {
  return new Promise((resolvePromise) => {
    writeOutgoing(message, () => resolvePromise());
  });
}

/**
 * Split a byte stream into newline-delimited UTF-8 frames with a hard size
 * limit. An oversized frame is reported through onOverflow and discarded up to
 * the next newline (the stream keeps working for later frames).
 */
function createFrameReader(stream, { maxBytes = MAX_FRAME_BYTES, onLine, onOverflow }) {
  let partial = Buffer.alloc(0);
  let dropping = false;
  const handleChunk = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    for (;;) {
      const newline = buf.indexOf(0x0a, start);
      if (newline < 0) {
        if (!dropping) {
          const piece = buf.subarray(start);
          partial = partial.length ? Buffer.concat([partial, piece]) : Buffer.from(piece);
          if (partial.length > maxBytes) {
            const length = partial.length;
            partial = Buffer.alloc(0);
            dropping = true;
            onOverflow?.(length);
          }
        }
        return;
      }
      if (dropping) {
        dropping = false;
        start = newline + 1;
        continue;
      }
      let piece = buf.subarray(start, newline);
      if (partial.length) {
        piece = Buffer.concat([partial, piece]);
        partial = Buffer.alloc(0);
      }
      if (piece.length > maxBytes) {
        onOverflow?.(piece.length);
      } else {
        onLine(piece.toString("utf8"));
      }
      start = newline + 1;
    }
  };
  stream.on("data", handleChunk);
  return {
    stop() {
      stream.removeListener("data", handleChunk);
    },
  };
}

// JSON parse failures are dropped (requests time out), but they are logged at
// most once per 5 seconds so a flood cannot turn into a log storm.
let lastParseLogAt = 0;
let suppressedParseLogs = 0;

function logParseFailure(scope, length) {
  const now = Date.now();
  if (now - lastParseLogAt >= 5000) {
    log(`${scope}: dropped invalid JSON frame (${length} bytes; ${suppressedParseLogs} similar suppressed)`);
    lastParseLogAt = now;
    suppressedParseLogs = 0;
  } else {
    suppressedParseLogs += 1;
  }
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const CMD_ARG_NEEDS_QUOTES = /[\s"&|<>^()%!;,=]/;

function pathApiFor(platform) {
  return platform === "win32" ? pathWin32 : pathPosix;
}

function pathextExtensions(env) {
  const raw = env && typeof env.PATHEXT === "string" && env.PATHEXT.trim() ? env.PATHEXT : DEFAULT_PATHEXT;
  return [
    ...new Set(
      raw
        .split(";")
        .map((ext) => ext.trim())
        .filter(Boolean)
        .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`)),
    ),
  ];
}

/**
 * Pure command lookup used by whichSync. Uses POSIX or Windows path semantics
 * according to `platform` so it can be unit-tested on any host:
 * - commands containing "/" or "\\" (or absolute paths) are resolved against cwd;
 * - bare names are searched in PATH (";" on win32, ":" elsewhere);
 * - on win32, PATHEXT extensions are tried when the name has no extension
 *   (and after the exact name for bare names).
 */
export function resolveCommandOnPath(
  command,
  {
    platform = process.platform,
    envPath = process.env.PATH || "",
    env = process.env,
    exists = existsSync,
    isFile,
    cwd = process.cwd(),
  } = {},
) {
  if (typeof command !== "string" || !command) return null;
  const pathApi = pathApiFor(platform);
  const check = (candidate) => {
    try {
      if (!exists(candidate)) return false;
      return isFile ? Boolean(isFile(candidate)) : true;
    } catch {
      return false;
    }
  };
  const withExtension = (base, ext) => {
    // Windows is case-insensitive, but injected exists() functions may not be.
    for (const variant of new Set([ext, ext.toLowerCase(), ext.toUpperCase()])) {
      const candidate = base + variant;
      if (check(candidate)) return candidate;
    }
    return null;
  };
  const extensions = platform === "win32" ? pathextExtensions(env) : [];
  const searchBase = (base, { tryExtensions }) => {
    // On Windows, cmd.exe/PowerShell resolve a bare name by trying PATHEXT
    // extensions before any extensionless file. npm installs BOTH an
    // extensionless sh shim (`dsh`) and a Windows shim (`dsh.cmd`); the sh
    // script cannot be spawned by CreateProcess, so checking the exact name
    // first picks the wrong file and spawn fails with ENOENT. Try PATHEXT
    // first, then fall back to the exact name.
    if (tryExtensions) {
      for (const ext of extensions) {
        const match = withExtension(base, ext);
        if (match) return match;
      }
    }
    if (check(base)) return base;
    return null;
  };

  if (command.includes("/") || command.includes("\\") || pathApi.isAbsolute(command)) {
    const resolved = pathApi.resolve(cwd, command);
    return searchBase(resolved, {
      tryExtensions: platform === "win32" && !pathWin32.extname(resolved),
    });
  }

  for (const rawDir of envPath.split(platform === "win32" ? ";" : ":")) {
    const dir = rawDir.trim();
    if (!dir) continue;
    const candidate = pathApi.resolve(cwd, dir, command);
    const match = searchBase(candidate, { tryExtensions: platform === "win32" });
    if (match) return match;
  }
  return null;
}

function quoteCmdArg(value) {
  const text = String(value);
  return text === "" || CMD_ARG_NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '\\"')}"` : text;
}

/**
 * Build the spawn spec for a harness command. On Windows, `.cmd`/`.bat` shims
 * cannot be spawned directly by Node; run them through `cmd.exe /d /s /c`
 * with a fully quoted command line. Other platforms/commands pass through.
 */
export function buildSpawnSpec(
  command,
  args = [],
  { platform = process.platform, comspec = process.env.ComSpec || "cmd.exe" } = {},
) {
  if (platform !== "win32" || typeof command !== "string" || !/\.(?:cmd|bat)$/i.test(command)) {
    return { file: command, args };
  }
  const quotedCommand = `"${command.replace(/"/g, '\\"')}"`;
  const commandLine = [quotedCommand, ...args.map(quoteCmdArg)].join(" ");
  // cmd.exe /s strips the outer pair of quotes before running the command line.
  // Node must pass the line verbatim: its default argument escaping would
  // re-quote the string and break the /s convention.
  return {
    file: comspec,
    args: ["/d", "/s", "/c", `"${commandLine}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * Terminate a spawned process. On POSIX send SIGTERM (callers may follow up
 * with SIGKILL). On Windows kill the whole process tree with taskkill /T /F,
 * because Node's kill only terminates the direct child and leaves
 * grandchildren running. Returns true when a termination was attempted.
 */
export function killProcessTree(proc, { platform = process.platform, spawnTaskkill = spawnSync } = {}) {
  if (!proc) return false;
  if (platform === "win32") {
    const pid = proc.pid;
    if (!pid) return false;
    try {
      spawnTaskkill("taskkill", ["/pid", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: 5000,
      });
      return true;
    } catch {
      return false;
    }
  }
  try {
    proc.kill("SIGTERM");
    return true;
  } catch {
    return false;
  }
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }
      resolvePromise({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

function waitForExit(proc, timeoutMs) {
  return new Promise((resolvePromise) => {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
      resolvePromise(true);
      return;
    }
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.removeListener("exit", onExit);
      resolvePromise(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    proc.once("exit", onExit);
  });
}

/**
 * Asynchronous whole-tree termination used by session close and shutdown.
 *
 * POSIX: harness processes are spawned detached, so `-pid` addresses the whole
 * process group (harness + any tool/subagent children). SIGTERM first, then
 * SIGKILL after `graceMs`. If the process is not a group leader (detached is
 * false), fall back to the direct child.
 * Windows: taskkill /T /F (async, so it does not block the event loop), with a
 * direct kill as fallback.
 */
async function terminateProcessTree(proc, { graceMs = KILL_GRACE_MS, platform = process.platform, detached = false } = {}) {
  if (!proc) return;
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  if (proc.pid == null) return;
  if (platform === "win32") {
    const pid = proc.pid;
    if (pid) {
      await new Promise((resolvePromise) => {
        try {
          execFile(
            "taskkill",
            ["/pid", String(pid), "/T", "/F"],
            { windowsHide: true, stdio: "ignore", timeout: 5000 },
            () => resolvePromise(),
          );
        } catch {
          resolvePromise();
        }
      });
    }
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
    }
    return;
  }
  const signalTree = (signal) => {
    if (detached && proc.pid) {
      try {
        process.kill(-proc.pid, signal);
        return;
      } catch {
        /* fall back to the direct child */
      }
    }
    try {
      proc.kill(signal);
    } catch {
      /* ignore */
    }
  };
  signalTree("SIGTERM");
  if (await waitForExit(proc, graceMs)) return;
  signalTree("SIGKILL");
  await waitForExit(proc, 500);
}

/** A resolved command must be a regular executable file (not a directory). */
function isExecutableCommandFile(candidate) {
  try {
    const stat = statSync(candidate);
    if (!stat.isFile()) return false;
    // Windows cannot express an executable bit; PATHEXT/extensions decide.
    if (process.platform !== "win32" && (stat.mode & 0o111) === 0) return false;
    return true;
  } catch {
    return false;
  }
}

/** Explain why an explicit path command cannot be used, if it exists at all. */
function pathCommandProblem(command) {
  if (typeof command !== "string" || !command) return null;
  if (!(command.includes("/") || command.includes("\\") || isAbsolute(command))) return null;
  try {
    const stat = statSync(resolve(command));
    if (stat.isDirectory()) {
      return t("Command is a directory, not an executable: {command}", { command });
    }
    if (process.platform !== "win32" && (stat.mode & 0o111) === 0) {
      return t("Command is not executable (missing execute permission): {command}", { command });
    }
  } catch {
    /* not found; use the generic message */
  }
  return null;
}

function whichSync(command, { includeManaged = true } = {}) {
  const envPath = includeManaged ? (process.env.PATH || "") : originalHostPath;
  const resolved = resolveCommandOnPath(command, {
    envPath,
    isFile: isExecutableCommandFile,
  });
  if (resolved) return resolved;
  // Fall back to a login shell: npm/nix global bins often live on the profile
  // PATH, which a non-interactive SSH session may not include. Windows has no
  // bash by default, so only do this on POSIX, and not for explicit paths.
  const isPathLike = typeof command === "string" && (command.includes("/") || command.includes("\\") || isAbsolute(command));
  if (process.platform === "win32" || isPathLike) return null;
  try {
    const out = execFileSync("bash", ["-lc", `command -v ${shQuote(command)}`], {
      timeout: 5000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, PATH: envPath },
    }).trim();
    const candidate = out.split("\n").pop() || "";
    return candidate && isExecutableCommandFile(candidate) ? candidate : null;
  } catch {
    try {
      const out = execFileSync("sh", ["-lc", `command -v ${shQuote(command)}`], {
        timeout: 5000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, PATH: envPath },
      }).trim();
      const candidate = out.split("\n").pop() || "";
      return candidate && isExecutableCommandFile(candidate) ? candidate : null;
    } catch {
      return null;
    }
  }
}

function normalizeHarnessEnvironment(value) {
  return value === "system" || value === "managed" || value === "auto" ? value : "auto";
}

/** Resolve a command according to the user's selected Host environment. */
function resolveHarnessCommand(command, pluginId, harnessId, environment = "auto") {
  const expanded = expandHomePath(command);
  const mode = normalizeHarnessEnvironment(environment);
  const systemTarget = mode === "managed" ? null : whichSync(expanded, { includeManaged: false });
  if (mode === "system") return systemTarget
    ? { target: systemTarget, source: "system" }
    : { target: null, source: "system" };

  const name = basename(expanded).replace(/\.(?:cmd|bat|exe|sh)$/i, "");
  const managedBin = join(harnessToolDir(pluginId, harnessId), "node_modules", ".bin");
  const managedCandidate = join(managedBin, name);
  const managedTarget = resolveCommandOnPath(managedCandidate, {
    envPath: "",
    isFile: isExecutableCommandFile,
  });
  if (managedTarget) return { target: managedTarget, source: "managed", managedBin };
  if (systemTarget) return { target: systemTarget, source: "system", managedBin };
  return { target: null, source: mode === "managed" ? "managed" : "auto", managedBin };
}

function applyHarnessEnvironmentPath(env, harness) {
  const mode = normalizeHarnessEnvironment(harness?.environment);
  const managedBin = typeof harness?.managedBinDir === "string" ? harness.managedBinDir : "";
  const managedNodeBin = managedNodeRuntime()?.dir || "";
  const basePath = originalHostPath || env.PATH || "";
  const separator = process.platform === "win32" ? ";" : ":";
  const pathKey = findPathEnvKey(env, process.platform);
  if (mode === "system" || !managedBin) {
    env[pathKey] = basePath;
    return env;
  }
  const parts = mode === "managed"
    ? [managedNodeBin, managedBin, basePath]
    : [managedNodeBin, managedBin, basePath];
  env[pathKey] = [...new Set(parts.filter(Boolean).flatMap((item) => item.split(separator)))].join(separator);
  return env;
}

/** Env keys loaded from ~/.acp-remote/env; excluded from npm child processes. */
const hostEnvFileKeys = new Set();

/** Optional KEY=VALUE env file: ~/.acp-remote/env (e.g. DEEPSEEK_API_KEY=...). */
function loadEnvFile() {
  const file = join(homedir(), ".acp-remote", "env");
  if (!existsSync(file)) return;
  try {
    for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[match[1]] === undefined) {
        process.env[match[1]] = value;
        hostEnvFileKeys.add(match[1].toLowerCase());
      }
    }
  } catch (error) {
    log("failed to read env file", error.message);
  }
}

loadEnvFile();

/**
 * Node only reads HTTP(S)_PROXY at startup when NODE_USE_ENV_PROXY is set.
 * Remote Hosts may receive the standard proxy variables through their SSH
 * environment or ~/.acp-remote/env. Enable the opt-in for ACP adapters while
 * preserving an explicit value from the user.
 */
function withNodeEnvProxy(env) {
  if (!env || env.NODE_USE_ENV_PROXY !== undefined) return env;
  for (const [name, value] of Object.entries(env)) {
    const lower = name.toLowerCase();
    if (lower !== "http_proxy" && lower !== "https_proxy") continue;
    if (typeof value === "string" && value.trim()) {
      return { ...env, NODE_USE_ENV_PROXY: "1" };
    }
  }
  return env;
}

function firstLine(text) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
}

const HARNESS_UNSUPPORTED_RUNTIME_RE =
  /node-addon-require-builtin|unsupported\/no-(?:getter|context)|x64 sysv getter|vptr_image|unsupported electron runtime fingerprint|unsupported node(?:\.js)? runtime|not compatible with this harness cli|node\.js.*not compatible|运行时.*不兼容/i;

function harnessUnsupportedRuntimeReason(text) {
  if (!HARNESS_UNSUPPORTED_RUNTIME_RE.test(String(text || ""))) return null;
  return t(
    "The system Node.js / Electron runtime is not compatible with this Harness CLI. ACP Remote's managed Node.js runtime is required; open Harness settings and run Check health or Recheck.",
  );
}

/**
 * Recognize a DSH-style ACP bridge activation failure in adapter stderr.
 * DSH keeps running when an optional plugin entry fails to import or activate,
 * so initialize can otherwise wait for its full timeout with no diagnosis.
 */
function harnessBridgeFailure(text) {
  const raw = String(text || "");
  if (!raw || !/\bacp-remote-bridge\b/.test(raw)) return null;
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const failureLine = lines.find((line) => /\bfailed to (?:import|activate)\b/i.test(line));
  if (
    !failureLine &&
    !/(?:\bdid not activate\b|\bstartup failed\b|\bfailed to (?:import|activate)\b)/i.test(raw)
  ) {
    return null;
  }
  const codeMatch = raw.match(/\bERR_[A-Z0-9_]+\b/);
  let detail = failureLine || lines.find((line) => /\bacp-remote-bridge\b/.test(line)) || "";
  if (failureLine && !/\bacp-remote-bridge\b/i.test(detail)) {
    detail = `acp-remote-bridge: ${detail}`;
  }
  detail = detail
    .replace(/^acp-remote-bridge\s*\([^)]*\):\s*/i, "acp-remote-bridge: ")
    .replace(/\s+/g, " ")
    .trim();
  if (codeMatch && !detail.includes(codeMatch[0])) {
    detail = detail ? `${detail} (${codeMatch[0]})` : codeMatch[0];
  }
  if (!detail) detail = "acp-remote-bridge failed to activate";
  if (detail.length > 600) detail = `${detail.slice(0, 597)}...`;
  return { code: codeMatch?.[0] || null, detail };
}

const HARNESS_STDERR_ERROR_RE =
  /\b(?:error|exception|fatal|failed to|failed|cannot find|ERR_[A-Z0-9_]+)\b/i;

/** Pick one concise error-like stderr line to explain a request timeout. */
function harnessStderrDiagnostic(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^at\s/.test(line));
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!HARNESS_STDERR_ERROR_RE.test(lines[index])) continue;
    const line = lines[index];
    return line.length > 400 ? line.slice(-400) : line;
  }
  return null;
}

function versionOf(binary, versionArgs) {
  try {
    // On Windows a harness resolved to a .cmd/.bat shim must run through
    // cmd.exe; buildSpawnSpec passes non-Windows commands through unchanged.
    const spec = buildSpawnSpec(binary, versionArgs && versionArgs.length ? versionArgs : ["--version"]);
    const out = execFileSync(spec.file, spec.args, {
      timeout: 8000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
      windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
    });
    return firstLine(out) || null;
  } catch (error) {
    const out = firstLine(error?.stdout) || firstLine(error?.stderr);
    const raw = `${error?.stderr || ""}\n${error?.stdout || ""}`;
    if (/unexpected argument/i.test(raw) || /--version.*(?:not found|unsupported)/i.test(raw) || (out && /^error:/i.test(out))) {
      return packageVersionNear(binary);
    }
    return out || null;
  }
}

/**
 * Some ACP adapter launchers (e.g. codex-acp) have no --version flag. When
 * --version fails, walk up from the resolved binary and read the package.json
 * of the installed adapter package.
 */
function packageVersionNear(binary) {
  try {
    let dir = dirname(realpathSync(binary));
    for (let i = 0; i < 6; i++) {
      const pkg = join(dir, "package.json");
      if (existsSync(pkg)) {
        const parsed = JSON.parse(readFileSync(pkg, "utf8"));
        if (parsed && typeof parsed.version === "string" && parsed.version) return parsed.version;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** Lenient harness env parser used by discovery: identifier keys, scalar values. */
function normalizeHarnessEnv(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MAX_HARNESS_ENV_ENTRIES) break;
    if (!ENV_NAME_RE.test(key)) continue;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
    out[key] = String(value);
    count += 1;
  }
  return count ? out : undefined;
}

// ---------------------------------------------------------------------------
// Harness adapter plugins: active plugins contribute harnesses that the
// Controller syncs to every Host through harness.sync. One stdio process
// serves one connection. Legacy clients use the shared on-disk registry.
// ---------------------------------------------------------------------------

let harnessPathInitialized = false;
let connectionHarnessRoot = null;
let connectionDeployment = null;
const harnessDeploymentRoot = () => connectionHarnessRoot ?? join(homedir(), ".acp-remote");
const pluginHarnessRootDir = () => join(harnessDeploymentRoot(), "plugin-harnesses");
const pluginHarnessRegistryFile = () => join(harnessDeploymentRoot(), "plugin-harnesses.json");

function initializeHarnessPath(isolate) {
  // Wait for hello before reading even the managed PATH from a shared registry.
  // Legacy callers may skip hello and send another request first.
  if (isolate && !connectionHarnessRoot) {
    const parent = join(homedir(), ".acp-remote", "harness-connections");
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    connectionHarnessRoot = mkdtempSync(join(parent, "host-"));
    harnessDiscoveryCache = null;
    toolProbeCache.clear();
  } else if (harnessPathInitialized) {
    return;
  }
  refreshManagedHarnessPath({ managedHarnessKeys: registeredManagedHarnessKeys() });
  harnessPathInitialized = true;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Relative adapter path: non-empty, forward slashes only, no traversal or
 * drive/absolute prefixes. Used for both adapter.entry and deployed files.
 */
function isSafePluginRelativePath(value) {
  if (typeof value !== "string" || !value || value.length > MAX_PLUGIN_RELATIVE_PATH_CHARS) return false;
  if (/[\\\0\r\n]/.test(value)) return false;
  if (value.startsWith("/") || value.endsWith("/")) return false;
  if (/^[A-Za-z]:/.test(value)) return false;
  for (const segment of value.split("/")) {
    if (!segment || segment === "." || segment === "..") return false;
  }
  return true;
}

function pluginHarnessTreePath(baseDir, pluginId, relativePath) {
  return join(baseDir, pluginId, ...relativePath.split("/"));
}

function pluginHarnessFilePath(pluginId, relativePath) {
  return pluginHarnessTreePath(pluginHarnessRootDir(), pluginId, relativePath);
}

function isRegularFile(file) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Lenient onlyA strategy parser used by discovery. */
function normalizeOnlyAStrategy(raw) {
  if (!isPlainObject(raw)) return undefined;
  const args = Array.isArray(raw.args)
    ? raw.args
        .filter((item) => typeof item === "string" && item.length <= MAX_HARNESS_ARG_CHARS)
        .slice(0, MAX_HARNESS_ARG_ITEMS)
    : [];
  const env = normalizeHarnessEnv(raw.env);
  if (!args.length && !env) return undefined;
  return { args, ...(env ? { env } : {}) };
}

/** Lenient plugin secret mapping parser ({ ENV_NAME: secretKey }) for discovery. */
function normalizePluginSecretMapping(raw) {
  if (!isPlainObject(raw)) return undefined;
  const out = {};
  let count = 0;
  for (const [name, key] of Object.entries(raw)) {
    if (count >= MAX_HARNESS_ENV_ENTRIES) break;
    if (!ENV_NAME_RE.test(name)) continue;
    if (typeof key !== "string" || !key || key.length > MAX_PLUGIN_SECRET_KEY_CHARS || /[\0\r\n]/.test(key)) continue;
    out[name] = key;
    count += 1;
  }
  return count ? out : undefined;
}

function readPluginHarnessRegistry() {
  // Never import another connection's commands, env or secret mappings.
  if (connectionHarnessRoot) return { entries: connectionDeployment?.entries ?? [], warnings: [] };
  const file = pluginHarnessRegistryFile();
  if (!existsSync(file)) return { entries: [], warnings: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const list = isPlainObject(parsed) && Array.isArray(parsed.harnesses) ? parsed.harnesses : [];
    const warnings = [];
    let bounded = list;
    if (list.length > MAX_PLUGIN_HARNESSES) {
      bounded = list.slice(0, MAX_PLUGIN_HARNESSES);
      warnings.push(
        t("Plugin harness registry exceeds {max} entries; ignored the remaining {ignored}", {
          max: MAX_PLUGIN_HARNESSES,
          ignored: list.length - MAX_PLUGIN_HARNESSES,
        }),
      );
    }
    return { entries: bounded, warnings };
  } catch (error) {
    return {
      entries: [],
      warnings: [t("Failed to parse the plugin harness registry {file}: {error}", { file, error: error.message })],
    };
  }
}

/**
 * Discover the harnesses deployed by the controller's harness.sync. Entries
 * that are malformed, collide on id/kind, or whose adapter entry is missing
 * from disk are skipped with a warning instead of failing discovery.
 */
function discoverPluginHarnesses() {
  const warnings = [];
  const harnesses = [];
  const usedIds = new Set();
  const usedKinds = new Set();
  const registry = readPluginHarnessRegistry();
  warnings.push(...registry.warnings);
  for (const rawEntry of registry.entries) {
    const pluginId = isPlainObject(rawEntry) ? rawEntry.pluginId : undefined;
    if (typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId)) {
      warnings.push(t("Invalid plugin harness registry entry (pluginId), skipped"));
      continue;
    }
    const rawHarness = rawEntry.harness;
    if (!isPlainObject(rawHarness)) {
      warnings.push(t("Plugin {pluginId} has an invalid harness entry, skipped", { pluginId }));
      continue;
    }
    const id = rawHarness.id;
    const kind = rawHarness.kind;
    if (typeof id !== "string" || !HARNESS_ID_RE.test(id) || typeof kind !== "string" || !HARNESS_ID_RE.test(kind)) {
      warnings.push(t("Plugin {pluginId} has an invalid harness id/kind, skipped", { pluginId }));
      continue;
    }
    if (usedIds.has(id) || usedKinds.has(kind)) {
      warnings.push(
        t("Plugin {pluginId} harness {id} (kind={kind}) conflicts with an existing harness, skipped", {
          pluginId,
          id,
          kind,
        }),
      );
      continue;
    }
    const name = typeof rawHarness.name === "string" && rawHarness.name ? rawHarness.name : id;
    const declaredArgs = Array.isArray(rawHarness.args)
      ? rawHarness.args.filter((item) => typeof item === "string")
      : [];
    const declaredVersionArgs = Array.isArray(rawHarness.versionArgs)
      ? rawHarness.versionArgs.filter((item) => typeof item === "string")
      : [];
    const declaredVersion =
      typeof rawHarness.version === "string" && rawHarness.version ? rawHarness.version : null;
    const env = normalizeHarnessEnv(rawHarness.env);
    const onlyA = normalizeOnlyAStrategy(rawHarness.onlyA);
    const secrets = normalizePluginSecretMapping(rawHarness.secrets);
    const pluginConnectionId =
      typeof rawHarness.pluginConnectionId === "string" &&
      rawHarness.pluginConnectionId.trim() &&
      rawHarness.pluginConnectionId.trim().length <= MAX_PLUGIN_HARNESS_CONNECTION_ID_CHARS &&
      !/[\x00-\x1f\x7f]/.test(rawHarness.pluginConnectionId)
        ? rawHarness.pluginConnectionId.trim()
        : undefined;
    let harness;
    if (rawHarness.adapter !== undefined) {
      const entry = isPlainObject(rawHarness.adapter) ? rawHarness.adapter.entry : undefined;
      if (!isSafePluginRelativePath(entry)) {
        warnings.push(
          t("Plugin {pluginId} harness {id} has an invalid adapter entry path, skipped", { pluginId, id }),
        );
        continue;
      }
      const adapterPath = pluginHarnessFilePath(pluginId, entry);
      if (!isRegularFile(adapterPath)) {
        warnings.push(
          t("Plugin {pluginId} harness {id} is missing adapter entry file {entry}, skipped", {
            pluginId,
            id,
            entry,
          }),
        );
        continue;
      }
      const environment = normalizeHarnessEnvironment(rawHarness.environment);
      const minNodeVersion = normalizeNodeMinVersion(rawHarness.minNodeVersion ?? rawEntry.minNodeVersion);
      const runtimeResolution = resolveAdapterNodeRuntime(environment, minNodeVersion);
      const node = runtimeResolution.runtime?.node || null;
      let version = declaredVersion;
      if (node && version === null && declaredVersionArgs.length) {
        version = versionOf(node, [adapterPath, ...declaredVersionArgs]);
      }
      const runtime = {
        source: runtimeResolution.runtime?.source || null,
        version: runtimeResolution.runtime?.version || runtimeResolution.info?.version || null,
        available: Boolean(runtimeResolution.runtime),
        compatible: runtimeResolution.compatible !== false,
        ...(minNodeVersion ? { requiredVersion: minNodeVersion } : {}),
        ...(runtimeResolution.error ? { error: runtimeResolution.error } : {}),
      };
      harness = {
        id,
        kind,
        name,
        source: "plugin",
        pluginId,
        command: node || process.execPath,
        args: [adapterPath, ...declaredArgs],
        available: Boolean(node),
        version,
        env,
        supportsOnlyA: Boolean(onlyA),
        ...(rawHarness.creatable === false ? { creatable: false } : {}),
        adapterPath,
        versionArgs: declaredVersionArgs,
        environment,
        ...(minNodeVersion ? { minNodeVersion } : {}),
        runtime,
        managedBinDir: join(harnessToolDir(pluginId, id), "node_modules", ".bin"),
        ...(node
          ? {}
          : {
              error:
                runtimeResolution.error ||
                t("ACP Remote managed Node.js runtime is not available on this Host"),
            }),
        ...(node && runtimeResolution.compatible === false && runtimeResolution.error
          ? { error: runtimeResolution.error }
          : {}),
      };
    } else {
      if (typeof rawHarness.command !== "string" || !rawHarness.command) {
        warnings.push(
          t("Plugin {pluginId} harness {id} is missing a command, skipped", { pluginId, id }),
        );
        continue;
      }
      // Command-type Harness paths may use $HOME/${HOME} or a leading ~/. Expand
      // them before lookup; this is plain string substitution, never a shell.
      const expandedCommand = expandHomePath(rawHarness.command);
      const environment = normalizeHarnessEnvironment(rawHarness.environment);
      const resolved = resolveHarnessCommand(rawHarness.command, pluginId, id, environment);
      const target = resolved.target;
      const available = Boolean(target);
      const versionArgs = declaredVersionArgs.length ? declaredVersionArgs : ["--version"];
      let version = declaredVersion;
      if (version === null && available) version = versionOf(target, versionArgs);
      harness = {
        id,
        kind,
        name,
        source: "plugin",
        pluginId,
        command: target || expandedCommand,
        args: [...declaredArgs],
        available,
        version,
        env,
        supportsOnlyA: Boolean(onlyA),
        ...(rawHarness.creatable === false ? { creatable: false } : {}),
        versionArgs,
        environment,
        environmentSource: resolved.source,
        ...(resolved.managedBin ? { managedBinDir: resolved.managedBin } : {}),
      };
      if (!available) {
        harness.error =
          pathCommandProblem(expandedCommand) ||
          (environment === "managed"
            ? t("Command not found in {environment}: {command}", {
                environment: t("ACP Remote managed tools"),
                command: expandedCommand,
              })
            : t("Command not found: {command}", { command: expandedCommand }));
      }
    }
    if (onlyA) harness.onlyA = onlyA;
    if (secrets) harness.secrets = secrets;
    if (pluginConnectionId) harness.pluginConnectionId = pluginConnectionId;
    usedIds.add(id);
    usedKinds.add(kind);
    harnesses.push(harness);
  }
  return { harnesses, warnings };
}

// Probe results (sshfs/fusermount) are cached alongside harness discovery.
const toolProbeCache = new Map(); // command -> { at, value }

function cachedWhich(command) {
  const now = Date.now();
  const hit = toolProbeCache.get(command);
  if (hit && now - hit.at < DISCOVERY_TTL_MS) return hit.value;
  const value = whichSync(command);
  toolProbeCache.set(command, { at: now, value });
  return value;
}

let harnessDiscoveryCache = null; // { at, result }

function cloneHarnessResult(result) {
  return {
    harnesses: result.harnesses.map((harness) => {
      const copy = {
        ...harness,
        args: Array.isArray(harness.args) ? [...harness.args] : [],
        env: harness.env ? { ...harness.env } : undefined,
      };
      if (Array.isArray(harness.versionArgs)) copy.versionArgs = [...harness.versionArgs];
      if (harness.secrets) copy.secrets = { ...harness.secrets };
      if (harness.runtime) copy.runtime = { ...harness.runtime };
      if (harness.onlyA) {
        copy.onlyA = {
          args: Array.isArray(harness.onlyA.args) ? [...harness.onlyA.args] : [],
          ...(harness.onlyA.env ? { env: { ...harness.onlyA.env } } : {}),
        };
      }
      return copy;
    }),
    warnings: [...result.warnings],
  };
}

/**
 * Discover harness instances. Synchronous for compatibility with existing
 * callers/tests, but cached for DISCOVERY_TTL_MS so hello and session.create
 * do not rerun which/--version probes on every call. `fresh: true` (used by
 * harness.list, i.e. the client's "refresh harnesses" action) re-probes.
 */
export function discoverHarnesses({ fresh = false } = {}) {
  // Check before the cache hit: a cached adapter path can already be gone.
  if (connectionDeployment && !deploymentIntact(connectionDeployment)) {
    deployPluginHarnesses(connectionDeployment.entries);
    log("restored connection harness deployment from last successful sync");
    fresh = true;
  }
  const now = Date.now();
  if (!fresh && harnessDiscoveryCache && now - harnessDiscoveryCache.at < DISCOVERY_TTL_MS) {
    return cloneHarnessResult(harnessDiscoveryCache.result);
  }
  if (fresh) {
    // Pick up installs made outside harness.install (or on a previous run) and
    // re-probe tools before refreshing the harness list.
    refreshManagedHarnessPath({ managedHarnessKeys: registeredManagedHarnessKeys() });
    toolProbeCache.clear();
  }
  const result = discoverPluginHarnesses();
  harnessDiscoveryCache = { at: now, result };
  return cloneHarnessResult(result);
}

function acpError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.acpRemote = true;
  return error;
}

const MAX_HARNESS_RPC_DETAIL_CHARS = 4000;

/**
 * Keep a JSON-RPC error's actionable data detail (for example codex-acp's
 * "refresh token was revoked" text carried in `error.data` while the message
 * is only "Internal error") so the client can classify and show it.
 */
function harnessRpcErrorMessage(error) {
  const rawMessage = typeof error?.message === "string" ? error.message.trim() : "";
  const message = rawMessage || "harness RPC error";
  const data = error?.data;
  let detail = "";
  if (typeof data === "string") {
    detail = data.trim();
  } else if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const key of ["message", "detail", "details"]) {
      if (typeof data[key] === "string" && data[key].trim()) {
        detail = data[key].trim();
        break;
      }
    }
  }
  if (!detail) return message;
  const bounded =
    detail.length > MAX_HARNESS_RPC_DETAIL_CHARS
      ? `${detail.slice(0, MAX_HARNESS_RPC_DETAIL_CHARS)}…`
      : detail;
  if (message.includes(bounded)) return message;
  return `${message}: ${bounded}`;
}

// ---------------------------------------------------------------------------
// harness.sync: strict validation and atomic-ish deployment
// ---------------------------------------------------------------------------

function invalidHarnessSync(message) {
  return acpError("EINVAL", message);
}

function normalizePluginStringArray(raw, label) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw invalidHarnessSync(t("{label} must be an array of strings", { label }));
  if (raw.length > MAX_HARNESS_ARG_ITEMS) {
    throw invalidHarnessSync(
      t("{label} must contain at most {max} items", { label, max: MAX_HARNESS_ARG_ITEMS }),
    );
  }
  return raw.map((item) => {
    if (typeof item !== "string") throw invalidHarnessSync(t("Each entry of {label} must be a string", { label }));
    if (item.length > MAX_HARNESS_ARG_CHARS) {
      throw invalidHarnessSync(
        t("Each entry of {label} must be at most {max} characters", {
          label,
          max: MAX_HARNESS_ARG_CHARS,
        }),
      );
    }
    return item;
  });
}

function normalizePluginHarnessEnvStrict(raw, label) {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) throw invalidHarnessSync(t("{label} must be an object", { label }));
  const entries = Object.entries(raw);
  if (entries.length > MAX_HARNESS_ENV_ENTRIES) {
    throw invalidHarnessSync(
      t("{label} must contain at most {max} items", { label, max: MAX_HARNESS_ENV_ENTRIES }),
    );
  }
  const out = {};
  for (const [key, value] of entries) {
    if (!ENV_NAME_RE.test(key)) {
      throw invalidHarnessSync(t("{label} contains an invalid environment variable name {key}", { label, key }));
    }
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw invalidHarnessSync(
        t("The value of {label}.{key} must be a string, number, or boolean", { label, key }),
      );
    }
    out[key] = String(value);
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizePluginOnlyAStrict(raw) {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    throw invalidHarnessSync(t("{label} must be an object", { label: "harness.onlyA" }));
  }
  const args = normalizePluginStringArray(raw.args, "harness.onlyA.args");
  const env = normalizePluginHarnessEnvStrict(raw.env, "harness.onlyA.env");
  if (!args.length && !env) return undefined;
  return { args, ...(env ? { env } : {}) };
}

function normalizePluginSecretsStrict(raw) {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    throw invalidHarnessSync(t("{label} must be an object", { label: "harness.secrets" }));
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_HARNESS_ENV_ENTRIES) {
    throw invalidHarnessSync(
      t("{label} must contain at most {max} items", { label: "harness.secrets", max: MAX_HARNESS_ENV_ENTRIES }),
    );
  }
  const out = {};
  for (const [name, key] of entries) {
    if (!ENV_NAME_RE.test(name)) {
      throw invalidHarnessSync(
        t("{label} contains an invalid environment variable name {key}", {
          label: "harness.secrets",
          key: name,
        }),
      );
    }
    if (typeof key !== "string" || !key || key.length > MAX_PLUGIN_SECRET_KEY_CHARS || /[\0\r\n]/.test(key)) {
      throw invalidHarnessSync(t("harness.secrets.{name} must be a valid secret name", { name }));
    }
    out[name] = key;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizePluginAdapterStrict(raw) {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    throw invalidHarnessSync(t("{label} must be an object", { label: "harness.adapter" }));
  }
  if (!isSafePluginRelativePath(raw.entry)) {
    throw invalidHarnessSync(t("harness.adapter.entry must be a safe relative path"));
  }
  let files;
  if (raw.files !== undefined) {
    if (!Array.isArray(raw.files)) {
      throw invalidHarnessSync(t("harness.adapter.files must be an array of paths"));
    }
    if (raw.files.length > MAX_PLUGIN_HARNESS_FILES) {
      throw invalidHarnessSync(
        t("{label} must contain at most {max} items", {
          label: "harness.adapter.files",
          max: MAX_PLUGIN_HARNESS_FILES,
        }),
      );
    }
    for (const path of raw.files) {
      if (!isSafePluginRelativePath(path)) {
        throw invalidHarnessSync(
          t("harness.adapter.files contains an invalid path {path}", { path: String(path) }),
        );
      }
    }
    files = [...raw.files];
  }
  return { entry: raw.entry, files };
}

function normalizePluginHarnessFilesStrict(rawFiles, adapter) {
  if (rawFiles === undefined) {
    if (adapter) throw invalidHarnessSync(t("An adapter harness must provide files"));
    return [];
  }
  if (!Array.isArray(rawFiles)) throw invalidHarnessSync(t("files must be an array"));
  if (rawFiles.length > MAX_PLUGIN_HARNESS_FILES) {
    throw invalidHarnessSync(t("files must contain at most {max} files", { max: MAX_PLUGIN_HARNESS_FILES }));
  }
  const seen = new Set();
  const files = [];
  let totalBytes = 0;
  for (const item of rawFiles) {
    if (!isPlainObject(item)) throw invalidHarnessSync(t("Each entry of files must be an object"));
    const path = item.path;
    if (!isSafePluginRelativePath(path)) {
      throw invalidHarnessSync(t("files contains an invalid path {path}", { path: String(path) }));
    }
    if (seen.has(path)) throw invalidHarnessSync(t("files contains a duplicate path {path}", { path }));
    seen.add(path);
    if (typeof item.content !== "string") {
      throw invalidHarnessSync(t("The content of file {path} must be a string", { path }));
    }
    if (typeof item.sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(item.sha256)) {
      throw invalidHarnessSync(t("Invalid sha256 for file {path}", { path }));
    }
    const content = Buffer.from(item.content, "utf8");
    if (content.length > MAX_PLUGIN_HARNESS_FILE_BYTES) {
      throw invalidHarnessSync(
        t("File {path} exceeds the per-file limit of {max} bytes", { path, max: MAX_PLUGIN_HARNESS_FILE_BYTES }),
      );
    }
    totalBytes += content.length;
    if (totalBytes > MAX_PLUGIN_HARNESS_TOTAL_BYTES) {
      throw invalidHarnessSync(
        t("Harness files exceed the total size limit of {max} bytes", { max: MAX_PLUGIN_HARNESS_TOTAL_BYTES }),
      );
    }
    const sha256 = createHash("sha256").update(content).digest("hex");
    if (sha256 !== item.sha256.toLowerCase()) {
      throw invalidHarnessSync(t("The sha256 of file {path} does not match its content", { path }));
    }
    files.push({ path, content, sha256 });
  }
  if (adapter) {
    if (!seen.has(adapter.entry)) {
      throw invalidHarnessSync(t("harness.adapter.entry must appear in files: {entry}", { entry: adapter.entry }));
    }
    for (const path of adapter.files || []) {
      if (!seen.has(path)) {
        throw invalidHarnessSync(t("{path} from harness.adapter.files is not provided in files", { path }));
      }
    }
  }
  return files;
}

function normalizePluginHarnessStrict(raw, index) {
  if (!isPlainObject(raw)) {
    throw invalidHarnessSync(t("harnesses[{index}].harness must be an object", { index }));
  }
  if (typeof raw.id !== "string" || !HARNESS_ID_RE.test(raw.id)) {
    throw invalidHarnessSync(t("harnesses[{index}].harness.id is invalid", { index }));
  }
  if (typeof raw.kind !== "string" || !HARNESS_ID_RE.test(raw.kind)) {
    throw invalidHarnessSync(t("harnesses[{index}].harness.kind is invalid", { index }));
  }
  if (typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > MAX_PLUGIN_HARNESS_NAME_CHARS) {
    throw invalidHarnessSync(
      t("harness {id} name must be a non-empty string of at most {max} characters", {
        id: raw.id,
        max: MAX_PLUGIN_HARNESS_NAME_CHARS,
      }),
    );
  }
  if (raw.description !== undefined && typeof raw.description !== "string") {
    throw invalidHarnessSync(t("harness {id} description must be a string", { id: raw.id }));
  }
  if (raw.supportsOnlyA !== undefined && typeof raw.supportsOnlyA !== "boolean") {
    throw invalidHarnessSync(t("harness {id} supportsOnlyA must be a boolean", { id: raw.id }));
  }
  if (raw.creatable !== undefined && typeof raw.creatable !== "boolean") {
    throw invalidHarnessSync(t("harness {id} creatable must be a boolean", { id: raw.id }));
  }
  const args = normalizePluginStringArray(raw.args, t("harness {id} {field}", { id: raw.id, field: "args" }));
  const versionArgs = normalizePluginStringArray(
    raw.versionArgs,
    t("harness {id} {field}", { id: raw.id, field: "versionArgs" }),
  );
  let version;
  if (raw.version !== undefined) {
    if (typeof raw.version !== "string" || !raw.version.trim() || raw.version.length > MAX_PLUGIN_HARNESS_VERSION_CHARS) {
      throw invalidHarnessSync(t("harness {id} version must be a valid string", { id: raw.id }));
    }
    version = raw.version;
  }
  const env = normalizePluginHarnessEnvStrict(raw.env, t("harness {id} {field}", { id: raw.id, field: "env" }));
  const onlyA = normalizePluginOnlyAStrict(raw.onlyA);
  if (raw.supportsOnlyA === true && !onlyA) {
    throw invalidHarnessSync(
      t("harness {id} declares supportsOnlyA=true and must provide non-empty onlyA.args or onlyA.env", {
        id: raw.id,
      }),
    );
  }
  const secrets = normalizePluginSecretsStrict(raw.secrets);
  const adapter = normalizePluginAdapterStrict(raw.adapter);
  const environment = raw.environment === undefined ? "auto" : raw.environment;
  if (environment !== "auto" && environment !== "system" && environment !== "managed") {
    throw invalidHarnessSync(t("harness {id} environment must be auto, system, or managed", { id: raw.id }));
  }
  let command;
  if (adapter) {
    if (raw.command !== undefined) {
      throw invalidHarnessSync(t("adapter harness {id} cannot also provide command", { id: raw.id }));
    }
  } else {
    if (typeof raw.command !== "string" || !raw.command.trim()) {
      throw invalidHarnessSync(t("harness {id} command must be a non-empty string", { id: raw.id }));
    }
    command = raw.command;
  }
  const harness = {
    id: raw.id,
    kind: raw.kind,
    name: raw.name,
    args,
    supportsOnlyA: Boolean(onlyA),
  };
  if (raw.minNodeVersion !== undefined) {
    const minNodeVersion = normalizeNodeMinVersion(raw.minNodeVersion);
    if (!minNodeVersion) {
      throw invalidHarnessSync(t("harness {id} minNodeVersion is invalid", { id: raw.id }));
    }
    harness.minNodeVersion = minNodeVersion;
  }
  if (raw.description !== undefined) harness.description = raw.description;
  if (command !== undefined) harness.command = command;
  harness.environment = environment;
  if (versionArgs.length) harness.versionArgs = versionArgs;
  if (version !== undefined) harness.version = version;
  let pluginConnectionId;
  if (raw.pluginConnectionId !== undefined) {
    if (
      typeof raw.pluginConnectionId !== "string" ||
      !raw.pluginConnectionId.trim() ||
      raw.pluginConnectionId.trim().length > MAX_PLUGIN_HARNESS_CONNECTION_ID_CHARS ||
      /[\x00-\x1f\x7f]/.test(raw.pluginConnectionId)
    ) {
      throw invalidHarnessSync(t("harness {id} pluginConnectionId is invalid", { id: raw.id }));
    }
    pluginConnectionId = raw.pluginConnectionId.trim();
  }
  if (pluginConnectionId) harness.pluginConnectionId = pluginConnectionId;
  if (raw.creatable === false) harness.creatable = false;
  if (env) harness.env = env;
  if (onlyA) harness.onlyA = onlyA;
  if (adapter) harness.adapter = { entry: adapter.entry };
  if (secrets) harness.secrets = secrets;
  return { harness, adapter };
}

function validatePluginHarnessSync(params) {
  const list = params?.harnesses;
  if (list === undefined) throw invalidHarnessSync(t("Missing harnesses array"));
  if (!Array.isArray(list)) throw invalidHarnessSync(t("harnesses must be an array"));
  if (list.length > MAX_PLUGIN_HARNESSES) {
    throw invalidHarnessSync(t("Too many plugin harnesses: the limit is {max}", { max: MAX_PLUGIN_HARNESSES }));
  }
  const seenIds = new Set();
  const seenKinds = new Set();
  const entries = [];
  for (let index = 0; index < list.length; index++) {
    const entry = list[index];
    if (!isPlainObject(entry)) {
      throw invalidHarnessSync(t("harnesses[{index}] must be an object", { index }));
    }
    if (typeof entry.pluginId !== "string" || !PLUGIN_ID_RE.test(entry.pluginId)) {
      throw invalidHarnessSync(t("harnesses[{index}].pluginId is invalid", { index }));
    }
    let pluginVersion = null;
    if (entry.pluginVersion !== undefined && entry.pluginVersion !== null) {
      if (typeof entry.pluginVersion !== "string" || entry.pluginVersion.length > MAX_PLUGIN_HARNESS_VERSION_CHARS) {
        throw invalidHarnessSync(t("harnesses[{index}].pluginVersion is invalid", { index }));
      }
      pluginVersion = entry.pluginVersion;
    }
    const { harness, adapter } = normalizePluginHarnessStrict(entry.harness, index);
    if (seenIds.has(harness.id)) throw invalidHarnessSync(t("Duplicate harness id: {id}", { id: harness.id }));
    if (seenKinds.has(harness.kind)) {
      throw invalidHarnessSync(t("Duplicate harness kind: {kind}", { kind: harness.kind }));
    }
    let minNodeVersion = null;
    if (entry.minNodeVersion !== undefined) {
      minNodeVersion = normalizeNodeMinVersion(entry.minNodeVersion);
      if (!minNodeVersion) {
        throw invalidHarnessSync(t("harnesses[{index}].minNodeVersion is invalid", { index }));
      }
    }
    seenIds.add(harness.id);
    seenKinds.add(harness.kind);
    const files = normalizePluginHarnessFilesStrict(entry.files, adapter);
    entries.push({ pluginId: entry.pluginId, pluginVersion, harness, ...(minNodeVersion ? { minNodeVersion } : {}), files });
  }
  return entries;
}

function deploymentIntact({ files }) {
  try {
    for (const [path, expected] of files) {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size !== expected.length || !readFileSync(path).equals(expected)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Replace the deployed plugin harness tree and registry with the desired set.
 * Files are staged first, then the old directory and registry are moved aside
 * and swapped in; any failure restores the previous state. Registry contains
 * only descriptors (secret mapping names, no values and no file contents).
 */
function deployPluginHarnesses(entries) {
  const root = harnessDeploymentRoot();
  const baseDir = pluginHarnessRootDir();
  const registryFile = pluginHarnessRegistryFile();
  const files = new Map();
  const registryText =
    entries.length === 0
      ? null
      : JSON.stringify(
          {
            version: 1,
            harnesses: entries.map(({ pluginId, pluginVersion, harness, minNodeVersion }) => ({
              pluginId,
              pluginVersion,
              harness,
              ...(minNodeVersion ? { minNodeVersion } : {}),
            })),
          },
          null,
          2,
        ) + "\n";
  const suffix = randomUUID();
  const stageDir = join(root, `.plugin-harnesses.stage-${suffix}`);
  const backupDir = join(root, `.plugin-harnesses.backup-${suffix}`);
  const registryTemp = join(root, `.plugin-harnesses.json.tmp-${suffix}`);
  const registryBackup = join(root, `.plugin-harnesses.json.bak-${suffix}`);
  let stageCreated = false;
  let baseBackedUp = false;
  let baseInstalled = false;
  let registryBackedUp = false;
  let registryInstalled = false;
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    mkdirSync(stageDir, { recursive: true });
    stageCreated = true;
    for (const entry of entries) {
      for (const file of entry.files) {
        const target = pluginHarnessTreePath(stageDir, entry.pluginId, file.path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.content, { mode: 0o600 });
        files.set(pluginHarnessFilePath(entry.pluginId, file.path), file.content);
        try {
          chmodSync(target, 0o600);
        } catch {
          /* best effort on filesystems without POSIX modes */
        }
      }
    }
    if (registryText !== null) {
      writeFileSync(registryTemp, registryText, { mode: 0o600 });
      files.set(registryFile, Buffer.from(registryText));
      try {
        chmodSync(registryTemp, 0o600);
      } catch {
        /* best effort */
      }
    }
    if (existsSync(baseDir)) {
      renameSync(baseDir, backupDir);
      baseBackedUp = true;
    }
    renameSync(stageDir, baseDir);
    stageCreated = false;
    baseInstalled = true;
    if (existsSync(registryFile)) {
      renameSync(registryFile, registryBackup);
      registryBackedUp = true;
    }
    if (registryText !== null) {
      renameSync(registryTemp, registryFile);
      registryInstalled = true;
    }
    if (baseBackedUp) {
      try {
        rmSync(backupDir, { recursive: true, force: true });
      } catch {
        /* best effort cleanup */
      }
      baseBackedUp = false;
    }
    if (registryBackedUp) {
      try {
        rmSync(registryBackup, { force: true });
      } catch {
        /* best effort cleanup */
      }
      registryBackedUp = false;
    }
  } catch (error) {
    try {
      if (registryInstalled) rmSync(registryFile, { force: true });
    } catch {
      /* ignore */
    }
    try {
      if (registryBackedUp) renameSync(registryBackup, registryFile);
    } catch {
      /* ignore */
    }
    try {
      if (baseInstalled) rmSync(baseDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    try {
      if (baseBackedUp) renameSync(backupDir, baseDir);
    } catch {
      /* ignore */
    }
    try {
      if (stageCreated) rmSync(stageDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    try {
      if (existsSync(registryTemp)) rmSync(registryTemp, { force: true });
    } catch {
      /* ignore */
    }
    throw acpError("EINTERNAL", t("Failed to deploy plugin harnesses: {error}", { error: error?.message || error }));
  }
  // Publish only after the swap succeeds. An empty sync revokes the old
  // snapshot too, so recovery can never resurrect a disabled plugin.
  if (connectionHarnessRoot) connectionDeployment = entries.length ? { entries, files } : null;
}

// ---------------------------------------------------------------------------
// Managed Harness tools: npm packages installed into
// ~/.acp-remote/harness-tools/<pluginId>/<harnessId>/ by harness.install.
// Their node_modules/.bin directories are prepended to the Host PATH so
// command-type plugin Harnesses (and AcpSession children, which inherit
// process.env) can resolve newly installed CLIs.
// ---------------------------------------------------------------------------

const harnessToolsRootDir = () => join(homedir(), ".acp-remote", "harness-tools");
const harnessProfilesRootDir = () => join(homedir(), ".acp-remote", "profiles");
const harnessCredentialsRootDir = () => join(homedir(), ".acp-remote", "credentials");
const CREDENTIAL_INITIALIZED_FILE = ".initialized";

function ensurePrivateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* best effort */ }
}

function managedHarnessProfileDir(profileId) {
  if (typeof profileId !== "string" || !profileId.trim()) return null;
  // Profile IDs come from the desktop, so keep the on-disk name independent
  // from path syntax and platform-specific reserved names.
  const digest = createHash("sha256").update(profileId.trim()).digest("hex").slice(0, 32);
  const root = harnessProfilesRootDir();
  ensurePrivateDir(root);
  const dir = join(root, digest);
  ensurePrivateDir(dir);
  return dir;
}

function listManagedHarnessProfiles() {
  const root = harnessProfilesRootDir();
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[a-f0-9]{32}$/.test(entry.name))
      .slice(0, 256)
      .map((entry) => ({ id: entry.name, directory: join(root, entry.name) }));
  } catch {
    return [];
  }
}

/** Copy a Host file into a managed Profile without replacing an existing one. */
function seedProfileFile(source, target) {
  try {
    if (!existsSync(source) || existsSync(target)) return false;
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    copyFileSync(source, target);
    chmodSync(target, 0o600);
    return true;
  } catch {
    return false;
  }
}

function validateCredentialRef(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > 200 ||
    /[\0\r\n]/.test(value)
  ) {
    throw acpError("EINVAL", t("credentialRef is invalid"));
  }
  return value.trim();
}

function credentialScopeKey(harnessKind, credentialRef) {
  const trimmed = typeof credentialRef === "string" ? credentialRef.trim() : "";
  return trimmed ? `ref:${trimmed}` : `kind:${harnessKind}`;
}

/** Digest of the credential scope (`ref:<credentialRef>` or `kind:<kind>`). */
export function credentialScopeDigest(harnessKind, credentialRef) {
  return createHash("sha256").update(credentialScopeKey(harnessKind, credentialRef)).digest("hex").slice(0, 32);
}

/** Shared credential directory for a Harness kind and optional credentialRef. */
export function managedHarnessCredentialDir(harnessKind, credentialRef) {
  return join(harnessCredentialsRootDir(), credentialScopeDigest(harnessKind, credentialRef));
}

function harnessCredentialFileSpec(harnessKind) {
  if (harnessKind === "codex") {
    return { fileName: "auth.json", markerName: ".acp-remote-codex-credentials" };
  }
  if (harnessKind === "dsh") {
    return { fileName: ".credentials.yaml", markerName: ".acp-remote-dsh-credentials" };
  }
  return null;
}

function harnessCredentialHostSource(harnessKind) {
  if (harnessKind === "codex") return join(homedir(), ".codex", "auth.json");
  if (harnessKind === "dsh") return join(homedir(), ".dsh", ".credentials.yaml");
  return null;
}

function createHarnessCredentialBinding(harnessKind, credentialRef, profileDir = null) {
  const spec = harnessCredentialFileSpec(harnessKind);
  if (!spec) return null;
  const trimmed = typeof credentialRef === "string" ? credentialRef.trim() : "";
  const scopeDigest = credentialScopeDigest(harnessKind, trimmed || null);
  const scopeDir = join(harnessCredentialsRootDir(), scopeDigest);
  return {
    kind: harnessKind,
    credentialRef: trimmed || null,
    scopeKey: credentialScopeKey(harnessKind, trimmed || null),
    scopeDigest,
    scopeDir,
    canonicalPath: join(scopeDir, spec.fileName),
    initializedPath: join(scopeDir, CREDENTIAL_INITIALIZED_FILE),
    fileName: spec.fileName,
    markerName: spec.markerName,
    hostSource: harnessCredentialHostSource(harnessKind),
    profileDir: profileDir || null,
  };
}

function ensureCredentialScopeDir(binding) {
  ensurePrivateDir(harnessCredentialsRootDir());
  ensurePrivateDir(binding.scopeDir);
}

function profileMarkerMatchesCredentialScope(profileDir, binding) {
  try {
    return readFileSync(join(profileDir, binding.markerName), "utf8").trim() === binding.scopeDigest;
  } catch {
    return false;
  }
}

function listProfilesMatchingCredentialScope(binding) {
  const directories = [];
  for (const profile of listManagedHarnessProfiles()) {
    if (profileMarkerMatchesCredentialScope(profile.directory, binding)) {
      directories.push(profile.directory);
    }
  }
  return directories;
}

function writeCredentialMarker(profileDir, binding) {
  try {
    ensurePrivateDir(profileDir);
    const markerPath = join(profileDir, binding.markerName);
    writeFileSync(markerPath, binding.scopeDigest, { mode: 0o600 });
    try { chmodSync(markerPath, 0o600); } catch { /* best effort */ }
    return true;
  } catch {
    return false;
  }
}

function readInitializedCredentialKinds(scopeDir) {
  try {
    return new Set(
      readFileSync(join(scopeDir, CREDENTIAL_INITIALIZED_FILE), "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

function credentialScopeInitialized(binding) {
  return readInitializedCredentialKinds(binding.scopeDir).has(binding.kind);
}

function markCredentialScopeInitialized(binding) {
  try {
    ensureCredentialScopeDir(binding);
    const kinds = readInitializedCredentialKinds(binding.scopeDir);
    kinds.add(binding.kind);
    const initializedPath = join(binding.scopeDir, CREDENTIAL_INITIALIZED_FILE);
    writeFileSync(initializedPath, `${[...kinds].sort().join("\n")}\n`, { mode: 0o600 });
    try { chmodSync(initializedPath, 0o600); } catch { /* best effort */ }
  } catch {
    /* best effort */
  }
}

function readCredentialFileInfo(path, { follow = true } = {}) {
  try {
    const stat = follow ? statSync(path) : lstatSync(path);
    if (!stat.isFile()) return null;
    return { path, content: readFileSync(path), mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

function atomicWriteCredentialFile(target, content) {
  ensurePrivateDir(dirname(target));
  const tempPath = join(
    dirname(target),
    `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    writeFileSync(tempPath, content, { mode: 0o600 });
    try { chmodSync(tempPath, 0o600); } catch { /* best effort */ }
    renameSync(tempPath, target);
    try { chmodSync(target, 0o600); } catch { /* best effort */ }
  } catch (error) {
    try { rmSync(tempPath, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

function selectNewestCredentialSource(sources) {
  let newest = null;
  for (const source of sources) {
    if (!source) continue;
    if (!newest || source.mtimeMs > newest.mtimeMs) newest = source;
  }
  return newest;
}

function removeFileIfPresent(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isDirectory()) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false;
  }
}

function linkCredentialFile(canonicalPath, targetPath) {
  ensurePrivateDir(dirname(targetPath));
  let current = null;
  try { current = lstatSync(targetPath); } catch { /* missing */ }
  if (current) {
    if (current.isDirectory()) return null;
    if (current.isSymbolicLink()) {
      try {
        if (realpathSync(targetPath) === realpathSync(canonicalPath)) return "symlink";
      } catch {
        /* broken symlink: replace below */
      }
    }
    try {
      unlinkSync(targetPath);
    } catch {
      return null;
    }
  }
  try {
    symlinkSync(canonicalPath, targetPath, "file");
    return "symlink";
  } catch {
    /*
     * Fall back to a private copy when symlinks are unavailable (for example
     * Windows without symlink privilege). Do not use hard links: Codex's
     * atomic credential replacement rejects hard-linked auth files.
     */
  }
  try {
    copyFileSync(canonicalPath, targetPath);
    chmodSync(targetPath, 0o600);
    return "copy";
  } catch {
    return null;
  }
}

function relinkCredentialScopeProfiles(binding, extraProfileDirs = []) {
  const directories = new Set(
    listProfilesMatchingCredentialScope(binding).map((directory) => resolve(directory)),
  );
  for (const directory of extraProfileDirs) {
    if (typeof directory === "string" && directory) directories.add(resolve(directory));
  }
  if (binding.profileDir) directories.add(resolve(binding.profileDir));
  for (const directory of directories) {
    linkCredentialFile(binding.canonicalPath, join(directory, binding.fileName));
  }
}

function removeCredentialPathsForScope(binding, extraProfileDir = null) {
  const directories = new Set(
    listProfilesMatchingCredentialScope(binding).map((directory) => resolve(directory)),
  );
  if (extraProfileDir) directories.add(resolve(extraProfileDir));
  if (binding.profileDir) directories.add(resolve(binding.profileDir));
  for (const directory of directories) {
    removeFileIfPresent(join(directory, binding.fileName));
  }
}

function clearHarnessCredentialScope(binding, { extraProfileDir = null } = {}) {
  if (!binding) return false;
  ensureCredentialScopeDir(binding);
  // Keep the scope marked initialized so a later session cannot seed from an
  // old Host auth file and resurrect the logged-out account.
  markCredentialScopeInitialized(binding);
  let changed = removeFileIfPresent(binding.canonicalPath);
  const directories = new Set(
    listProfilesMatchingCredentialScope(binding).map((directory) => resolve(directory)),
  );
  if (extraProfileDir) directories.add(resolve(extraProfileDir));
  if (binding.profileDir) directories.add(resolve(binding.profileDir));
  for (const directory of directories) {
    if (removeFileIfPresent(join(directory, binding.fileName))) changed = true;
  }
  return changed;
}

function syncHarnessCredentialScope(binding, { currentProfileDir = null } = {}) {
  if (!binding) return;
  ensureCredentialScopeDir(binding);
  const profileDir = currentProfileDir || binding.profileDir || null;
  let currentMarkerState = "none";
  if (profileDir) {
    let previousDigest = null;
    try {
      previousDigest = readFileSync(join(profileDir, binding.markerName), "utf8").trim();
    } catch {
      /* unbound legacy Profile */
    }
    currentMarkerState =
      previousDigest === null
        ? "none"
        : previousDigest === binding.scopeDigest
          ? "same"
          : "other";
    writeCredentialMarker(profileDir, binding);
  }

  const canonicalInfo = readCredentialFileInfo(binding.canonicalPath);
  const initialized = credentialScopeInitialized(binding) || Boolean(canonicalInfo);

  // Candidate sources: the Host user's config plus regular credential files
  // from every Profile already bound to this credential scope. A Profile that
  // was previously bound to a different scope is skipped so credentials can
  // never leak across scopes during re-binding.
  const sources = [];
  const hostInfo = readCredentialFileInfo(binding.hostSource);
  if (hostInfo) sources.push(hostInfo);
  const scopeProfileDirs = listProfilesMatchingCredentialScope(binding);
  const resolvedCurrent = profileDir ? resolve(profileDir) : null;
  for (const directory of scopeProfileDirs) {
    if (resolvedCurrent && resolve(directory) === resolvedCurrent && currentMarkerState === "other") {
      continue;
    }
    const info = readCredentialFileInfo(join(directory, binding.fileName), { follow: false });
    if (info) sources.push(info);
  }
  if (
    resolvedCurrent &&
    !scopeProfileDirs.some((directory) => resolve(directory) === resolvedCurrent) &&
    currentMarkerState !== "other"
  ) {
    // Legacy Profile directories outside the managed root can still seed the
    // scope on first use.
    const info = readCredentialFileInfo(join(profileDir, binding.fileName), { follow: false });
    if (info) sources.push(info);
  }

  if (!canonicalInfo) {
    if (initialized) {
      // Already initialized (for example after logout): keep the account
      // logged out instead of reviving stale Host/Profile credentials.
      markCredentialScopeInitialized(binding);
      removeCredentialPathsForScope(binding, profileDir);
      return;
    }
    const newest = selectNewestCredentialSource(sources);
    if (!newest) {
      markCredentialScopeInitialized(binding);
      removeCredentialPathsForScope(binding, profileDir);
      return;
    }
    try {
      atomicWriteCredentialFile(binding.canonicalPath, newest.content);
    } catch {
      return;
    }
    markCredentialScopeInitialized(binding);
    relinkCredentialScopeProfiles(binding, [profileDir]);
    return;
  }

  if (!credentialScopeInitialized(binding)) markCredentialScopeInitialized(binding);
  try { chmodSync(binding.canonicalPath, 0o600); } catch { /* best effort */ }

  const newest = selectNewestCredentialSource(sources);
  const shouldUpdate =
    newest &&
    newest.mtimeMs > canonicalInfo.mtimeMs &&
    !newest.content.equals(canonicalInfo.content);
  if (shouldUpdate) {
    try {
      atomicWriteCredentialFile(binding.canonicalPath, newest.content);
    } catch {
      /* keep linking to the previous canonical file */
    }
    // A rewrite changes the canonical file; relink every route Profile so
    // copy-fallback profiles also see the new credentials.
    relinkCredentialScopeProfiles(binding, [profileDir]);
    return;
  }
  if (profileDir) {
    linkCredentialFile(binding.canonicalPath, join(profileDir, binding.fileName));
  }
}

function syncHarnessCredentialFromProfile(binding, profileDir = null) {
  if (!binding) return false;
  const directory = profileDir || binding.profileDir;
  if (!directory) return false;
  const profileInfo = readCredentialFileInfo(join(directory, binding.fileName));
  if (!profileInfo) return false;
  ensureCredentialScopeDir(binding);
  const canonicalInfo = readCredentialFileInfo(binding.canonicalPath);
  if (!canonicalInfo || !canonicalInfo.content.equals(profileInfo.content)) {
    try {
      atomicWriteCredentialFile(binding.canonicalPath, profileInfo.content);
    } catch {
      return false;
    }
  }
  try { chmodSync(binding.canonicalPath, 0o600); } catch { /* best effort */ }
  markCredentialScopeInitialized(binding);
  relinkCredentialScopeProfiles(binding, [directory]);
  return true;
}

function clearProfileCredentialBindingForExplicitEnvironment(profileDir, harnessKind) {
  const spec = harnessCredentialFileSpec(harnessKind);
  if (!spec) return;
  const markerPath = join(profileDir, spec.markerName);
  if (!existsSync(markerPath)) return;
  removeFileIfPresent(join(profileDir, spec.fileName));
  removeFileIfPresent(markerPath);
}

function seedCodexProfileConfig(dir) {
  // Only the Host user's own Codex config seeds a Profile. Other route
  // Profiles are isolated session/config state and must not leak into it.
  seedProfileFile(join(homedir(), ".codex", "config.toml"), join(dir, "config.toml"));
}

function seedDshProfilePatch(dir) {
  const source = join(homedir(), ".dsh");
  const targetPatch = join(dir, "profiles", "acp", "cordis.patch.yml");
  const sourcePatch = join(source, "profiles", "acp", "cordis.patch.yml");
  let seedPatch = !existsSync(targetPatch);
  if (!seedPatch) {
    try {
      seedPatch = isEmptyDshProfilePatch(readFileSync(targetPatch, "utf8"));
    } catch {
      seedPatch = false;
    }
  }
  if (seedPatch && existsSync(sourcePatch)) {
    try {
      mkdirSync(dirname(targetPatch), { recursive: true, mode: 0o700 });
      copyFileSync(sourcePatch, targetPatch);
      chmodSync(targetPatch, 0o600);
    } catch {
      /* best effort: the Harness can still create its own defaults */
    }
  }
}

/** DSH scaffold writes only comments and `[]` to an untouched profile patch. */
function isEmptyDshProfilePatch(content) {
  if (typeof content !== "string") return false;
  const meaningful = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .join("\n")
    .trim();
  return meaningful === "" || meaningful === "[]";
}

function prepareHarnessProfileFiles(sessionHarness, dir, credentialRef = null) {
  if (!dir) return null;
  if (sessionHarness.kind === "codex") {
    if (sessionHarness.env?.CODEX_HOME) return null;
    seedCodexProfileConfig(dir);
    const binding = createHarnessCredentialBinding("codex", credentialRef, dir);
    syncHarnessCredentialScope(binding, { currentProfileDir: dir });
    return binding;
  }
  if (sessionHarness.kind === "dsh") {
    if (sessionHarness.env?.DSH_HOME) return null;
    seedDshProfilePatch(dir);
    // A DSH credentials file outranks process env. When the desktop injects an
    // explicit DEEPSEEK_API_KEY (saved in the Harness credential form), keep
    // the Profile free of a shared credentials file so the chosen key wins.
    if (sessionHarness.env?.DEEPSEEK_API_KEY?.trim()) {
      clearProfileCredentialBindingForExplicitEnvironment(dir, "dsh");
      return null;
    }
    const binding = createHarnessCredentialBinding("dsh", credentialRef, dir);
    syncHarnessCredentialScope(binding, { currentProfileDir: dir });
    return binding;
  }
  return null;
}

/**
 * The Codex and DSH CLIs keep their login/session files in CODEX_HOME/DSH_HOME.
 * Beta12 moved those roots into isolated Profile directories, but an empty
 * directory loses the user's existing login and self-hosted provider config
 * (for example Codex `config.toml` + `auth.json`). Seed a new or untouched
 * Profile from the Host user's existing configuration, while keeping an
 * explicit Profile override and existing Profile files authoritative.
 *
 * Credentials are shared per credential scope in
 * ~/.acp-remote/credentials/<digest>/ and linked into each Profile instead of
 * being copied, so multiple route Profiles share one login.
 */
export function seedHarnessProfileEnvironment(sessionHarness, dir, credentialRef = null) {
  const normalizedCredentialRef =
    credentialRef === undefined || credentialRef === null ? null : validateCredentialRef(credentialRef);
  prepareHarnessProfileFiles(sessionHarness, dir, normalizedCredentialRef);
}

export function applyHarnessProfileEnvironment(sessionHarness, profileId, profileRevision, credentialRef = null) {
  const dir = managedHarnessProfileDir(profileId);
  if (!dir) return null;
  const normalizedCredentialRef =
    credentialRef === undefined || credentialRef === null ? null : validateCredentialRef(credentialRef);
  const env = { ...(sessionHarness.env || {}) };
  env.ACP_REMOTE_PROFILE_DIR = dir;
  if (profileRevision) env.ACP_REMOTE_PROFILE_REVISION = String(profileRevision);
  delete sessionHarness.acpRemoteCredential;
  // These are the supported per-process configuration roots for the two
  // official CLIs. An explicit plugin setting remains authoritative.
  if (sessionHarness.kind === "codex" && !env.CODEX_HOME) {
    seedCodexProfileConfig(dir);
    const binding = createHarnessCredentialBinding("codex", normalizedCredentialRef, dir);
    syncHarnessCredentialScope(binding, { currentProfileDir: dir });
    sessionHarness.acpRemoteCredential = binding;
    env.CODEX_HOME = dir;
  }
  if (sessionHarness.kind === "dsh" && !env.DSH_HOME) {
    mkdirSync(join(dir, "profiles", "acp"), { recursive: true, mode: 0o700 });
    seedDshProfilePatch(dir);
    if (!env.DEEPSEEK_API_KEY?.trim()) {
      const binding = createHarnessCredentialBinding("dsh", normalizedCredentialRef, dir);
      syncHarnessCredentialScope(binding, { currentProfileDir: dir });
      sessionHarness.acpRemoteCredential = binding;
    } else {
      clearProfileCredentialBindingForExplicitEnvironment(dir, "dsh");
    }
    env.DSH_HOME = dir;
  }
  sessionHarness.env = env;
  return dir;
}

// ---------------------------------------------------------------------------
// Guided Harness sign-in jobs (`harness.auth`).
//
// The desktop starts a short-lived login command (for example
// `codex login --device-auth`) on the Host, streams its output to the settings
// page, and can forward a pasted verification code or cancel the job. The
// command runs with the same environment/profile binding as a real session so
// credentials land in the isolated Profile directory the Harness uses.
// ---------------------------------------------------------------------------

/** Map of loginId -> running sign-in job. Never persisted. */
const authJobs = new Map();

/** Strip terminal escape/control sequences and normalize line endings. */
export function stripTerminalControl(text) {
  return String(text ?? "")
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-_]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function collectAuthJobSecrets(env) {
  const values = new Set();
  for (const [key, value] of Object.entries(env || {})) {
    if (typeof value !== "string" || value.length < 6) continue;
    if (hostEnvFileKeys.has(key.toLowerCase()) || /(?:key|token|secret|passw|credential|auth|cookie)/i.test(key)) {
      values.add(value);
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

function redactAuthJobText(text, secrets) {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  return out;
}

function validateAuthLoginId(value) {
  if (typeof value !== "string" || !value || value.length > 80 || /[\x00-\x1f\x7f]/.test(value)) {
    throw acpError("EINVAL", t("harness.auth loginId is invalid"));
  }
  return value;
}

function validateHarnessAuthParams(params) {
  if (!isPlainObject(params)) throw acpError("EINVAL", t("harness.auth params must be an object"));
  const { pluginId, harnessId, methodId } = params;
  if (typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId)) {
    throw acpError("EINVAL", t("harness.auth pluginId is invalid"));
  }
  if (typeof harnessId !== "string" || !HARNESS_ID_RE.test(harnessId)) {
    throw acpError("EINVAL", t("harness.auth harnessId is invalid"));
  }
  if (typeof methodId !== "string" || !AUTH_METHOD_ID_RE.test(methodId)) {
    throw acpError("EINVAL", t("harness.auth methodId is invalid"));
  }
  const command = typeof params.command === "string" ? params.command.trim() : "";
  if (!command || command.length > 1000 || /[\0\r\n]/.test(command)) {
    throw acpError("EINVAL", t("Sign-in command is invalid or too long"));
  }
  if (params.args !== undefined && !Array.isArray(params.args)) {
    throw acpError("EINVAL", t("Sign-in command arguments must be an array of strings"));
  }
  const args = [];
  for (const item of params.args || []) {
    if (typeof item !== "string") {
      throw acpError("EINVAL", t("Sign-in command arguments must be an array of strings"));
    }
    if (item.length > 1000) {
      throw acpError("EINVAL", t("Each sign-in argument must be a string of at most {max} characters", { max: 1000 }));
    }
    if (/[\0\r\n]/.test(item)) {
      throw acpError("EINVAL", t("Each sign-in argument must not contain NUL, CR, or LF characters"));
    }
    args.push(item);
  }
  if (args.length > 64) {
    throw acpError("EINVAL", t("Sign-in command arguments must be an array of strings"));
  }
  let profileId = null;
  if (params.profileId !== undefined && params.profileId !== null) {
    if (
      typeof params.profileId !== "string" ||
      !params.profileId.trim() ||
      params.profileId.length > 200 ||
      /[\0\r\n]/.test(params.profileId)
    ) {
      throw acpError("EINVAL", t("harness.auth profileId is invalid"));
    }
    profileId = params.profileId;
  }
  let credentialRef = null;
  if (params.credentialRef !== undefined && params.credentialRef !== null) {
    credentialRef = validateCredentialRef(params.credentialRef);
  }
  const profileRevision =
    typeof params.profileRevision === "string" &&
    params.profileRevision.length <= 200 &&
    !/[\0\r\n]/.test(params.profileRevision)
      ? params.profileRevision
      : null;
  const env = normalizeHarnessEnv(params.env);
  let stdin = null;
  if (params.stdin !== undefined && params.stdin !== null) {
    if (typeof params.stdin !== "string" || !params.stdin || params.stdin.length > 20000 || params.stdin.includes("\0")) {
      throw acpError("EINVAL", t("Sign-in stdin is invalid"));
    }
    stdin = params.stdin;
  }
  let timeoutMs = AUTH_JOB_TIMEOUT_MS;
  if (params.timeoutMs !== undefined && params.timeoutMs !== null) {
    const value = Number(params.timeoutMs);
    if (!Number.isFinite(value) || value < 1000 || value > AUTH_JOB_TIMEOUT_MS) {
      throw acpError("EINVAL", t("Sign-in timeout is invalid"));
    }
    timeoutMs = Math.floor(value);
  }
  return {
    pluginId,
    harnessId,
    methodId,
    command,
    args,
    env,
    profileId,
    profileRevision,
    credentialRef,
    stdin,
    wait: params.wait === true,
    timeoutMs,
  };
}

function resolveAuthJobCommand(command, args, env, harness, cwd) {
  const expanded = expandHomePath(command);
  const pathKey = findPathEnvKey(env, process.platform);
  let resolved = resolveCommandOnPath(expanded, {
    envPath: env[pathKey] || "",
    env,
    isFile: isExecutableCommandFile,
    cwd,
  });
  if (!resolved && typeof harness?.managedBinDir === "string" && harness.managedBinDir) {
    const name = basename(expanded).replace(/\.(?:cmd|bat|exe|sh)$/i, "");
    resolved = resolveCommandOnPath(join(harness.managedBinDir, name), {
      envPath: "",
      isFile: isExecutableCommandFile,
      cwd,
    });
  }
  if (!resolved) {
    throw acpError("EINVAL", t("Sign-in command not found on the Host: {command}", { command: expanded }));
  }
  return buildSpawnSpec(resolved, args);
}

function emitAuthJobEvent(job, event, { force = false } = {}) {
  if (job.suppressEvents) return;
  if (job.finished && !force) return;
  if (!job.ready) {
    job.pendingEvents.push(event);
    return;
  }
  try {
    send({
      method: "harness.authProgress",
      params: {
        loginId: job.id,
        pluginId: job.pluginId,
        harnessId: job.harnessId,
        methodId: job.methodId,
        ...event,
      },
    });
  } catch {
    /* progress notifications are best-effort */
  }
}

function activateAuthJob(job) {
  job.ready = true;
  const pending = job.pendingEvents.splice(0);
  for (const event of pending) emitAuthJobEvent(job, event, { force: true });
}

function finishAuthJob(job, { phase, error = null, exitCode = null, signal = null }) {
  if (job.finished) return;
  job.finished = true;
  job.phase = phase;
  if (job.timer) clearTimeout(job.timer);
  job.timer = null;
  emitAuthJobEvent(
    job,
    {
      phase,
      ...(error ? { error: redactAuthJobText(String(error), job.secrets) } : {}),
      exitCode: exitCode ?? null,
      signal: signal ?? null,
    },
    { force: true },
  );
  authJobs.delete(job.id);
  job.resolveDone?.({
    phase,
    error: error ? redactAuthJobText(String(error), job.secrets) : null,
    exitCode: exitCode ?? null,
    signal: signal ?? null,
    output: job.output,
  });
}

function authCommandIsLogout(command, args) {
  const parts = [command, ...(Array.isArray(args) ? args : [])];
  return parts.some((part) => typeof part === "string" && /logout/i.test(part));
}

function finalizeHarnessAuthCredentials(job) {
  const binding = job.credentialBinding;
  if (!binding) return;
  if (authCommandIsLogout(job.command, job.args)) {
    clearHarnessCredentialScope(binding, { extraProfileDir: job.profileDir });
    return;
  }
  // A successful login may have atomically replaced the Profile credential
  // symlink with a new regular file. Copy that content back into the shared
  // canonical file and relink every Profile bound to this scope.
  syncHarnessCredentialFromProfile(binding, job.profileDir);
}

function startHarnessAuthJob(params, requestedLoginId = null) {
  const {
    pluginId,
    harnessId,
    methodId,
    command,
    args,
    env: extraEnv,
    profileId,
    profileRevision,
    credentialRef,
    stdin,
    wait,
    timeoutMs,
  } = validateHarnessAuthParams(params);
  let active = 0;
  for (const job of authJobs.values()) {
    if (!job.finished) active += 1;
  }
  if (active >= MAX_AUTH_JOBS) {
    throw acpError(
      "EBUSY",
      t("Too many sign-in jobs are already running; wait for one to finish or cancel it"),
    );
  }
  if (requestedLoginId && authJobs.has(requestedLoginId)) {
    throw acpError("EBUSY", t("Sign-in job is not running"));
  }
  const harness = discoverHarnesses().harnesses.find((item) => item.id === harnessId);
  if (!harness) {
    throw acpError("ENOENT", t("The specified harness instance is unavailable"));
  }
  const sessionHarness = { ...harness };
  const mergedEnv = { ...(harness.env || {}), ...(extraEnv || {}) };
  if (Object.keys(mergedEnv).length) sessionHarness.env = mergedEnv;
  else delete sessionHarness.env;
  const profileDir = applyHarnessProfileEnvironment(sessionHarness, profileId, profileRevision, credentialRef);
  const credentialBinding = sessionHarness.acpRemoteCredential || null;
  const env = withNodeEnvProxy({ ...process.env, ...(sessionHarness.env || {}) });
  applyHarnessEnvironmentPath(env, sessionHarness);
  const cwd = profileDir || homedir();
  const spec = resolveAuthJobCommand(command, args, env, sessionHarness, cwd);
  const detached = process.platform !== "win32";
  let child;
  try {
    child = spawn(spec.file, spec.args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
      detached,
    });
  } catch (error) {
    throw acpError("EINVAL", t("Failed to start sign-in command: {error}", { error: error?.message || String(error) }));
  }
  const job = {
    id: requestedLoginId || randomUUID(),
    pluginId,
    harnessId,
    methodId,
    profileId,
    command,
    args,
    profileDir,
    credentialRef,
    credentialBinding,
    harnessName: harness.name,
    child,
    detached,
    phase: "running",
    output: "",
    pendingEvents: [],
    secrets: [
      ...new Set([
        ...collectAuthJobSecrets(env),
        ...(stdin ? [stdin] : []),
      ]),
    ].sort((a, b) => b.length - a.length),
    ready: false,
    suppressEvents: wait,
    done: null,
    resolveDone: null,
    finished: false,
    cancelled: false,
    timedOut: false,
    timer: null,
    startedAt: Date.now(),
  };
  job.done = new Promise((resolveDone) => {
    job.resolveDone = resolveDone;
  });
  authJobs.set(job.id, job);
  const handleOutput = (chunk) => {
    if (job.finished) return;
    const cleaned = redactAuthJobText(stripTerminalControl(chunk), job.secrets);
    if (!cleaned) return;
    job.output = (job.output + cleaned).slice(-MAX_AUTH_OUTPUT_CHARS);
    for (let offset = 0; offset < cleaned.length; offset += MAX_AUTH_CHUNK_CHARS) {
      emitAuthJobEvent(job, {
        phase: "running",
        chunk: cleaned.slice(offset, offset + MAX_AUTH_CHUNK_CHARS),
      });
    }
  };
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", handleOutput);
  child.stderr?.on("data", handleOutput);
  child.stdin?.on("error", () => {
    /* surfaced through exit/error */
  });
  if (stdin) {
    try {
      child.stdin.write(stdin.endsWith("\n") ? stdin : `${stdin}\n`);
      child.stdin.end();
    } catch {
      /* surfaced through exit/error */
    }
  }
  child.on("error", (error) => {
    if (job.finished) return;
    finishAuthJob(job, {
      phase: "failed",
      error: t("Failed to start sign-in command: {error}", { error: error?.message || String(error) }),
    });
  });
  child.on("exit", (code, signal) => {
    if (job.finished) return;
    if (job.cancelled) {
      finishAuthJob(job, { phase: "cancelled", exitCode: code, signal });
      return;
    }
    if (job.timedOut) {
      finishAuthJob(job, { phase: "failed", error: t("Sign-in timed out"), exitCode: code, signal });
      return;
    }
    if (code === 0) {
      try {
        finalizeHarnessAuthCredentials(job);
      } catch (error) {
        log("failed to synchronize harness credentials", error?.message || error);
      }
      finishAuthJob(job, { phase: "succeeded", exitCode: code, signal });
      return;
    }
    const detail = code === null || code === undefined
      ? t("Sign-in command was terminated")
      : t("Sign-in command exited with code {code}", { code });
    finishAuthJob(job, { phase: "failed", error: detail, exitCode: code, signal });
  });
  job.timer = setTimeout(() => {
    if (job.finished) return;
    job.timedOut = true;
    void terminateProcessTree(job.child, { detached: job.detached }).catch(() => {});
  }, timeoutMs);
  job.timer.unref?.();
  return job;
}

async function stopAllAuthJobs() {
  const jobs = [...authJobs.values()];
  authJobs.clear();
  await Promise.allSettled(
    jobs.map(async (job) => {
      if (job.timer) clearTimeout(job.timer);
      job.cancelled = true;
      await terminateProcessTree(job.child, { graceMs: 300, detached: job.detached });
    }),
  );
}

// ACP Remote owns a small Node.js runtime cache so Harness installation does
// not require Node/npm to be preinstalled on a fresh Host. The runtime is
// selected with the same auto/system/managed policy as Harness commands.
const MANAGED_NODE_VERSION = process.env.ACP_REMOTE_NODE_VERSION || "24.22.3";
const MANAGED_NODE_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MANAGED_NODE_MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const managedNodeRootDir = () => join(homedir(), ".acp-remote", "runtimes", "node");
let managedNodeInstallPromise = null;

function nodeRuntimeTarget({ platform = process.platform, arch = process.arch, version = MANAGED_NODE_VERSION } = {}) {
  const osName = platform === "win32" ? "win" : platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : null;
  const nodeArch = arch === "x64" || arch === "arm64" ? arch : arch === "arm" && platform === "linux" ? "armv7l" : null;
  if (!osName || !nodeArch) return null;
  const base = `node-v${version}-${osName}-${nodeArch}`;
  const archive = `${base}.${platform === "win32" ? "zip" : "tar.gz"}`;
  const root = join(managedNodeRootDir(), version, `${osName}-${nodeArch}`);
  const dir = join(root, base);
  const bin = platform === "win32" ? join(dir, "node.exe") : join(dir, "bin", "node");
  const npm = platform === "win32" ? join(dir, "npm.cmd") : join(dir, "bin", "npm");
  return { version, osName, nodeArch, base, archive, url: `https://nodejs.org/dist/v${version}/${archive}`, root, dir, node: bin, npm };
}

function executableFile(candidate) {
  try {
    const info = statSync(candidate);
    return info.isFile() && (process.platform === "win32" || (info.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

function parseNodeVersion(value) {
  const text = String(value || "").trim();
  const match = text.match(/v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] || "",
  };
}

function normalizeNodeMinVersion(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || !/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(text)) return null;
  return text.replace(/^v/, "");
}

function nodeVersionAtLeast(value, minimum) {
  const actual = parseNodeVersion(value);
  if (!actual) return false;
  if (!minimum) return true;
  const required = parseNodeVersion(minimum);
  if (!required) return false;
  // Match npm/semver range semantics: a stable minimum never accepts a
  // prerelease build, even when its numeric version is higher (for example
  // Node v27.0.0-alpha does not satisfy >=24.22.3).
  if (actual.pre && !required.pre) return false;
  if (!actual.pre && required.pre) return true;
  for (const key of ["major", "minor", "patch"]) {
    if (actual[key] !== required[key]) return actual[key] > required[key];
  }
  if (actual.pre && required.pre) return actual.pre >= required.pre;
  return true;
}

function probeNodeBinaryVersion(binary) {
  if (!binary) return null;
  for (const flag of ["--version", "-v"]) {
    try {
      const out = execFileSync(binary, [flag], {
        timeout: 5000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: process.env,
        windowsHide: true,
      });
      const line = firstLine(out);
      const match = line && line.match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/);
      if (match) {
        const version = match[0];
        return version.startsWith("v") ? version : `v${version}`;
      }
    } catch {
      /* try the short flag next */
    }
  }
  return null;
}

function isElectronHostExecutable(candidate) {
  if (!process.versions.electron) return false;
  try {
    return realpathSync(candidate) === realpathSync(process.execPath);
  } catch {
    return candidate === process.execPath;
  }
}

function systemNodeRuntime() {
  // The Host may already be running under Node. Test sandboxes and SSH
  // launchers often expose npm without putting the current node executable on
  // PATH, so process.execPath is a valid fallback only when it is a real Node
  // binary (never Electron). Probe the actual binary: process.version belongs
  // to the Host/Electron process and can differ from the `node` on PATH.
  const onPath = whichSync("node", { includeManaged: false });
  let node = onPath;
  if (!node) {
    if (process.versions.electron) return null;
    node = process.execPath && executableFile(process.execPath) ? process.execPath : null;
  }
  if (!node || isElectronHostExecutable(node)) return null;
  const version = probeNodeBinaryVersion(node);
  if (!version) return null;
  const npm = whichSync("npm", { includeManaged: false });
  return { source: "system", node, npm: npm || null, version, dir: dirname(node) };
}

function managedNodeRuntime() {
  const target = nodeRuntimeTarget();
  return target && executableFile(target.node) && executableFile(target.npm)
    ? { source: "managed", node: target.node, npm: target.npm, version: target.version, dir: dirname(target.node) }
    : null;
}

function syncedMinimumNodeVersion() {
  let minimum = null;
  for (const entry of readPluginHarnessRegistry().entries) {
    const value = normalizeNodeMinVersion(entry?.minNodeVersion ?? entry?.harness?.minNodeVersion);
    if (!value) continue;
    if (!minimum || nodeVersionAtLeast(value, minimum)) minimum = value;
  }
  return minimum;
}

function normalizeRuntimeEnvironment(value) {
  return value === "system" || value === "managed" || value === "auto" ? value : "auto";
}

export function nodeRuntimeInfo(environment = "auto", minimumVersion = null) {
  const mode = normalizeRuntimeEnvironment(environment);
  const required = normalizeNodeMinVersion(minimumVersion);
  const systemCandidate = mode === "managed" ? null : systemNodeRuntime();
  const systemCompatible = Boolean(
    systemCandidate && nodeVersionAtLeast(systemCandidate.version, required),
  );
  const system = systemCompatible ? systemCandidate : null;
  const managedCandidate = mode === "system" ? null : managedNodeRuntime();
  const managedCompatible = Boolean(
    managedCandidate && nodeVersionAtLeast(managedCandidate.version, required),
  );
  const managed = managedCompatible ? managedCandidate : null;
  // "managed" only uses the managed runtime; "system" only uses system;
  // "auto" prefers the ACP Remote managed runtime (matching the launch
  // environment policy) and falls back to a compatible system runtime.
  const selected = mode === "system" ? system : mode === "managed" ? managed : (managed || system);
  const detected = selected || systemCandidate || managedCandidate || null;
  let error = null;
  if (!selected) {
    if (systemCandidate && !systemCompatible) {
      error = required
        ? t("System Node.js runtime {version} does not satisfy the required Node.js {minimum}", {
            version: systemCandidate.version,
            minimum: required,
          })
        : t("System Node.js runtime {version} is not supported", {
            version: systemCandidate.version,
          });
    } else if (managedCandidate && !managedCompatible && required) {
      error = t("ACP Remote managed Node.js runtime {version} does not satisfy the required Node.js {minimum}", {
        version: managedCandidate.version,
        minimum: required,
      });
    } else if (mode === "managed") {
      error = t("ACP Remote managed Node.js runtime is not available on this Host");
    } else if (systemCandidate) {
      error = t("System Node.js runtime is not available for this Harness");
    } else {
      error = t("System Node.js/npm was not found on the Host");
    }
  }
  return {
    environment: mode,
    source: selected?.source || (mode === "system" ? "system" : mode === "managed" ? "managed" : detected?.source || "managed"),
    available: Boolean(selected),
    node: selected?.node || detected?.node || null,
    npm: selected?.npm || detected?.npm || null,
    version: selected?.version || detected?.version || null,
    managedDir: managed?.dir || nodeRuntimeTarget()?.root || null,
    ...(required ? { minimumVersion: required } : {}),
    ...(error ? { error } : {}),
  };
}

async function downloadManagedNodeRuntime() {
  const target = nodeRuntimeTarget();
  if (!target) throw acpError("EUNSUPPORTED", t("ACP Remote does not provide a Node.js runtime for this platform"));
  const existing = managedNodeRuntime();
  if (existing) return existing;
  if (managedNodeInstallPromise) return managedNodeInstallPromise;
  managedNodeInstallPromise = (async () => {
    const archiveDir = join(managedNodeRootDir(), ".downloads");
    const archivePath = join(archiveDir, target.archive);
    mkdirSync(archiveDir, { recursive: true });
    let response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), MANAGED_NODE_DOWNLOAD_TIMEOUT_MS);
      try {
        response = await fetch(target.url, { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const length = Number(response.headers.get("content-length") || 0);
      if (length > MANAGED_NODE_MAX_ARCHIVE_BYTES) throw new Error("archive is too large");
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MANAGED_NODE_MAX_ARCHIVE_BYTES) throw new Error("archive is too large");
      writeFileSync(archivePath, bytes, { mode: 0o600 });
    } catch (error) {
      throw acpError("EINTERNAL", t("Failed to download the ACP Remote Node.js runtime: {error}", { error: error?.message || String(error) }));
    }
    const tempRoot = join(managedNodeRootDir(), `.extract-${process.pid}-${Date.now()}`);
    mkdirSync(tempRoot, { recursive: true });
    try {
      if (target.archive.endsWith(".tar.gz")) {
        await execFileAsync("tar", ["-xzf", archivePath, "-C", tempRoot]);
      } else {
        try {
          await execFileAsync("tar", ["-xf", archivePath, "-C", tempRoot]);
        } catch {
          await execFileAsync("unzip", ["-q", archivePath, "-d", tempRoot]);
        }
      }
      const finalRoot = target.root;
      mkdirSync(finalRoot, { recursive: true });
      rmSync(target.dir, { recursive: true, force: true });
      renameSync(join(tempRoot, target.base), target.dir);
      if (process.platform !== "win32") {
        try { chmodSync(join(finalRoot, "bin", "node"), 0o755); } catch { /* best effort */ }
        try { chmodSync(join(finalRoot, "bin", "npm"), 0o755); } catch { /* best effort */ }
      }
      const runtime = managedNodeRuntime();
      if (!runtime) throw new Error("downloaded runtime is incomplete");
      return runtime;
    } catch (error) {
      throw acpError("EINTERNAL", t("Failed to unpack the ACP Remote Node.js runtime: {error}", { error: error?.message || String(error) }));
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  })().finally(() => { managedNodeInstallPromise = null; });
  return managedNodeInstallPromise;
}

async function resolveNodeRuntime(environment = "auto", { install = true, minimumVersion = null } = {}) {
  const mode = normalizeRuntimeEnvironment(environment);
  const required = normalizeNodeMinVersion(minimumVersion);
  const info = nodeRuntimeInfo(mode, required);
  if (info.available) {
    const selected = info.source === "system" ? systemNodeRuntime() : managedNodeRuntime();
    if (
      selected &&
      nodeVersionAtLeast(selected.version, required) &&
      (selected.npm || mode === "system")
    ) {
      return selected;
    }
  }
  if (mode === "system" || !install) return null;
  const target = nodeRuntimeTarget();
  if (required && target && !nodeVersionAtLeast(target.version, required)) {
    throw acpError(
      "EUNSUPPORTED",
      t("ACP Remote managed Node.js runtime {version} does not satisfy the required Node.js {minimum}", {
        version: target.version,
        minimum: required,
      }),
    );
  }
  const runtime = await downloadManagedNodeRuntime();
  if (required && runtime && !nodeVersionAtLeast(runtime.version, required)) {
    throw acpError(
      "EUNSUPPORTED",
      t("ACP Remote managed Node.js runtime {version} does not satisfy the required Node.js {minimum}", {
        version: runtime.version,
        minimum: required,
      }),
    );
  }
  return runtime;
}

/**
 * Pick the Node binary used to launch a plugin adapter and describe its
 * compatibility with the Harness runtime requirement.
 */
function resolveAdapterNodeRuntime(environment = "auto", minimumVersion = null) {
  const mode = normalizeRuntimeEnvironment(environment);
  const required = normalizeNodeMinVersion(minimumVersion);
  const info = nodeRuntimeInfo(mode, required);
  if (info.available) {
    const runtime = info.source === "managed" ? managedNodeRuntime() : systemNodeRuntime();
    if (runtime) {
      return { runtime, compatible: true, requiredVersion: required, info, error: null };
    }
  }
  // Keep the legacy adapter launch under the Host's own Node binary when the
  // Host is running on real Node.js (not Electron). Adapter version probes and
  // pure-JS adapters keep working while the managed runtime is prepared, and
  // callers receive compatibility metadata to block/guide unsupported cases.
  if (!process.versions.electron && process.execPath && executableFile(process.execPath)) {
    const version = probeNodeBinaryVersion(process.execPath) || process.version;
    const compatible = nodeVersionAtLeast(version, required);
    return {
      runtime: {
        source: "system",
        node: process.execPath,
        npm: null,
        version,
        dir: dirname(process.execPath),
      },
      compatible,
      requiredVersion: required,
      fallback: true,
      info,
      error: compatible
        ? null
        : required
          ? t("System Node.js runtime {version} does not satisfy the required Node.js {minimum}", {
              version,
              minimum: required,
            })
          : t("System Node.js runtime {version} is not supported", { version }),
    };
  }
  return {
    runtime: null,
    compatible: false,
    requiredVersion: required,
    info,
    fallback: false,
    error: info.error || t("ACP Remote managed Node.js runtime is not available on this Host"),
  };
}

// Keep the Host's original PATH so an automatic Harness launch can prefer a
// command installed by the user and only fall back to ACP Remote's managed
// tools directory. The managed directory remains on PATH for child tools and
// backwards compatibility, while launch resolution itself uses this baseline.
let originalHostPath = process.env.PATH || process.env.Path || "";

/** Managed install directory for one plugin Harness (ids are pre-validated). */
function harnessToolDir(pluginId, harnessId) {
  return join(harnessToolsRootDir(), pluginId, harnessId);
}

function isManagedHarnessBinEntry(entry, rootDir, platform) {
  const pathApi = pathApiFor(platform);
  if (typeof entry !== "string" || !entry || !pathApi.isAbsolute(entry)) return false;
  try {
    let root = pathApi.resolve(rootDir);
    let target = pathApi.resolve(entry);
    if (platform === "win32") {
      root = root.toLowerCase();
      target = target.toLowerCase();
    }
    const rel = pathApi.relative(root, target);
    if (!rel || rel.startsWith("..") || pathApi.isAbsolute(rel)) return false;
    const parts = rel.split(pathApi.sep);
    return (
      parts.length === 4 &&
      PLUGIN_ID_RE.test(parts[0]) &&
      HARNESS_ID_RE.test(parts[1]) &&
      parts[2] === "node_modules" &&
      parts[3] === ".bin"
    );
  } catch {
    return false;
  }
}

/**
 * Existing <root>/<pluginId>/<harnessId>/node_modules/.bin directories,
 * sorted. When `managedHarnessKeys` is provided (a Set of
 * `${pluginId}/${harnessId}`), directories for harnesses that are no longer in
 * the synced registry are left out; the files remain on disk.
 */
function listManagedHarnessBinDirs(rootDir = harnessToolsRootDir(), managedHarnessKeys = null) {
  const found = [];
  let pluginEntries;
  try {
    pluginEntries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const pluginEntry of pluginEntries) {
    if (!pluginEntry.isDirectory() || !PLUGIN_ID_RE.test(pluginEntry.name)) continue;
    const pluginDir = join(rootDir, pluginEntry.name);
    let harnessEntries;
    try {
      harnessEntries = readdirSync(pluginDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const harnessEntry of harnessEntries) {
      if (!harnessEntry.isDirectory() || !HARNESS_ID_RE.test(harnessEntry.name)) continue;
      if (
        managedHarnessKeys &&
        !managedHarnessKeys.has(`${pluginEntry.name}/${harnessEntry.name}`)
      ) {
        continue;
      }
      const binDir = join(pluginDir, harnessEntry.name, "node_modules", ".bin");
      try {
        if (statSync(binDir).isDirectory()) found.push(binDir);
      } catch {
        /* not installed yet */
      }
    }
  }
  found.sort();
  return found;
}

/**
 * Managed bin dirs may only be prepended for harnesses that are still in the
 * Host's synced plugin-harness registry. A disabled/uninstalled plugin must not
 * keep shadowing system commands (or leak stale installs) through the Host PATH.
 */
function registeredManagedHarnessKeys() {
  const keys = new Set();
  const registry = readPluginHarnessRegistry();
  for (const entry of registry.entries) {
    if (!entry || typeof entry !== "object") continue;
    const pluginId = entry.pluginId;
    const harnessId = entry.harness?.id;
    if (typeof pluginId === "string" && typeof harnessId === "string") {
      keys.add(`${pluginId}/${harnessId}`);
    }
  }
  return keys;
}

function findPathEnvKey(env, platform) {
  if (platform !== "win32") return "PATH";
  return Object.keys(env).find((key) => key.toLowerCase() === "path") || "Path";
}

/**
 * Rebuild the Host PATH with managed Harness bin directories prepended. Any
 * stale managed entries (under the tools root, or from a previous refresh) are
 * removed first, so repeated calls neither duplicate entries nor keep removed
 * installs. Windows uses ";" and honors an existing "Path"/"PATH" key.
 */
export function refreshManagedHarnessPath({
  env = process.env,
  platform = process.platform,
  rootDir = harnessToolsRootDir(),
  managedBinDirs,
  managedHarnessKeys = null,
} = {}) {
  const current = (managedBinDirs ?? listManagedHarnessBinDirs(rootDir, managedHarnessKeys)).filter(
    (entry) => typeof entry === "string" && entry,
  );
  const sep = platform === "win32" ? ";" : ":";
  const key = findPathEnvKey(env, platform);
  const raw = typeof env[key] === "string" ? env[key] : "";
  const existing = raw ? raw.split(sep) : [];
  const kept = existing.filter((entry) => entry && !isManagedHarnessBinEntry(entry, rootDir, platform));
  const next = [...new Set(current), ...kept];
  // Leave an unset PATH alone when there are no managed tools to add.
  if (!raw && current.length === 0) return current;
  const joined = next.join(sep);
  if (env[key] !== joined) env[key] = joined;
  return current;
}

function isValidNpmPackageSpec(spec) {
  if (typeof spec !== "string" || !spec || spec.length > MAX_INSTALL_PACKAGE_CHARS) return false;
  // No whitespace/control characters, paths, URLs or option-looking specs.
  if (/[\s\x00-\x1f\x7f]/.test(spec) || spec.includes("\\") || spec.includes("://")) return false;
  if (/^[-.~\/]/.test(spec)) return false;
  let name = spec;
  let version = null;
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  if (at !== -1) {
    name = spec.slice(0, at);
    version = spec.slice(at + 1);
  }
  if (!NPM_PACKAGE_NAME_RE.test(name)) return false;
  if (version !== null && !NPM_PACKAGE_VERSION_RE.test(version)) return false;
  return true;
}

function validateHarnessInstallParams(params) {
  if (!isPlainObject(params)) throw acpError("EINVAL", t("harness.install params must be an object"));
  const { pluginId, harnessId, packages } = params;
  if (typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId)) {
    throw acpError("EINVAL", t("harness.install pluginId is invalid"));
  }
  if (typeof harnessId !== "string" || !HARNESS_ID_RE.test(harnessId)) {
    throw acpError("EINVAL", t("harness.install harnessId is invalid"));
  }
  if (packages !== undefined && !Array.isArray(packages)) {
    throw acpError(
      "EINVAL",
      t("{label} must be an array of strings", { label: "harness.install.packages" }),
    );
  }
  const command = typeof params.command === "string" ? params.command.trim() : "";
  if (command.length > MAX_INSTALL_COMMAND_CHARS || /[\0\r\n]/.test(command)) {
    throw acpError("EINVAL", t("harness.install command is invalid or too long"));
  }
  if (Array.isArray(packages) && ((packages.length < 1 && !command) || packages.length > MAX_INSTALL_PACKAGES)) {
    throw acpError(
      "EINVAL",
      t("harness.install.packages must contain between {min} and {max} items", {
        min: 1,
        max: MAX_INSTALL_PACKAGES,
      }),
    );
  }
  const normalized = [];
  for (const spec of Array.isArray(packages) ? packages : []) {
    if (typeof spec !== "string") {
      throw acpError("EINVAL", t("Each entry of {label} must be a string", { label: "harness.install.packages" }));
    }
    if (spec.length > MAX_INSTALL_PACKAGE_CHARS) {
      throw acpError(
        "EINVAL",
        t("Each entry of {label} must be at most {max} characters", {
          label: "harness.install.packages",
          max: MAX_INSTALL_PACKAGE_CHARS,
        }),
      );
    }
    if (!isValidNpmPackageSpec(spec)) {
      throw acpError(
        "EINVAL",
        t("harness.install.packages contains an invalid package spec: {spec}", { spec }),
      );
    }
    normalized.push(spec);
  }
  if (packages === undefined && !command) {
    throw acpError(
      "EINVAL",
      t("{label} must be an array of strings", { label: "harness.install.packages" }),
    );
  }
  if (!normalized.length && !command) {
    throw acpError("EINVAL", t("harness.install requires packages or an installer command"));
  }
  const minNodeVersion = typeof params.minNodeVersion === "string" && /^v?\d+\.\d+\.\d+$/.test(params.minNodeVersion)
    ? params.minNodeVersion.replace(/^v/, "")
    : null;
  if (params.minNodeVersion !== undefined && !minNodeVersion) {
    throw acpError("EINVAL", t("harness.install minNodeVersion is invalid"));
  }
  const environment = normalizeRuntimeEnvironment(params.environment);
  return { pluginId, harnessId, packages: normalized, command, environment, minNodeVersion };
}

// npm child processes get a minimal allowlisted environment: no API keys or
// other secrets from ~/.acp-remote/env (or arbitrary exported Host variables).
// Only paths, home/temp dirs, proxies, CA settings, Node/Nix/npm config and
// platform basics are forwarded. Error output is additionally redacted below.
const NPM_ENV_ALLOWED_KEYS = new Set([
  "path",
  "home",
  "userprofile",
  "homedrive",
  "homepath",
  "appdata",
  "localappdata",
  "temp",
  "tmp",
  "tmpdir",
  "systemroot",
  "windir",
  "comspec",
  "pathext",
  "os",
  "processor_architecture",
  "processor_architew6432",
  "number_of_processors",
  "programfiles",
  "programfiles(x86)",
  "commonprogramfiles",
  "commonprogramfiles(x86)",
  "programdata",
  "user",
  "username",
  "logname",
  "shell",
  "pwd",
  "shlvl",
  "term",
  "colorterm",
  "lang",
  "lc_all",
  "lc_ctype",
  "ci",
  "no_color",
  "force_color",
  "node_options",
  "node_path",
  "node_extra_ca_certs",
  "node_tls_reject_unauthorized",
  "node_use_env_proxy",
  "ssl_cert_file",
  "ssl_cert_dir",
  "curl_ca_bundle",
  "requests_ca_bundle",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "socks_proxy",
  "ftp_proxy",
]);

const NPM_ENV_ALLOWED_PREFIXES = ["npm_config_", "nvm_", "nix_", "lc_", "xdg_"];

function isAllowedNpmEnvKey(key) {
  const lower = key.toLowerCase();
  if (NPM_ENV_ALLOWED_KEYS.has(lower)) return true;
  return NPM_ENV_ALLOWED_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/**
 * Build the environment for an npm install. The directory containing the
 * resolved npm executable is prepended to PATH so `#!/usr/bin/env node` shims
 * still find their Node when npm was located through a login-shell fallback.
 */
function npmInstallEnv(npm) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string" && isAllowedNpmEnvKey(key)) env[key] = value;
  }
  const pathKey = findPathEnvKey(env, process.platform);
  const sep = process.platform === "win32" ? ";" : ":";
  const npmDir = dirname(npm);
  const entries = (env[pathKey] || "").split(sep).filter(Boolean);
  if (!entries.includes(npmDir)) entries.unshift(npmDir);
  env[pathKey] = entries.join(sep);
  // npm has its own proxy implementation. Passing Node 22+'s
  // NODE_USE_ENV_PROXY=1 together with an ALL_PROXY/SOCKS_PROXY exported by
  // desktop shells makes npm's registry client construct an undefined proxy
  // agent and fail with "reading protocol". Keep HTTP(S)_PROXY available for
  // npm, but disable Node's separate env-proxy hook for this child.
  env.NODE_USE_ENV_PROXY = "0";
  return env;
}

/** Values that must never be echoed in npm error tails. */
function npmSecretValues() {
  const values = new Set();
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== "string" || value.length < 6) continue;
    const lower = key.toLowerCase();
    const isSecretName = /(?:key|token|secret|passw|credential|auth|cookie)/i.test(key);
    if (hostEnvFileKeys.has(lower) || isSecretName) values.add(value);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

function redactSecrets(text, secrets) {
  let out = String(text || "");
  for (const secret of secrets) {
    if (!secret || secret.length < 6) continue;
    out = out.split(secret).join("[redacted]");
  }
  return out;
}

const ANSI_ESCAPE_RE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g;

function stripAnsiOutput(text) {
  return String(text || "")
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/\r\n?/g, "\n");
}

/** Last ~2000 characters of sanitized/redacted npm output for error messages. */
function npmOutputTail(stdout, stderr, secrets = []) {
  const combined = [stdout, stderr].filter((part) => typeof part === "string" && part).join("\n");
  const cleaned = stripAnsiOutput(redactSecrets(combined, secrets)).trim();
  if (!cleaned) return "";
  if (cleaned.length <= MAX_NPM_ERROR_CHARS) return cleaned;
  return `…${cleaned.slice(-(MAX_NPM_ERROR_CHARS - 1))}`;
}

/**
 * Run npm with captured output, a hard timeout and a bounded output buffer.
 * Uses buildSpawnSpec + spawn without a shell; on timeout the whole process
 * tree is terminated. Keeps the tail of stdout/stderr so failures can include
 * the useful end of npm's diagnostics without unbounded memory use.
 */
function runNpmInstall(command, args, { cwd, timeoutMs, env = process.env } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const spec = buildSpawnSpec(command, args);
    const detached = process.platform !== "win32";
    let child;
    try {
      child = spawn(spec.file, spec.args, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
        detached,
      });
    } catch (error) {
      rejectPromise(error);
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let timer = null;
    let fallbackTimer = null;
    const append = (current, chunk) => {
      const next = current + chunk;
      return next.length > MAX_NPM_OUTPUT_CHARS ? next.slice(-MAX_NPM_OUTPUT_CHARS) : next;
    };
    const finish = (error, outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(fallbackTimer);
      if (error) rejectPromise(error);
      else resolvePromise(outcome);
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = append(stderr, chunk);
    });
    child.on("error", (error) => finish(error));
    child.on("close", (code, signal) => finish(null, { code, signal, stdout, stderr, timedOut }));
    timer = setTimeout(() => {
      timedOut = true;
      Promise.resolve(terminateProcessTree(child, { detached }))
        .catch(() => {})
        .finally(() => {
          if (settled) return;
          // Settle even if the close event is lost after the tree is killed.
          fallbackTimer = setTimeout(
            () => finish(null, { code: child.exitCode, signal: child.signalCode, stdout, stderr, timedOut: true }),
            1000,
          );
        });
    }, timeoutMs);
    timer.unref?.();
  });
}

async function installHarnessPackages(params) {
  const { pluginId, harnessId, packages, command, environment, minNodeVersion: requestedMinNodeVersion } = validateHarnessInstallParams(params);
  const notifyProgress = (phase, extra = {}) => {
    try {
      send({
        method: "harness.installProgress",
        params: {
          pluginId,
          harnessId,
          phase,
          packages: [...packages],
          ...(command ? { command } : {}),
          ...extra,
        },
      });
    } catch {
      /* progress notifications are best-effort */
    }
  };
  const synced = readPluginHarnessRegistry().entries.find(
    (entry) => entry?.pluginId === pluginId && entry?.harness?.id === harnessId,
  );
  const effectiveEnvironment = params?.environment === undefined
    ? normalizeRuntimeEnvironment(synced?.harness?.environment)
    : environment;
  const minNodeVersion =
    requestedMinNodeVersion ||
    normalizeNodeMinVersion(synced?.minNodeVersion ?? synced?.harness?.minNodeVersion);
  notifyProgress("preparing", { environment: effectiveEnvironment });
  const runtime = await resolveNodeRuntime(effectiveEnvironment, { install: true, minimumVersion: minNodeVersion });
  if (!runtime?.npm) {
    const runtimeInfo = nodeRuntimeInfo(effectiveEnvironment, minNodeVersion);
    const detail = runtimeInfo?.node && runtimeInfo?.error ? runtimeInfo.error : null;
    throw acpError(
      "EUNSUPPORTED",
      detail || t("npm is not available on this Host and the ACP Remote managed runtime could not be prepared"),
    );
  }
  const npm = runtime.npm;
  const npmEnv = npmInstallEnv(npm);
  const npmSecrets = npmSecretValues();
  const dir = harnessToolDir(pluginId, harnessId);
  const existedBefore = existsSync(dir);
  // A failed first install must not leave a partial node_modules/.bin behind
  // for PATH discovery. If a previous successful install exists, keep it so a
  // failed update does not wipe a working CLI.
  const cleanupFreshDir = () => {
    if (existedBefore) return;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  };
  try {
    mkdirSync(dir, { recursive: true });
  } catch (error) {
    cleanupFreshDir();
    throw acpError(
      "EINTERNAL",
      t(packages.length ? "Failed to install Harness packages into {dir}: {detail}" : "Failed to install Harness components into {dir}: {detail}", {
        dir,
        detail: error?.message || String(error),
      }),
    );
  }
  const args = packages.length
    ? ["install", "--prefix", dir, "--no-audit", "--no-fund", "--loglevel=error", ...packages]
    : process.platform === "win32"
      ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command]
      : ["-lc", command];
  const installerFile = packages.length
    ? npm
    : process.platform === "win32"
      ? (process.env.ComSpec || "powershell.exe")
      : (whichSync("bash") || "/bin/sh");
  const installerEnv = packages.length
    ? npmEnv
    : {
        ...npmEnv,
        PATH: [dirname(runtime.node), process.env.PATH || ""].filter(Boolean).join(process.platform === "win32" ? ";" : ":"),
      };
  notifyProgress("installing", { dir, environment: effectiveEnvironment });
  let outcome;
  try {
    outcome = await runNpmInstall(installerFile, args, {
      cwd: dir,
      timeoutMs: NPM_INSTALL_TIMEOUT_MS,
      env: installerEnv,
    });
  } catch (error) {
    cleanupFreshDir();
    throw acpError(
      "EINTERNAL",
      t(packages.length ? "Failed to install Harness packages into {dir}: {detail}" : "Failed to install Harness components into {dir}: {detail}", {
        dir,
        detail: t("Failed to run npm ({command}): {error}", {
          command: installerFile,
          error: redactSecrets(error?.message || String(error), npmSecrets),
        }),
      }),
    );
  }
  if (outcome.timedOut || outcome.code !== 0) {
    const detail = [];
    if (outcome.timedOut) {
      detail.push(
        t("Harness installer timed out after {seconds} seconds", {
          seconds: Math.round(NPM_INSTALL_TIMEOUT_MS / 1000),
        }),
      );
    } else if (outcome.signal) {
      detail.push(t("Harness installer was terminated by signal {signal}", { signal: outcome.signal }));
    } else {
      detail.push(t("Harness installer exited with code {code}", { code: outcome.code }));
    }
    const tail = npmOutputTail(outcome.stdout, outcome.stderr, npmSecrets);
    if (tail) detail.push(tail);
    cleanupFreshDir();
    throw acpError(
      "EINTERNAL",
      t(packages.length ? "Failed to install Harness packages into {dir}: {detail}" : "Failed to install Harness components into {dir}: {detail}", { dir, detail: detail.join("\n") }),
    );
  }
  if (!packages.length && process.platform !== "win32") {
    const localBin = join(homedir(), ".local", "bin");
    mkdirSync(localBin, { recursive: true, mode: 0o700 });
    const pathKey = findPathEnvKey(process.env, process.platform);
    const separator = ":";
    const entries = (process.env[pathKey] || "").split(separator).filter(Boolean);
    process.env[pathKey] = [...new Set([localBin, ...entries])].join(separator);
    originalHostPath = [...new Set([localBin, ...originalHostPath.split(separator).filter(Boolean)])].join(separator);
  }
  // Make the new node_modules/.bin visible to discovery/version probes and to
  // AcpSession children (they inherit process.env), then drop both caches.
  const managedKeys = registeredManagedHarnessKeys();
  managedKeys.add(`${pluginId}/${harnessId}`);
  notifyProgress("verifying", { dir, environment: effectiveEnvironment });
  refreshManagedHarnessPath({ managedHarnessKeys: managedKeys });
  harnessDiscoveryCache = null;
  toolProbeCache.clear();
  // Keep the install response stable. Runtime details are already exposed by
  // hello.harnesses and should not make callers depend on local executable
  // paths.
  return { ok: true, dir, packages: [...packages] };
}

// ---------------------------------------------------------------------------
// Environment restriction: "only A" hides the harness's native tools on B so
// the model can only act through the computer-A bridge. Harnesses advertise
// their strategy through onlyA.args/onlyA.env; DSH's strategy references the
// Host-owned profile overlay below. Harnesses that cannot hide native tools
// report supportsOnlyA=false.
// ---------------------------------------------------------------------------

const ONLY_A_PATCH = [
  "# Generated by acp-remote: disable native tools so only computer-A tools remain.",
  ...[
    "tool-bash",
    "tool-pwsh",
    "tool-jobs",
    "tool-fs",
    "tool-fs-search",
    "tool-web",
    "tool-todo",
    "tool-goal",
    "tool-skill",
    "tool-agent-team",
    "tool-subagent-control",
    "tool-subagent",
    "tool-subagent-fork",
    "tool-workflow",
  ].flatMap((id) => [`- id: ${id}`, "  disabled: true"]),
  "",
].join("\n");

let onlyAPatchFile = null;

/** Ensure the Host-owned DSH only-A profile overlay exists and return its path. */
function ensureOnlyAPatchFile() {
  if (onlyAPatchFile) return onlyAPatchFile;
  const dir = join(homedir(), ".acp-remote", "patches");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "only-a.yml");
  try {
    if (readFileSync(file, "utf8") !== ONLY_A_PATCH) writeFileSync(file, ONLY_A_PATCH);
  } catch {
    writeFileSync(file, ONLY_A_PATCH);
  }
  onlyAPatchFile = file;
  return file;
}

// DSH's ACP bundle pins its own initial provider/model, which may not declare
// image input even when the profile's default model does. dsh-acp computes
// promptCapabilities.image once at initialize, so point its ACP row at the
// profile's current default model before it starts.
const DSH_ACP_MODEL_PATCH = [
  "# Generated by acp-remote: initialize DSH ACP with the profile's default model so image prompts use that route.",
  "- id: acp",
  "  config:",
  "    provider: !!js ctx.get('agentDefaultModel')?.currentSelection?.().provider",
  "    model: !!js ctx.get('agentDefaultModel')?.currentSelection?.().model",
  "",
].join("\n");

let dshAcpModelPatchFile = null;

/** Ensure the Host-owned DSH ACP model overlay exists and return its path. */
function ensureDshAcpModelPatchFile() {
  if (dshAcpModelPatchFile) return dshAcpModelPatchFile;
  const dir = join(homedir(), ".acp-remote", "patches");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "dsh-acp-model.yml");
  try {
    if (readFileSync(file, "utf8") !== DSH_ACP_MODEL_PATCH) writeFileSync(file, DSH_ACP_MODEL_PATCH);
  } catch {
    writeFileSync(file, DSH_ACP_MODEL_PATCH);
  }
  dshAcpModelPatchFile = file;
  return file;
}

/**
 * Whether a Harness launches the DSH CLI's ACP profile (not an adapter
 * package). Used to add Host-owned DSH profile overlays at session start.
 */
export function usesDshAcpProfile(harness) {
  if (!harness || harness.adapterPath) return false;
  const args = Array.isArray(harness.args) ? harness.args : [];
  const hasAcpProfile = args.some(
    (arg, index) => arg === "--profile=acp" || (arg === "--profile" && args[index + 1] === "acp"),
  );
  if (!hasAcpProfile) return false;
  if (harness.kind === "dsh") return true;
  const command = typeof harness.command === "string" ? harness.command.trim() : "";
  return /(^|[\\/])dsh(?:\.(?:exe|cmd|bat|sh))?$/i.test(command);
}

/** Extra DSH CLI args that let dsh-acp advertise image input from the profile default model. */
export function dshAcpModelPatchArgs(harness) {
  return usesDshAcpProfile(harness) ? ["--patch", ensureDshAcpModelPatchFile()] : [];
}

/**
 * Expand `$HOME` / `${HOME}` and a leading `~/` (or `~\`) in a command path to
 * the Host home directory. Only those forms are substituted; nothing is passed
 * to a shell, so globbing, command substitution and other variables are
 * untouched.
 */
function expandHomePath(value) {
  const home = homedir();
  let expanded = value.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, () => home);
  if (expanded === "~" || expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = home + expanded.slice(1);
  }
  return expanded;
}

/**
 * Expand `$HOME` / `${HOME}` in harness argument strings to the Host home
 * directory. Only those two variables are substituted; nothing is passed to a
 * shell, so globbing, command substitution and other variables are untouched.
 */
function expandHomeArgs(args) {
  if (!Array.isArray(args) || !args.length) return [];
  const home = homedir();
  return args.map((arg) =>
    typeof arg === "string" ? arg.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, () => home) : arg,
  );
}

// ---------------------------------------------------------------------------
// Workspace mount: when the files live on computer A but the harness runs its
// commands on this server (B), B mounts A's workspace with sshfs through the
// reverse tunnel the client opened on its SSH connection to B. Both sides then
// see the same files, so no copy/sync is needed.
// ---------------------------------------------------------------------------

const activeMounts = new Map(); // mountPoint -> { port, path }
const mountLocks = new Map(); // mountPoint -> promise chain tail

/** Serialize operations on one mount point (create/remove/cleanup). */
function withMountLock(mountPoint, fn) {
  const key = resolve(mountPoint);
  const previous = mountLocks.get(key) || Promise.resolve();
  const run = previous.catch(() => {}).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  mountLocks.set(key, tail);
  tail.then(() => {
    if (mountLocks.get(key) === tail) mountLocks.delete(key);
  });
  return run;
}

/** Async read of the mount table. Returns null when it cannot be read. */
async function mountTablePaths() {
  let text;
  try {
    text = await readFileAsync("/proc/mounts", "utf8");
  } catch {
    return null;
  }
  const out = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    // /proc/mounts columns: <source> <mountpoint> <fstype> <options> ...
    const field = line.split(" ")[1] || "";
    out.add(field.replace(/\\([0-7]{3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8))));
  }
  return out;
}

async function isMounted(mountPoint) {
  const table = await mountTablePaths();
  return Boolean(table?.has(resolve(mountPoint)));
}

const UNMOUNT_COMMANDS = [
  ["fusermount3", ["-u"]],
  ["fusermount3", ["-uz"]],
  ["fusermount", ["-u"]],
  ["umount", []],
  ["umount", ["-l"]],
];

/**
 * Best-effort asynchronous unmount. Returns { ok, mounted }: ok is false when
 * the path is still mounted after all attempts (the active mount entry is then
 * kept so cleanup can retry and callers can report the failure).
 */
async function unmountPath(mountPoint) {
  const target = resolve(mountPoint);
  if (!(await isMounted(target))) {
    activeMounts.delete(target);
    return { ok: true, mounted: false };
  }
  for (const [bin, flags] of UNMOUNT_COMMANDS) {
    try {
      await execFileAsync(bin, [...flags, target], { timeout: MOUNT_CMD_TIMEOUT_MS, stdio: "ignore" });
    } catch {
      /* try the next strategy */
    }
    if (!(await isMounted(target))) break;
  }
  const stillMounted = await isMounted(target);
  if (stillMounted) return { ok: false, mounted: true };
  activeMounts.delete(target);
  return { ok: true, mounted: false };
}

/** Validate a mount point path. Does not create the directory. */
function workspaceMountPoint(value) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0")) {
    throw acpError("EINVAL", t("Mount point must be an absolute path"));
  }
  const base = resolve(HOST_WORKSPACE_ROOT());
  const target = resolve(value);
  const rel = relative(base, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw acpError("EINVAL", t("Mount point must be inside ~/.acp-remote/workspaces"));
  }
  return target;
}

/**
 * Poll the mount table until the mount shows up or the deadline passes. An
 * sshfs that exits with code 0 has usually daemonized after mounting, so a
 * clean exit does not end the wait early; a non-zero exit gets a short grace
 * period for the mount to appear before giving up.
 */
function waitForMount(child, mountPoint, timeoutMs = MOUNT_TIMEOUT_MS) {
  return new Promise((resolvePromise) => {
    let settled = false;
    let graceTimer = null;
    let pollTimer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearInterval(pollTimer);
      clearTimeout(deadline);
      if (graceTimer) clearTimeout(graceTimer);
      child.removeListener("error", onError);
      child.removeListener("exit", onExit);
      resolvePromise(ok);
    };
    const check = () => {
      if (settled) return;
      isMounted(mountPoint)
        .then((mounted) => {
          if (mounted) finish(true);
        })
        .catch(() => {});
    };
    const onError = () => finish(false);
    const onExit = (code) => {
      if (code === 0) return; // daemonized; keep polling until deadline
      if (!graceTimer) {
        graceTimer = setTimeout(() => {
          isMounted(mountPoint)
            .then((mounted) => finish(Boolean(mounted)))
            .catch(() => finish(false));
        }, 1000);
      }
    };
    pollTimer = setInterval(check, MOUNT_POLL_INTERVAL_MS);
    const deadline = setTimeout(() => {
      isMounted(mountPoint)
        .then((mounted) => finish(Boolean(mounted)))
        .catch(() => finish(false));
    }, timeoutMs);
    child.once("error", onError);
    child.once("exit", onExit);
    check();
  });
}

// ---------------------------------------------------------------------------
// Local-computer and execution-node bridge (MCP over localhost HTTP)
//
// ACP agents run on this server (B). DSH and codex-acp do not use the ACP
// client's fs/terminal capabilities, so we hand each session an MCP server
// whose tools forward work to the desktop client or to a capability node
// through the existing stdio channel. The agent keeps its native tools and can
// opt into the local, execution-node, or combined tool plane per session.
// ---------------------------------------------------------------------------

const bridge = {
  server: null,
  port: null,
  ids: new Set(),
  // bridge id -> tool plane enabled for this ACP session. Keeping this in the
  // Host makes the MCP surface explicit and lets a session opt into local tools,
  // execution-node tools, or both without changing the ACP protocol.
  modes: new Map(),
  pending: new Map(),
  nextId: 1,
};

const LOCAL_TOOLS = [
  {
    name: "local_shell",
    description:
      "Run a shell command on the local computer (bash -lc on Linux/macOS, PowerShell on Windows), the user's own desktop machine " +
      "(the machine running the ACP Remote client), " +
      "with its working directory set to the conversation's local workspace. Use this when a command must run on A " +
      "rather than on this server B. Returns stdout, stderr and the exit code.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Shell command executed on computer A (bash -lc on Linux/macOS, PowerShell on Windows)",
        },
        timeoutMs: { type: "number", description: "Optional timeout in milliseconds (default 60000, max 600000)" },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
  {
        name: "local_read_file",
    description:
      "Read a UTF-8 text file on the local computer. Paths are relative to the conversation's local workspace " +
      "(or an absolute path inside it). This reads the user's real local files, not the copy on server B.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace on A" },
        offset: { type: "number", description: "Optional 1-based line offset" },
        limit: { type: "number", description: "Optional maximum number of lines" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
        name: "local_write_file",
    description:
      "Write a UTF-8 text file on the local computer inside the conversation's local workspace. " +
      "Use this to create or replace a file in the user's real local workspace on A.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace on A" },
        content: { type: "string", description: "Full new file content" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
        name: "local_list_dir",
    description:
      "List entries of a directory on computer A inside the conversation's local workspace. " +
      "Returns names and whether each entry is a directory.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path relative to the workspace on A (default '.')" },
      },
      additionalProperties: false,
    },
  },
];

const EXECUTION_NODE_TOOLS = [
  {
    name: "execution_node_list",
    description:
      "List trusted execution nodes reachable through ACP Remote. A node has a stable identity independent of its current IP address.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "execution_node_shell",
    description: "Run a PowerShell command on a selected Windows execution node inside its configured workspace.",
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Stable execution node id returned by execution_node_list" },
        command: { type: "string", description: "PowerShell command" },
        cwd: { type: "string", description: "Optional path relative to the node workspace" },
        timeoutMs: { type: "number", description: "Optional timeout in milliseconds" },
      },
      required: ["nodeId", "command"],
      additionalProperties: false,
    },
  },
  {
    name: "execution_node_read_file",
    description: "Read a UTF-8 file from a selected execution node workspace.",
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        path: { type: "string", description: "Path relative to the node workspace" },
      },
      required: ["nodeId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "execution_node_write_file",
    description: "Write a UTF-8 file into a selected execution node workspace.",
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["nodeId", "path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "execution_node_render",
    description:
      "Render a document on a selected execution node using an allow-listed renderer profile. Use execution_node_write_file first when the source is on the local computer.",
    inputSchema: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        profile: { type: "string", description: "Renderer profile configured on the node" },
        inputPath: { type: "string" },
        outputPath: { type: "string" },
        timeoutMs: { type: "number" },
      },
      required: ["nodeId", "inputPath"],
      additionalProperties: false,
    },
  },
];

const MAX_BRIDGE_PENDING = 256;

/** Send a request from the server Host to the desktop client (A). */
function callClient(method, params, timeoutMs = 30000, bridgeId = null) {
  return new Promise((resolve, reject) => {
    if (bridge.pending.size >= MAX_BRIDGE_PENDING) {
      reject(new Error(t("{method} was not sent: too many bridge requests", { method })));
      return;
    }
    const id = `srv-${bridge.nextId++}`;
    const timer = setTimeout(() => {
      bridge.pending.delete(id);
      reject(new Error(t("{method} timed out while running on computer A", { method })));
    }, timeoutMs);
    bridge.pending.set(id, { resolve, reject, timer, bridgeId });
    send({ type: "rpc", id, method, params });
  });
}

/** Forget a bridge id and fail any requests still waiting on that session. */
function dropBridge(bridgeId) {
  if (!bridgeId) return;
  bridge.ids.delete(bridgeId);
  bridge.modes.delete(bridgeId);
  for (const [id, entry] of [...bridge.pending]) {
    if (entry.bridgeId !== bridgeId) continue;
    bridge.pending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(new Error(t("Bridge session closed")));
  }
}

function handleClientRpcResult(msg) {
  const entry = bridge.pending.get(msg.id);
  if (!entry) return;
  bridge.pending.delete(msg.id);
  clearTimeout(entry.timer);
  if (msg.error) entry.reject(new Error(msg.error.message || String(msg.error)));
  else entry.resolve(msg.result ?? null);
}

async function handleMcpMessage(bridgeId, msg) {
  if (!msg || typeof msg !== "object") return null;
  // Notifications (no id) get no response body.
  if (msg.id === undefined || msg.id === null) return null;
  const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  const mode = bridge.modes.get(bridgeId) || "local";
  const tools = mode === "execution_node" ? EXECUTION_NODE_TOOLS : mode === "both" ? [...LOCAL_TOOLS, ...EXECUTION_NODE_TOOLS] : LOCAL_TOOLS;
  switch (msg.method) {
    case "initialize": {
      const requested =
        msg.params && typeof msg.params.protocolVersion === "string" ? msg.params.protocolVersion : "2025-06-18";
      return ok({
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "acp-remote", version: HOST_VERSION },
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools });
    case "resources/list":
      return ok({ resources: [] });
    case "prompts/list":
      return ok({ prompts: [] });
    case "logging/setLevel":
      return ok({});
    case "tools/call": {
      const name = msg.params?.name;
      const args = msg.params?.arguments || {};
      try {
        const result = mode === "local" || (mode === "both" && typeof name === "string" && name.startsWith("local_"))
          ? await runLocalTool(bridgeId, name, args)
          : await runExecutionNodeTool(bridgeId, name, args);
        const text = typeof result?.text === "string"
          ? result.text
          : result === undefined
            ? ""
            : typeof result === "string"
              ? result
              : JSON.stringify(result);
        return ok({ content: [{ type: "text", text }], isError: Boolean(result?.isError) });
      } catch (error) {
        return ok({
          content: [{ type: "text", text: `error: ${error?.message ? String(error.message) : String(error)}` }],
          isError: true,
        });
      }
    }
    default:
      return err(-32601, `Method not found: ${msg.method}`);
  }
}

async function runExecutionNodeTool(bridgeId, name, args) {
  if (name === "execution_node_list") return callClient("bridge.nodeList", { bridgeId }, 30000, bridgeId);
  const nodeId = typeof args.nodeId === "string" ? args.nodeId.trim() : "";
  if (!nodeId) throw new Error("nodeId is required");
  if (name === "execution_node_shell") {
    if (typeof args.command !== "string" || !args.command.trim()) throw new Error("command is required");
    return callClient("bridge.nodeInvoke", {
      bridgeId,
      nodeId,
      capability: { pluginId: "core.windows-node", id: "terminal", kind: "terminal.shell" },
      request: { command: args.command, cwd: args.cwd, timeoutMs: args.timeoutMs },
    }, Math.min(Math.max(Number(args.timeoutMs) || 60000, 1000), 600000) + 15000, bridgeId);
  }
  if (name === "execution_node_read_file") {
    return callClient("bridge.nodeInvoke", {
      bridgeId,
      nodeId,
      capability: { pluginId: "core.windows-node", id: "storage", kind: "storage.workspace" },
      request: { op: "read", path: args.path },
    }, 30000, bridgeId);
  }
  if (name === "execution_node_write_file") {
    return callClient("bridge.nodeInvoke", {
      bridgeId,
      nodeId,
      capability: { pluginId: "core.windows-node", id: "storage", kind: "storage.workspace" },
      request: { op: "write", path: args.path, content: args.content },
    }, 30000, bridgeId);
  }
  if (name === "execution_node_render") {
    return callClient("bridge.nodeInvoke", {
      bridgeId,
      nodeId,
      capability: { pluginId: "core.windows-node", id: "render", kind: "document.render" },
      request: {
        profile: args.profile,
        inputPath: args.inputPath,
        outputPath: args.outputPath,
        timeoutMs: args.timeoutMs,
      },
    }, Math.min(Math.max(Number(args.timeoutMs) || 120000, 1000), 600000) + 15000, bridgeId);
  }
  throw new Error(`unknown tool: ${name}`);
}

async function runLocalTool(bridgeId, name, args) {
  if (name === "local_shell") {
    if (typeof args.command !== "string" || !args.command.trim()) throw new Error("command is required");
    const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 60000, 1000), 600000);
    return callClient("bridge.shell", { bridgeId, command: args.command, timeoutMs }, timeoutMs + 10000, bridgeId);
  }
  if (name === "local_read_file") {
    return callClient(
      "bridge.readFile",
      { bridgeId, path: args.path, offset: args.offset, limit: args.limit },
      30000,
      bridgeId,
    );
  }
  if (name === "local_write_file") {
    return callClient("bridge.writeFile", { bridgeId, path: args.path, content: args.content }, 30000, bridgeId);
  }
  if (name === "local_list_dir") {
    return callClient("bridge.listDir", { bridgeId, path: args.path ?? "." }, 30000, bridgeId);
  }
  throw new Error(`unknown tool: ${name}`);
}

function startMcpServer() {
  if (bridge.server) return Promise.resolve(bridge.port);
  bridge.server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const match = url.pathname.match(/^\/mcp\/([A-Za-z0-9-]+)$/);
      const bridgeId = match ? match[1] : null;
      if (!bridgeId || !bridge.ids.has(bridgeId)) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("not found");
        return;
      }
      if (req.method === "GET") {
        res.writeHead(405, { Allow: "POST" });
        res.end();
        return;
      }
      if (req.method === "DELETE") {
        // MCP Streamable HTTP session termination: revoke the bridge id and
        // fail requests the client is still waiting on.
        dropBridge(bridgeId);
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" });
        res.end();
        return;
      }
      let bodyChunks = [];
      let bodyBytes = 0;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bodyBytes += buf.length;
        if (bodyBytes > MCP_MAX_BODY_BYTES) {
          res.writeHead(413);
          res.end();
          return;
        }
        bodyChunks.push(buf);
      }
      const body = Buffer.concat(bodyChunks).toString("utf8");
      bodyChunks = null;
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
        return;
      }
      const items = Array.isArray(payload) ? payload : [payload];
      const responses = [];
      for (const item of items) {
        const response = await handleMcpMessage(bridgeId, item);
        if (response) responses.push(response);
      }
      if (!responses.length) {
        res.writeHead(202);
        res.end();
        return;
      }
      const out = Array.isArray(payload) ? responses : responses[0];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    } catch (error) {
      try {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: String(error?.message || error) } }),
        );
      } catch {
        /* ignore */
      }
    }
  });
  bridge.server.headersTimeout = 30_000;
  bridge.server.requestTimeout = 35 * 60 * 1000;
  return new Promise((resolve, reject) => {
    const server = bridge.server;
    const onError = (error) => {
      // Do not leave a dead server cached: a later session.create must be
      // able to retry instead of building http://127.0.0.1:null/mcp/...
      if (bridge.server === server) bridge.server = null;
      bridge.port = null;
      reject(error);
    };
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", onError);
      server.on("error", (error) => log("MCP server error", error?.message || error));
      const address = server.address();
      bridge.port = typeof address === "object" && address ? address.port : 0;
      resolve(bridge.port);
    });
  });
}

function normalizeAvailableCommands(commands) {
  const result = [];
  const seen = new Set();
  for (const command of commands) {
    const name = command?.name;
    if (typeof name !== "string" || !name || name.length > 128 || /[\s\x00-\x1f\x7f]/u.test(name) || seen.has(name)) continue;
    seen.add(name);
    const hint = command.input?.hint;
    result.push({
      name,
      description: typeof command.description === "string" ? command.description.slice(0, 512) : "",
      ...(typeof hint === "string" ? { input: { hint: hint.slice(0, 256) } } : {}),
    });
    if (result.length === MAX_AVAILABLE_COMMANDS) break;
  }
  return result;
}

class AcpSession {
  constructor({
    id,
    harness,
    cwd,
    mcpServers = [],
    bridgeId = null,
    elicitationForm = false,
    compactionUpdates = false,
    profileId = null,
    profileDir = null,
    credentialBinding = null,
  }) {
    this.id = id;
    this.harness = harness;
    this.cwd = cwd;
    this.mcpServers = mcpServers;
    this.bridgeId = bridgeId;
    this.elicitationForm = Boolean(elicitationForm);
    this.compactionUpdates = Boolean(compactionUpdates);
    this.profileId = profileId;
    this.profileDir = profileDir;
    this.credentialBinding = credentialBinding;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.alive = false;
    this.acpSessionId = null;
    this.agentInfo = null;
    this.capabilities = null;
    this.configOptions = [];
    this.initialCommands = new Map();
    this.availableCommandsVersion = 0;
    this.currentTurnId = null;
    /** Reset callback for the active prompt turn's idle timer (or null). */
    this.turnActivity = null;
    this.permissions = new Map();
    /** requestId -> { acpId, turnId } for pending ACP `elicitation/create` requests. */
    this.questions = new Map();
    this.decoder = null;
    this.stderrTail = "";
    this.fatalError = null;
    this.detached = false;
    this.closing = null;
    this.registered = false;
  }

  start() {
    // process.env carries the managed harness-tools .bin dirs (refreshed at
    // startup and after harness.install), so installed CLIs resolve here too.
    const env = withNodeEnvProxy({ ...process.env, ...(this.harness.env || {}) });
    applyHarnessEnvironmentPath(env, this.harness);
    const spec = buildSpawnSpec(this.harness.command, this.harness.args || []);
    // POSIX: detached puts the harness in its own process group so the whole
    // tree can be signalled with process.kill(-pid). Windows uses taskkill /T.
    this.detached = process.platform !== "win32";
    this.proc = spawn(spec.file, spec.args, {
      cwd: this.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
      detached: this.detached,
      windowsHide: true,
    });
    this.alive = true;
    this.fatalError = null;

    this.proc.on("error", (error) => {
      log("harness spawn error", error.message);
      this.failAll(
        acpError(
          "EACP_SPAWN",
          t("Failed to start {command}: {error}", { command: this.harness.command, error: error.message }),
        ),
      );
    });
    this.proc.on("exit", (code, signal) => {
      log("harness exited", code, signal);
      this.alive = false;
      const stderrTail = this.stderrTail || "";
      const bridgeError = this.fatalError || this.bridgeFailureError();
      const unsupportedRuntime = bridgeError ? null : harnessUnsupportedRuntimeReason(stderrTail);
      if (bridgeError) {
        log("harness exited after bridge activation failure", stderrTail.trim().slice(-400));
      } else if (unsupportedRuntime) {
        log("harness exited with an incompatible Node.js/Electron runtime", stderrTail.trim().slice(-400));
      }
      this.failAll(
        bridgeError ||
          acpError(
            "EACP_DISCONNECTED",
            unsupportedRuntime
              ? t("Harness process exited (code={code}, signal={signal}): {reason}", {
                  code: code ?? "null",
                  signal: signal ?? "null",
                  reason: unsupportedRuntime,
                })
              : t("Harness process exited (code={code}, signal={signal})", {
                  code: code ?? "null",
                  signal: signal ?? "null",
                }) + (stderrTail ? `: ${stderrTail.trim().slice(-400)}` : ""),
          ),
      );
      this.clearPermissions();
      this.currentTurnId = null;
      const registered = sessions.get(this.id) === this;
      if (registered) {
        sessions.delete(this.id);
        send({ method: "session.exited", params: { sessionId: this.id, code, signal } });
      }
      dropBridge(this.bridgeId);
      this.checkCredentialLogout();
    });
    this.proc.stdin.on("error", () => {
      /* surfaced through exit/close */
    });
    this.stderrTail = "";
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk) => {
      // Keep only a small tail for diagnostics; never forward harness output
      // to the client unless a session dies unexpectedly.
      this.stderrTail = (this.stderrTail + chunk).slice(-8000);
      const bridgeError = this.bridgeFailureError();
      if (bridgeError && this.pending.size > 0) this.failAll(bridgeError);
    });

    // ACP agents speak newline-delimited JSON. Read with a hard frame-size
    // limit so a runaway harness cannot grow memory without bound.
    this.decoder = createFrameReader(this.proc.stdout, {
      maxBytes: MAX_FRAME_BYTES,
      onLine: (line) => this.onLine(line),
      onOverflow: (length) => this.handleOversizedFrame(length),
    });
    if (outbox.backpressured) this.proc.stdout.pause();
  }

  handleOversizedFrame(length) {
    log(
      `harness output frame exceeded ${MAX_FRAME_BYTES} bytes (got ${length}); closing session ${this.id}`,
    );
    this.failAll(
      acpError(
        "EACP_PROTOCOL",
        t("Harness output frame exceeds {max} bytes; session closed", { max: MAX_FRAME_BYTES }),
      ),
    );
    this.alive = false;
    void terminateProcessTree(this.proc, { graceMs: 200, detached: this.detached }).catch(() => {});
  }

  failAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    this.clearPermissions();
  }

  /**
   * A Codex session may log out on its own (the ACP `/logout` command or a
   * failed token refresh deleting CODEX_HOME/auth.json). If the shared
   * canonical file still exists while this Profile's credential path is gone,
   * clear the whole credential scope so every route Profile is logged out.
   */
  checkCredentialLogout() {
    const binding = this.credentialBinding;
    if (!binding || binding.kind !== "codex") return false;
    if (!existsSync(binding.canonicalPath)) return false;
    const profileDir = this.profileDir || binding.profileDir;
    if (!profileDir) return false;
    try {
      lstatSync(join(profileDir, binding.fileName));
      return false;
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return false;
    }
    try {
      return clearHarnessCredentialScope(binding, { extraProfileDir: profileDir });
    } catch (error) {
      log("failed to clear logged-out harness credentials", error?.message || error);
      return false;
    }
  }

  /** Build and cache an actionable error for a bridge activation failure. */
  bridgeFailureError() {
    if (this.fatalError) return this.fatalError;
    const failure = harnessBridgeFailure(this.stderrTail);
    if (!failure) return null;
    this.fatalError = acpError(
      "EACP_BRIDGE",
      t(
        "The Harness ACP bridge failed to activate: {detail}. Update or reinstall the Harness plugin, then try again.",
        { detail: failure.detail },
      ),
    );
    return this.fatalError;
  }

  /**
   * Answer pending permission and question requests as cancelled (optionally
   * only those opened during `turnId`) and tell the client to dismiss their
   * cards. The harness may already be gone, so writes are best effort.
   */
  clearPermissions(turnId = null) {
    for (const [requestId, perm] of [...this.permissions]) {
      if (turnId && perm.turnId !== turnId) continue;
      this.permissions.delete(requestId);
      try {
        this.write({ jsonrpc: "2.0", id: perm.acpId, result: { outcome: { outcome: "cancelled" } } });
      } catch {
        /* ignore */
      }
      send({ method: "session.interactionClosed", params: { sessionId: this.id, requestId } });
    }
    for (const [requestId, question] of [...this.questions]) {
      if (turnId && question.turnId !== turnId) continue;
      this.questions.delete(requestId);
      try {
        this.write({ jsonrpc: "2.0", id: question.acpId, result: { action: "cancel" } });
      } catch {
        /* ignore */
      }
      send({ method: "session.interactionClosed", params: { sessionId: this.id, requestId } });
    }
  }

  /** Settle approvals and questions opened during `turnId` (alias for callers). */
  clearTurnInteractions(turnId) {
    this.clearPermissions(turnId);
  }

  /**
   * The harness withdrew one of its own pending requests with
   * `$/cancel_request` (for example because the turn was cancelled). Drop it
   * and tell the client so the card disappears instead of staying answerable.
   */
  onCancelRequest(params) {
    const acpId = params && typeof params === "object" ? params.requestId : undefined;
    if (acpId === undefined || acpId === null) return;
    for (const [requestId, perm] of [...this.permissions]) {
      if (perm.acpId !== acpId) continue;
      this.permissions.delete(requestId);
      send({ method: "session.interactionClosed", params: { sessionId: this.id, requestId } });
    }
    for (const [requestId, question] of [...this.questions]) {
      if (question.acpId !== acpId) continue;
      this.questions.delete(requestId);
      send({ method: "session.interactionClosed", params: { sessionId: this.id, requestId } });
    }
  }

  write(message) {
    if (!this.alive || !this.proc?.stdin?.writable) {
      throw acpError("EACP_DISCONNECTED", t("Harness connection closed"));
    }
    this.proc.stdin.write(JSON.stringify(message) + "\n");
  }

  onLine(rawLine) {
    const line = rawLine.trim();
    if (!line) return;
    if (line.startsWith("Content-Length:")) return; // partial LSP headers unsupported
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      logParseFailure(`session ${this.id}`, Buffer.byteLength(line));
      return;
    }
    this.onMessage(msg);
  }

  onMessage(msg) {
    try {
      this.handleMessage(msg);
    } catch (error) {
      // One malformed/adversarial message must not crash the whole Host.
      log("ACP message handling failed", this.id, error?.message || error);
    }
  }

  /** Any message from the harness counts as progress for the active turn. */
  noteTurnActivity() {
    this.turnActivity?.();
  }

  handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    this.noteTurnActivity();
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (entry.timedOut) entry.late?.();
      if (msg.error) {
        const error = acpError("EACP_RPC", harnessRpcErrorMessage(msg.error));
        if (typeof msg.error.code === "number") error.harnessCode = msg.error.code;
        entry.reject(error);
      } else {
        entry.resolve(msg.result ?? null);
      }
      return;
    }
    if (typeof msg.method !== "string") return;

    if (msg.id !== undefined && msg.id !== null) {
      // Server -> client request.
      if (msg.method === "session/request_permission") {
        if (this.permissions.size >= MAX_PENDING_PERMISSIONS) {
          log(`session ${this.id}: too many pending permission requests (${this.permissions.size})`);
          this.write({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: "too many pending permission requests" },
          });
          return;
        }
        const params = msg.params || {};
        const requestId = randomUUID();
        const toolCall = params.toolCall || {};
        const options = Array.isArray(params.options)
          ? params.options
              .filter((o) => o && typeof o.optionId === "string")
              .map((o) => ({
                optionId: o.optionId,
                name: typeof o.name === "string" ? o.name : o.optionId,
                kind: typeof o.kind === "string" ? o.kind : "unknown",
              }))
          : [];
        this.permissions.set(requestId, {
          acpId: msg.id,
          turnId: this.currentTurnId,
        });
        send({
          method: "session.permission",
          params: {
            sessionId: this.id,
            turnId: this.currentTurnId,
            requestId,
            toolCall: {
              toolCallId: toolCall.toolCallId ?? null,
              title: typeof toolCall.title === "string" ? toolCall.title : t("Request permission"),
              kind: typeof toolCall.kind === "string" ? toolCall.kind : "other",
              status: typeof toolCall.status === "string" ? toolCall.status : null,
              rawInput: truncateJson(toolCall.rawInput, 4000),
            },
            options,
          },
        });
        return;
      }
      if (msg.method === "elicitation/create") {
        this.onElicitationCreate(msg);
        return;
      }
      this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unsupported: ${msg.method}` } });
      return;
    }

    // Notification.
    if (msg.method === "session/update") {
      const params = msg.params || {};
      let update = params.update;
      if (update?.sessionUpdate === "available_commands_update") {
        const { sessionId } = params;
        if (typeof sessionId !== "string" || !sessionId || !Array.isArray(update.availableCommands)) return;
        if (this.acpSessionId && sessionId !== this.acpSessionId) return;
        const availableCommands = normalizeAvailableCommands(update.availableCommands);
        if (!this.registered) {
          // session/new can publish commands before yielding the native id.
          // Keep only each id's latest list until session.create responds.
          if (sessionId.length > 1024) return;
          this.initialCommands.delete(sessionId);
          this.initialCommands.set(sessionId, availableCommands);
          if (this.initialCommands.size > MAX_INITIAL_COMMAND_SESSIONS) {
            this.initialCommands.delete(this.initialCommands.keys().next().value);
          }
          return;
        }
        update = {
          sessionUpdate: "available_commands_update",
          availableCommands,
          availableCommandsVersion: ++this.availableCommandsVersion,
        };
      } else if (params.sessionId && params.sessionId !== this.acpSessionId) {
        return;
      }
      if (update && typeof update === "object") {
        if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
          this.configOptions = normalizeConfigOptions(update.configOptions);
          update.configOptions = this.configOptions;
        }
        // Bound tool payloads before they cross the SSH/stdio channel; the
        // client applies the same limits as defense in depth.
        update = sanitizeUpdateForClient(update);
      }
      send({
        method: "session.event",
        params: { sessionId: this.id, turnId: this.currentTurnId, update },
      });
      return;
    }
    // Other harness notifications (quota/status etc.): forward as opaque event.
    if (msg.method === "quota/status_update" || msg.method === "auth/status_update") {
      send({ method: "session.event", params: { sessionId: this.id, turnId: this.currentTurnId, update: { sessionUpdate: msg.method, ...msg.params } } });
      return;
    }
    if (msg.method === "$/cancel_request") {
      this.onCancelRequest(msg.params);
    }
  }

  /**
   * Forward a form elicitation request to the client as a question card.
   * Unknown modes and unusable schemas are answered with a JSON-RPC error so
   * the harness falls back instead of waiting forever for a UI that cannot
   * render the request.
   */
  onElicitationCreate(msg) {
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};
    const replyError = (code, message) => {
      try {
        this.write({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
      } catch {
        /* harness already gone */
      }
    };
    if (!this.elicitationForm) {
      // An adapter asked even though initialize did not advertise form
      // elicitation; never surface a card the connected client cannot render.
      replyError(-32601, "elicitation is not supported by the client");
      return;
    }
    if (params.mode !== "form") {
      replyError(-32602, `unsupported elicitation mode: ${typeof params.mode === "string" ? params.mode : "unknown"}`);
      return;
    }
    if (typeof params.sessionId === "string" && params.sessionId && params.sessionId !== this.acpSessionId) {
      replyError(-32602, `unknown session: ${params.sessionId}`);
      return;
    }
    const schema = params.requestedSchema;
    if (
      !schema ||
      typeof schema !== "object" ||
      Array.isArray(schema) ||
      schema.type !== "object" ||
      !schema.properties ||
      typeof schema.properties !== "object" ||
      Array.isArray(schema.properties)
    ) {
      replyError(-32602, "invalid elicitation form schema");
      return;
    }
    let schemaJson;
    try {
      schemaJson = JSON.stringify(schema);
    } catch {
      replyError(-32602, "invalid elicitation form schema");
      return;
    }
    if (schemaJson.length > MAX_ELICITATION_SCHEMA_CHARS) {
      replyError(-32602, "elicitation form schema is too large");
      return;
    }
    const requestId = randomUUID();
    this.questions.set(requestId, { acpId: msg.id, turnId: this.currentTurnId });
    send({
      method: "session.question",
      params: {
        sessionId: this.id,
        turnId: this.currentTurnId,
        requestId,
        mode: "form",
        message:
          typeof params.message === "string" && params.message
            ? params.message.slice(0, 4000)
            : t("Your answer is needed"),
        requestedSchema: JSON.parse(schemaJson),
        toolCallId: typeof params.toolCallId === "string" ? params.toolCallId : null,
      },
    });
  }

  request(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.alive || !this.proc?.stdin?.writable) {
        reject(acpError("EACP_DISCONNECTED", t("Harness is not running")));
        return;
      }
      if (this.fatalError) {
        reject(this.fatalError);
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const bridgeError = this.bridgeFailureError();
        if (bridgeError) {
          reject(bridgeError);
          return;
        }
        const diagnostic = harnessStderrDiagnostic(this.stderrTail);
        reject(
          acpError(
            "EACP_TIMEOUT",
            diagnostic
              ? t("{method} timed out: {detail}", { method, detail: diagnostic })
              : t("{method} timed out", { method }),
          ),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  /**
   * Run one ACP prompt as the session's current turn. The timeout is an idle
   * timeout: every harness message resets it, so a long active turn is not cut
   * off. Once idle for timeoutMs, send session/cancel and wait up to
   * cancelGraceMs for the harness to confirm; a reply that arrives later still
   * clears currentTurnId, so a new prompt cannot overlap a still-running turn.
   */
  startPromptTurn(turnId, prompt, timeoutMs = PROMPT_IDLE_TIMEOUT_MS, cancelGraceMs = PROMPT_CANCEL_GRACE_MS) {
    return new Promise((resolve, reject) => {
      if (!this.alive || this.closing) {
        reject(acpError("EACP_DISCONNECTED", t("Harness is not running")));
        return;
      }
      if (this.fatalError) {
        reject(this.fatalError);
        return;
      }
      if (this.currentTurnId) {
        reject(acpError("EBUSY", t("This session is already running a turn")));
        return;
      }
      this.currentTurnId = turnId;
      const id = this.nextId++;
      let settled = false;
      let idleExpired = false;
      let timer = null;
      let graceTimer = null;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (graceTimer) clearTimeout(graceTimer);
        if (this.turnActivity === touch) this.turnActivity = null;
        fn(value);
      };
      const onIdle = () => {
        if (settled) return;
        idleExpired = true;
        try {
          this.notify("session/cancel", { sessionId: this.acpSessionId });
        } catch (error) {
          log("failed to send session/cancel after prompt idle timeout", error?.message || error);
        }
        log(`session ${this.id}: session/prompt idle for ${timeoutMs}ms; sent session/cancel`);
        graceTimer = setTimeout(() => {
          entry.timedOut = true;
          finish(
            reject,
            acpError(
              "EACP_TIMEOUT",
              t("session/prompt timed out (cancellation requested; the harness has not acknowledged)"),
            ),
          );
        }, cancelGraceMs);
      };
      const touch = () => {
        if (settled || idleExpired) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(onIdle, timeoutMs);
        timer.unref?.();
        entry.timer = timer;
      };
      const entry = {
        id,
        turnId,
        timer: null,
        timedOut: false,
        touch,
        late: () => {
          if (this.currentTurnId === turnId) this.currentTurnId = null;
        },
        resolve: (value) => {
          if (this.currentTurnId === turnId) this.currentTurnId = null;
          finish(resolve, value);
        },
        reject: (error) => {
          if (this.currentTurnId === turnId) this.currentTurnId = null;
          finish(reject, error);
        },
      };
      this.pending.set(id, entry);
      this.turnActivity = touch;
      timer = setTimeout(onIdle, timeoutMs);
      timer.unref?.();
      entry.timer = timer;
      try {
        this.write({
          jsonrpc: "2.0",
          id,
          method: "session/prompt",
          params: { sessionId: this.acpSessionId, prompt },
        });
      } catch (error) {
        this.pending.delete(id);
        if (this.currentTurnId === turnId) this.currentTurnId = null;
        if (timer) clearTimeout(timer);
        if (graceTimer) clearTimeout(graceTimer);
        if (this.turnActivity === touch) this.turnActivity = null;
        reject(error);
      }
    });
  }

  async initialize() {
    const clientCapabilities = {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: {
        configOptions: { boolean: {} },
        ...(this.compactionUpdates ? { compaction: {} } : {}),
      },
      ...(this.elicitationForm ? { elicitation: { form: {} } } : {}),
    };
    const result = await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities,
        clientInfo: { name: "acp-remote", version: HOST_VERSION },
      },
      30000,
    );
    this.agentInfo = result?.agentInfo ?? null;
    this.capabilities = result?.agentCapabilities ?? null;
    return result;
  }

  async newSession() {
    const result = await this.request(
      "session/new",
      { cwd: this.cwd, mcpServers: this.mcpServers },
      60000,
    );
    if (!result || typeof result.sessionId !== "string" || !result.sessionId) {
      throw acpError("EACP_PROTOCOL", t("harness session/new did not return a sessionId"));
    }
    this.acpSessionId = result.sessionId;
    this.configOptions = normalizeConfigOptions(result.configOptions);
    return result;
  }

  async resumeSession(nativeSessionId) {
    const capabilities = this.capabilities || {};
    const supported =
      (capabilities.sessionCapabilities && capabilities.sessionCapabilities.resume) ||
      capabilities.sessionCapabilities?.loadSession ||
      capabilities.loadSession;
    if (!supported) {
      throw acpError("EACP_UNSUPPORTED", t("This harness does not support resuming sessions"));
    }
    const method = capabilities.sessionCapabilities?.resume ? "session/resume" : "session/load";
    // session/load replays history as session/update notifications *before*
    // returning; set the id first so those updates are not filtered out.
    this.acpSessionId = nativeSessionId;
    const result = await this.request(
      method,
      { sessionId: nativeSessionId, cwd: this.cwd, mcpServers: this.mcpServers },
      60000,
    );
    this.configOptions = normalizeConfigOptions(result?.configOptions ?? []);
    return result || {};
  }

  async close() {
    if (this.closing) return this.closing;
    this.closing = (async () => {
      this.clearPermissions();
      try {
        // Best-effort ACP close while the pipe is still open (3s timeout).
        if (this.alive && this.acpSessionId) {
          await this.request("session/close", { sessionId: this.acpSessionId }, CLOSE_TIMEOUT_MS).catch(() => {});
        }
      } finally {
        this.alive = false;
        this.currentTurnId = null;
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(acpError("EACP_DISCONNECTED", t("Session closed")));
        }
        this.pending.clear();
        try {
          this.decoder?.stop?.();
        } catch {
          /* ignore */
        }
        try {
          await terminateProcessTree(this.proc, { graceMs: KILL_GRACE_MS, detached: this.detached });
        } finally {
          this.checkCredentialLogout();
        }
      }
    })();
    return this.closing;
  }
}

function truncateJson(value, limit) {
  if (value === undefined || value === null) return null;
  let text;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return null;
  }
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

// Tool payloads are display-only; bound them before forwarding over the Host
// channel so one huge tool result cannot dominate stdout/JSON parsing.
const HOST_TOOL_RAW_INPUT_LIMIT = 4000;
const HOST_TOOL_SUMMARY_LIMIT = 20000;
const HOST_TOOL_TITLE_LIMIT = 500;
const HOST_COMPACTION_META_KEY = "acp-remote.compaction";
const HOST_COMPACTION_SUMMARY_LIMIT = 50000;
const HOST_COMPACTION_ERROR_LIMIT = 4000;
// Reply images are forwarded as inline base64. Keep them bounded so one
// image cannot dominate the Host channel or the conversation log.
const HOST_REPLY_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const HOST_REPLY_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

function truncateHostText(value, limit) {
  if (typeof value !== "string" || value.length <= limit) return value;
  const note = t("\n… (content truncated; original length {length} characters)", { length: value.length });
  if (limit <= note.length) return value.slice(0, Math.max(0, limit));
  return value.slice(0, limit - note.length) + note;
}

function isValidHostReplyImage(mimeType, data) {
  if (!HOST_REPLY_IMAGE_MIME_TYPES.has(mimeType)) return false;
  if (typeof data !== "string" || !data) return false;
  if (data.length > Math.ceil(HOST_REPLY_IMAGE_MAX_BYTES / 3) * 4) return false;
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > HOST_REPLY_IMAGE_MAX_BYTES) return false;
  return bytes.toString("base64") === data;
}

/**
 * Normalize an assistant image content block (ACP `image` or an embedded
 * image `resource`) and drop invalid or oversized images. Returns undefined
 * when the content is not an image block.
 */
function normalizeHostReplyImage(content) {
  if (!content || typeof content !== "object") return undefined;
  let mimeType = "";
  let data = "";
  if (content.type === "image") {
    mimeType = typeof content.mimeType === "string" ? content.mimeType.toLowerCase() : "";
    data = content.data;
  } else if (
    content.type === "resource" &&
    content.resource &&
    typeof content.resource === "object" &&
    typeof content.resource.mimeType === "string" &&
    content.resource.mimeType.toLowerCase().startsWith("image/")
  ) {
    mimeType = content.resource.mimeType.toLowerCase();
    data = content.resource.blob;
  } else {
    return undefined;
  }
  if (!isValidHostReplyImage(mimeType, data)) return null;
  const normalized = { type: "image", mimeType, data };
  if (typeof content.name === "string" && content.name.trim()) {
    normalized.name = content.name.trim().slice(0, 200);
  }
  return normalized;
}

function sanitizeHostMessageContent(content) {
  const normalized = normalizeHostReplyImage(content);
  if (normalized === undefined) return content;
  // Invalid images arrive as empty text so the client simply ignores them.
  return normalized || { type: "text", text: "" };
}

function stringifyForHost(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function summarizeToolContentForClient(content) {
  if (!content) return null;
  if (typeof content === "string") return content.trim() || null;
  if (!Array.isArray(content)) return null;
  const parts = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const nested = item.content ?? item;
    if (typeof nested === "string") parts.push(nested);
    else if (nested && typeof nested === "object") {
      if (typeof nested.text === "string") parts.push(nested.text);
      else if (nested.type === "terminal" && typeof nested.terminalId === "string") {
        parts.push(t("Terminal {id}", { id: nested.terminalId }));
      }
    }
  }
  const text = parts.join("\n").trim();
  return text || null;
}

/** Keep only bounded numeric token counters from an ACP PromptResponse.usage. */
export function normalizePromptUsage(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const out = {};
  const fields = [
    ["totalTokens", "totalTokens"],
    ["inputTokens", "inputTokens"],
    ["outputTokens", "outputTokens"],
    ["thoughtTokens", "thoughtTokens"],
    ["cachedReadTokens", "cachedReadTokens"],
    ["cachedWriteTokens", "cachedWriteTokens"],
    ["cacheReadTokens", "cachedReadTokens"],
    ["cacheWriteTokens", "cachedWriteTokens"],
  ];
  for (const [source, target] of fields) {
    if (out[target] !== undefined) continue;
    const value = usage[source];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      out[target] = Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
    }
  }
  return Object.keys(out).length ? out : null;
}

/** Bound structured compaction metadata carried by a Harness update. */
function sanitizeCompactionMetaForClient(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {
    status:
      raw.status === "running" || raw.status === "failed" || raw.status === "done"
        ? raw.status
        : "done",
  };
  if (raw.trigger === "manual" || raw.trigger === "auto") out.trigger = raw.trigger;
  if (typeof raw.items === "number" && Number.isFinite(raw.items) && raw.items >= 0) {
    out.items = Math.floor(raw.items);
  }
  if (typeof raw.tokens === "number" && Number.isFinite(raw.tokens) && raw.tokens >= 0) {
    out.tokens = Math.floor(raw.tokens);
  }
  if (typeof raw.preTokens === "number" && Number.isFinite(raw.preTokens) && raw.preTokens >= 0) {
    out.preTokens = Math.floor(raw.preTokens);
  }
  if (typeof raw.postTokens === "number" && Number.isFinite(raw.postTokens) && raw.postTokens >= 0) {
    out.postTokens = Math.floor(raw.postTokens);
  }
  if (typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs) && raw.durationMs >= 0) {
    out.durationMs = Math.floor(raw.durationMs);
  }
  if (typeof raw.summary === "string" && raw.summary.trim()) {
    out.summary = truncateHostText(raw.summary, HOST_COMPACTION_SUMMARY_LIMIT);
  }
  if (typeof raw.error === "string" && raw.error.trim()) {
    out.error = truncateHostText(raw.error, HOST_COMPACTION_ERROR_LIMIT);
  }
  if (typeof raw.id === "string" && raw.id) out.id = raw.id.slice(0, 200);
  return out;
}

function sanitizeCompactionUpdateMeta(update) {
  const meta = update?._meta;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return update;
  if (!Object.prototype.hasOwnProperty.call(meta, HOST_COMPACTION_META_KEY)) return update;
  const normalized = sanitizeCompactionMetaForClient(meta[HOST_COMPACTION_META_KEY]);
  const nextMeta = { ...meta };
  if (normalized) nextMeta[HOST_COMPACTION_META_KEY] = normalized;
  else delete nextMeta[HOST_COMPACTION_META_KEY];
  return { ...update, _meta: nextMeta };
}

function sanitizeCompactionContentBlocks(blocks) {
  if (!Array.isArray(blocks)) return blocks;
  const out = [];
  let total = 0;
  for (const block of blocks.slice(0, 64)) {
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    if (block.type !== "text" || typeof block.text !== "string") continue;
    const remaining = HOST_COMPACTION_SUMMARY_LIMIT - total;
    if (remaining <= 0) break;
    const text = truncateHostText(block.text, remaining);
    total += text.length;
    out.push({ ...block, text });
  }
  return out;
}

function sanitizeStandardCompactionUpdate(update) {
  if (update.sessionUpdate === "compaction_update") {
    const copy = { ...update };
    if (typeof copy.compactionId === "string") copy.compactionId = copy.compactionId.slice(0, 200);
    if (typeof copy.status === "string") copy.status = copy.status.slice(0, 32);
    if (copy.summary === null) {
      // null clears the stored summary
    } else if (Array.isArray(copy.summary)) {
      copy.summary = sanitizeCompactionContentBlocks(copy.summary);
    } else {
      delete copy.summary;
    }
    if (typeof copy.error === "string") {
      copy.error = truncateHostText(copy.error, HOST_COMPACTION_ERROR_LIMIT);
    } else if (copy.error !== null) {
      delete copy.error;
    }
    return copy;
  }
  if (update.sessionUpdate === "compaction_summary_chunk") {
    const copy = { ...update };
    if (typeof copy.compactionId === "string") copy.compactionId = copy.compactionId.slice(0, 200);
    if (Array.isArray(copy.content)) {
      copy.content = sanitizeCompactionContentBlocks(copy.content);
    } else if (
      copy.content &&
      typeof copy.content === "object" &&
      copy.content.type === "text" &&
      typeof copy.content.text === "string"
    ) {
      copy.content = {
        ...copy.content,
        text: truncateHostText(copy.content.text, HOST_COMPACTION_SUMMARY_LIMIT),
      };
    }
    return copy;
  }
  return update;
}

/** Bound a harness session/update before forwarding it to the desktop client. */
export function sanitizeUpdateForClient(update) {
  if (!update || typeof update !== "object") return update;
  update = sanitizeCompactionUpdateMeta(update);
  update = sanitizeStandardCompactionUpdate(update);
  if (update.sessionUpdate === "agent_message_chunk") {
    const content = sanitizeHostMessageContent(update.content);
    if (content === update.content) return update;
    return { ...update, content };
  }
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
    return update;
  }
  const copy = { ...update };
  if (typeof copy.title === "string") copy.title = truncateHostText(copy.title, HOST_TOOL_TITLE_LIMIT);
  if (copy.rawInput !== undefined) {
    copy.rawInput = truncateHostText(stringifyForHost(copy.rawInput), HOST_TOOL_RAW_INPUT_LIMIT);
  }
  if (copy.rawOutput !== undefined) {
    copy.rawOutput = truncateHostText(stringifyForHost(copy.rawOutput), HOST_TOOL_SUMMARY_LIMIT);
  }
  if (copy.content !== undefined) {
    const summary = summarizeToolContentForClient(copy.content);
    copy.content =
      summary === null ? [] : [{ type: "text", text: truncateHostText(summary, HOST_TOOL_SUMMARY_LIMIT) }];
  }
  return copy;
}

function isConfigMetadataObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function configMetadataHolders(source) {
  if (!isConfigMetadataObject(source)) return [];
  const holders = [source];
  const meta = source._meta;
  if (isConfigMetadataObject(meta)) {
    holders.push(meta);
    if (isConfigMetadataObject(meta["acp-remote"])) holders.push(meta["acp-remote"]);
    if (isConfigMetadataObject(meta["acp-remote.promptCapabilities"])) {
      holders.push({ promptCapabilities: meta["acp-remote.promptCapabilities"] });
    }
    if (Array.isArray(meta["acp-remote.inputModalities"])) {
      holders.push({ inputModalities: meta["acp-remote.inputModalities"] });
    }
  }
  return holders;
}

function normalizeOptionInputModalities(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim().toLowerCase();
    if (!text || text.length > 32) continue;
    if (!out.includes(text)) out.push(text);
    if (out.length >= 16) break;
  }
  return out.length ? out : null;
}

function normalizeOptionPromptCapabilities(value) {
  if (!isConfigMetadataObject(value)) return null;
  const out = {};
  const keys = [
    ["image", "image"],
    ["audio", "audio"],
    ["embeddedContext", "embeddedContext"],
    ["embedded_context", "embeddedContext"],
    ["pdf", "embeddedContext"],
  ];
  for (const [key, target] of keys) {
    if (typeof value[key] === "boolean" && !(target in out)) out[target] = value[key];
  }
  return Object.keys(out).length ? out : null;
}

function extractOptionCapabilityMetadata(source) {
  let inputModalities = null;
  let promptCapabilities = null;
  for (const holder of configMetadataHolders(source)) {
    if (!inputModalities) {
      inputModalities = normalizeOptionInputModalities(
        holder.inputModalities ?? holder.modalities ?? holder.input_modalities,
      );
    }
    if (!promptCapabilities) {
      promptCapabilities = normalizeOptionPromptCapabilities(
        holder.promptCapabilities ?? holder.prompt_capabilities,
      );
    }
  }
  const out = {};
  if (inputModalities) out.inputModalities = inputModalities;
  if (promptCapabilities) out.promptCapabilities = promptCapabilities;
  return Object.keys(out).length ? out : null;
}

function extractOptionRecommendedValue(source) {
  for (const holder of configMetadataHolders(source)) {
    for (const value of [holder.recommendedValue, holder.jetbrains?.air?.recommendedValue]) {
      if (
        typeof value === "string" &&
        value.trim() &&
        value.length <= 2048 &&
        !/[\0\r\n]/.test(value)
      ) {
        return value;
      }
    }
  }
  return null;
}

export function normalizeConfigOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => option && typeof option === "object" && typeof option.id === "string")
    .map((option) => {
      const raw = Array.isArray(option.options) ? option.options : [];
      const choices = [];
      const addChoice = (item, group) => {
        if (!item || typeof item !== "object") return;
        const value = typeof item.value === "string" ? item.value : typeof item.id === "string" ? item.id : null;
        if (value === null) return;
        const nestedGroup = item.group && typeof item.group === "object" &&
          typeof item.group.id === "string" && typeof item.group.name === "string"
          ? { id: item.group.id, name: item.group.name }
          : null;
        const metadata = extractOptionCapabilityMetadata(item) || {};
        choices.push({
          value,
          name: typeof item.name === "string" && item.name ? item.name : value,
          description: typeof item.description === "string" ? item.description : null,
          ...(group || nestedGroup ? { group: group || nestedGroup } : {}),
          ...metadata,
        });
      };
      for (const item of raw) {
        if (typeof item?.group === "string" && Array.isArray(item.options)) {
          const group = {
            id: item.group,
            name: typeof item.name === "string" && item.name ? item.name : item.group,
          };
          for (const choice of item.options) addChoice(choice, group);
        } else {
          addChoice(item);
        }
      }
      const optionMetadata = extractOptionCapabilityMetadata(option) || {};
      const recommendedValue = extractOptionRecommendedValue(option);
      return {
        id: option.id,
        name: typeof option.name === "string" ? option.name : option.id,
        type: typeof option.type === "string" ? option.type : "select",
        ...(typeof option.category === "string" ? { category: option.category } : {}),
        ...(typeof option.description === "string" && option.description
          ? { description: option.description.slice(0, 2000) }
          : {}),
        ...(recommendedValue ? { recommendedValue } : {}),
        currentValue: option.currentValue ?? null,
        choices,
        ...optionMetadata,
      };
    });
}

export function effectivePromptCapabilities(base, configOptions) {
  const normalized = {
    attachments: base?.attachments === true,
    image: base?.image === true,
    audio: base?.audio === true,
    embeddedContext: base?.embeddedContext === true,
  };
  const list = Array.isArray(configOptions) ? configOptions : [];
  const modelOption =
    list.find((option) => option?.category === "model") ||
    list.find(
      (option) =>
        option &&
        typeof option === "object" &&
        (option.id === "model" ||
          /(^|[._-])model($|[._-])/i.test(String(option.id || "")) ||
          /^(model|模型)$/i.test(String(option.name || ""))),
    ) ||
    null;
  if (!modelOption) return normalized;
  const choices = Array.isArray(modelOption.choices) ? modelOption.choices : [];
  const choice = choices.find((item) => item?.value === modelOption.currentValue) || null;
  const optionMeta = extractOptionCapabilityMetadata(modelOption) || {};
  const choiceMeta = choice ? extractOptionCapabilityMetadata(choice) || {} : {};
  const modalities = choiceMeta.inputModalities || optionMeta.inputModalities || null;
  const explicit = {
    ...(optionMeta.promptCapabilities || {}),
    ...(choiceMeta.promptCapabilities || {}),
  };
  if (!modalities && !Object.keys(explicit).length) return normalized;
  const allowsModality = (target) => {
    const aliases =
      target === "image"
        ? ["image", "images", "vision"]
        : target === "audio"
          ? ["audio", "audios"]
          : [target];
    return modalities.some((item) => aliases.includes(item));
  };
  const allows = (key) => {
    if (typeof explicit[key] === "boolean") return explicit[key];
    if (modalities) return allowsModality(key);
    return true;
  };
  normalized.image = normalized.image && allows("image");
  normalized.audio = normalized.audio && allows("audio");
  if (typeof explicit.embeddedContext === "boolean") {
    normalized.embeddedContext = normalized.embeddedContext && explicit.embeddedContext;
  }
  return normalized;
}

// ---------------------------------------------------------------------------
// Client protocol
// ---------------------------------------------------------------------------

/** Validate the entire prompt before starting a turn. Never resolve an
 * attachment as a filesystem path, even for localhost sessions. */
export function buildPromptBlocks({ text = "", attachments = [] }, capabilities) {
  if (typeof text !== "string") throw acpError("EINVAL", t("The message must be text"));
  if (!Array.isArray(attachments) || attachments.length > MAX_PROMPT_ATTACHMENTS) {
    throw acpError(
      "EINVAL",
      t("Each message can include at most {max} files", { max: MAX_PROMPT_ATTACHMENTS }),
    );
  }
  // Agents may inspect only the first block to recognize a slash command.
  const prompt = text.trim() ? [{ type: "text", text }] : [];
  let totalBytes = 0;
  let textBytes = 0;
  for (const attachment of attachments) {
    const { name, mimeType, data } = attachment ?? {};
    if (
      typeof name !== "string" || name.length > 255 || ["", ".", ".."].includes(name.trim()) ||
      /[\/\\\x00-\x1f\x7f\ud800-\udfff]/u.test(name)
    ) {
      throw acpError("EINVAL", t("Invalid attachment name"));
    }
    if (typeof data !== "string" || !data) throw acpError("EINVAL", t("Attachment content must not be empty"));
    if (data.length > Math.ceil((MAX_ATTACHMENT_BYTES - totalBytes) / 3) * 4) {
      throw acpError("EINVAL", t("Total attachment size cannot exceed 2 MiB"));
    }
    const bytes = Buffer.from(data, "base64");
    // Buffer.from silently skips malformed characters and accepts base64url.
    if (bytes.toString("base64") !== data) throw acpError("EINVAL", t("Invalid attachment encoding"));
    totalBytes += bytes.length;
    if (totalBytes > MAX_ATTACHMENT_BYTES) {
      throw acpError("EINVAL", t("Total attachment size cannot exceed 2 MiB"));
    }

    if (IMAGE_TYPES.has(mimeType) || AUDIO_TYPES.has(mimeType)) {
      const type = IMAGE_TYPES.has(mimeType) ? "image" : "audio";
      if (capabilities?.[type] !== true) {
        throw acpError(
          "EUNSUPPORTED",
          type === "image"
            ? t("The current Harness does not support image attachments")
            : t("The current Harness does not support audio attachments"),
        );
      }
      prompt.push({ type, mimeType, data });
      continue;
    }

    const uri = `acp-attachment://${randomUUID()}/${encodeURIComponent(name)}`;
    if (mimeType === "text/plain") {
      textBytes += bytes.length;
      if (textBytes > MAX_TEXT_ATTACHMENT_BYTES) {
        throw acpError("EINVAL", t("Total text attachment size cannot exceed 256 KiB"));
      }
      const content = bytes.toString("utf8");
      if (bytes.includes(0) || !Buffer.from(content).equals(bytes)) {
        throw acpError("EINVAL", t("Text attachments must be UTF-8 encoded and contain no null characters"));
      }
      if (capabilities?.embeddedContext === true) {
        prompt.push({ type: "resource", resource: { uri, mimeType, text: content } });
      } else {
        prompt.push({ type: "text", text: `--- 附件：${name} ---\n${content}\n--- 附件结束 ---` });
      }
    } else if (mimeType === "application/pdf") {
      if (capabilities?.embeddedContext !== true) {
        throw acpError("EUNSUPPORTED", t("The current Harness does not support PDF attachments"));
      }
      prompt.push({ type: "resource", resource: { uri, mimeType, blob: data } });
    } else {
      throw acpError("EINVAL", t("Unsupported attachment type"));
    }
  }
  if (!prompt.length) throw acpError("EINVAL", t("The message cannot be empty"));
  return prompt;
}

function hostWorkspaceError(error) {
  if (error?.acpRemote) return error;
  if (error?.code === "ENOENT") return acpError("ENOENT", t("File or directory does not exist"));
  if (error?.code === "EACCES" || error?.code === "EPERM") {
    return acpError("EACCES", t("No permission to read the file or directory"));
  }
  if (error?.code === "ENOTDIR") return acpError("EINVAL", t("The path is not a valid directory"));
  return error instanceof Error ? error : acpError("EINVAL", String(error));
}

function hostWorkspacePath(root, relativePath, allowRoot) {
  if (typeof root !== "string" || !root.trim()) throw acpError("EINVAL", t("Invalid workspace directory"));
  if (relativePath != null && typeof relativePath !== "string") {
    throw acpError("EINVAL", t("The path must be a string"));
  }
  const resolvedRoot = resolve(root);
  const requested = typeof relativePath === "string" && relativePath.trim() ? relativePath.trim() : ".";
  const target = resolve(resolvedRoot, requested);
  const rel = relative(resolvedRoot, target);
  if (rel === "") {
    if (!allowRoot) throw acpError("EINVAL", t("The path cannot be the workspace root"));
  } else if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw acpError("EINVAL", t("The path is outside the workspace"));
  }
  return { resolvedRoot, target };
}

async function hostRealWorkspacePath(root, relativePath, allowRoot) {
  const { resolvedRoot, target } = hostWorkspacePath(root, relativePath, allowRoot);
  let realRoot;
  let realTarget;
  try {
    realRoot = await realpathAsync(resolvedRoot);
    realTarget = await realpathAsync(target);
  } catch (error) {
    throw hostWorkspaceError(error);
  }
  const rel = relative(realRoot, realTarget);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw acpError("EACCES", t("The path escapes the workspace through a symbolic link"));
  }
  return { resolvedRoot, target, realTarget };
}

function toPosixWorkspacePath(root, target) {
  const rel = relative(root, target);
  return rel ? rel.split(sep).join("/") : "";
}

function hostLooksBinary(buffer) {
  const length = Math.min(buffer.length, 8192);
  for (let i = 0; i < length; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function formatHostSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return t("Unknown size");
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 || size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

/** List one directory inside a workspace root for the right-hand preview panel. */
export async function listHostWorkspace(params = {}) {
  try {
    const { resolvedRoot, target, realTarget } = await hostRealWorkspacePath(
      params.root,
      params.path,
      true,
    );
    let info;
    try {
      info = await statAsync(realTarget);
    } catch (error) {
      throw hostWorkspaceError(error);
    }
    if (!info.isDirectory()) throw acpError("EINVAL", t("The path is not a directory"));
    let dirents;
    try {
      dirents = await readdirAsync(realTarget, { withFileTypes: true });
    } catch (error) {
      throw hostWorkspaceError(error);
    }
    const base = toPosixWorkspacePath(resolvedRoot, target);
    const entries = [];
    for (const dirent of dirents) {
      // Hide Git metadata from the workspace file tree only; other dotfiles
      // stay visible and explicit path reads remain supported.
      if (dirent.name === ".git") continue;
      let type = dirent.isDirectory() ? "directory" : "file";
      if (dirent.isSymbolicLink()) {
        try {
          const followed = await statAsync(join(realTarget, dirent.name));
          type = followed.isDirectory() ? "directory" : "file";
        } catch {
          /* keep broken symlinks listed as files */
        }
      }
      entries.push({
        name: dirent.name,
        path: base ? `${base}/${dirent.name}` : dirent.name,
        type,
      });
    }
    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
    return { path: base, entries };
  } catch (error) {
    throw hostWorkspaceError(error);
  }
}

/** Read one workspace file on the server for preview (PDF/image bytes or text). */
export async function readHostWorkspace(params = {}) {
  try {
    const { resolvedRoot, target, realTarget } = await hostRealWorkspacePath(
      params.root,
      params.path,
      false,
    );
    let info;
    try {
      info = await statAsync(realTarget);
    } catch (error) {
      throw hostWorkspaceError(error);
    }
    if (info.isDirectory()) {
      throw acpError("EINVAL", t("The path is a directory and cannot be previewed as a file"));
    }
    if (!info.isFile()) throw acpError("EINVAL", t("Previewing this file type is not supported"));
    const name = basename(target);
    const path = toPosixWorkspacePath(resolvedRoot, target);
    if (extname(name).toLowerCase() === ".pdf") {
      if (info.size > HOST_WORKSPACE_PDF_PREVIEW_LIMIT) {
        throw acpError(
          "E2BIG",
          t("PDF file is too large ({size}); only files up to {limit} can be previewed", {
            size: formatHostSize(info.size),
            limit: formatHostSize(HOST_WORKSPACE_PDF_PREVIEW_LIMIT),
          }),
        );
      }
      const buffer = await readFileAsync(realTarget);
      return {
        kind: "pdf",
        name,
        path,
        size: buffer.length,
        mimeType: "application/pdf",
        base64: buffer.toString("base64"),
      };
    }
    const imageMimeType = HOST_WORKSPACE_IMAGE_MIME_TYPES[extname(name).toLowerCase()];
    if (imageMimeType) {
      if (info.size > HOST_WORKSPACE_IMAGE_PREVIEW_LIMIT) {
        throw acpError(
          "E2BIG",
          t("Image file is too large ({size}); only files up to {limit} can be previewed", {
            size: formatHostSize(info.size),
            limit: formatHostSize(HOST_WORKSPACE_IMAGE_PREVIEW_LIMIT),
          }),
        );
      }
      const buffer = await readFileAsync(realTarget);
      return {
        kind: "image",
        name,
        path,
        size: buffer.length,
        mimeType: imageMimeType,
        base64: buffer.toString("base64"),
      };
    }
    if (info.size > HOST_WORKSPACE_TEXT_PREVIEW_LIMIT) {
      throw acpError(
        "E2BIG",
        t("File is too large ({size}); only text files up to {limit} can be previewed", {
          size: formatHostSize(info.size),
          limit: formatHostSize(HOST_WORKSPACE_TEXT_PREVIEW_LIMIT),
        }),
      );
    }
    const buffer = await readFileAsync(realTarget);
    if (hostLooksBinary(buffer)) {
      return { kind: "binary", name, path, size: buffer.length };
    }
    let text = buffer.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { kind: "text", name, path, size: buffer.length, text };
  } catch (error) {
    throw hostWorkspaceError(error);
  }
}

// ---------------------------------------------------------------------------
// Read-only Git inspection (Beta13 experiment). Mirrors electron/lib/git.mjs
// but stays inline because host.mjs is deployed as a standalone script.
// ---------------------------------------------------------------------------

const HOST_GIT_LOG_DEFAULT_LIMIT = 50;
const HOST_GIT_LOG_MAX_LIMIT = 100;
const HOST_GIT_LOG_MAX_SKIP = 1_000_000;
const HOST_GIT_PATCH_MAX_BYTES = 512 * 1024;
const HOST_GIT_FILES_LIMIT = 1000;
const HOST_GIT_DIFF_SCOPES = ["working", "staged", "untracked", "conflict", "commit"];
const HOST_GIT_TIMEOUT_MS = 20_000;
const HOST_GIT_MAX_STDOUT_BYTES = 16 * 1024 * 1024;
const HOST_GIT_MAX_STDERR_BYTES = 64 * 1024;
const HOST_GIT_CONTEXT_TTL_MS = 5_000;
const HOST_GIT_CONTEXT_MAX_ENTRIES = 32;
const HOST_GIT_TURN_SNAPSHOT_TTL_MS = 30 * 60 * 1000;
const HOST_GIT_TURN_SNAPSHOT_MAX = 64;
const hostGitContextCache = new Map();
const hostGitTurnSnapshots = new Map();

function hostGitWrapError(error) {
  if (error?.acpRemote) return error;
  return acpError(error?.code || "EIO", error?.message ? String(error.message) : String(error));
}

function hostGitSpawnError(error) {
  if (error?.code === "ENOENT") {
    return acpError("ENOENT", t("Git is not installed or not found in PATH"));
  }
  return acpError(
    "EIO",
    t("Unable to run Git: {detail}", { detail: error?.message ? String(error.message) : String(error) }),
  );
}

function hostGitFailure(result) {
  const stderr = stripAnsiOutput(result.stderr || "").trim();
  if (/not a git repository/i.test(stderr)) {
    return acpError("EINVAL", t("This folder is not a Git repository"));
  }
  const detail =
    stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-3)
      .join(" ")
      .slice(0, 500) || `exit ${result.code}`;
  return acpError("EIO", t("Git command failed: {detail}", { detail }));
}

function hostGitEnvironment() {
  const env = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    PAGER: "cat",
    GIT_LITERAL_PATHSPECS: "1",
    LC_ALL: "C",
    LANG: "C",
  };
  delete env.GIT_EXTERNAL_DIFF;
  return env;
}

function hostGitRun(cwd, args, options = {}) {
  const timeoutMs = Math.max(100, Number(options.timeoutMs) || HOST_GIT_TIMEOUT_MS);
  const maxBuffer = Math.max(1, Number(options.maxBuffer) || HOST_GIT_MAX_STDOUT_BYTES);
  const killOnLimit = options.killOnLimit === true;
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(
        "git",
        ["--no-pager", "-C", cwd, "-c", "core.fsmonitor=false", "-c", "color.ui=false", ...args],
        {
          env: { ...hostGitEnvironment(), ...(options.env || {}) },
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    } catch (error) {
      rejectPromise(hostGitSpawnError(error));
      return;
    }

    const chunks = [];
    let stdoutBytes = 0;
    let stderrText = "";
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const cleanup = () => clearTimeout(timer);
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) rejectPromise(error);
      else resolvePromise(value);
    };
    const kill = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      if (settled) return;
      if (stdoutBytes + chunk.length > maxBuffer) {
        if (killOnLimit) {
          const remaining = Math.max(0, maxBuffer - stdoutBytes);
          if (remaining > 0) {
            chunks.push(chunk.subarray(0, remaining));
            stdoutBytes += remaining;
          }
          truncated = true;
          kill();
          return;
        }
        kill();
        finish(acpError("E2BIG", t("Git output is too large")));
        return;
      }
      chunks.push(chunk);
      stdoutBytes += chunk.length;
    });
    child.stderr.on("data", (chunk) => {
      if (stderrText.length >= HOST_GIT_MAX_STDERR_BYTES) return;
      stderrText += chunk.toString("utf8").slice(0, HOST_GIT_MAX_STDERR_BYTES - stderrText.length);
    });
    child.on("error", (error) => finish(hostGitSpawnError(error)));
    child.on("close", (code, signal) => {
      if (settled) return;
      if (timedOut) {
        finish(acpError("EIO", t("Git request timed out")));
        return;
      }
      finish(null, {
        code: truncated ? 0 : code ?? (signal ? 1 : 0),
        signal,
        stdout: Buffer.concat(chunks).toString("utf8"),
        stderr: stderrText,
        truncated,
      });
    });
  });
}

async function hostGitRunChecked(cwd, args, options) {
  const result = await hostGitRun(cwd, args, options);
  if (result.code !== 0) throw hostGitFailure(result);
  return result;
}

function hostGitInside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function resolveHostGitContextUncached(root) {
  if (typeof root !== "string" || !root.trim()) {
    throw acpError("EINVAL", t("Invalid workspace directory"));
  }
  let info;
  try {
    info = await statAsync(root);
  } catch (error) {
    throw hostWorkspaceError(error);
  }
  if (!info.isDirectory()) throw acpError("EINVAL", t("The path is not a directory"));
  let workspaceRoot;
  try {
    workspaceRoot = await realpathAsync(root);
  } catch (error) {
    throw hostWorkspaceError(error);
  }

  const inside = await hostGitRun(workspaceRoot, ["rev-parse", "--is-inside-work-tree"], {
    timeoutMs: 10_000,
  });
  if (inside.code !== 0) throw hostGitFailure(inside);
  if (inside.stdout.trim() !== "true") {
    const bare = await hostGitRun(workspaceRoot, ["rev-parse", "--is-bare-repository"], {
      timeoutMs: 10_000,
    });
    if (bare.code === 0 && bare.stdout.trim() === "true") {
      throw acpError("EINVAL", t("Bare Git repositories are not supported"));
    }
    throw acpError("EINVAL", t("This folder is not a Git repository"));
  }
  const top = await hostGitRun(workspaceRoot, ["rev-parse", "--show-toplevel"], {
    timeoutMs: 10_000,
  });
  if (top.code !== 0) throw hostGitFailure(top);
  const topPath = top.stdout.replace(/\r?\n$/, "");
  let repoRoot;
  try {
    repoRoot = await realpathAsync(topPath);
  } catch (error) {
    throw hostWorkspaceError(error);
  }
  let scopePath = "";
  const rel = relative(repoRoot, workspaceRoot);
  if (rel && rel !== ".") {
    const posixRel = rel.split(sep).join("/");
    if (posixRel !== ".." && !posixRel.startsWith("../")) scopePath = posixRel;
  }
  const shallowRes = await hostGitRun(repoRoot, ["rev-parse", "--is-shallow-repository"], {
    timeoutMs: 10_000,
  });
  let objectsDir = join(repoRoot, ".git", "objects");
  const objectsRes = await hostGitRun(repoRoot, ["rev-parse", "--git-path", "objects"], {
    timeoutMs: 10_000,
  });
  if (objectsRes.code === 0 && objectsRes.stdout.trim()) {
    objectsDir = resolve(repoRoot, objectsRes.stdout.replace(/\r?\n$/, "").trim());
  }
  try {
    objectsDir = await realpathAsync(objectsDir);
  } catch {
    /* keep the resolved path; snapshot calls will report a clear Git error */
  }
  return {
    workspaceRoot,
    repoRoot,
    scopePath,
    objectsDir,
    shallow: shallowRes.code === 0 && shallowRes.stdout.trim() === "true",
  };
}

async function resolveHostGitContext(root, options = {}) {
  if (typeof root !== "string" || !root.trim()) {
    throw acpError("EINVAL", t("Invalid workspace directory"));
  }
  const key = resolve(root);
  const fresh = options.fresh === true;
  if (!fresh) {
    const cached = hostGitContextCache.get(key);
    if (cached) {
      if (cached.pending) return cached.pending;
      if (Date.now() - cached.at < HOST_GIT_CONTEXT_TTL_MS) return cached.value;
      hostGitContextCache.delete(key);
    }
  } else {
    hostGitContextCache.delete(key);
  }
  const pending = resolveHostGitContextUncached(root).then(
    (value) => {
      if (hostGitContextCache.get(key)?.pending === pending) {
        hostGitContextCache.delete(key);
        hostGitContextCache.set(key, { value, at: Date.now() });
        while (hostGitContextCache.size > HOST_GIT_CONTEXT_MAX_ENTRIES) {
          const oldest = hostGitContextCache.keys().next().value;
          if (oldest === undefined) break;
          hostGitContextCache.delete(oldest);
        }
      }
      return value;
    },
    (error) => {
      if (hostGitContextCache.get(key)?.pending === pending) hostGitContextCache.delete(key);
      throw error;
    },
  );
  hostGitContextCache.set(key, { pending, at: Date.now() });
  return pending;
}

const HOST_GIT_LOCATIONS_MAX = 32;
const HOST_GIT_LOCATIONS_MAX_DEPTH = 3;
const HOST_GIT_LOCATIONS_MAX_VISITED = 2000;
const HOST_GIT_LOCATIONS_DEADLINE_MS = 5000;
const HOST_GIT_LOCATIONS_SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage",
  "__pycache__",
  "venv",
  "env",
  "tmp",
  "temp",
  "obj",
  "cache",
  "bower_components",
  "third_party",
]);

function hostGitSamePath(left, right) {
  if (left === right) return true;
  if (process.platform !== "win32") return false;
  return left.toLowerCase() === right.toLowerCase();
}

async function hostGitLocationKind(repoRoot) {
  const [gitDirResult, commonDirResult] = await Promise.all([
    hostGitRun(repoRoot, ["rev-parse", "--absolute-git-dir"], { timeoutMs: 10_000 }),
    hostGitRun(repoRoot, ["rev-parse", "--git-common-dir"], { timeoutMs: 10_000 }),
  ]);
  if (gitDirResult.code !== 0 || commonDirResult.code !== 0) return { kind: "repo" };
  const rawGitDir = gitDirResult.stdout.replace(/\r?\n$/, "").trim();
  const rawCommonDir = commonDirResult.stdout.replace(/\r?\n$/, "").trim();
  if (!rawGitDir || !rawCommonDir) return { kind: "repo" };
  let gitDir = resolve(repoRoot, rawGitDir);
  let commonDir = resolve(repoRoot, rawCommonDir);
  try {
    gitDir = await realpathAsync(gitDir);
  } catch {
    /* keep the resolved path */
  }
  try {
    commonDir = await realpathAsync(commonDir);
  } catch {
    /* keep the resolved path */
  }
  if (hostGitSamePath(gitDir, commonDir)) return { kind: "repo" };
  if (basename(commonDir) === ".git") {
    let mainRepoRoot = dirname(commonDir);
    try {
      mainRepoRoot = await realpathAsync(mainRepoRoot);
    } catch {
      /* keep the resolved path */
    }
    if (mainRepoRoot && !hostGitSamePath(mainRepoRoot, repoRoot)) {
      return { kind: "worktree", mainRepoRoot };
    }
  }
  return { kind: "worktree" };
}

async function hostGitDescribeLocation(workspaceRoot, repoRoot) {
  const kindInfo = await hostGitLocationKind(repoRoot);
  return {
    id: ".",
    name: basename(repoRoot) || basename(workspaceRoot) || repoRoot,
    relativePath: "",
    root: workspaceRoot,
    kind: kindInfo.kind,
    ...(kindInfo.mainRepoRoot ? { mainRepoRoot: kindInfo.mainRepoRoot } : {}),
    repoRoot,
  };
}

async function hostGitVerifyLocationCandidate(dir, relativePath) {
  const inside = await hostGitRun(dir, ["rev-parse", "--is-inside-work-tree"], {
    timeoutMs: 10_000,
  });
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return null;
  const top = await hostGitRun(dir, ["rev-parse", "--show-toplevel"], { timeoutMs: 10_000 });
  if (top.code !== 0) return null;
  const topPath = top.stdout.replace(/\r?\n$/, "");
  let repoRoot;
  try {
    repoRoot = await realpathAsync(topPath);
  } catch {
    return null;
  }
  if (!hostGitSamePath(repoRoot, dir)) return null;
  const kindInfo = await hostGitLocationKind(repoRoot);
  return {
    id: relativePath,
    name: basename(repoRoot) || basename(dir),
    relativePath,
    root: dir,
    kind: kindInfo.kind,
    ...(kindInfo.mainRepoRoot ? { mainRepoRoot: kindInfo.mainRepoRoot } : {}),
    repoRoot: dir,
  };
}

async function hostGitScanLocations(workspaceRoot) {
  const deadline = Date.now() + HOST_GIT_LOCATIONS_DEADLINE_MS;
  const locations = [];
  const seenDirs = new Set([workspaceRoot]);
  const queue = [{ dir: workspaceRoot, rel: "", depth: 0 }];
  let queueIndex = 0;
  let visited = 0;
  let truncated = false;
  let stopped = false;

  while (queueIndex < queue.length && !stopped) {
    if (Date.now() >= deadline) {
      truncated = true;
      break;
    }
    if (visited >= HOST_GIT_LOCATIONS_MAX_VISITED) {
      truncated = true;
      break;
    }
    const current = queue[queueIndex];
    queueIndex += 1;
    visited += 1;
    let entries;
    try {
      entries = await readdirAsync(current.dir, { withFileTypes: true });
    } catch (error) {
      if (current.depth === 0) throw hostWorkspaceError(error);
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    if (current.depth >= HOST_GIT_LOCATIONS_MAX_DEPTH) {
      for (const entry of entries) {
        if (!entry.name || entry.name.startsWith(".")) continue;
        if (HOST_GIT_LOCATIONS_SKIP_DIRS.has(entry.name)) continue;
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          truncated = true;
          stopped = true;
          break;
        }
      }
      continue;
    }

    for (const entry of entries) {
      if (Date.now() >= deadline) {
        truncated = true;
        stopped = true;
        break;
      }
      const name = entry.name;
      if (!name || name.startsWith(".") || HOST_GIT_LOCATIONS_SKIP_DIRS.has(name)) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const childPath = join(current.dir, name);
      let realChild = childPath;
      if (entry.isSymbolicLink()) {
        try {
          realChild = await realpathAsync(childPath);
        } catch {
          continue;
        }
        if (!hostGitInside(workspaceRoot, realChild)) continue;
        let childInfo;
        try {
          childInfo = await statAsync(realChild);
        } catch {
          continue;
        }
        if (!childInfo.isDirectory()) continue;
      } else if (!entry.isDirectory()) {
        continue;
      }
      if (!hostGitInside(workspaceRoot, realChild)) continue;
      const rawRel = relative(workspaceRoot, realChild);
      if (!rawRel || rawRel === ".") continue;
      const relativePath = rawRel.split(sep).join("/");
      if (relativePath === ".." || relativePath.startsWith("../")) continue;
      if (seenDirs.has(realChild)) continue;
      seenDirs.add(realChild);

      let hasGitEntry = false;
      try {
        await statAsync(join(realChild, ".git"));
        hasGitEntry = true;
      } catch {
        /* not a repository candidate */
      }
      if (hasGitEntry) {
        let location = null;
        try {
          location = await hostGitVerifyLocationCandidate(realChild, relativePath);
        } catch {
          location = null;
        }
        if (location) {
          if (locations.length >= HOST_GIT_LOCATIONS_MAX) {
            truncated = true;
            stopped = true;
            break;
          }
          locations.push(location);
        }
        continue;
      }
      queue.push({
        dir: realChild,
        rel: relativePath,
        depth: current.depth + 1,
      });
    }
  }

  locations.sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );
  return { locations, truncated };
}

async function hostGitLocations(root) {
  if (typeof root !== "string" || !root.trim()) {
    throw acpError("EINVAL", t("Invalid workspace directory"));
  }
  let info;
  try {
    info = await statAsync(root);
  } catch (error) {
    throw hostWorkspaceError(error);
  }
  if (!info.isDirectory()) throw acpError("EINVAL", t("The path is not a directory"));
  let workspaceRoot;
  try {
    workspaceRoot = await realpathAsync(root);
  } catch (error) {
    throw hostWorkspaceError(error);
  }

  const inside = await hostGitRun(workspaceRoot, ["rev-parse", "--is-inside-work-tree"], {
    timeoutMs: 10_000,
  });
  if (inside.code !== 0) {
    if (!/not a git repository/i.test(stripAnsiOutput(inside.stderr || ""))) {
      throw hostGitFailure(inside);
    }
    return hostGitScanLocations(workspaceRoot);
  }
  if (inside.stdout.trim() !== "true") {
    const bare = await hostGitRun(workspaceRoot, ["rev-parse", "--is-bare-repository"], {
      timeoutMs: 10_000,
    });
    if (bare.code !== 0 && !/not a git repository/i.test(stripAnsiOutput(bare.stderr || ""))) {
      throw hostGitFailure(bare);
    }
    return { locations: [], truncated: false };
  }

  const top = await hostGitRun(workspaceRoot, ["rev-parse", "--show-toplevel"], {
    timeoutMs: 10_000,
  });
  if (top.code !== 0) throw hostGitFailure(top);
  const topPath = top.stdout.replace(/\r?\n$/, "");
  let repoRoot;
  try {
    repoRoot = await realpathAsync(topPath);
  } catch (error) {
    throw hostWorkspaceError(error);
  }
  const location = await hostGitDescribeLocation(workspaceRoot, repoRoot);
  return { locations: [location], truncated: false };
}

function hostGitClampInteger(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function hostGitNormalizePath(input, { optional = false } = {}) {
  if (optional && (input === undefined || input === null || input === "")) return null;
  if (typeof input !== "string") throw acpError("EINVAL", t("Path must be a string"));
  if (
    !input ||
    input.length > 4096 ||
    /[\0\r\n]/.test(input) ||
    input.startsWith("/") ||
    /^[A-Za-z]:/.test(input)
  ) {
    throw acpError("EINVAL", t("Invalid Git file path"));
  }
  if (input.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw acpError("EINVAL", t("Invalid Git file path"));
  }
  return input;
}

function hostGitNormalizeHash(hash) {
  if (typeof hash !== "string" || !/^[0-9a-fA-F]{7,64}$/.test(hash)) {
    throw acpError("EINVAL", t("Invalid commit hash"));
  }
  return hash.toLowerCase();
}

function hostGitNormalizeScope(scope) {
  if (typeof scope !== "string" || !HOST_GIT_DIFF_SCOPES.includes(scope)) {
    throw acpError("EINVAL", t("Invalid Git diff scope"));
  }
  return scope;
}

function hostGitNormalizeRefFilter(value) {
  if (value === undefined || value === null || value === "") return null;
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    !/^refs\/(?:heads|tags|remotes)\//.test(value) ||
    /[\0-\x20~^:?*[\\]/.test(value) ||
    value.includes("..") ||
    value.includes("@{") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.endsWith(".lock") ||
    value.split("/").some((part) => !part || part.startsWith("."))
  ) {
    throw acpError("EINVAL", t("Invalid Git ref filter"));
  }
  return value;
}

function hostGitParseRefs(raw) {
  if (!raw) return [];
  const refs = [];
  for (const rawItem of String(raw).split(", ")) {
    const item = rawItem.trim();
    if (!item) continue;
    if (item.startsWith("HEAD -> refs/heads/")) {
      refs.push({ name: item.slice("HEAD -> refs/heads/".length), type: "branch", current: true });
    } else if (item === "HEAD") {
      refs.push({ name: "HEAD", type: "head", current: true });
    } else if (item.startsWith("tag: refs/tags/")) {
      refs.push({ name: item.slice("tag: refs/tags/".length), type: "tag" });
    } else if (item.startsWith("refs/remotes/")) {
      refs.push({ name: item.slice("refs/remotes/".length), type: "remote" });
    } else if (item.startsWith("refs/heads/")) {
      refs.push({ name: item.slice("refs/heads/".length), type: "branch" });
    } else {
      const name = item.replace(/^tag:\s*/, "").replace(/^refs\/[^/]+\//, "");
      refs.push({ name, type: "other" });
    }
  }
  return refs;
}

function hostGitParseLog(stdout) {
  const tokens = stdout.split("\0");
  if (tokens.length && tokens[tokens.length - 1] === "") tokens.pop();
  const commits = [];
  const fieldsPerCommit = 8;
  for (let index = 0; index + fieldsPerCommit <= tokens.length; index += fieldsPerCommit) {
    const hash = tokens[index];
    if (!/^[0-9a-f]{7,64}$/i.test(hash)) continue;
    const parents = tokens[index + 1] ? tokens[index + 1].split(" ").filter(Boolean) : [];
    const body = tokens[index + 7] || "";
    commits.push({
      hash,
      shortHash: hash.slice(0, 7),
      parents,
      author: { name: tokens[index + 2] || "", email: tokens[index + 3] || "" },
      date: tokens[index + 4] || "",
      refs: hostGitParseRefs(tokens[index + 5] || ""),
      subject: tokens[index + 6] || "",
      body: body.replace(/[\r\n]+$/, ""),
    });
  }
  return commits;
}

function hostGitParseStatus(output) {
  const tokens = output.split("\0");
  if (tokens.length && tokens[tokens.length - 1] === "") tokens.pop();
  let head = null;
  let branch = null;
  let detached = false;
  let upstream = null;
  let ahead = 0;
  let behind = 0;
  const changes = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (token.startsWith("# branch.oid ")) {
      const value = token.slice(13).trim();
      head = value && value !== "(initial)" ? value : null;
    } else if (token.startsWith("# branch.head ")) {
      const value = token.slice(14).trim();
      if (value === "(detached)") {
        detached = true;
        branch = null;
      } else {
        branch = value || null;
      }
    } else if (token.startsWith("# branch.upstream ")) {
      upstream = token.slice(18).trim() || null;
    } else if (token.startsWith("# branch.ab ")) {
      const match = /^\+(\d+) -(\d+)$/.exec(token.slice(12).trim());
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (token.startsWith("1 ")) {
      const parts = token.split(" ");
      const xy = parts[1] || "..";
      const path = parts.slice(8).join(" ");
      if (path) {
        changes.push({
          path,
          indexStatus: xy[0] || ".",
          worktreeStatus: xy[1] || ".",
          untracked: false,
          conflicted: false,
        });
      }
    } else if (token.startsWith("2 ")) {
      const parts = token.split(" ");
      const xy = parts[1] || "..";
      const path = parts.slice(9).join(" ");
      const oldPath = tokens[index + 1];
      index += 1;
      if (path) {
        changes.push({
          path,
          ...(oldPath ? { oldPath } : {}),
          indexStatus: xy[0] || ".",
          worktreeStatus: xy[1] || ".",
          untracked: false,
          conflicted: false,
        });
      }
    } else if (token.startsWith("u ")) {
      const parts = token.split(" ");
      const xy = parts[1] || "UU";
      const path = parts.slice(10).join(" ");
      if (path) {
        changes.push({
          path,
          indexStatus: xy[0] || "U",
          worktreeStatus: xy[1] || "U",
          untracked: false,
          conflicted: true,
        });
      }
    } else if (token.startsWith("? ")) {
      const path = token.slice(2);
      if (path) {
        changes.push({
          path,
          indexStatus: "?",
          worktreeStatus: "?",
          untracked: true,
          conflicted: false,
        });
      }
    }
  }
  return {
    branch,
    detached,
    head,
    upstream,
    ahead,
    behind,
    dirty: changes.length > 0,
    shallow: false,
    changes,
  };
}

function hostGitParseNameStatus(output, limit = HOST_GIT_FILES_LIMIT) {
  const tokens = output.split("\0");
  if (tokens.length && tokens[tokens.length - 1] === "") tokens.pop();
  const all = [];
  let index = 0;
  while (index < tokens.length) {
    const statusToken = tokens[index];
    index += 1;
    if (!statusToken) continue;
    const status = statusToken[0];
    if (status === "R" || status === "C") {
      const oldPath = tokens[index];
      const path = tokens[index + 1];
      index += 2;
      if (!path) break;
      const similarity = Number(statusToken.slice(1));
      all.push({
        path,
        oldPath,
        status,
        ...(Number.isFinite(similarity) ? { similarity } : {}),
      });
    } else {
      const path = tokens[index];
      index += 1;
      if (!path) break;
      all.push({ path, status });
    }
  }
  return {
    files: all.slice(0, limit),
    fileCount: all.length,
    filesTruncated: all.length > limit,
  };
}

function hostGitParseNumstat(output) {
  const tokens = output.split("\0");
  if (tokens.length && tokens[tokens.length - 1] === "") tokens.pop();
  let additions = 0;
  let deletions = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    const firstTab = token.indexOf("\t");
    const secondTab = firstTab >= 0 ? token.indexOf("\t", firstTab + 1) : -1;
    if (firstTab < 0 || secondTab < 0) continue;
    const added = Number(token.slice(0, firstTab));
    const deleted = Number(token.slice(firstTab + 1, secondTab));
    if (Number.isFinite(added) && added > 0) additions += added;
    if (Number.isFinite(deleted) && deleted > 0) deletions += deleted;
    if (!token.slice(secondTab + 1)) index += 2;
  }
  return { additions, deletions };
}

async function hostGitUntrackedDiff(ctx, path) {
  const target = resolve(ctx.repoRoot, path);
  if (!hostGitInside(ctx.repoRoot, target)) throw acpError("EINVAL", t("Invalid Git file path"));
  let realTarget;
  try {
    realTarget = await realpathAsync(target);
  } catch (error) {
    throw hostWorkspaceError(error);
  }
  if (!hostGitInside(ctx.workspaceRoot, realTarget)) {
    throw acpError("EINVAL", t("Invalid Git file path"));
  }
  let info;
  try {
    info = await statAsync(realTarget);
  } catch (error) {
    throw hostWorkspaceError(error);
  }
  if (!info.isFile()) throw acpError("EINVAL", t("Path is not a file"));
  const truncated = info.size > HOST_GIT_PATCH_MAX_BYTES;
  const buffer = Buffer.alloc(Math.min(info.size, HOST_GIT_PATCH_MAX_BYTES));
  const handle = await openAsync(realTarget, "r");
  let bytesRead = 0;
  try {
    while (bytesRead < buffer.length) {
      const result = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!result.bytesRead) break;
      bytesRead += result.bytesRead;
    }
  } finally {
    await handle.close();
  }
  const data = buffer.subarray(0, bytesRead);
  if (hostLooksBinary(data)) {
    return { text: "", truncated: false, binary: true };
  }
  let text = data.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const header = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n`;
  if (!text) return { text: header, truncated, binary: false };
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  const body = lines.map((line) => `+${line}`).join("\n");
  return {
    text: `${header}@@ -0,0 +1,${lines.length} @@\n${body}\n`,
    truncated,
    binary: false,
  };
}

async function hostGitStatus(root) {
  const ctx = await resolveHostGitContext(root);
  const scope = ctx.scopePath || ".";
  const result = await hostGitRunChecked(
    ctx.repoRoot,
    [
      "-c",
      "status.relativePaths=false",
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      "--untracked-files=all",
      "--ignore-submodules=none",
      "--",
      scope,
    ],
    { timeoutMs: 15_000 },
  );
  const status = hostGitParseStatus(result.stdout);
  status.shallow = ctx.shallow;
  return status;
}

async function hostGitRefs(root) {
  const ctx = await resolveHostGitContext(root);
  const result = await hostGitRunChecked(
    ctx.repoRoot,
    [
      "for-each-ref",
      "--format=%(refname)%09%(HEAD)%09%(symref)",
      "refs/heads",
      "refs/remotes",
      "refs/tags",
    ],
    { timeoutMs: 15_000 },
  );
  const refs = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const [fullName, headMarker = "", symref = ""] = line.split("\t");
    if (!fullName || symref) continue;
    if (fullName.startsWith("refs/heads/")) {
      refs.push({
        name: fullName.slice("refs/heads/".length),
        fullName,
        type: "branch",
        ...(headMarker === "*" ? { current: true } : {}),
      });
    } else if (fullName.startsWith("refs/remotes/")) {
      refs.push({
        name: fullName.slice("refs/remotes/".length),
        fullName,
        type: "remote",
      });
    } else if (fullName.startsWith("refs/tags/")) {
      refs.push({
        name: fullName.slice("refs/tags/".length),
        fullName,
        type: "tag",
      });
    }
  }
  const order = { branch: 0, remote: 1, tag: 2 };
  refs.sort((a, b) => {
    if (a.type !== b.type) return (order[a.type] ?? 9) - (order[b.type] ?? 9);
    if (Boolean(a.current) !== Boolean(b.current)) return a.current ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
  return { refs };
}

async function hostGitLog(root, options = {}) {
  const ctx = await resolveHostGitContext(root);
  const skip = hostGitClampInteger(options.skip, 0, HOST_GIT_LOG_MAX_SKIP, 0);
  const limit = hostGitClampInteger(options.limit, 1, HOST_GIT_LOG_MAX_LIMIT, HOST_GIT_LOG_DEFAULT_LIMIT);
  const refFilter = hostGitNormalizeRefFilter(options.ref);
  if (refFilter) {
    const verify = await hostGitRun(
      ctx.repoRoot,
      ["rev-parse", "--verify", "--quiet", `${refFilter}^{commit}`],
      { timeoutMs: 10_000 },
    );
    if (verify.code !== 0) throw acpError("ENOENT", t("Git ref not found"));
  } else {
    const head = await hostGitRun(ctx.repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      timeoutMs: 10_000,
    });
    if (head.code !== 0) return { commits: [], hasMore: false, nextSkip: skip };
  }
  const format = "%H%x00%P%x00%an%x00%ae%x00%aI%x00%D%x00%s%x00%b";
  const result = await hostGitRunChecked(
    ctx.repoRoot,
    [
      "log",
      "--topo-order",
      "--decorate=full",
      "--no-color",
      "--no-show-signature",
      `--format=${format}`,
      "-z",
      `--skip=${skip}`,
      `--max-count=${limit + 1}`,
      ...(refFilter ? [refFilter] : ["--branches", "--tags", "--remotes", "HEAD"]),
    ],
    { timeoutMs: 15_000 },
  );
  const commits = hostGitParseLog(result.stdout);
  const hasMore = commits.length > limit;
  const page = hasMore ? commits.slice(0, limit) : commits;
  return { commits: page, hasMore, nextSkip: skip + page.length };
}

async function hostGitCommit(root, rawHash) {
  const hash = hostGitNormalizeHash(rawHash);
  const ctx = await resolveHostGitContext(root);
  const format = "%H%x00%P%x00%an%x00%ae%x00%aI%x00%D%x00%s%x00%b";
  const info = await hostGitRun(
    ctx.repoRoot,
    ["show", "-s", "--no-color", "--no-show-signature", "--decorate=full", `--format=${format}`, hash],
    { timeoutMs: 15_000 },
  );
  if (info.code !== 0) {
    if (/bad object|unknown revision|invalid object|not a valid object|ambiguous argument/i.test(info.stderr)) {
      throw acpError("ENOENT", t("Commit not found"));
    }
    throw hostGitFailure(info);
  }
  const tokens = info.stdout.split("\0");
  const fullHash = /^[0-9a-f]{7,64}$/i.test(tokens[0] || "") ? tokens[0] : hash;
  const parents = tokens[1] ? tokens[1].split(" ").filter(Boolean) : [];
  const commit = {
    hash: fullHash,
    shortHash: fullHash.slice(0, 7),
    parents,
    author: { name: tokens[2] || "", email: tokens[3] || "" },
    date: tokens[4] || "",
    refs: hostGitParseRefs(tokens[5] || ""),
    subject: tokens[6] || "",
    body: (tokens.slice(7).join("\0") || "").replace(/[\r\n]+$/, ""),
  };
  const parent = parents[0] || null;
  let filesResult;
  let patchResult;
  if (parent) {
    filesResult = await hostGitRunChecked(
      ctx.repoRoot,
      ["diff", "--name-status", "-z", "-M", parent, fullHash],
      { timeoutMs: 15_000 },
    );
    patchResult = await hostGitRun(
      ctx.repoRoot,
      ["diff", "--no-ext-diff", "--no-color", "--no-textconv", "-M", parent, fullHash],
      { timeoutMs: HOST_GIT_TIMEOUT_MS, maxBuffer: HOST_GIT_PATCH_MAX_BYTES, killOnLimit: true },
    );
  } else {
    filesResult = await hostGitRunChecked(
      ctx.repoRoot,
      ["diff-tree", "--root", "--no-commit-id", "-r", "-M", "--name-status", "-z", fullHash],
      { timeoutMs: 15_000 },
    );
    patchResult = await hostGitRun(
      ctx.repoRoot,
      [
        "diff-tree",
        "--root",
        "--no-commit-id",
        "-r",
        "-M",
        "-p",
        "--no-color",
        "--no-textconv",
        fullHash,
      ],
      { timeoutMs: HOST_GIT_TIMEOUT_MS, maxBuffer: HOST_GIT_PATCH_MAX_BYTES, killOnLimit: true },
    );
  }
  if (!patchResult.truncated && patchResult.code !== 0) throw hostGitFailure(patchResult);
  return {
    ...commit,
    ...hostGitParseNameStatus(filesResult.stdout),
    patch: patchResult.stdout,
    patchTruncated: patchResult.truncated,
  };
}

async function hostGitDiff(root, request = {}) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw acpError("EINVAL", t("Invalid Git diff scope"));
  }
  const scope = hostGitNormalizeScope(request.scope);
  const path = hostGitNormalizePath(request.path);
  const oldPath = hostGitNormalizePath(request.oldPath, { optional: true });
  const ctx = await resolveHostGitContext(root);
  const hash = scope === "commit" ? hostGitNormalizeHash(request.hash) : null;
  if (scope === "untracked") {
    const untracked = await hostGitUntrackedDiff(ctx, path);
    return {
      scope,
      path,
      ...(oldPath ? { oldPath } : {}),
      ...(hash ? { hash } : {}),
      ...untracked,
    };
  }
  const pathArgs = oldPath && oldPath !== path ? [oldPath, path] : [path];
  const diffOptions = ["--no-ext-diff", "--no-color", "--no-textconv", "-M"];
  const runOptions = {
    timeoutMs: HOST_GIT_TIMEOUT_MS,
    maxBuffer: HOST_GIT_PATCH_MAX_BYTES,
    killOnLimit: true,
  };
  let result;
  if (scope === "working" || scope === "conflict") {
    result = await hostGitRun(ctx.repoRoot, ["diff", ...diffOptions, "--", ...pathArgs], runOptions);
  } else if (scope === "staged") {
    result = await hostGitRun(
      ctx.repoRoot,
      ["diff", "--cached", ...diffOptions, "--", ...pathArgs],
      runOptions,
    );
  } else {
    const parents = await hostGitRun(ctx.repoRoot, ["rev-list", "--parents", "-n", "1", hash], {
      timeoutMs: 10_000,
    });
    if (parents.code !== 0) throw acpError("ENOENT", t("Commit not found"));
    const parts = parents.stdout.trim().split(/\s+/);
    if (!parts[0]) throw acpError("ENOENT", t("Commit not found"));
    const parent = parts[1] || null;
    if (parent) {
      result = await hostGitRun(
        ctx.repoRoot,
        ["diff", ...diffOptions, parent, parts[0], "--", ...pathArgs],
        runOptions,
      );
    } else {
      result = await hostGitRun(
        ctx.repoRoot,
        [
          "diff-tree",
          "--root",
          "--no-commit-id",
          "-r",
          "-M",
          "-p",
          "--no-color",
          "--no-textconv",
          parts[0],
          "--",
          ...pathArgs,
        ],
        runOptions,
      );
    }
  }
  if (!result.truncated && result.code !== 0) throw hostGitFailure(result);
  return {
    scope,
    path,
    ...(oldPath ? { oldPath } : {}),
    ...(hash ? { hash } : {}),
    text: result.stdout,
    truncated: result.truncated,
    binary: false,
  };
}

// Per-turn working-tree snapshots: stage the workspace into a temporary index
// and temporary object directory, using the real repository objects as an
// alternate. The repository's own index and objects are never written.

function hostGitTurnSnapshotEnv(ctx, dir, indexName) {
  return {
    GIT_OBJECT_DIRECTORY: join(dir, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: ctx.objectsDir,
    GIT_INDEX_FILE: join(dir, indexName),
  };
}

function hostGitTurnDiffEnv(ctx, dir) {
  return {
    GIT_OBJECT_DIRECTORY: join(dir, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: ctx.objectsDir,
  };
}

async function hostGitSnapshotWorkingTree(ctx, dir, label) {
  const env = hostGitTurnSnapshotEnv(ctx, dir, `index-${label}`);
  await hostGitRunChecked(ctx.workspaceRoot, ["add", "-A", "--", "."], {
    env,
    timeoutMs: 6_000,
  });
  const tree = await hostGitRunChecked(ctx.repoRoot, ["write-tree"], {
    env,
    timeoutMs: 4_000,
  });
  const oid = tree.stdout.trim();
  if (!/^[0-9a-f]{40,64}$/i.test(oid)) {
    throw acpError("EIO", t("Git command failed: {detail}", { detail: "write-tree" }));
  }
  return oid;
}

function hostGitTurnUnavailableError() {
  return acpError("ENOENT", t("This turn's changes are no longer available"));
}

function hostGitPruneTurnSnapshots(now = Date.now()) {
  for (const [token, snapshot] of hostGitTurnSnapshots) {
    if (now - snapshot.createdAt > HOST_GIT_TURN_SNAPSHOT_TTL_MS) {
      hostGitTurnSnapshots.delete(token);
      try {
        rmSync(snapshot.dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup failures */
      }
    }
  }
  while (hostGitTurnSnapshots.size >= HOST_GIT_TURN_SNAPSHOT_MAX) {
    const oldest = hostGitTurnSnapshots.keys().next().value;
    if (oldest === undefined) break;
    const snapshot = hostGitTurnSnapshots.get(oldest);
    hostGitTurnSnapshots.delete(oldest);
    if (snapshot) {
      try {
        rmSync(snapshot.dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup failures */
      }
    }
  }
}

function cleanupHostGitTurnSnapshots() {
  for (const snapshot of hostGitTurnSnapshots.values()) {
    try {
      rmSync(snapshot.dir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup failures */
    }
  }
  hostGitTurnSnapshots.clear();
}

async function hostGitTurnBegin(root) {
  hostGitPruneTurnSnapshots();
  const ctx = await resolveHostGitContext(root);
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-git-turn-"));
  try {
    mkdirSync(join(dir, "objects"), { recursive: true });
    const baselineTree = await hostGitSnapshotWorkingTree(ctx, dir, "before");
    const token = randomUUID();
    hostGitTurnSnapshots.set(token, {
      dir,
      context: ctx,
      baselineTree,
      createdAt: Date.now(),
    });
    return { token, tree: baselineTree };
  } catch (error) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup failures */
    }
    throw error;
  }
}

async function hostGitTurnFinish(root, token) {
  if (typeof token !== "string" || !token) throw hostGitTurnUnavailableError();
  const snapshot = hostGitTurnSnapshots.get(token);
  if (!snapshot) throw hostGitTurnUnavailableError();
  hostGitTurnSnapshots.delete(token);
  try {
    const ctx = await resolveHostGitContext(root);
    if (ctx.workspaceRoot !== snapshot.context.workspaceRoot) {
      throw hostGitTurnUnavailableError();
    }
    const afterTree = await hostGitSnapshotWorkingTree(snapshot.context, snapshot.dir, "after");
    const baselineTree = snapshot.baselineTree;
    if (afterTree === baselineTree) {
      return {
        files: [],
        fileCount: 0,
        filesTruncated: false,
        additions: 0,
        deletions: 0,
        patch: "",
        patchTruncated: false,
      };
    }
    const diffEnv = hostGitTurnDiffEnv(snapshot.context, snapshot.dir);
    const filesResult = await hostGitRunChecked(
      snapshot.context.repoRoot,
      ["diff", "--name-status", "-z", "-M", baselineTree, afterTree],
      { env: diffEnv, timeoutMs: 15_000 },
    );
    const numstatResult = await hostGitRunChecked(
      snapshot.context.repoRoot,
      ["diff", "--numstat", "-z", "-M", baselineTree, afterTree],
      { env: diffEnv, timeoutMs: 15_000 },
    );
    const patchResult = await hostGitRun(
      snapshot.context.repoRoot,
      [
        "diff",
        "--no-ext-diff",
        "--no-color",
        "--no-textconv",
        "-M",
        baselineTree,
        afterTree,
      ],
      {
        env: diffEnv,
        timeoutMs: HOST_GIT_TIMEOUT_MS,
        maxBuffer: HOST_GIT_PATCH_MAX_BYTES,
        killOnLimit: true,
      },
    );
    if (!patchResult.truncated && patchResult.code !== 0) throw hostGitFailure(patchResult);
    return {
      ...hostGitParseNameStatus(filesResult.stdout),
      ...hostGitParseNumstat(numstatResult.stdout),
      patch: patchResult.stdout,
      patchTruncated: patchResult.truncated,
    };
  } finally {
    try {
      rmSync(snapshot.dir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup failures */
    }
  }
}

async function hostGitTurnDiscard(token) {
  if (typeof token !== "string" || !token) return false;
  const snapshot = hostGitTurnSnapshots.get(token);
  if (!snapshot) return false;
  hostGitTurnSnapshots.delete(token);
  try {
    rmSync(snapshot.dir, { recursive: true, force: true });
  } catch {
    /* ignore cleanup failures */
  }
  return true;
}

/** Host RPC: read-only Git status (Beta13 experiment). */
export async function hostGitStatusRpc(params = {}) {
  try {
    return await hostGitStatus(params?.root);
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

/** Host RPC: discover Git repositories/worktrees in a workspace root (Beta13 experiment). */
export async function hostGitLocationsRpc(params = {}) {
  try {
    return await hostGitLocations(params?.root);
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

/** Host RPC: read-only structured Git log (Beta13 experiment). */
export async function hostGitLogRpc(params = {}) {
  try {
    return await hostGitLog(params?.root, {
      skip: params?.skip,
      limit: params?.limit,
      ref: params?.ref,
    });
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

/** Host RPC: list branches/remote branches/tags for history filtering. */
export async function hostGitRefsRpc(params = {}) {
  try {
    return await hostGitRefs(params?.root);
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

/** Host RPC: capture the working tree before a turn starts. */
export async function hostGitTurnBeginRpc(params = {}) {
  try {
    return await hostGitTurnBegin(params?.root);
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

/** Host RPC: compare the working tree with a turn's baseline snapshot. */
export async function hostGitTurnFinishRpc(params = {}) {
  try {
    return await hostGitTurnFinish(params?.root, params?.token);
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

/** Host RPC: drop an unfinished turn snapshot. */
export async function hostGitTurnDiscardRpc(params = {}) {
  try {
    const discarded = await hostGitTurnDiscard(params?.token);
    return { ok: true, discarded };
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

/** Host RPC: read-only commit detail and patch (Beta13 experiment). */
export async function hostGitCommitRpc(params = {}) {
  try {
    return await hostGitCommit(params?.root, params?.hash);
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

/** Host RPC: read-only working/staged/untracked/conflict/commit diff (Beta13 experiment). */
export async function hostGitDiffRpc(params = {}) {
  try {
    return await hostGitDiff(params?.root, params);
  } catch (error) {
    throw hostGitWrapError(error);
  }
}

const sessions = new Map();

/**
 * Whether the connected client told `hello` it can render ACP form
 * elicitations. Advertised to every harness in `initialize`; older clients
 * omit the field and therefore never receive `session.question` cards.
 */
let clientSupportsElicitationForm = false;

/**
 * Whether the connected client can display ACP's ID-addressed compaction
 * updates. Advertised to harnesses in `initialize` only for clients that
 * declared support, so older clients keep the harness's legacy tool-call
 * compaction presentation instead of receiving unhandled updates.
 */
let clientSupportsCompactionUpdates = false;

/** Maximum JSON size of a forwarded elicitation form schema. */
const MAX_ELICITATION_SCHEMA_CHARS = 256 * 1024;
const MAX_ELICITATION_STRING_CHARS = 100_000;
const MAX_ELICITATION_ARRAY_ITEMS = 1000;

/** True when an object looks like an ACP form elicitation capability. */
export function supportsFormElicitation(clientCapabilities) {
  if (!clientCapabilities || typeof clientCapabilities !== "object" || Array.isArray(clientCapabilities)) {
    return false;
  }
  const elicitation = clientCapabilities.elicitation;
  if (!elicitation || typeof elicitation !== "object" || Array.isArray(elicitation)) return false;
  // The Host protocol advertises a boolean; ACP-style `{}` is accepted too.
  return elicitation.form !== undefined && elicitation.form !== null && elicitation.form !== false;
}

/** True when the client advertised ACP `session.compaction` support. */
export function supportsCompactionUpdates(clientCapabilities) {
  if (!clientCapabilities || typeof clientCapabilities !== "object" || Array.isArray(clientCapabilities)) {
    return false;
  }
  const session = clientCapabilities.session;
  if (!session || typeof session !== "object" || Array.isArray(session)) return false;
  const compaction = session.compaction;
  return Boolean(compaction && typeof compaction === "object" && !Array.isArray(compaction));
}

/**
 * Sanitize the `content` of an accepted elicitation reply to the ACP wire
 * vocabulary (string, number, boolean, string[]). Null/undefined members are
 * omitted; any other shape is rejected so a reply can never send an object
 * the agent cannot deserialize.
 */
export function normalizeElicitationContent(content) {
  if (content === undefined || content === null) return {};
  if (typeof content !== "object" || Array.isArray(content)) {
    throw acpError("EINVAL", t("The answer content must be an object"));
  }
  const result = {};
  for (const [key, value] of Object.entries(content)) {
    if (!key || value === undefined || value === null) continue;
    if (typeof value === "string") {
      if (value.length > MAX_ELICITATION_STRING_CHARS) {
        throw acpError("EINVAL", t("Answer content is too long: {key}", { key }));
      }
      result[key] = value;
      continue;
    }
    if (typeof value === "boolean") {
      result[key] = value;
      continue;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw acpError("EINVAL", t("Answer content is not a valid number: {key}", { key }));
      }
      result[key] = value;
      continue;
    }
    if (Array.isArray(value)) {
      if (value.length > MAX_ELICITATION_ARRAY_ITEMS) {
        throw acpError("EINVAL", t("Answer content has too many items: {key}", { key }));
      }
      if (!value.every((item) => typeof item === "string")) {
        throw acpError("EINVAL", t("Answer content lists may only contain strings: {key}", { key }));
      }
      result[key] = value;
      continue;
    }
    throw acpError("EINVAL", t("Answer content type is not supported: {key}", { key }));
  }
  return result;
}

function requireSession(id) {
  const session = sessions.get(id);
  if (!session) throw acpError("ENOENT", t("Session not found"));
  return session;
}

function fail(message, id) {
  send({ id, error: { code: message?.code || "EINTERNAL", message: message?.message || String(message) } });
}

async function handleRequest(msg) {
  const { id, method, params = {} } = msg;
  try {
    initializeHarnessPath(method === "hello" && params?.harnessScope === "connection");
    switch (method) {
      case "hello": {
        const platform = process.platform;
        // Protocol v2 clients may send params.clientCapabilities. Accept the
        // object and ignore unknown fields; absent or malformed values are
        // tolerated so older/newer clients keep working.
        const clientCapabilities = params?.clientCapabilities;
        if (
          clientCapabilities !== undefined &&
          (clientCapabilities === null || typeof clientCapabilities !== "object" || Array.isArray(clientCapabilities))
        ) {
          log("ignoring malformed clientCapabilities");
        }
        clientSupportsElicitationForm = supportsFormElicitation(clientCapabilities);
        clientSupportsCompactionUpdates = supportsCompactionUpdates(clientCapabilities);
        const { harnesses, warnings } = discoverHarnesses();
        const hasSshfs = platform === "linux" && Boolean(cachedWhich("sshfs"));
        const nodeRuntime = nodeRuntimeInfo("auto", syncedMinimumNodeVersion());
        send({
          id,
          result: {
            hostId: process.env.HOSTNAME || "remote",
            hostname: hostname(),
            platform,
            arch: process.arch,
            node: process.version,
            home: homedir(),
            hostVersion: HOST_VERSION,
            protocol: HOST_PROTOCOL,
            capabilities: hostCapabilities({ hasSshfs }),
            nodeRuntime,
            managedProfiles: listManagedHarnessProfiles(),
            harnesses,
            warnings,
          },
        });
        return;
      }
      case "harness.list": {
        // Explicit refresh: bypass the discovery cache so newly installed or
        // modified harnesses show up immediately.
        const { harnesses, warnings } = discoverHarnesses({ fresh: true });
        send({
          id,
          result: {
            harnesses,
            warnings,
            nodeRuntime: nodeRuntimeInfo("auto", syncedMinimumNodeVersion()),
          },
        });
        return;
      }
      case "harness.sync": {
        // Full desired-state replacement of plugin-contributed harnesses. All
        // validation happens before touching disk; a failed deployment leaves
        // the previously synced state in place.
        const entries = validatePluginHarnessSync(params);
        deployPluginHarnesses(entries);
        // Keep managed .bin dirs limited to the harnesses in the new registry.
        refreshManagedHarnessPath({ managedHarnessKeys: registeredManagedHarnessKeys() });
        harnessDiscoveryCache = null;
        send({ id, result: { ok: true, harnesses: entries.map((entry) => entry.harness.id) } });
        return;
      }
      case "harness.install": {
        // Install npm packages for one plugin Harness into the managed tools
        // directory, then prepend its node_modules/.bin to the Host PATH and
        // invalidate discovery caches so the next harness.list sees it.
        const result = await installHarnessPackages(params);
        send({ id, result });
        return;
      }
      case "harness.auth": {
        const requestedLoginId =
          params?.loginId === undefined || params?.loginId === null
            ? null
            : validateAuthLoginId(params.loginId);
        const job = startHarnessAuthJob(params, requestedLoginId);
        if (params?.wait === true) {
          const outcome = await job.done;
          send({
            id,
            result: {
              ok: outcome.phase === "succeeded",
              loginId: job.id,
              phase: outcome.phase,
              ...(outcome.error ? { error: outcome.error } : {}),
              exitCode: outcome.exitCode ?? null,
              output: outcome.output || "",
            },
          });
          return;
        }
        send({ id, result: { ok: true, loginId: job.id } });
        activateAuthJob(job);
        return;
      }
      case "harness.authInput": {
        const loginId = validateAuthLoginId(params?.loginId);
        const job = authJobs.get(loginId);
        if (!job || job.finished) throw acpError("ENOENT", t("Sign-in job is not running"));
        const input = typeof params?.input === "string" ? params.input.trim() : "";
        if (!input) throw acpError("EINVAL", t("Enter the verification code or confirmation text"));
        if (input.length > MAX_AUTH_INPUT_CHARS || /[\0\r\n]/.test(input)) {
          throw acpError("EINVAL", t("Sign-in input is invalid"));
        }
        if (!job.child?.stdin || job.child.stdin.destroyed || !job.child.stdin.writable) {
          throw acpError("ENOENT", t("Sign-in job is not running"));
        }
        try {
          job.child.stdin.write(`${input}\n`);
        } catch (error) {
          throw acpError("EINVAL", t("Sign-in input is invalid"));
        }
        send({ id, result: { ok: true } });
        return;
      }
      case "harness.authCancel": {
        const loginId = validateAuthLoginId(params?.loginId);
        const job = authJobs.get(loginId);
        if (!job || job.finished) throw acpError("ENOENT", t("Sign-in job is not running"));
        job.cancelled = true;
        await terminateProcessTree(job.child, { detached: job.detached }).catch(() => {});
        send({ id, result: { ok: true } });
        return;
      }
      case "workspace.list": {
        const result = await listHostWorkspace(params);
        send({ id, result });
        return;
      }
      case "workspace.read": {
        const result = await readHostWorkspace(params);
        send({ id, result });
        return;
      }
      case "workspace.gitStatus": {
        const result = await hostGitStatusRpc(params);
        send({ id, result });
        return;
      }
      case "workspace.gitLog": {
        const result = await hostGitLogRpc(params);
        send({ id, result });
        return;
      }
      case "workspace.gitShow": {
        const result = await hostGitCommitRpc(params);
        send({ id, result });
        return;
      }
      case "workspace.gitDiff": {
        const result = await hostGitDiffRpc(params);
        send({ id, result });
        return;
      }
      case "workspace.gitRefs": {
        const result = await hostGitRefsRpc(params);
        send({ id, result });
        return;
      }
      case "workspace.gitLocations": {
        const result = await hostGitLocationsRpc(params);
        send({ id, result });
        return;
      }
      case "workspace.gitTurnBegin": {
        const result = await hostGitTurnBeginRpc(params);
        send({ id, result });
        return;
      }
      case "workspace.gitTurnFinish": {
        const result = await hostGitTurnFinishRpc(params);
        send({ id, result });
        return;
      }
      case "workspace.gitTurnDiscard": {
        const result = await hostGitTurnDiscardRpc(params);
        send({ id, result });
        return;
      }
      case "sftp.installKey": {
        const { key } = params;
        if (
          typeof key !== "string" ||
          key.length > 64 * 1024 ||
          !key.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----") ||
          !key.trimEnd().endsWith("-----END OPENSSH PRIVATE KEY-----")
        ) {
          throw acpError("EINVAL", t("Invalid SFTP private key"));
        }
        const dir = join(homedir(), ".acp-remote");
        mkdirSync(dir, { recursive: true });
        const file = join(dir, "sftp_key");
        writeFileSync(file, key, { mode: 0o600 });
        chmodSync(file, 0o600);
        const sshfs = cachedWhich("sshfs");
        const fusermount = cachedWhich("fusermount3") || cachedWhich("fusermount");
        send({ id, result: { ok: true, sshfs, fusermount } });
        return;
      }
      case "mount.create": {
        const { mountPoint, user, path, port } = params;
        const mountDir = workspaceMountPoint(mountPoint);
        if (typeof user !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(user)) {
          throw acpError("EINVAL", t("Invalid SFTP username"));
        }
        if (typeof path !== "string" || !isAbsolute(path) || /[\0\r\n]/.test(path)) {
          throw acpError("EINVAL", t("The workspace path on computer A must be an absolute path"));
        }
        const tunnelPort = Number(port);
        if (!Number.isInteger(tunnelPort) || tunnelPort < 1 || tunnelPort > 65535) {
          throw acpError("EINVAL", t("Invalid reverse tunnel port"));
        }
        const sshfs = cachedWhich("sshfs");
        if (!sshfs) {
          throw acpError(
            "EUNSUPPORTED",
            t("Server does not have sshfs installed; install it first (for example apt-get install sshfs)"),
          );
        }
        const keyFile = join(homedir(), ".acp-remote", "sftp_key");
        if (!existsSync(keyFile)) {
          throw acpError("EINVAL", t("The SFTP private key has not been installed (call sftp.installKey first)"));
        }
        await withMountLock(mountDir, async () => {
          // Idempotent: already mounted with the same source/port -> reuse.
          const existing = activeMounts.get(mountDir);
          if (
            existing &&
            existing.port === tunnelPort &&
            existing.path === path &&
            (await isMounted(mountDir))
          ) {
            send({ id, result: { ok: true, mountPoint: mountDir } });
            return;
          }
          const cleared = await unmountPath(mountDir);
          if (!cleared.ok) {
            throw acpError(
              "EMOUNT",
              t("Mount point already has a mount that cannot be unmounted: {mountPoint}", { mountPoint: mountDir }),
            );
          }
          await mkdirAsync(mountDir, { recursive: true });
          const args = [
            `${user}@127.0.0.1:${path}`,
            mountDir,
            "-p",
            String(tunnelPort),
            "-o",
            "StrictHostKeyChecking=no",
            "-o",
            "UserKnownHostsFile=/dev/null",
            "-o",
            "BatchMode=yes",
            "-o",
            `IdentityFile=${keyFile}`,
            "-o",
            "IdentitiesOnly=yes",
            "-o",
            "ConnectTimeout=15",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            "-o",
            "reconnect",
            "-o",
            "idmap=user",
          ];
          const child = spawn(sshfs, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
          let stderr = "";
          child.stderr.setEncoding("utf8");
          child.stderr.on("data", (chunk) => {
            if (stderr.length < 4000) stderr += chunk;
          });
          const mounted = await waitForMount(child, mountDir);
          if (!mounted) {
            try {
              child.kill("SIGKILL");
            } catch {
              /* ignore */
            }
            // A timed-out sshfs may still have attached a half mount.
            await unmountPath(mountDir).catch(() => {});
            const detail = stderr.trim().slice(-500);
            throw acpError(
              "EMOUNT",
              detail
                ? t("Failed to mount computer A's workspace: {detail}", { detail })
                : t("Failed to mount computer A's workspace (sshfs did not finish mounting before the timeout)"),
            );
          }
          activeMounts.set(mountDir, { port: tunnelPort, path });
          send({ id, result: { ok: true, mountPoint: mountDir } });
        });
        return;
      }
      case "mount.remove": {
        const { mountPoint } = params;
        const mountDir = workspaceMountPoint(mountPoint);
        await withMountLock(mountDir, async () => {
          const result = await unmountPath(mountDir);
          if (!result.ok) {
            throw acpError(
              "EMOUNT",
              t("Failed to unmount the mount point (still mounted): {mountPoint}", { mountPoint: mountDir }),
            );
          }
          send({ id, result: { ok: true } });
        });
        return;
      }
      case "session.create": {
        const { harnessId, cwd, resumeNativeId, envAllow, profileId, profileRevision } = params;
        if (typeof harnessId !== "string" || !harnessId) throw acpError("EINVAL", t("Missing harnessId"));
        if (typeof cwd !== "string" || !cwd) throw acpError("EINVAL", t("Missing cwd"));
        let credentialRef = null;
        if (params.credentialRef !== undefined && params.credentialRef !== null) {
          credentialRef = validateCredentialRef(params.credentialRef);
        }
        let sessionEnv;
        if (params.env !== undefined) {
          if (!isPlainObject(params.env)) throw acpError("EINVAL", t("env must be an object"));
          sessionEnv = normalizeHarnessEnv(params.env);
        }
        if (sessions.size >= MAX_SESSIONS) {
          throw acpError(
            "EBUSY",
            t("The session limit ({max}) has been reached; close some sessions first", { max: MAX_SESSIONS }),
          );
        }
        const { harnesses } = discoverHarnesses();
        const harness = harnesses.find((h) => h.id === harnessId);
        if (!harness || !harness.available) {
          throw acpError(
            "EUNSUPPORTED",
            harness?.error
              ? t("Harness unavailable: {reason}", { reason: harness.error })
              : t("The specified harness instance is unavailable"),
          );
        }
        let resolvedHarness = harness;
        if (harness.adapterPath) {
          const runtimeResolution = resolveAdapterNodeRuntime(
            harness.environment,
            harness.minNodeVersion || null,
          );
          if (!runtimeResolution.runtime) {
            throw acpError(
              "EUNSUPPORTED",
              runtimeResolution.error ||
                t("ACP Remote managed Node.js runtime is not available on this Host"),
            );
          }
          resolvedHarness = {
            ...harness,
            command: runtimeResolution.runtime.node,
            environmentSource: runtimeResolution.runtime.source,
            runtime: {
              ...(() => {
                const { error: _previousError, ...rest } = harness.runtime || {};
                return rest;
              })(),
              source: runtimeResolution.runtime.source,
              version: runtimeResolution.runtime.version,
              available: true,
              compatible: runtimeResolution.compatible !== false,
              ...(runtimeResolution.error ? { error: runtimeResolution.error } : {}),
            },
          };
        }
        const sessionHarness = { ...resolvedHarness, args: expandHomeArgs(resolvedHarness.args) };
        if (envAllow === "A") {
          if (!harness.supportsOnlyA) {
            throw acpError(
              "EUNSUPPORTED",
              t(
                "This Harness cannot run while hiding server B's native tools; the A-only environment is not supported",
              ),
            );
          }
          // The official.harness-dsh plugin points --patch at this Host-owned
          // overlay; keep it in sync before any only-A session starts.
          ensureOnlyAPatchFile();
          const onlyAArgs = expandHomeArgs(harness.onlyA?.args);
          if (onlyAArgs.length) sessionHarness.args.push(...onlyAArgs);
        }
        const dshPatchArgs = dshAcpModelPatchArgs(sessionHarness);
        if (dshPatchArgs.length) sessionHarness.args.push(...dshPatchArgs);
        // Env precedence: host env (added in AcpSession.start) < harness.env <
        // onlyA.env (only when envAllow === "A") < per-session env from the
        // Controller's secret resolution. Never log these values.
        const onlyAEnv = envAllow === "A" && harness.onlyA?.env ? harness.onlyA.env : undefined;
        const mergedEnv = {
          ...(harness.env || {}),
          ...(onlyAEnv || {}),
          ...(sessionEnv || {}),
        };
        if (Object.keys(mergedEnv).length) sessionHarness.env = mergedEnv;
        else delete sessionHarness.env;
        const profileDir = applyHarnessProfileEnvironment(
          sessionHarness,
          profileId,
          profileRevision,
          credentialRef,
        );
        // Files-on-B workspaces may not exist yet; create the directory for them.
        try {
          mkdirSync(cwd, { recursive: true });
        } catch (error) {
          throw acpError(
            "EINVAL",
            t("Failed to create workspace directory {cwd}: {error}", { cwd, error: error.message }),
          );
        }
        const sessionId = randomUUID();
        // Give the agent a localhost MCP endpoint whose tools execute on the
        // desktop client through the existing stdio channel.
        const useClientBridge = params.clientBridge !== false;
        const useNodeBridge = params.nodeBridge === true;
        const useBridge = useClientBridge || useNodeBridge;
        const bridgeMode = useClientBridge && useNodeBridge ? "both" : useNodeBridge ? "execution_node" : "local";
        let bridgeId = null;
        const mcpServers = [];
        if (useBridge) {
          try {
            const port = await startMcpServer();
            bridgeId = `b-${randomUUID()}`;
            bridge.ids.add(bridgeId);
            bridge.modes.set(bridgeId, bridgeMode);
            mcpServers.push({
              type: "http",
              name: "acp_remote",
              url: `http://127.0.0.1:${port}/mcp/${bridgeId}`,
              headers: [],
            });
          } catch (error) {
            log("failed to start A bridge", error.message);
          }
        }
        const session = new AcpSession({
          id: sessionId,
          harness: sessionHarness,
          cwd,
          mcpServers,
          bridgeId,
          elicitationForm: clientSupportsElicitationForm,
          compactionUpdates: clientSupportsCompactionUpdates,
          profileId: profileId || null,
          profileDir,
          credentialBinding: sessionHarness.acpRemoteCredential || null,
        });
        try {
          session.start();
          const init = await session.initialize();
          let created;
          if (resumeNativeId) {
            created = await session.resumeSession(resumeNativeId);
          } else {
            created = await session.newSession();
          }
          sessions.set(sessionId, session);
          session.registered = true;
          // An explicit empty update clears commands, even if the adapter
          // provided a list in its new/resume response.
          const availableCommands = session.initialCommands.get(session.acpSessionId)
            ?? (Array.isArray(created.availableCommands) ? normalizeAvailableCommands(created.availableCommands) : undefined);
          session.initialCommands.clear();
          send({
            id,
            result: {
              sessionId,
              nativeSessionId: session.acpSessionId,
              agentInfo: session.agentInfo,
              capabilities: session.capabilities,
              configOptions: session.configOptions,
              availableCommands,
              availableCommandsVersion: session.availableCommandsVersion,
              initResult: init ?? null,
              bridge: bridgeId
                ? {
                    id: bridgeId,
                    mode: bridgeMode,
                    tools: (bridgeMode === "execution_node" ? EXECUTION_NODE_TOOLS : bridgeMode === "both" ? [...LOCAL_TOOLS, ...EXECUTION_NODE_TOOLS] : LOCAL_TOOLS).map((t) => t.name),
                  }
                : null,
              profile: profileDir
                ? {
                    id: profileId,
                    revision: profileRevision || null,
                    credentialRef: credentialRef || null,
                    directory: profileDir,
                  }
                : null,
            },
          });
        } catch (error) {
          await session.close().catch(() => {});
          session.checkCredentialLogout();
          dropBridge(bridgeId);
          throw error;
        }
        return;
      }
      case "session.prompt": {
        const session = requireSession(params.sessionId);
        if (session.currentTurnId) throw acpError("EBUSY", t("This session is already running a turn"));
        const prompt = buildPromptBlocks(
          params,
          effectivePromptCapabilities(session.capabilities?.promptCapabilities, session.configOptions),
        );
        const turnId = params.turnId || randomUUID();
        try {
          const result = await session.startPromptTurn(
            turnId,
            prompt,
            PROMPT_IDLE_TIMEOUT_MS,
            PROMPT_CANCEL_GRACE_MS,
          );
          session.checkCredentialLogout();
          // Cancel any lingering approval/question prompts from this turn.
          session.clearTurnInteractions(turnId);
          const usage = normalizePromptUsage(result?.usage);
          send({
            id,
            result: {
              turnId,
              stopReason: result?.stopReason ?? null,
              ...(usage ? { usage } : {}),
            },
          });
        } catch (error) {
          session.checkCredentialLogout();
          session.clearTurnInteractions(turnId);
          send({ id, error: { code: error?.code || "EACP", message: error?.message || String(error) } });
        }
        return;
      }
      case "session.continue": {
        const session = requireSession(params.sessionId);
        if (session.currentTurnId) throw acpError("EBUSY", t("This session is already running a turn"));
        const turnId = params.turnId || randomUUID();
        const sendFailure = (error, unavailable = false) => {
          session.checkCredentialLogout();
          send({
            id,
            error: {
              code: unavailable ? "EACP_UNSUPPORTED" : error?.code || "EACP",
              message: unavailable
                ? t("Generation continuation is not available for this session")
                : error?.message || String(error),
            },
          });
        };
        const nativeContinuation =
          session.capabilities?._meta?.["acp-remote.continuation"] === true;
        if (nativeContinuation) {
          try {
            // An empty ACP prompt asks the Harness to retry the previous turn's
            // upstream request without adding a new user message.
            const result = await session.startPromptTurn(
              turnId,
              [],
              PROMPT_IDLE_TIMEOUT_MS,
              PROMPT_CANCEL_GRACE_MS,
            );
            session.checkCredentialLogout();
            session.clearTurnInteractions(turnId);
            const usage = normalizePromptUsage(result?.usage);
            send({
              id,
              result: {
                turnId,
                stopReason: result?.stopReason ?? null,
                ...(usage ? { usage } : {}),
              },
            });
            return;
          } catch (error) {
            session.checkCredentialLogout();
            session.clearTurnInteractions(turnId);
            if (error?.harnessCode !== CONTINUATION_UNAVAILABLE_CODE) {
              sendFailure(error);
              return;
            }
            // The Harness cannot continue natively; fall through to the
            // continuation instruction below when the client supplied one.
          }
        }
        const hasContinueText = typeof params.text === "string" && params.text.trim().length > 0;
        if (!hasContinueText) {
          sendFailure(null, true);
          return;
        }
        let continuePrompt;
        try {
          continuePrompt = buildPromptBlocks(
            { text: params.text },
            effectivePromptCapabilities(
              session.capabilities?.promptCapabilities,
              session.configOptions,
            ),
          );
        } catch (error) {
          // Invalid continuation instructions degrade to the legacy prompt.
          sendFailure(error, true);
          return;
        }
        try {
          // ACP v1 has no generic "resume interrupted turn" primitive: send a
          // hidden continuation instruction after the interrupted history so
          // the model continues from its last stopped step instead of
          // replaying the original user prompt (which would be a retry).
          const result = await session.startPromptTurn(
            turnId,
            continuePrompt,
            PROMPT_IDLE_TIMEOUT_MS,
            PROMPT_CANCEL_GRACE_MS,
          );
          session.checkCredentialLogout();
          session.clearTurnInteractions(turnId);
          const usage = normalizePromptUsage(result?.usage);
          send({
            id,
            result: {
              turnId,
              stopReason: result?.stopReason ?? null,
              ...(usage ? { usage } : {}),
            },
          });
        } catch (error) {
          session.checkCredentialLogout();
          session.clearTurnInteractions(turnId);
          sendFailure(error);
        }
        return;
      }
      case "session.cancel": {
        const session = requireSession(params.sessionId);
        if (!session.alive) throw acpError("EACP_DISCONNECTED", t("Session is disconnected"));
        session.notify("session/cancel", { sessionId: session.acpSessionId });
        send({ id, result: { ok: true } });
        return;
      }
      case "session.permissionReply": {
        const session = requireSession(params.sessionId);
        const perm = session.permissions.get(params.requestId);
        session.permissions.delete(params.requestId);
        if (!perm) throw acpError("ENOENT", t("The permission request does not exist or has already ended"));
        session.noteTurnActivity();
        const optionId = typeof params.optionId === "string" && params.optionId ? params.optionId : null;
        session.write({
          jsonrpc: "2.0",
          id: perm.acpId,
          result: optionId
            ? { outcome: { outcome: "selected", optionId } }
            : { outcome: { outcome: "cancelled" } },
        });
        send({ id, result: { ok: true } });
        return;
      }
      case "session.questionReply": {
        const session = requireSession(params.sessionId);
        const question = session.questions.get(params.requestId);
        if (!question) throw acpError("ENOENT", t("The question request does not exist or has already ended"));
        const action = params.action;
        if (action !== "accept" && action !== "decline" && action !== "cancel") {
          throw acpError("EINVAL", t("Invalid question reply action: {action}", { action: String(action) }));
        }
        const result =
          action === "accept" ? { action, content: normalizeElicitationContent(params.content) } : { action };
        session.questions.delete(params.requestId);
        session.noteTurnActivity();
        session.write({ jsonrpc: "2.0", id: question.acpId, result });
        send({ id, result: { ok: true } });
        return;
      }
      case "session.setOption": {
        const session = requireSession(params.sessionId);
        const { configId, value } = params;
        if (typeof configId !== "string" || !configId) throw acpError("EINVAL", t("Missing configId"));
        const payload = { sessionId: session.acpSessionId, configId, value };
        if (typeof value === "boolean") payload.type = "boolean";
        const result = await session.request("session/set_config_option", payload, 30000);
        if (result && Array.isArray(result.configOptions)) {
          session.configOptions = normalizeConfigOptions(result.configOptions);
        }
        send({ id, result: { configOptions: session.configOptions } });
        return;
      }
      case "session.close": {
        const session = requireSession(params.sessionId);
        sessions.delete(params.sessionId);
        session.registered = false;
        dropBridge(session.bridgeId);
        await session.close().catch(() => {});
        send({ id, result: { ok: true } });
        return;
      }
      case "bye": {
        // Write the response first, wait until it is flushed, then shut down.
        await sendAndFlush({ id, result: { ok: true } });
        await cleanupAndExit(0);
        return;
      }
      default:
        throw acpError("ENOTFOUND", `unknown method: ${method}`);
    }
  } catch (error) {
    fail(error, id);
  }
}

function drainOutbox() {
  return new Promise((resolvePromise) => {
    if (!outbox.waitingDrain && outbox.queue.length === 0) {
      resolvePromise();
      return;
    }
    // Never hang shutdown if the client has gone away and "drain" will never
    // fire: give the pipe a short grace period, then exit anyway.
    const timer = setTimeout(() => {
      process.stdout.removeListener("drain", check);
      resolvePromise();
    }, 1500);
    timer.unref?.();
    const check = () => {
      flushOutbox();
      if (!outbox.waitingDrain && outbox.queue.length === 0) {
        clearTimeout(timer);
        process.stdout.removeListener("drain", check);
        resolvePromise();
      }
    };
    process.stdout.on("drain", check);
    check();
  });
}

let shutdownPromise = null;

/**
 * Idempotent, awaitable shutdown: stop new input, fail bridge RPCs still
 * waiting on the client, close the MCP server, close sessions (which sends
 * ACP session/close then terminates each harness process tree), unmount
 * workspaces, flush any queued frames, and exit.
 */
function cleanupAndExit(code = 0, { error = null } = {}) {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    if (error) log("shutting down:", error?.message || error);
    try {
      process.stdin.pause();
      process.stdin.removeAllListeners("data");
    } catch {
      /* ignore */
    }
    bridge.ids.clear();
    bridge.modes.clear();
    for (const entry of bridge.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(t("Connection closed")));
    }
    bridge.pending.clear();
    try {
      bridge.server?.close();
      bridge.server?.closeAllConnections?.();
    } catch {
      /* ignore */
    }
    bridge.server = null;
    bridge.port = null;
    const closingSessions = [...sessions.values()];
    sessions.clear();
    for (const session of closingSessions) session.registered = false;
    await Promise.allSettled(closingSessions.map((session) => session.close()));
    await stopAllAuthJobs();
    cleanupHostGitTurnSnapshots();
    const mounts = [...activeMounts.keys()];
    await Promise.allSettled(
      mounts.map((mountPoint) =>
        withMountLock(mountPoint, () => unmountPath(mountPoint)).then((result) => {
          if (!result?.ok) log("failed to unmount on shutdown", mountPoint);
        }),
      ),
    );
    await drainOutbox();
    if (typeof process.exit === "function") process.exit(code);
  })().catch((error) => {
    log("shutdown failed", error?.message || error);
    if (typeof process.exit === "function") process.exit(code);
  });
  return shutdownPromise;
}

/** Best-effort synchronous fallback for an unexpected process exit. */
function emergencyCleanup() {
  cleanupHostGitTurnSnapshots();
  if (connectionHarnessRoot) {
    try {
      rmSync(connectionHarnessRoot, { recursive: true, force: true });
    } catch (error) {
      log("failed to remove connection harness directory", error.message);
    }
  }
  for (const session of sessions.values()) {
    try {
      if (process.platform !== "win32" && session.proc?.pid && session.detached) {
        process.kill(-session.proc.pid, "SIGKILL");
      } else {
        session.proc?.kill?.("SIGKILL");
      }
    } catch {
      /* ignore */
    }
  }
  for (const job of authJobs.values()) {
    try {
      if (job.timer) clearTimeout(job.timer);
      if (process.platform !== "win32" && job.child?.pid && job.detached) {
        process.kill(-job.child.pid, "SIGKILL");
      } else {
        job.child?.kill?.("SIGKILL");
      }
    } catch {
      /* ignore */
    }
  }
  authJobs.clear();
  for (const mountPoint of activeMounts.keys()) {
    try {
      spawnSync("fusermount3", ["-uz", mountPoint], { timeout: 1000, stdio: "ignore" });
    } catch {
      /* ignore */
    }
  }
}

function handleIncomingLine(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    logParseFailure("stdin", Buffer.byteLength(rawLine));
    return;
  }
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "rpc") {
    handleClientRpcResult(msg);
    return;
  }
  if (typeof msg.method !== "string") return;
  handleRequest(msg).catch((error) => fail(error, msg.id));
}

function main() {
  outboxBackpressureHandler = (paused) => {
    try {
      if (paused) process.stdin.pause();
      else process.stdin.resume();
    } catch {
      /* ignore */
    }
    for (const session of sessions.values()) {
      try {
        if (paused) session.proc?.stdout?.pause();
        else session.proc?.stdout?.resume();
      } catch {
        /* ignore */
      }
    }
  };
  createFrameReader(process.stdin, {
    maxBytes: MAX_FRAME_BYTES,
    onLine: (line) => handleIncomingLine(line),
    onOverflow: (length) =>
      log(`stdin: dropped oversized frame (${length} bytes, limit ${MAX_FRAME_BYTES})`),
  });
  process.stdin.on("end", () => void cleanupAndExit(0));
  process.stdin.on("close", () => void cleanupAndExit(0));
  process.stdin.on("error", (error) => void cleanupAndExit(1, { error }));
  process.on("SIGTERM", () => void cleanupAndExit(128 + 15));
  process.on("SIGINT", () => void cleanupAndExit(128 + 2));
  process.stdout.on("error", (error) => void cleanupAndExit(1, { error }));
  process.on("exit", emergencyCleanup);
  log(`ready v${HOST_VERSION} node ${process.version}`);
}

/** Run main() only when executed as the entry module (works on Windows too). */
function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(entry));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main();
}
