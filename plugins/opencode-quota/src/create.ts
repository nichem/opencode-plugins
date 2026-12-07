import type { Plugin } from "@opencode/plugin"
import * as Tool from "@opencode/plugin/promise/tool"
import { dirname, relative, isAbsolute } from "node:path"
import { Schema } from "effect"
import { configFiles, QuotaFiles } from "./files.ts"
import { object, QuotaError, type Selection } from "./data.ts"
import type { Options } from "./options.ts"
import type { QuotaService } from "./service.ts"

const toolName = "quota_test_and_save"
const taskKey = (id: string) => "create/" + id
type Task = Selection & { revision: string; directory: string; workspaceID: string; origin?: string }

function task(value: unknown): value is Task {
  return object(value) && ["providerID", "modelID", "revision", "directory", "workspaceID"].every(key => typeof value[key] === "string")
}

function researchPrompt(selection: Selection, name: string, origin: string | undefined) {
  return [
    "请为我当前使用的 OpenCode 供应商编写并测试一个真实的额度查询脚本。",
    JSON.stringify({ providerID: selection.providerID, modelID: selection.modelID, name, origin }),
    "先主动使用可用的网络搜索、网页读取工具查找供应商官方文档、SDK 或官方 CLI 源码，核对当前地区和连接地址。确认只读额度接口、鉴权方式、字段单位和重置时间，最终回复附来源。",
    "编写独立 JavaScript ES 模块，default 导出 async ({ providerID, modelID, credential, signal }) => ...。使用 fetch 调用已核实属于该供应商和当前连接的接口，传入 signal，禁止重定向。只做读取额度所需的请求。",
    "credential.type 为 key 时使用 credential.key；OAuth 使用 credential.access。凭据由插件传入，勿读取配置或凭据文件、环境变量，勿打印或索要密钥。不要下载并执行第三方代码。",
    "返回 { title?, items: [{ label, value?, used?, limit?, unit?, resetsAt? }] }，1 至 12 项。value 是展示字符串，或同时给出非负 used 和正数 limit。resetsAt 用 ISO 时间。校验响应和必需字段，异常要抛错，不用示例或零值代替真实额度。",
    "将完整源码交给 quota_test_and_save。该工具用当前连接试运行、校验返回格式，通过后自动另存脚本并更新配置。不要用文件或 shell 工具另行安装。测试失败时先自行核对资料和修正；无可靠资料、连接不可用或问题无法解决时，再说明已查内容并向用户询问。成功后告知保存路径。",
  ].join("\n\n")
}

export class QuotaCreation {
  private running = new Set<string>()
  private ctx: Plugin.Context
  private options: Options
  private service: QuotaService
  constructor(ctx: Plugin.Context, options: Options, service: QuotaService) {
    this.ctx = ctx
    this.options = options
    this.service = service
  }

  private async files() {
    const { data } = await this.ctx.plugin.list()
    const source = data.find(plugin => plugin.id === "opencode-quota")?.source
    if (source?.type !== "local" && source?.type !== "package") throw new Error("无法识别额度插件的安装来源。")
    return new QuotaFiles(configFiles(this.ctx.location.directory, this.ctx.location.project.directory), source)
  }

  async plan(selection: Selection) {
    const files = await this.files()
    const { previous, revision } = await files.inspect(selection.providerID, this.options.providers.get(selection.providerID))
    return { previous, revision }
  }

