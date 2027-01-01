#!/usr/bin/env node

// Command-line client for the local built-in Issue queue (Beta13 experiment).
// Works offline, requires no account, records explicit agent/human actor ids,
// deduplicates by fingerprint and enforces the issue workflow transitions.

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  ISSUE_KINDS,
  ISSUE_SEVERITIES,
  ISSUE_STATUSES,
  IssueQueue,
  IssueQueueError,
  defaultIssueQueueDir,
  normalizeActor,
} from "../electron/lib/issue-queue.mjs";

const HELP = `本地内置 Issue 队列（Beta13 实验）

用法：
  node scripts/issue-queue.mjs [--store <dir>] [--actor <id>] <命令> [选项]
  node scripts/issue-queue.mjs --session <名字> ...  # 等价于 ACP_REMOTE_AGENT_ID

身份：
  --actor agent:<id> | human:<name> | system:<id>
  也可设置环境变量 ACP_REMOTE_ACTOR / ACP_REMOTE_AGENT_ID；省略时默认 human:local。
  队列默认保存在 <stateDir>/issue-queue/，可用 --store 或 ACP_REMOTE_ISSUE_QUEUE_DIR 覆盖。

命令：
  init                               初始化队列目录
  create --title <标题> [--body <正文> | --body-file <文件>]
         [--severity blocker|major|minor|polish] [--area <模块>] [--kind bug|enhancement|question]
         [--source qa|test|reviewer|user|agent] [--label <标签>]... [--evidence <类型:值>]...
         [--link key=value]... [--fingerprint <值>] [--no-dedupe]
  list [--status <状态>]... [--assignee <id>] [--reporter <id>] [--severity <级别>]
       [--area <模块>] [--kind <类型>] [--label <标签>] [--search <文本>]
  show <id>
  comment <id> --body <正文> | --body-file <文件>
  assign <id> [--assignee <id>]... [--replace]
  unassign <id> --assignee <id>
  claim <id>                         指派给自己并开始处理
  start <id>                         标记为 in_progress
  fix <id> [--note <说明>]           标记为 fixed
  verify <id> [--note <说明>]        标记为 verified
  close <id> [--note <说明>]         标记为 closed（需先 verified，或用 --force）
  reopen <id> [--note <说明>]        重新打开
  transition <id> <状态> [--note <说明>] [--force]
  duplicate <id> --of <id> [--note <说明>]
  stats
  events [--limit <n>]
  export [--format markdown|json|github] [--output <文件>] [列表筛选选项]
  help

状态：${ISSUE_STATUSES.join(" / ")}
严重级别：${ISSUE_SEVERITIES.join(" / ")}
类型：${ISSUE_KINDS.join(" / ")}
`;

function readBody(values) {
  if (values["body-file"]) {
    return readFileSync(values["body-file"], "utf8");
  }
  return values.body ?? "";
}

function parseLinks(values) {
  const links = {};
  for (const item of values.link || []) {
    const index = item.indexOf("=");
    if (index <= 0) throw new IssueQueueError("EINVAL", `--link 需要 key=value 格式：${item}`);
    links[item.slice(0, index).trim()] = item.slice(index + 1).trim();
  }
  return links;
}

function formatTable(issues) {
  if (!issues.length) return "（没有匹配的 Issue）";
  const rows = issues.map((issue) => [
    issue.id,
    issue.status,
    issue.severity,
    issue.area,
    issue.assignees.length ? issue.assignees.join(",") : "-",
    issue.reporter,
    issue.occurrences > 1 ? `×${issue.occurrences}` : "",
    issue.title,
  ]);
  const headers = ["ID", "STATUS", "SEVERITY", "AREA", "ASSIGNEES", "REPORTER", "DUP", "TITLE"];
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => String(row[index]).length)),
  );
  const line = (cells) => cells.map((cell, index) => String(cell).padEnd(widths[index])).join("  ");
  return [line(headers), ...rows.map(line)].join("\n");
}

