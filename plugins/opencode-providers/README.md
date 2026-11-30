# opencode-providers

个人维护的 OpenCode **2.x** 多供应商插件，目前支持 **Qoder 中国区**和 **Qoder 国际版**。

针对 `@opencode/plugin 2.0.27` 接口适配。使用 Node.js 24+；JavaScript 源码直接加载，无需编译。

## 安装

在 OpenCode **2.x** 使用的 `opencode.json` 或 `opencode.jsonc` 中添加：

```jsonc
{
  "plugins": [
    {
      "package": "git+https://github.com/nichem/opencode-plugins.git#main::path:plugins/opencode-providers",
      "options": {
        "providers": {
          "qoder": {
            "enabled": true,
            "discoverModels": true,
            "setDefault": false
          },
          "qoder-global": { "enabled": true, "discoverModels": true, "setDefault": false }
        }
      }
    }
  ]
}
```

也可以直接在 `plugins` 中填写上述 Git 地址字符串，默认启用两个供应商及模型发现。私有仓库需要本机 Git 访问权限。中国区和国际版的 `setDefault: true` 分别将默认模型设为 `qoder/auto` 和 `qoder-global/auto`；默认不会覆盖你的模型选择。各供应商均可通过 `enabled: false` 单独关闭。

这是服务端插件，不注册到 `cli.json`。更新仓库后执行 `opencode plugin update 'git+https://github.com/nichem/opencode-plugins.git#main::path:plugins/opencode-providers'` 更新安装包。

不要同时启用旧 Qoder 插件和本插件的同名供应商。本插件自身不会改写全局配置，也不兼容 1.x 的插件接口。

Krill 接入已移除，不再注册对应的连接或模型。遗留的 `options.providers.krill` 会被忽略，可自行清理；已有连接凭据不会自动删除。

## Qoder CN 认证

只支持中国区 `pt-` 开头的 Personal Access Token。在 OpenCode 2.x 中运行 `/connect`，选择 **Qoder CN**，输入 PAT。插件只读取 OpenCode 当前连接保存的凭据。

PAT 自动换取临时凭据，并按过期时间缓存。每次请求重新读取当前连接，切换账号后不会继续使用模型实例里缓存的旧 PAT。

内置 `auto` 和 `qmodel_38max`，启动时立即注册，随后在后台加载账号缓存并刷新在线模型。认证和模型列表请求共用 6 秒期限，等待期间不阻塞后续插件、agent 或 MCP 的初始化；失败时保留已加载的缓存或内置模型。首次连接或切换账号后，执行 `opencode reload` 刷新模型列表；`discoverModels: false` 仅使用内置模型，同时关闭模型缓存读取和在线发现。

Qwen3.8-Max 提供 `low`、`medium`、`xhigh`、`none` 思考强度，在线模型以服务端列表为准。目录里标记的零成本表示插件没有定价数据，不代表供应商免费。

## Qoder Global 认证和模型

