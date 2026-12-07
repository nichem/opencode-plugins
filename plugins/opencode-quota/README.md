# OpenCode Quota

OpenCode **2.x** 的右侧额度面板，使用 **2.1.0** 插件 API。始终只显示当前模型所属供应商，切换模型时在原位置更新，同一供应商内切换模型也会重新查询。模型选择来自 TUI 的 `ui.model.current()`，展示通过官方 `sidebar.content` 插槽追加。

默认内置 **OpenCode Go、DeepSeek、智谱 / Z.AI Coding Plan、Kimi For Coding**，其他供应商通过用户的 JavaScript 脚本提供额度。查询只读取连接和额度，不修改供应商、模型请求或 OpenCode 的其他设置。

## 安装

通过本仓库的交互式安装器选择“当前供应商额度侧栏”：

```powershell
npx github:nichem/opencode-plugins
```

也可以将以下地址分别合并到 `opencode.json` / `opencode.jsonc` 和 `cli.json` 的 `plugins` 数组，保留原配置：

```json
{
  "plugins": [
    "git+https://github.com/nichem/opencode-plugins.git#main::path:plugins/opencode-quota"
  ]
}
```

服务端负责凭据和额度查询，终端入口负责显示和监听模型选择，两个入口都需要。执行 `opencode reload` 后重新打开 TUI；额度卡片随 OpenCode 的会话侧栏显示，侧栏关闭或终端宽度不足时不强行更改布局。远程连接时，服务端也必须安装本插件，自定义脚本放在服务端。

终端入口使用仓库内预编译的 `tui.js`，安装时无需本地编译。OpenTUI 会跳过 `node_modules` 中的 TSX 转换，直接分发 `tui.tsx` 会导致 `Cannot find package 'react'` 加载错误；遇到此错误请通过安装器更新额度插件，再重新打开 TUI。

若 `a106134` 版本显示 `NpmInstallFailedError`，请更新额度插件。该版本的 `build` 脚本触发了 Git 依赖的预构建流程；构建命令现已改为 `build:tui`，安装只使用预编译产物。

## 内置 OpenCode Go

通过 `/connect` 连接 OpenCode Go，选择它的模型。新版 OpenCode 可能把 Go 供应商映射到 OpenCode Console 集成；插件优先读取 `opencode-go` 集成中的激活 Key，没有激活的 Go 连接时再回退到当前供应商映射的连接（例如 Console OAuth）。调用固定地址：

```text
GET https://opencode.ai/zen/go/v1/usage
Authorization: Bearer <当前 Go Key 或 Console OAuth access token>
```

同一集成存在多个连接时以激活连接为准。Go Key 和 Console 账号不是同一账号时，优先显示 Go Key 对应账号的额度；切换激活账号后会重新查询。展示 5 小时、每周、每月三个窗口的剩余百分比和重置时间。数据使用服务端返回的使用率，不按模型价格估算金额，不查询网页 Cookie，不读取旧版 `auth.json`、`token.txt` 或环境变量凭据。兼容原版 `rollingUsage/usagePercent/resetInSec` 和新版 `usage.rolling/percent/resetsAt` 数据。