function printIssue(issue, asJson) {
  if (asJson) {
    console.log(JSON.stringify(issue, null, 2));
    return;
  }
  const lines = [
    `${issue.id} [${issue.status}] ${issue.title}`,
    `  severity: ${issue.severity}  area: ${issue.area}  kind: ${issue.kind}  source: ${issue.source}`,
    `  reporter: ${issue.reporter}  assignees: ${issue.assignees.join(", ") || "-"}`,
    `  fingerprint: ${issue.fingerprint}  occurrences: ${issue.occurrences}${
      issue.duplicateOf ? `  duplicateOf: ${issue.duplicateOf}` : ""
    }`,
    `  created: ${issue.createdAt}  updated: ${issue.updatedAt}`,
  ];
  if (issue.labels.length) lines.push(`  labels: ${issue.labels.join(", ")}`);
  if (Object.keys(issue.links).length) {
    lines.push(
      `  links: ${Object.entries(issue.links)
        .map(([key, value]) => `${key}=${value}`)
        .join(" ")}`,
    );
  }
  if (issue.body) {
    lines.push("", "正文：", issue.body);
  }
  if (issue.evidence.length) {
    lines.push("", "证据：");
    for (const item of issue.evidence) {
      lines.push(`  [${item.type}] ${item.value}`);
    }
  }
  if (issue.comments.length) {
    lines.push("", "评论：");
    for (const comment of issue.comments) {
      lines.push(`  ${comment.at} ${comment.author}${comment.kind === "dedupe" ? "（重复上报）" : ""}: ${comment.body}`);
    }
  }
  if (issue.history.length) {
    lines.push("", "流程记录：");
    for (const entry of issue.history) {
      const detail = [
        entry.from && entry.to ? `${entry.from} -> ${entry.to}` : "",
        entry.assignees ? `assignees: ${entry.assignees.join(", ")}` : "",
        entry.assignee ? `assignee: ${entry.assignee}` : "",
        entry.note ? `note: ${entry.note}` : "",
        entry.forced ? "forced" : "",
      ]
        .filter(Boolean)
        .join("; ");
      lines.push(`  ${entry.at} ${entry.actor} ${entry.action}${detail ? ` (${detail})` : ""}`);
    }
  }
  console.log(lines.join("\n"));
}