  async start(input: Selection & { revision: string; confirmed: boolean; variant?: string }) {
    const { providerID, modelID, revision, variant } = input
    const plan = await this.plan(input)
    if (revision !== plan.revision || (plan.previous.length && !input.confirmed))
      throw new QuotaError("已有脚本或配置已变化，请重新运行 /quota-create 确认。")
    const [{ data: provider }, { data: models }] = await Promise.all([
      this.ctx.provider.get({ providerID }), this.ctx.model.list(),
    ])
    const model = models.find(item => item.providerID === providerID && item.id === modelID)
    if (!model) throw new QuotaError("所选供应商或模型已变化，请重新选择。")
    const url = model.variants?.find(item => item.id === variant)?.settings?.baseURL ?? model.settings?.baseURL ?? provider.settings?.baseURL
    let origin
    if (typeof url === "string") {
      try { const parsed = new URL(url); if (["https:", "http:"].includes(parsed.protocol)) origin = parsed.origin } catch {}
    }
    const session = await this.ctx.session.create({ title: "编写额度脚本 · " + providerID, location: this.ctx.location,
      model: { providerID, id: modelID, ...(variant ? { variant } : {}) } })
    const key = taskKey(session.id)
    try {
      await this.ctx.storage.set(key, { providerID, modelID, revision, ...(origin ? { origin } : {}), directory: this.ctx.location.directory,
        workspaceID: this.ctx.location.workspaceID ?? "" })
      await this.ctx.session.prompt({ sessionID: session.id, text: researchPrompt(input, provider.name, origin), resume: true })
    } catch (error) {
      await this.ctx.storage.remove(key).catch(() => {})
      await this.ctx.session.remove({ sessionID: session.id }).catch(() => {})
      throw error
    }
    return { sessionID: session.id }
  }

  private async forSession(id: string) {
    const value = await this.ctx.storage.get(taskKey(id))
    if (task(value) && value.directory === this.ctx.location.directory && value.workspaceID === (this.ctx.location.workspaceID ?? "")) return value
  }

  async filter(event: { sessionID: string; tools: Record<string, unknown> }) {
    if (event.tools[toolName] && !await this.forSession(event.sessionID).catch(() => undefined)) delete event.tools[toolName]
  }

  registerTool(installed: (providerID: string) => Promise<void>) {
    return this.ctx.tool.transform(editor => editor.add({
      name: toolName, description: "仅用于 /quota-create 创建的会话。用当前供应商连接测试新额度脚本，通过后保存。",
      input: Schema.Struct({ source: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100000)) }),
      options: { codemode: false },
      execute: async ({ source }, context) => {
        const id = context.sessionID, job = await this.forSession(id)
        if (!job || this.running.has(id)) throw new Tool.Error({ message: "当前会话没有可执行的额度脚本创建任务。" })
        this.running.add(id)
        try {
          const files = await this.files()
          const previous = this.options.providers.get(job.providerID)
          const permit = (action: string, resources: string[], metadata: Record<string, unknown> = {}) => this.ctx.permission.assert({
            sessionID: id, agent: context.agent, action, resources, metadata,
            source: { type: "tool", messageID: context.messageID, id: context.id },
          })
          const authorize = async (target: string, file: string) => {
            const resources = [target, file].map(path => {
              const local = relative(this.ctx.location.directory, path)
              return (!isAbsolute(local) && !/^\.\.(?:[/\\]|$)/.test(local) ? local : path).replaceAll("\\", "/")
            })
            const outside = resources.filter(isAbsolute).map(path => dirname(path).replaceAll("\\", "/") + "/*")
            if (outside.length) await permit("external_directory", [...new Set(outside)])
            await permit("edit", resources)
            await permit("shell", ["node " + JSON.stringify(target)], { providerID: job.providerID, source })
          }
          const target = await files.install(job.providerID, previous, job.revision, source,
            candidate => this.service.testCandidate(job, candidate, context.signal, job.origin), context.signal, authorize)
          this.options.providers.set(job.providerID, target)
          // The changed revision prevents another install even if task cleanup fails after the commit.
          await this.ctx.storage.remove(taskKey(id)).catch(() => {})
          await installed(job.providerID).catch(() => {})
          return { content: "额度接口查询及返回格式验证通过，已保存并启用：" + target }
        } catch (error) {
          if (error instanceof QuotaError) throw new Tool.Error({ message: error.message })
          throw error
        } finally { this.running.delete(id) }
      },
    }))
  }
}
