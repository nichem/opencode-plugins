# opencode-agents

OpenCode 2.x 服务端插件。读取插件自带 `agents/` 目录中的 Markdown，每个文件注册一个 agent，提示词与注册代码分离。

已提交的 `agents/` 文档随插件分发。新增文档默认由 `.gitignore` 排除，需经授权显式加入 Git 后才会公开发布。

随包附带 `knowledge/fujiang/`：9 类富江知识库（167 条 + 每类 `SKILL.md`）和 `kb-search.mjs`（零依赖 Node 脚本）。`bundled-fujiang` 的提示词通过 `{{FUJIANG_KB_ROOT}}` 占位符引用它，详见下文。

## 安装

通过公开仓库安装，无需 GitHub 凭据：

```powershell
opencode plugin add 'git+https://github.com/nichem/opencode-plugins.git#main::path:plugins/opencode-agents'
```

也可在 `opencode.json` 的 `plugins` 中添加（不是 `cli.json`）：

```json
{
  "plugins": ["git+https://github.com/nichem/opencode-plugins.git#main::path:plugins/opencode-agents"]
}
```

安装后自带的 Markdown 会被注册；空目录不会添加 agent。仅扫描插件自身目录，不读取 `~/.config/opencode/agents` 或项目的 agent 文档。重新加载插件后更新；不会监控文件或自动发起模型请求。

执行 `opencode reload` 后重新打开终端界面，在 agent 选择器中查找 `bundled-` 前缀的预设。`subagent` 或 `hidden` 预设的显示方式由 OpenCode 决定。

## 文档格式

纯 Markdown 即可，文件名去掉末尾 `.md` 后作为名称，正文作为提示词。名称支持字母、数字、下划线、连字符，以及点分隔的非空片段；例如 `review.zh.md` 注册为 `bundled-review.zh`，与 `review.md`、`review-zh.md` 分别独立。也支持 YAML frontmatter，其中 `name` 优先于文件名并遵循相同命名规则：

```markdown
---
name: reviewer
description: 检查代码缺陷并提供修改建议
mode: subagent
model: qoder/auto
permissions:
  - action: edit
    resource: "*"
    effect: deny
---
这里填写 agent 的提示词。
```

- 注册名称带 `bundled-` 前缀，例如 `bundled-reviewer`，避免与本机同名 agent 冲突；完整名称仍冲突时跳过。
- `mode` 支持 `primary`、`subagent`、`all`，默认 `primary`。不指定模型时交由 OpenCode 选择。
- 可选字段：`name`、`description`、`mode`、`model`、`hidden`、`color`、`steps`、`permissions`、`request`。
- 权限使用 2.x 规则数组，附加到默认规则后；不支持 1.x 的 `permission`、`tools` 等字段。
- 只加载该目录直接包含的 `.md` 文件，不递归、不跟随符号链接。
- 格式错误会阻止本次注册，错误信息不回显正文或 YAML 内容。

文档随仓库公开发布后，任何人都能读取。不要在预设中写入密钥或私人资料。

正文里可以使用 `{{FUJIANG_KB_ROOT}}` 占位符，注册前会被替换为本插件 `knowledge/fujiang/` 目录的绝对路径（正斜杠，不带末尾斜杠）。只有这一个内置变量；其余内容原样保留。

## 内置知识库

`knowledge/fujiang/` 随插件分发：9 个分类、167 条条目 + 9 个分类 `SKILL.md`，来源与许可见 `knowledge/fujiang/NOTICE.txt` 和各 `LICENSE-*.txt`。

- 入口：先读 `triage/SKILL.md`（工作方法 / 严重度分档 / 报告模板），再读对应分类的 `SKILL.md`。
- 检索脚本：`node "<插件安装目录>/knowledge/fujiang/kb-search.mjs" --port 80 --product php --keyword windows --cve 2024-4577 --severity critical --limit 8`；权重为端口 40 / 产品 30 / CVE 20 / 关键词 20 / 严重度 5。`--list` 列分类，`--json` 输出 JSON。
- 脚本只读本目录的 md，结果给出相对知识库根目录的 `path`，命中后再 Read 正文。

`bundled-fujiang` 的提示词已写明上述流程。

## 验证

```powershell
npm ci
npm run check
npm test
```

测试使用临时目录和测试内的虚构提示词，不读取实际 `agents/` 目录。
