import { Plugin } from "@opencode/plugin"
import { QuotaCreation } from "./src/create.ts"
import { QuotaError } from "./src/data.ts"
import { allowsBuiltin, QuotaEndpointError } from "./src/builtins.ts"
import { resolveConnection } from "./src/connection.ts"
import { options } from "./src/options.ts"
import { QuotaRPC } from "./src/rpc.ts"
import { QuotaService } from "./src/service.ts"

export default Plugin.define({
  id: "opencode-quota",
  async setup(ctx) {
    const config = options(ctx.options)
    const service = new QuotaService(config, {
      async resolve(providerID, modelID) {
        const { data: provider } = await ctx.provider.get({ providerID })
        if (modelID !== undefined) {
          const { data: models } = await ctx.model.list()
          const model = models.find(item => item.providerID === providerID && item.id === modelID)
          if (!model || !allowsBuiltin(providerID, provider, model)) throw new QuotaEndpointError()
        }
        return resolveConnection(providerID, provider.integrationID, ctx.integration.connection)
      },
    })
    const creation = new QuotaCreation(ctx, config, service)
    const registrations: { dispose(): Promise<void> }[] = []
    const close = async () => {
      service.close()
      for (const registration of registrations.reverse()) await registration.dispose()
    }
    try {
      const registration = await ctx.rpc.register(QuotaRPC, {
        query: (input, context) => service.query(input, context.signal),
        plan: (input, context) => creation.plan(input).catch(error => context.error("quota_create",
          error instanceof QuotaError ? error.message : "无法检查额度脚本，请检查插件的服务端配置和目录权限。", {})),
        start: (input, context) => creation.start(input).catch(error => context.error("quota_create",
          error instanceof QuotaError ? error.message : "无法启动额度脚本会话，请检查模型连接和服务端配置。", {})),
      })
      registrations.push(registration)
      registrations.push(await creation.registerTool(providerID => registration.events.emit("installed", { providerID })))
      for (const hook of ["context", "generate", "compaction"] as const)
        registrations.push(await ctx.session.hook(hook, event => creation.filter(event)))
      return close
    } catch (error) {
      await close()
      throw error
    }
  },
})