接口参考：[OpenCode 官方路由](https://github.com/anomalyco/opencode/blob/v2.1.0/packages/console/app/src/lib/inference-proxy.ts)、[原始额度 API 实现](https://github.com/anomalyco/opencode/pull/16513/files)。

## 其他内置供应商

通过 `/connect` 保存对应供应商的连接，然后选择该供应商的模型即可，无需配置脚本。精确匹配 OpenCode 的 `providerID`：

| 供应商 | `providerID` | 展示内容 |
| --- | --- | --- |
| DeepSeek | `deepseek` | 分币种显示可用、赠送和充值余额 |
| 智谱 Coding Plan | `zhipuai-coding-plan` | 5 小时、每周等套餐窗口及每月 MCP 额度 |
| Z.AI Coding Plan | `zai-coding-plan` | 国际站的套餐窗口及每月 MCP 额度 |
| Kimi For Coding 国内站 | `kimi-for-coding`、`kimi-code-plan-cn` | 5 小时、每周和接口返回的月度订阅额度 |
| Kimi For Coding 国际站 | `kimi-code-plan-global` | 国际站的对应订阅额度 |

DeepSeek 调用 `GET https://api.deepseek.com/user/balance`，保留接口余额精度，不按充值额推算总额度或绘制比例进度条。[官方余额 API](https://api-docs.deepseek.com/api/get-user-balance/)说明了币种和三种余额字段。

智谱调用 `GET https://open.bigmodel.cn/api/monitor/usage/quota/limit`，Z.AI 使用 `https://api.z.ai` 下的相同路径。按照[官方查询实现](https://github.com/zai-org/zai-coding-plugins/blob/0446d0bb0bc537d97d3ab3664c4b8b9c4a0e1254/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs)使用当前连接的原始 Key 作为 `Authorization`。兼容 `TOKENS_LIMIT`、新版 `CREDIT_LIMIT` 和 `TIME_LIMIT`，按窗口元数据区分周期，优先使用接口百分比；MCP 有总量时显示已用 / 总量。普通 `zhipuai`、`zai` 按量供应商不自动当作 Coding Plan。

Kimi 调用 `GET https://api.kimi.com/coding/v1/usages`，国际站为 `https://api.kimi.ai/coding/v1/usages`。支持 API Key，以及 OpenCode 已保存的 OAuth access token；不读取 Kimi CLI 凭据、不自行刷新 OAuth、不使用网页 Cookie。按照[Kimi 官方当前实现](https://github.com/MoonshotAI/kimi-code/blob/67325c1b25e46b2fc66043bceab059221b719fa9/packages/oauth/src/managed-usage.ts)读取 `usages.limit_5h/limit_7d/limit_month_total/limit_month_code` 的使用比例，并兼容旧版 `usage/limits` 计数格式。两种格式同时提供同一周期的额度时会核对剩余比例，容忍 1 个百分点的舍入差异；重置时间相差超过 1 分钟时视为不同周期。有效数据冲突会显示“同一额度窗口的新旧数据不一致”，保留上次成功数据并提示刷新失败，不发布新的满额度结果。月度窗口只在接口提供时展示，缺失数据不补零；不把订阅百分比解释为请求次数或金额，不查询 Moonshot 开放平台 API 余额。

所有内置请求只发往所选供应商的固定官方地址，禁用重定向，不跨国内 / 国际站重试，也不读取环境变量凭据。读取连接凭据前会检查 OpenCode 当前供应商与模型的有效 `settings.baseURL`；模型的设置覆盖供应商的设置。使用代理、自定义域名、其他地区地址、无法确认默认地址的运行包，或模型任一变体使用非官方地址时，侧栏显示“未配置”并提示配置额度脚本，不读取凭据、不发送内置查询。每次查询重新校验，模型或地址变化不会沿用旧校验结果；用户配置的脚本仍可覆盖内置查询并使用对应连接。

异常响应正文不传入侧栏；字段缺失、格式错误、连接无效和无可用套餐时会显示查询错误。未列出的自定义供应商 ID 仍需配置脚本。

## 自定义供应商脚本

### 用当前模型生成

1. 选择目标供应商的模型，在 TUI 执行 `/quota-create`。如果该供应商已配置脚本，或额度目录中已有该供应商的脚本，弹窗默认选中“保留现有脚本”。选择“创建新脚本”才会启动新的编写会话。
2. AI 会先核对供应商、地区和连接地址，自行查询官方文档、SDK 或 CLI，编写脚本并测试额度接口。资料不足或测试遇到无法自行解决的问题时，AI 会在该会话中向你询问。需要鉴权时由插件使用 OpenCode 已保存的连接。
3. 插件在服务端试运行脚本，检查 `fetch` 请求成功且返回符合下文格式的额度项。通过后将脚本保存到服务端用户的 `~/.config/opencode/quota/`，更新对应服务端插件配置中的 `providers[providerID].script` 为绝对路径，并刷新当前供应商的侧栏。有旧脚本时使用新文件名。取消、测试失败或检测到同一供应商配置冲突时，原配置和原脚本继续保留。

写入前会在 OpenCode 状态目录的 `opencode-quota/backups/` 备份配置。编写会话遵循 OpenCode 的工具权限，执行或写入需要授权时会按当前权限设置提示。

服务端配置使用 UTF-8 BOM 时，备份和写回都保留 BOM。已有脚本也可以通过 OpenCode 的 `{env:QUOTA_SCRIPT_PATH}` 指定。确认另写时，弹窗显示配置中的占位符。新脚本测试通过后，插件只把当前供应商的 `script` 改为新文件的绝对路径。

### 手动配置

仅在**服务端配置**的本插件条目中配置 `providers`，以当前模型的准确 `providerID` 为键。已有供应商的 ID 可从模型列表确认。

```jsonc
{
  "plugins": [
    {
      "package": "git+https://github.com/nichem/opencode-plugins.git#main::path:plugins/opencode-quota",
      "options": {
        "timeoutMs": 10000,
        "providers": {
          "my-provider": {
            "script": "~/.config/opencode/quota/my-provider.mjs"
          }
        }
      }
    }
  ]
}
```

支持 `.mjs`，以及按所在目录模块规则解释的 `.js`。请使用服务端文件系统的绝对路径，或用 `~/` 表示服务端用户主目录。例如 `~/.config/opencode/quota/my-provider.mjs` 可继续使用。对于 `./quota.mjs`、`../quota.mjs`、`scripts/quota.mjs` 等相对路径，插件会在读取凭据前跳过查询。切换到该供应商时，右侧会显示被跳过的路径，并建议修改配置或执行 `/quota-create`。这条规则也适用于覆盖内置供应商的脚本。每次查询重新加载脚本，手动修改后可用 `/quota-refresh` 刷新。

脚本默认导出一个函数，返回对象或返回该对象的 Promise：

```javascript
export default async function quota({ providerID, modelID, credential, signal }) {
  if (credential?.type !== "key") throw new Error("请先连接供应商")
  const response = await fetch("https://api.example.com/account/quota", {
    headers: { Authorization: `Bearer ${credential.key}` },
    signal,
    redirect: "error",
  })
  if (!response.ok) throw new Error("查询失败")
  const data = await response.json()
  return {
    title: "我的供应商",
    items: [
      { label: "余额", value: `$${data.balance}` },
      { label: "月额度", used: data.used, limit: data.limit, unit: "次", resetsAt: data.resetsAt },
    ],
  }
}
```

`credential` 是所选供应商关联 integration 的当前连接凭据，没有已保存的连接时为 `undefined`；Key 使用 `credential.key`，OAuth 使用 `credential.access` 等官方字段。函数也能在不需要认证时忽略它。插件不代替供应商执行登录、刷新账号或切换账号。

返回数据约定：

| 字段 | 说明 |
| --- | --- |
| `title` | 可选的卡片标题，最多 80 字符；省略时使用供应商名 |
| `items` | 1–12 项额度指标 |
| `items[].label` | 必填名称，最多 80 字符 |
| `items[].value` | 可选展示文本，最多 160 字符，例如余额；优先于默认数值文案 |
| `items[].used`、`limit` | 同时提供非负已用量与大于 0 的总量，显示剩余比例进度条 |
| `items[].unit` | 可选单位；`%` 时显示“剩余 N%” |
| `items[].resetsAt` | 可选 ISO 日期时间，建议带时区，例如 `2026-11-01T00:00:00Z` |

每项至少提供 `value` 或 `used/limit`。纯文本指标不显示进度条。剩余比例越少，颜色从绿色变为黄色、红色；超额时进度条最低为 0%。

## 刷新与状态

默认每 60 秒查询当前供应商，也可执行 `/quota-refresh` 或使用命令面板刷新。只改变数值，不轮播其他供应商。终端配置 `cli.json` 中可设置：

```jsonc
{
  "plugins": [
    {
      "package": "git+https://github.com/nichem/opencode-plugins.git#main::path:plugins/opencode-quota",
      "options": { "refreshMs": 60000, "requestTimeoutMs": 15000 }
    }
  ]
}
```

`refreshMs` 支持 10000–3600000，设为 0 关闭定时刷新；模型切换、账号变化和手动刷新仍有效。服务端 `timeoutMs` 支持 1000–60000，默认 10000。终端 `requestTimeoutMs` 独立限制整个 RPC 请求等待时间，支持 1000–120000，默认 15000；如果增大服务端查询超时，应将终端请求超时设得更长，为网络往返留出余量。

网络挂起时，即使底层请求没有响应取消信号，终端也会在请求超时后退出刷新状态、保留上次额度，并允许下一次定时或手动重试。相同卡片的并发刷新会合并；模型、项目、账号变化时立即清空旧数据并取消旧查询，迟到或已经超时的响应不会覆盖新卡片。同一账号刷新失败时保留上次成功数据并标明更新时间。未适配供应商显示“尚未配置额度脚本”，不会假装额度为零。

脚本在独立 Worker 中执行，超时、取消、插件卸载时终止 Worker，避免同步死循环阻塞 OpenCode 主进程。脚本的标准输出和异常原文不会进入插件返回值；TUI 只接收展示数据。**Worker 用于执行与超时管理，不是安全沙箱**：插件与用户 JS 都是本机受信任代码，应只使用可信来源。凭据不会由本插件另存到配置或磁盘。

## 预览与验证

[静态 UI 预览](./docs/preview.html) 使用示例额度，供查看布局，最终字体、颜色和边距跟随 TUI 主题。

```powershell
npm ci
npm run build:tui
npm run check
npm test
npm run check:host
npm run check:install
node scripts/smoke.mjs 'C:/path/to/opencode.exe'
```

修改 `tui.tsx` 后执行 `npm run build:tui`，并将生成的 `tui.js` 一起提交；`npm run check` 会检查产物是否与源码一致。构建仅转换本插件的 JSX，Solid/OpenTUI 仍由宿主运行时提供。不要将命令命名为 `build` 或增加安装生命周期脚本，以免 npm 为 Git 依赖启动预构建。

单元测试使用 Node.js 24+，覆盖内置接口数据、供应商和模型的地址校验、凭据脱敏、超时与取消、模型切换、脚本路径检查、创建确认、JSONC 备份及并发写入。host 检查用 OpenCode 2.1.0 的加载器，从临时 `node_modules` 加载分发的服务端和预编译 TUI 入口。

原生 smoke 已在 OpenCode 2.4.5 验证。它使用临时配置、数据库、离线模型和本地模拟额度接口，检查代理模型拦截、连接读取和 Worker 超时，并从创建会话一路验证到新脚本生效、旧文件保留。供应商真实账号的接口和余额由用户执行 `/quota-create` 时验证。

`check:install` 另用分发文件创建临时 Git 子目录包，通过 OpenCode 2.1.0 的 npm 安装器从空缓存安装，再加载两个入口。它会下载运行依赖，不连接开发目录的 `node_modules`，不修改用户配置。

原生 smoke 可在可执行文件路径后追加本仓库的 GitHub 固定提交安装地址，以验证实际 Git 下载、依赖安装和服务端加载；省略时使用工作区代码。人工供应商和 Key 始终来自临时测试配置。
