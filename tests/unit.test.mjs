import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeConfigOptions } from "../host/host.mjs";
import {
  listSshAliases,
  profileLabel,
  remoteSpec,
  sshArgs,
  sshCommandString,
  sshOptionArgs,
} from "../electron/lib/ssh.mjs";
import { prettyToolTitle } from "../electron/lib/controller.mjs";

test("prettyToolTitle describes subagent delegations from tool arguments", () => {
  assert.equal(
    prettyToolTitle("subagent", { name: "platform", description: "Platform helpers" }),
    "启动子代理 platform：Platform helpers",
  );
  assert.equal(
    prettyToolTitle("subagent_fork", '{"name":"reviewer","description":"Review diff"}'),
    "启动分叉子代理 reviewer：Review diff",
  );
  assert.equal(prettyToolTitle("subagent", { description: "No explicit name" }), "启动子代理：No explicit name");
  assert.equal(prettyToolTitle("subagent", "not json"), "启动子代理");
  assert.equal(prettyToolTitle("a_shell", { command: "ls" }), "在电脑 A 上执行命令");
  assert.equal(prettyToolTitle("other_tool", { name: "x" }), "other_tool");
});

test("normalizeConfigOptions keeps provider groups, leaf names and exact route IDs", () => {
  const firstRoute = "deepseek-official:deepseek-v4-flash";
  const secondRoute = "hifive-gateway:deepseek-v4-flash";
  const options = normalizeConfigOptions([
    {
      id: "model",
      name: "Model",
      type: "select",
      category: "model",
      currentValue: firstRoute,
      options: [
        {
          group: "deepseek-official",
          name: "DeepSeek API",
          options: [{ value: firstRoute, name: "DeepSeek-V4.1-Flash", description: "Official API" }],
        },
        {
          group: "hifive-gateway",
          options: [{ value: secondRoute, name: "DeepSeek-V4.1-Flash" }],
        },
      ],
    },
    {
      id: "reasoning_effort",
      name: "Reasoning effort",
      type: "select",
      currentValue: "high",
      options: [
        { value: "off", name: "Off", description: "Simple tasks" },
        { value: "high", name: "High" },
      ],
    },
  ]);
  assert.equal(options.length, 2);
  assert.equal(options[0].category, "model");
  assert.equal(options[0].currentValue, firstRoute);
  assert.deepEqual(options[0].choices, [
    {
      value: firstRoute,
      name: "DeepSeek-V4.1-Flash",
      description: "Official API",
      group: { id: "deepseek-official", name: "DeepSeek API" },
    },
    {
      value: secondRoute,
      name: "DeepSeek-V4.1-Flash",
      description: null,
      group: { id: "hifive-gateway", name: "hifive-gateway" },
    },
  ]);
  assert.equal(options[1].choices[0].description, "Simple tasks");
  assert.equal(options[1].choices[0].group, undefined);
  assert.equal(options[1].currentValue, "high");
});

test("ssh arguments for manual profiles and rsync -e", () => {
  const profile = {
    mode: "manual",
    host: "125.40.95.125",
    port: 2222,
    user: "root",
    identityFile: "/tmp/key",
  };
  const args = sshArgs(profile);
  assert.ok(args.includes("-p"));
  assert.equal(args[args.indexOf("-p") + 1], "2222");
  assert.ok(args.includes("-i"));
  assert.equal(args[args.indexOf("-i") + 1], "/tmp/key");
  assert.deepEqual(args.slice(-2), ["--", "root@125.40.95.125"]);
  assert.equal(remoteSpec(profile), "root@125.40.95.125");
  assert.equal(profileLabel(profile), "root@125.40.95.125:2222");

  // rsync appends the host itself: the -e command must not contain a target.
  const optionArgs = sshOptionArgs(profile);
  assert.ok(!optionArgs.includes("root@125.40.95.125"));
  const command = sshCommandString(profile);
  assert.ok(!command.includes("125.40.95.125"));
  assert.ok(command.startsWith("ssh "));
});

test("ssh alias mode delegates host resolution to OpenSSH config", () => {
  const profile = { mode: "alias", alias: "buildbox" };
  const args = sshArgs(profile);
  assert.deepEqual(args.slice(-2), ["--", "buildbox"]);
  assert.equal(remoteSpec(profile), "buildbox");
  assert.equal(profileLabel(profile), "buildbox");
  assert.ok(!sshCommandString(profile).includes("buildbox"));
});

test("listSshAliases parses host blocks without wildcards", () => {
  const file = join(mkdtempSync(join(tmpdir(), "acp-remote-sshcfg-")), "config");
  writeFileSync(
    file,
    [
      "Host buildbox",
      "  HostName 10.0.0.5",
      "  User root",
      "  Port 2222",
      "",
      "Host *.internal",
      "  User ignored",
      "",
      "Host gpu",
      "  HostName gpu.example.com",
    ].join("\n"),
  );
  const aliases = listSshAliases(file);
  assert.equal(aliases.length, 2);
  assert.equal(aliases[0].alias, "buildbox");
  assert.equal(aliases[0].hostname, "10.0.0.5");
  assert.equal(aliases[0].port, 2222);
  assert.equal(aliases[1].alias, "gpu");
});
