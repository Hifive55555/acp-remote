import { useLocale, type Locale } from "../../lib/i18n";

const en = {
  "top.brand": "ACP Remote",
  "top.badge": "Sample mode",
  "top.note": "Scripted walkthrough — no server connection and no real file changes.",
  "top.exit": "Exit tutorial",

  "welcome.eyebrow": "A 2-minute interactive walkthrough",
  "welcome.title": "Keep the project on your computer. Run the Harness on your server.",
  "welcome.lead":
    "ACP Remote leaves your workspace where it is and runs a Harness such as DSH on a server. Try one complete example before connecting your own machine.",
  "welcome.a.label": "Your computer",
  "welcome.a.title": "Workspace A",
  "welcome.a.body": "Project files stay right here.",
  "welcome.b.label": "Your server",
  "welcome.b.title": "Host B",
  "welcome.b.body": "Runs the Harness and its commands.",
  "welcome.plan":
    "Meet a sample Host, create a conversation, approve one tool action, and open the changed file.",
  "welcome.start": "Start the sample",
  "welcome.replay": "Play the sample again",
  "welcome.connect": "Connect my server",
  "welcome.return": "Back to ACP Remote",
  "welcome.foot": "Everything in this walkthrough is made up. It never touches real Hosts or files.",

  "rail.eyebrow": "Guided sample",
  "rail.progress": "Step {n} of {total}",
  "rail.sample": "Sample data only",
  "rail.next": "Next",
  "rail.finish": "Finish walkthrough",
  "rail.openPreview": "Open file preview",
  "rail.try": "Good to know",

  "step.1.kicker": "Meet the Host",
  "step.1.title": "The Harness runs on a server you choose",
  "step.1.body":
    "A Host is a server running a Harness. A conversation stays pinned to the Host it was created on. The sample Host is already connected; in a real session you connect your own server here.",
  "step.1.hint": "Your project never has to move to that server.",

  "step.2.kicker": "Create a conversation",
  "step.2.title": "Files and commands are two separate choices",
  "step.2.body":
    "You choose where the workspace lives and which machines the Harness may run commands on. This sample keeps files on computer A and allows commands on A and B.",
  "step.2.hint":
    "Sample conditions are prearranged. Real creation checks requirements and explains any alternatives.",

  "step.3.kicker": "Send a prompt",
  "step.3.title": "The Harness runs on B and can still act on A",
  "step.3.body":
    "Use the scripted prompt. The Harness reads todo.md through a bridge to your computer, then runs tests with tools native to the server.",
  "step.3.hint": "Everything is prewritten and local. No model or network call is made.",

  "step.4.kicker": "Approve a tool",
  "step.4.title": "It asks before changing a file on your computer",
  "step.4.body":
    "Look at the machine and the file. This is your decision, and both choices lead to a valid ending here.",
  "step.4.hint": "Try either choice. Neither one is a dead end, and nothing is written for real.",

  "step.5.kicker": "Open the result",
  "step.5.title": "One file, in the workspace where it lives",
  "step.5.body":
    "Open the preview. The Harness works on the same project files on computer A; there is no copy, sync, or write-back step.",
  "step.5.hint": "If you denied the write, the preview will correctly show that nothing changed.",

  "mock.workspace": "Sample workspace",
  "mock.side.workspace": "Workspace",
  "mock.side.conversations": "Conversations",
  "mock.side.none": "No conversations yet",
  "mock.host.name": "Sample Host",
  "mock.host.status": "Connected · DSH",
  "mock.host.title": "The Harness runs here",
  "mock.host.lead":
    "This Host is already connected for the sample. In the real app, add your own server in Settings → Server, then connect to it from the sidebar.",
  "mock.host.prereq": "A real server needs an SSH connection. The sample deliberately skips that setup.",
  "mock.host.a": "Computer A",
  "mock.host.aBody": "Workspace files",
  "mock.host.b": "Server B",
  "mock.host.bBody": "Harness and commands",

  "mock.header.preview": "File preview",
  "mock.header.closePreview": "Close preview",
  "mock.setup.title": "New sample conversation",
  "mock.setup.host": "Host (server running the Harness)",
  "mock.setup.harness": "Harness instance",
  "mock.setup.files": "Where workspace files are stored",
  "mock.setup.commands": "Which computer the Harness may run commands on",
  "mock.setup.computerA": "Computer A",
  "mock.setup.serverB": "Server B",
  "mock.setup.aOnly": "A only",
  "mock.setup.bOnly": "B only",
  "mock.setup.aAndB": "A and B",
  "mock.setup.workspace": "Local workspace",
  "mock.setup.note":
    "The sample keeps files on A and lets commands use A and B. Real creation checks sshd, sshfs, and Harness support first, and explains alternatives if something is missing.",
  "mock.setup.create": "Create sample conversation",

  "mock.conv.title": "Tidy the project todo list",
  "mock.conv.files": "Files on A",
  "mock.conv.commands": "Commands A+B",
  "mock.conv.emptyTitle": "A conversation will appear here",
  "mock.conv.emptyBody":
    "Send the scripted prompt to see the sample Harness read a file on A and run tests on B.",
  "mock.prompt.label": "Sample prompt · prewritten",
  "mock.prompt.body":
    "Move the open items in todo.md into the README Roadmap, then run the tests.",
  "mock.prompt.send": "Send sample prompt",
  "mock.message.you": "You",
  "mock.message.harness": "Harness",
  "mock.assistant.plan": "I'll read the todo list and run the tests first.",
  "mock.assistant.write": "I need to update README.md. May I write it on computer A?",
  "mock.assistant.allowed": "Updated README.md with the open items. All tests pass.",
  "mock.assistant.denied":
    "Understood — I won't change the file. README.md stays untouched.",
  "mock.tool.readTitle": "Read todo.md",
  "mock.tool.readMeta": "Runs on computer A · acp_remote_a",
  "mock.tool.readStatus": "Read",
  "mock.tool.testTitle": "Run pnpm test",
  "mock.tool.testMeta": "Runs on server B · native tool",
  "mock.tool.testStatus": "3 tests passed",
  "mock.perm.head": "Approval needed",
  "mock.perm.kind": "write_file",
  "mock.perm.title": "Write README.md on computer A",
  "mock.perm.file": "File · acp-demo/README.md",
  "mock.perm.change": "Change · +2 lines in Roadmap",
  "mock.perm.sample": "Sample action — no real file will be written.",
  "mock.perm.allow": "Allow once",
  "mock.perm.deny": "Deny",
  "mock.perm.allowed": "Allowed once",
  "mock.perm.denied": "Denied",
  "mock.preview.title": "README.md",
  "mock.preview.path": "Computer A / acp-demo",
  "mock.preview.added": "Sample change",
  "mock.preview.allowed": "These two Roadmap items were added to this file on computer A.",
  "mock.preview.denied": "You denied the write. README.md is unchanged.",
  "mock.preview.note": "No copy or sync step — this is the only copy of the project.",

  "done.eyebrow": "Walkthrough complete",
  "done.title": "You've seen one complete cross-computer workflow.",
  "done.recap.host.title": "Host",
  "done.recap.host.body": "Harness runs on the server you connect.",
  "done.recap.flow.title": "Two choices",
  "done.recap.flow.body": "Workspace location and command access are independent.",
  "done.recap.guard.title": "Permission first",
  "done.recap.guard.body": "Tool actions ask before changing files on your computer.",
  "done.note": "This was a scripted sample. No server was contacted and no files were changed.",
  "done.next": "Next, connect your own Host and create a real conversation.",
  "done.connect": "Connect my server",
  "done.return": "Back to ACP Remote",
  "done.replay": "Watch again",
} as const;