在 `/connect` 中选择 **Qoder Global**，输入从 [Qoder 国际版账号页面](https://qoder.com/account/integrations) 创建的 `pt-` PAT。凭据只从 OpenCode 当前连接读取，不从插件选项、环境变量或凭据文件回退读取。

国际版的 provider/integration ID 为 `qoder-global`，原中国区仍为 `qoder`，可以同时连接。两边使用独立的连接、认证缓存及模型列表；国际版通过 `openapi.qoder.sh` 认证，通过 `api3.qoder.sh` 发现模型并发送请求，不使用中国区的凭据或地址。切换账号会在下一次请求读取新凭据。

内置 `qoder-global/auto`，启动时立即注册，随后在后台加载账号缓存并发现可用模型及思考档位。读取模型接口的 `chat`（兼容 `models`）分组，并补充 `app` 分组独有的模型；同 ID 优先保留 `chat` 的参数和倍率，不合并 `quest`、`nap` 等任务分组。此补充仅作用于国际版，中国区保持原有行为。认证和模型列表请求共用 6 秒期限，未连接时保留 Auto，刷新失败时保留缓存或 Auto；两个地区的后台发现互不等待。首次连接或切换账号后，执行 `opencode reload` 刷新列表，再用 `/models` 选择模型。`discoverModels: false` 仅使用内置模型，`providerID` 可自定义。

模型缓存使用 OpenCode 的插件存储，按地区、供应商 ID 和账号指纹隔离，有效期 24 小时，仅保存模型能力、上下文、思考档位及倍率，不保存 PAT、临时 token 或用户资料。过期、损坏或读取失败的缓存会跳过。在线刷新成功后替换列表并更新缓存；插件卸载时取消发现请求，刷新途中切换账号时丢弃旧账号结果。已创建的模型实例也会使用刷新后的能力参数。

Auto 沿用上游适配器的 180000 上下文、32768 输出默认值；发现的模型优先采用服务端返回的上下文和能力参数，未提供时使用 200000 上下文、32768 输出默认值。这些默认值不代表服务端公布的规格，零成本标记也不代表免费。

**Qoduck 是否出现取决于国际版接口对当前账号返回的模型列表。** 2026-11-07 实测接口将 `QoDuck`（ID `lmodel`）放在 `app` 分组，倍率为 `0×`、原倍率 `0.5×`；现有 CLI 请求通道的最小文本调用成功。旧版只读取 `chat` 时会漏掉该模型。插件按接口发现，不将 Qoduck 硬编码进保底列表。

[官方活动说明](https://docs.qoder.com/zh/events/qoduck-free)仍注明 Qoder CLI 等产品暂不支持该活动。上述接口倍率和单次调用结果不代表官方承诺第三方 CLI 享有免费额度，也不保证所有账号或后续时段可用；实际可用性和计费以服务端为准。

## Qoder 模型倍率

中国区和国际版都会在发现模型时，一并读取模型列表中的 `price_factor`（当前倍率）和 `original_price_factor`（原倍率），无需额外请求。`/models` 中的模型名称会显示为 `模型名 · 0.5×`；原倍率与当前倍率不同时显示为 `模型名 · 0×（原 0.5×）`。仅装饰显示名称，模型 ID 和请求参数不变。

倍率为最近成功获取的模型列表中的 Credits 消耗参考值，不是美元单价，不填入 OpenCode 的 token 价格字段。启动时可能先显示缓存倍率，后台刷新成功后替换；接口不再返回倍率时会移除旧标注。`0×` 如实展示，但不表示无限免费；缓存可能滞后，实际消耗与活动额度以 Qoder 为准。接口未提供有效当前倍率时不推测，也不会把原倍率当成当前倍率。执行 `opencode reload` 可重新获取；不会在界面中按促销时段自行推算或定时刷新倍率。

## 源码结构

```text
src/index.js                     插件入口和供应商选择
src/providers/qoder/index.js     2.x 注册、认证连接和模型桥接
src/providers/qoder/models.js    模型发现
src/providers/qoder/discovery.js 后台刷新、账号模型缓存及取消
src/providers/qoder/auth.js      PAT 认证和凭据缓存
src/providers/qoder/language-model.js  请求和流式响应
src/providers/qoder/transform.js 消息、图片和工具调用转换
src/providers/qoder/cosy.js      请求签名
src/providers/qoder/encoding.js  请求编码
src/providers/qoder-global/index.js  国际版独立入口，复用 Qoder 协议实现
src/providers/qoder-global/constants.js  国际版接口和保底模型
src/providers/qoder-global/language-model.js  国际版 AI SDK 工厂
```

新增供应商时增加 `src/providers/<name>/`，导出 setup 函数并注册到入口的 `providers` 映射。各供应商使用独立的 provider/integration ID；Qoder 两个地区共享协议实现，但地区参数由各自入口固定。

保留了原 Qoder 实现的思考解析、图片输入、工具调用、取消、认证超时和残缺流检测。2.x 通过 `provider.transform` 注册模型，使用 `aisdk:` 本地模块与 `aisdk.hook("language")` 接入 AI SDK v3 桥接；不使用旧 `catalog` 或 `aisdk.language` 接口。

根目录 `index.js` 是本地目录加载入口。OpenCode 2.0.27 的本地目录解析会查找根目录 `index`/`server`，因此该文件不能仅用 `package.json` 的 `main` 替代。

## 验证

```powershell
npm run check
npm test
```

测试使用模拟网络和虚构 PAT，覆盖 2.x 模型 schema、供应商隔离、账号切换、模型发现、工具约束、流式结束、取消和超时。后台发现测试覆盖慢请求不阻塞启动、缓存恢复和失效、价格更新、卸载取消及旧账号结果丢弃；国际版测试还覆盖同一 PAT 在两区的并发认证与缓存隔离、独立设备标识和凭据回退禁止。测试不会使用真实 PAT 请求 Qoder；真实账号端到端验证仍需在 2.x 中进行。

已在 Windows 的 OpenCode 2.4.3 上验证后台刷新：使用临时配置、数据库、虚构连接和本机 HTTP 服务，认证请求仍在等待时插件已完成激活，响应放行后新模型、上下文和倍率出现在宿主列表中。可重复执行：

```powershell
node scripts/smoke-discovery.mjs "C:/path/to/opencode.exe"
```

已在 Windows 的 `@opencode/cli 2.2.6` 上验证：中国区和国际版同时加载，中国区两个内置模型及国际版 Auto 均可见，两边的生成请求分别到达认证代码并提示连接对应供应商。该验证使用隔离的配置、数据库和凭据目录，没有调用真实 Qoder 接口，也未验证真实国际版账号或 Qoduck 的可用性。可重复执行：

```powershell
node scripts/smoke.mjs "C:/path/to/opencode2.exe"
```

验证数据保留在输出所示的系统临时目录，方便检查日志；不会写入现有 OpenCode 配置。

`QODERCN_DEBUG_BODY` 是原实现保留的调试开关，会把请求和提供者选项写入系统临时目录；日志可能包含凭据和对话内容，不要提交。
