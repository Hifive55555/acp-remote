#!/usr/bin/env node
// Deploy the lightweight ACP Remote Windows node agent over SSH.
//
// This helper uses the system OpenSSH and SCP clients so the same key and
// known-hosts policy as the official SSH node transport is exercised.

import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));

function usage() {
  console.log(`Usage:
  node scripts/deploy-windows-node.mjs --host <host> --user <user> [options]

Required:
  --host <host>                  Windows SSH host or current IP
  --user <user>                  Windows SSH user

Options:
  --port <port>                  SSH port, default 22
  --identity-file <path>         SSH private key
  --known-hosts-file <path>      known_hosts file to use
  --host-key-alias <name>        SSH HostKeyAlias
  --agent-file <path>            local agent file, default next to this script
  --remote-root <path>           remote root, default %USERPROFILE%\\.acp-remote
  --workspace <path>             remote workspace, default %USERPROFILE%\\ACP Remote Workspace
  --discovery-port <port>        LAN discovery UDP port, default 45874
  --no-service                   upload the agent without installing the logon service
  --dry-run                      print the SSH/SCP plan without changing B
  --no-hello                     upload only, skip identity enrollment
  --help                         show this help

The command uploads the agent, keeps its Ed25519 identity on B, and prints the
nodeId and publicKey needed by the official SSH node plugin.`);
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === "--help") return { help: true };
    if (!item.startsWith("--")) throw new Error(`Unexpected argument: ${item}`);
    const key = item.slice(2).replaceAll("-", "_");
    if (key === "no_hello" || key === "dry_run" || key === "no_service") {
      values[key] = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${item}`);
    values[key] = value;
    index += 1;
  }
  return values;
}

function commandArgs(values) {
  const args = ["-T", "-o", "BatchMode=yes", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=8", "-o", "StrictHostKeyChecking=yes"];
  const port = Number(values.port || 22);
  if (port > 0 && port !== 22) args.push("-p", String(port));
  if (values.identity_file) args.push("-i", resolve(values.identity_file));
  if (values.known_hosts_file) args.push("-o", `UserKnownHostsFile=${resolve(values.known_hosts_file)}`);
  if (values.host_key_alias) args.push("-o", `HostKeyAlias=${values.host_key_alias}`);
  return args;
}

function target(values, remotePath = "") {
  const destination = `${values.user}@${values.host}`;
  return remotePath ? `${destination}:${remotePath}` : destination;
}

function run(command, args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.once("error", reject);
    child.once("close", (code) => resolvePromise({
      code: Number.isInteger(code) ? code : -1,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
    }));
  });
}

function powershellEncoded(script) {
  return Buffer.from(script, "utf16le").toString("base64");
}

function helloFrom(output) {
  for (const line of String(output).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (value?.type === "node.hello" && value.node) return value.node;
    } catch {
      // SSH may prepend harmless shell output. Continue looking for NDJSON.
    }
  }
  return null;
}

function printPluginConfig(values, node, root, workspace) {
  const endpoint = { host: values.host, port: Number(values.port || 22) };
  console.log("\nOfficial SSH node plugin configuration");
  console.log(JSON.stringify({
    nodes: [{
      name: node?.name || values.host,
      nodeId: node?.id || "",
      expectedNodeId: node?.id || "",
      expectedPublicKey: node?.publicKey || "",
      host: endpoint.host,
      endpoints: [endpoint],
      port: endpoint.port,
      user: values.user,
      identityFile: values.identity_file || "",
      knownHostsFile: values.known_hosts_file || "",
      hostKeyAlias: values.host_key_alias || "",
      agentPath: `${root}\\windows-node-agent.mjs`,
      statePath: `${root}\\windows-node-agent\\identity.json`,
      workspace,
      allowUnsigned: false,
    }],
  }, null, 2));
}

async function main() {
  const values = parseArgs(process.argv.slice(2));
  if (values.help) {
    usage();
    return;
  }
  if (!values.host || !values.user) {
    usage();
    throw new Error("--host and --user are required");
  }

  const localAgent = resolve(values.agent_file || resolve(scriptDirectory, "windows-node-agent.mjs"));
  if (!existsSync(localAgent)) throw new Error(`Agent file does not exist: ${localAgent}`);
  const root = values.remote_root || "%USERPROFILE%\\.acp-remote";
  const workspace = values.workspace || "%USERPROFILE%\\ACP Remote Workspace";
  const discoveryPort = Number(values.discovery_port || 45874);
  const uploadName = `.acp-remote-node-agent-${process.pid}-${Date.now()}.mjs`;
  const base = commandArgs(values);

  if (values.dry_run) {
    console.log("Dry run. No remote command will be executed.");
    console.log(`scp ${localAgent} ${target(values, uploadName)}`);
    console.log(`ssh ${target(values)} powershell -NoProfile -NonInteractive -EncodedCommand <deployment-script>`);
    console.log(`remote root: ${root}`);
    console.log(`workspace: ${workspace}`);
    return;
  }

  console.log(`Uploading ${basename(localAgent)} to ${target(values)} ...`);
  const copied = await run("scp", [...base, localAgent, target(values, uploadName)]);
  if (copied.code !== 0) throw new Error(copied.stderr.trim() || `scp failed with code ${copied.code}`);

  const rootLiteral = String(root).replaceAll("'", "''");
  const workspaceLiteral = String(workspace).replaceAll("'", "''");
  const uploadLiteral = uploadName.replaceAll("'", "''");
  const remoteScriptParts = [
    "$ErrorActionPreference = 'Stop'",
    `$root = '${rootLiteral}'`,
    `$workspace = '${workspaceLiteral}'`,
    "$root = [Environment]::ExpandEnvironmentVariables($root)",
    "$workspace = [Environment]::ExpandEnvironmentVariables($workspace)",
    "$agentDir = Join-Path $root 'windows-node-agent'",
    "$agent = Join-Path $root 'windows-node-agent.mjs'",
    "$state = Join-Path $agentDir 'identity.json'",
    `$incoming = Join-Path $env:USERPROFILE '${uploadLiteral}'`,
    "New-Item -ItemType Directory -Force $agentDir | Out-Null",
    "New-Item -ItemType Directory -Force $workspace | Out-Null",
    "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like ('*' + $agent + '*') -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    "Move-Item -Force $incoming $agent",
  ];
  if (!values.no_hello) {
    remoteScriptParts.push(
      "$hello = & node $agent --state $state --workspace $workspace --hello",
      "$hello",
    );
  }
  if (!values.no_service) {
    remoteScriptParts.push(
      "$nodeExe = (Get-Command node -ErrorAction Stop).Source",
      "$taskName = 'ACP Remote Windows Node'",
      `$taskArgs = '\"' + $agent + '\" --state \"' + $state + '\" --workspace \"' + $workspace + '\" --listen --discovery-port ${discoveryPort} --ssh-port ${Number(values.port || 22)}'`,
      "$taskAction = New-ScheduledTaskAction -Execute $nodeExe -Argument $taskArgs",
      "$taskTrigger = New-ScheduledTaskTrigger -AtLogOn",
      "Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $taskTrigger -Force | Out-Null",
      "Get-NetFirewallRule -DisplayName 'ACP Remote Node Discovery' -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue",
      `New-NetFirewallRule -DisplayName 'ACP Remote Node Discovery' -Direction Inbound -Protocol UDP -LocalPort ${discoveryPort} -Action Allow -Profile Any -ErrorAction SilentlyContinue | Out-Null`,
      "$startup = Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\Startup'",
      "New-Item -ItemType Directory -Force $startup | Out-Null",
      "$launcher = Join-Path $startup 'ACP Remote Windows Node.cmd'",
      "$launcherText = '@echo off' + [Environment]::NewLine + 'start \"\" \"' + $nodeExe + '\" ' + $taskArgs",
      "Set-Content -LiteralPath $launcher -Value $launcherText -Encoding ASCII",
      "Start-Process -FilePath $nodeExe -ArgumentList $taskArgs -WindowStyle Hidden",
      "Write-Output ('discoveryService: ' + $taskName + '; startupLauncher: ' + $launcher)",
    );
  }
  const remoteScript = remoteScriptParts.join("; ");
  const sshArgs = [...base, target(values), "powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", powershellEncoded(remoteScript)];
  console.log("Enrolling the persistent Windows node identity ...");
  const enrolled = await run("ssh", sshArgs);
  if (enrolled.code !== 0) throw new Error(enrolled.stderr.trim() || `ssh failed with code ${enrolled.code}`);
  if (values.no_hello) {
    console.log(`Windows node agent uploaded to ${root}\\windows-node-agent.mjs`);
    return;
  }
  const node = helloFrom(enrolled.stdout);
  if (!node) throw new Error(`Agent did not return node.hello. Output was:\n${enrolled.stdout}`);
  console.log(`\nWindows node ready: ${node.name || values.host}`);
  console.log(`nodeId: ${node.id}`);
  console.log(`publicKey: ${node.publicKey}`);
  console.log(`capabilities: ${(node.capabilities || []).map((item) => `${item.pluginId}/${item.kind}/${item.id}`).join(", ")}`);
  if (!values.no_hello) printPluginConfig(values, node, root, workspace);
}

main().catch((error) => {
  console.error(`Windows node deployment failed: ${error?.message || error}`);
  process.exitCode = 1;
});