export type TutorialCopyKey = keyof typeof en;
export type TutorialCopy = Record<TutorialCopyKey, string>;

const zhCN: TutorialCopy = {
  "top.brand": "ACP Remote",
  "top.badge": "示例模式",
  "top.note": "脚本演示 — 不会连接服务器，也不会改动真实文件。",
  "top.exit": "退出教程",

  "welcome.eyebrow": "约 2 分钟的互动示例",
  "welcome.title": "项目留在你的电脑，Harness 跑在你的服务器",
  "welcome.lead":
    "ACP Remote 把工作区留在你的电脑上，让 Harness（例如 DSH）在服务器上运行。先走完一个完整示例，再连接自己的机器。",
  "welcome.a.label": "你的电脑",
  "welcome.a.title": "工作区 A",
  "welcome.a.body": "项目文件留在原地。",
  "welcome.b.label": "你的服务器",
  "welcome.b.title": "Host B",
  "welcome.b.body": "运行 Harness 和它的命令。",
  "welcome.plan": "认识示例 Host、新建示例会话、批准一次工具操作，再打开被改动的文件。",
  "welcome.start": "开始示例",
  "welcome.replay": "重新播放示例",
  "welcome.connect": "连接我的服务器",
  "welcome.return": "返回 ACP Remote",
  "welcome.foot": "本教程中的所有数据都是虚构的，不会接触真实 Host 或文件。",

  "rail.eyebrow": "互动示例",
  "rail.progress": "步骤 {n} / {total}",
  "rail.sample": "仅使用示例数据",
  "rail.next": "下一步",
  "rail.finish": "完成示例",
  "rail.openPreview": "打开文件预览",
  "rail.try": "提示",

  "step.1.kicker": "认识 Host",
  "step.1.title": "Harness 运行在你选择的服务器上",
  "step.1.body":
    "Host 是一台运行 Harness 的服务器。一个会话会固定在创建它的 Host 上。示例 Host 已经连好；真实使用时，你会在这里连接自己的服务器。",
  "step.1.hint": "项目不需要搬到那台服务器上。",

  "step.2.kicker": "新建会话",
  "step.2.title": "文件放哪、命令在哪执行，是两个选择",
  "step.2.body":
    "你可以分别选择工作区文件放在哪，以及 Harness 允许在哪台机器上执行命令。本示例文件留在电脑 A，命令可以用 A 和 B。",
  "step.2.hint": "示例所需条件已预先备好；真实创建时会检查所需条件，并说明可用的替代组合。",

  "step.3.kicker": "发出指令",
  "step.3.title": "Harness 在服务器 B 运行，也能操作电脑 A",
  "step.3.body":
    "发送这句预置指令。Harness 会通过桥接读取你电脑上的 todo.md，再用服务器自带的工具运行测试。",
  "step.3.hint": "对话和操作全部是预置脚本，不会调用模型，也不访问网络。",

  "step.4.kicker": "批准工具操作",
  "step.4.title": "要修改你电脑上的文件，它会先问你",
  "step.4.body":
    "看清是哪台机器、哪个文件。这一步由你决定，两种选择都会得到合理的结果。",
  "step.4.hint": "两种选择都能继续，示例操作也不会真的写入文件。",

  "step.5.kicker": "看结果",
  "step.5.title": "文件只有一份，就在它原本的位置",
  "step.5.body":
    "打开文件预览。Harness 操作的正是电脑 A 上的同一份项目文件，不需要复制、同步或写回。",
  "step.5.hint": "如果你刚才拒绝了写入，这里会如实显示文件没有变化。",

  "mock.workspace": "示例工作区",
  "mock.side.workspace": "工作区",
  "mock.side.conversations": "会话",
  "mock.side.none": "暂无会话",
  "mock.host.name": "示例 Host",
  "mock.host.status": "已连接 · DSH",
  "mock.host.title": "Harness 运行在这里",
  "mock.host.lead":
    "这台 Host 已经替示例连好。在真实应用里，先在「设置 → 服务器」添加自己的服务器，再回到侧栏连接。",
  "mock.host.prereq": "真实使用需要一台可 SSH 登录的服务器；示例故意跳过了这一步配置。",
  "mock.host.a": "电脑 A",
  "mock.host.aBody": "工作区文件",
  "mock.host.b": "服务器 B",
  "mock.host.bBody": "Harness 和命令",

  "mock.header.preview": "文件预览",
  "mock.header.closePreview": "关闭预览",
  "mock.setup.title": "新建示例会话",
  "mock.setup.host": "Host（运行 Harness 的服务器）",
  "mock.setup.harness": "Harness 实例",
  "mock.setup.files": "工作区文件放在哪",
  "mock.setup.commands": "Harness 可以在哪台电脑执行命令",
  "mock.setup.computerA": "电脑 A",
  "mock.setup.serverB": "服务器 B",
  "mock.setup.aOnly": "仅 A",
  "mock.setup.bOnly": "仅 B",
  "mock.setup.aAndB": "A 和 B",
  "mock.setup.workspace": "本地工作区",
  "mock.setup.note":
    "示例把文件放在 A，命令可用 A 和 B。真实创建时会先检查 sshd、sshfs 和 Harness 支持情况，条件不足时会说明替代组合。",
  "mock.setup.create": "创建示例会话",

  "mock.conv.title": "整理项目待办",
  "mock.conv.files": "文件在 A",
  "mock.conv.commands": "命令 A+B",
  "mock.conv.emptyTitle": "示例对话会显示在这里",
  "mock.conv.emptyBody": "发送预置指令，看看 Harness 如何读取电脑 A 上的文件，并在服务器 B 上运行测试。",
  "mock.prompt.label": "示例指令 · 预置不可编辑",
  "mock.prompt.body": "把 todo.md 里未完成的事项整理进 README 的 Roadmap，然后跑一遍测试。",
  "mock.prompt.send": "发送示例指令",
  "mock.message.you": "你",
  "mock.message.harness": "Harness",
  "mock.assistant.plan": "我先读取待办列表，然后运行测试。",
  "mock.assistant.write": "接下来需要更新 README.md，可以写入电脑 A 上的文件吗？",
  "mock.assistant.allowed": "已把未完成事项加入 README.md 的 Roadmap，测试全部通过。",
  "mock.assistant.denied": "好的，不改文件，README.md 保持原样。",
  "mock.tool.readTitle": "读取 todo.md",
  "mock.tool.readMeta": "在电脑 A 执行 · acp_remote_a",
  "mock.tool.readStatus": "已读取",
  "mock.tool.testTitle": "运行 pnpm test",
  "mock.tool.testMeta": "在服务器 B 执行 · 原生工具",
  "mock.tool.testStatus": "3 个测试通过",
  "mock.perm.head": "需要你批准",
  "mock.perm.kind": "write_file",
  "mock.perm.title": "在电脑 A 写入 README.md",
  "mock.perm.file": "文件 · acp-demo/README.md",
  "mock.perm.change": "改动 · Roadmap 新增 2 行",
  "mock.perm.sample": "示例操作，不会真的写入文件。",
  "mock.perm.allow": "允许一次",
  "mock.perm.deny": "拒绝",
  "mock.perm.allowed": "已允许一次",
  "mock.perm.denied": "已拒绝",
  "mock.preview.title": "README.md",
  "mock.preview.path": "电脑 A / acp-demo",
  "mock.preview.added": "示例改动",
  "mock.preview.allowed": "两项待办已经加入电脑 A 上这份 README 的 Roadmap。",
  "mock.preview.denied": "你拒绝了写入，README.md 保持原样。",
  "mock.preview.note": "没有复制或同步，这就是唯一的项目目录。",

  "done.eyebrow": "示例完成",
  "done.title": "你已经走完一次跨电脑协作",
  "done.recap.host.title": "Host",
  "done.recap.host.body": "Harness 运行在你连接的服务器上。",
  "done.recap.flow.title": "两个选择",
  "done.recap.flow.body": "文件放在哪、命令在哪执行，彼此独立。",
  "done.recap.guard.title": "先批准再动手",
  "done.recap.guard.body": "工具要修改你电脑上的文件时，会先征得同意。",
  "done.note": "刚才全部是示例数据，没有连接任何服务器，也没有修改任何文件。",
  "done.next": "接下来，连接自己的服务器并新建真实会话。",
  "done.connect": "连接我的服务器",
  "done.return": "返回 ACP Remote",
  "done.replay": "再看一次",
};

const dictionaries: Record<Locale, TutorialCopy> = { en, "zh-CN": zhCN };

export function useTutorialCopy(): TutorialCopy {
  const locale = useLocale();
  return dictionaries[locale] ?? dictionaries.en;
}

export function formatTutorialCopy(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
  );
}