function listFilters(values) {
  return {
    status: values.status,
    assignee: values.assignee?.[0],
    reporter: values.reporter,
    severity: values.severity,
    area: values.area,
    kind: values.kind,
    label: values.label?.[0],
    search: values.search,
  };
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      store: { type: "string" },
      actor: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      title: { type: "string" },
      body: { type: "string" },
      "body-file": { type: "string" },
      severity: { type: "string" },
      area: { type: "string" },
      kind: { type: "string" },
      source: { type: "string" },
      fingerprint: { type: "string" },
      label: { type: "string", multiple: true },
      evidence: { type: "string", multiple: true },
      link: { type: "string", multiple: true },
      assignee: { type: "string", multiple: true },
      status: { type: "string", multiple: true },
      reporter: { type: "string" },
      search: { type: "string" },
      note: { type: "string" },
      of: { type: "string" },
      force: { type: "boolean" },
      replace: { type: "boolean" },
      "no-dedupe": { type: "boolean" },
      format: { type: "string" },
      output: { type: "string", short: "o" },
      limit: { type: "string" },
      session: { type: "string" },
    },
  });

  const command = positionals[0] || (values.help ? "help" : "");
  if (!command || command === "help" || values.help) {
    console.log(HELP);
    return;
  }
  if (command === "help") {
    console.log(HELP);
    return;
  }

  const rawActor =
    values.actor ||
    values.session ||
    process.env.ACP_REMOTE_ACTOR ||
    process.env.ACP_REMOTE_AGENT_ID ||
    undefined;
  const storeDir = values.store || defaultIssueQueueDir();
  const actor = normalizeActor(rawActor ?? "human:local");
  const queue = new IssueQueue({ dir: storeDir, actor });
  const asJson = values.json === true;

  switch (command) {
    case "init": {
      const result = queue.init();
      if (asJson) console.log(JSON.stringify(result, null, 2));
      else console.log(`Issue 队列已初始化：${result.dir}（${result.issues} 个 Issue）`);
      return;
    }
    case "create": {
      const result = queue.create(
        {
          title: values.title,
          body: readBody(values),
          severity: values.severity,
          area: values.area,
          kind: values.kind,
          source: values.source,
          fingerprint: values.fingerprint,
          labels: values.label,
          evidence: values.evidence,
          links: parseLinks(values),
        },
        { actor, dedupe: values["no-dedupe"] !== true },
      );
      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.duplicate) {
        console.log(
          `${result.issue.id}  重复上报已合并（现有 ${result.issue.status}，累计 ${result.issue.occurrences} 次）`,
        );
      } else {
        console.log(`${result.issue.id}  已创建（${result.issue.severity}/${result.issue.area}）`);
      }
      return;
    }
    case "list": {
      const issues = queue.list(listFilters(values));
      if (asJson) console.log(JSON.stringify(issues, null, 2));
      else console.log(formatTable(issues));
      return;
    }
    case "show": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：show <id>");
      printIssue(queue.get(positionals[1]), asJson);
      return;
    }
    case "comment": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：comment <id> --body <正文>");
      const issue = queue.comment(positionals[1], readBody(values), { actor });
      printIssue(issue, asJson);
      return;
    }
    case "assign": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：assign <id> --assignee <id>");
      const assignees = values.assignee?.length ? values.assignee : [actor];
      const issue = queue.assign(positionals[1], assignees, {
        actor,
        replace: values.replace === true,
      });
      printIssue(issue, asJson);
      return;
    }
    case "unassign": {
      if (!positionals[1] || !values.assignee?.[0]) {
        throw new IssueQueueError("EINVAL", "用法：unassign <id> --assignee <id>");
      }
      const issue = queue.unassign(positionals[1], values.assignee[0], { actor });
      printIssue(issue, asJson);
      return;
    }
    case "claim": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：claim <id>");
      printIssue(queue.claim(positionals[1], { actor }), asJson);
      return;
    }
    case "start": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：start <id>");
      printIssue(queue.transition(positionals[1], "in_progress", { actor, note: values.note }), asJson);
      return;
    }
    case "fix": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：fix <id>");
      printIssue(queue.fix(positionals[1], { actor, note: values.note }), asJson);
      return;
    }
    case "verify": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：verify <id>");
      printIssue(queue.verify(positionals[1], { actor, note: values.note }), asJson);
      return;
    }
    case "close": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：close <id>");
      printIssue(
        queue.close(positionals[1], { actor, note: values.note, force: values.force === true }),
        asJson,
      );
      return;
    }
    case "reopen": {
      if (!positionals[1]) throw new IssueQueueError("EINVAL", "用法：reopen <id>");
      printIssue(queue.reopen(positionals[1], { actor, note: values.note }), asJson);
      return;
    }
    case "transition": {
      if (!positionals[1] || !positionals[2]) {
        throw new IssueQueueError("EINVAL", "用法：transition <id> <状态>");
      }
      printIssue(
        queue.transition(positionals[1], positionals[2], {
          actor,
          note: values.note,
          force: values.force === true,
        }),
        asJson,
      );
      return;
    }
    case "duplicate": {
      if (!positionals[1] || !values.of) {
        throw new IssueQueueError("EINVAL", "用法：duplicate <id> --of <id>");
      }
      printIssue(queue.duplicate(positionals[1], values.of, { actor, note: values.note }), asJson);
      return;
    }
    case "stats": {
      const stats = queue.stats();
      if (asJson) {
        console.log(JSON.stringify(stats, null, 2));
      } else {
        console.log(
          [
            `总计 ${stats.total}，未关闭 ${stats.unresolved}，未关闭 blocker ${stats.openBlockers.length}${
              stats.openBlockers.length ? `（${stats.openBlockers.join(", ")}）` : ""
            }`,
            `状态：${Object.entries(stats.byStatus)
              .map(([key, value]) => `${key}=${value}`)
              .join("  ")}`,
            `严重级别：${Object.entries(stats.bySeverity)
              .map(([key, value]) => `${key}=${value}`)
              .join("  ")}`,
            `按模块：${Object.entries(stats.byArea)
              .sort((a, b) => b[1] - a[1])
              .map(([key, value]) => `${key}=${value}`)
              .join("  ")}`,
            `指派：${
              Object.entries(stats.byAssignee)
                .map(([key, value]) => `${key}=${value}`)
                .join("  ") || "-"
            }`,
          ].join("\n"),
        );
      }
      return;
    }
    case "events": {
      const limit = values.limit === undefined ? undefined : Number(values.limit);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
        throw new IssueQueueError("EINVAL", "--limit 必须是非负整数");
      }
      const events = queue.events({ limit });
      if (asJson) {
        console.log(JSON.stringify(events, null, 2));
      } else {
        for (const event of events) {
          const extra = Object.entries(event)
            .filter(([key]) => !["at", "actor", "action", "issueId"].includes(key))
            .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
            .join(" ");
          console.log(
            `${event.at}  ${event.actor}  ${event.action}${event.issueId ? `  ${event.issueId}` : ""}${
              extra ? `  ${extra}` : ""
            }`,
          );
        }
      }
      return;
    }
    case "export": {
      const output = queue.export(values.format || "markdown", listFilters(values));
      if (values.output) {
        writeFileSync(values.output, output, "utf8");
        if (!asJson) console.log(`已导出到 ${values.output}`);
      } else {
        console.log(output);
      }
      return;
    }
    default:
      throw new IssueQueueError("EINVAL", `未知命令：${command}（运行 help 查看用法）`);
  }
}

main(process.argv.slice(2)).catch((error) => {
  const message = error instanceof IssueQueueError ? error.message : error?.message || String(error);
  console.error(`issue-queue: ${message}`);
  process.exitCode = 1;
});
