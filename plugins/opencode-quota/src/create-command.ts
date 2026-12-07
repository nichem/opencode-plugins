import type { Plugin } from "@opencode/plugin/tui"
import { QuotaRPC } from "./rpc.ts"

export function createCommand(ctx: Plugin.Context) {
  let busy = false
  return async () => {
    if (busy) return
    busy = true
    try {
      const model = ctx.ui.model.current()
      if (!model) throw new Error("请先选择需要查询额度的供应商模型。")
      const route = ctx.ui.router.current()
      const session = route.type === "session" ? await ctx.client.session.get({ sessionID: route.sessionID }) : undefined
      const location = session?.location ?? ctx.location ?? ctx.data.location.default()
      const rpc = ctx.client.rpc(QuotaRPC)
      const selection = { providerID: model.providerID, modelID: model.modelID }
      const plan = await rpc.plan(selection, { location })
      if (plan.previous.length) {
        const choice = await ctx.ui.dialog.select({
          title: model.providerID + " 已有额度脚本，是否另写一个？", current: "keep",
          options: [
            { title: "保留现有脚本", value: "keep", description: plan.previous.join("\n") },
            { title: "创建新脚本", value: "create", description: "测试通过后启用新文件，原文件会保留。" },
          ],
        })
        if (choice !== "create") return
      }
      const now = ctx.ui.model.current(), currentRoute = ctx.ui.router.current()
      if (now?.providerID !== model.providerID || now.modelID !== model.modelID || now.variant !== model.variant ||
        currentRoute.type !== route.type || (currentRoute.type === "session" && route.type === "session" && currentRoute.sessionID !== route.sessionID))
        throw new Error("当前会话或模型已变化，请重新运行 /quota-create。")
      const { sessionID } = await rpc.start({ ...selection, revision: plan.revision, confirmed: !!plan.previous.length,
        ...(model.variant ? { variant: model.variant } : {}) }, { location })
      await ctx.data.session.sync(sessionID).catch(() => {})
      ctx.ui.router.navigate({ type: "session", sessionID })
    } catch (error) {
      ctx.ui.toast.show({ variant: "warning", message: error instanceof Error ? error.message : "创建额度脚本失败，请检查服务端额度插件。" })
    } finally { busy = false }
  }
}
