import { Model, Plugin, Provider } from "@opencode/plugin"

// Offline authoring model used only by the native smoke test.
export function createMock() {
  return { languageModel: modelId => ({
    specificationVersion: "v3", provider: "quota-fixture", modelId, supportedUrls: {},
    async doStream(options) {
      const toolName = "quota_test_and_save"
      const attempts = options.prompt.flatMap(message => Array.isArray(message.content) ? message.content : [])
        .filter(part => part.type === "tool-call" && part.toolName === toolName).length
      const create = options.tools?.some(tool => tool.name === toolName) && attempts < 2
      // Correct the endpoint after the first trial receives 404.
      const endpoint = attempts ? process.env.QUOTA_FIXTURE_URL : new URL("/unavailable", process.env.QUOTA_FIXTURE_URL).href
      const source = `export default async ({ credential, signal }) => {
        const r = await fetch(${JSON.stringify(endpoint)}, {
          headers: { Authorization: "Bearer " + credential.key }, signal, redirect: "error" });
        if (!r.ok) throw new Error("fixture request failed");
        return { items: [{ label: "fixture balance", value: String((await r.json()).remaining) }] };
      }`
      const parts = [{ type: "stream-start", warnings: [] }, ...(create ? [{
        type: "tool-call", toolName, toolCallId: "quota-fixture-call-" + attempts, input: JSON.stringify({ source }),
      }] : [{ type: "text-start", id: "reply" }, { type: "text-delta", id: "reply", delta: "Fixture done" },
        { type: "text-end", id: "reply" }]), { type: "finish", finishReason: { unified: create ? "tool-calls" : "stop",
        raw: create ? "tool_calls" : "stop" }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } }]
      return { stream: new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(part); controller.close() } }) }
    },
  }) }
}

export default Plugin.define({
  id: "quota-test-provider",
  async setup(ctx) {
    await ctx.integration.transform(editor => {
      editor.update("quota-fixture", integration => { integration.name = "Quota Fixture" })
      editor.method.update({ integrationID: "quota-fixture", method: { type: "key", label: "Fixture Key" } })
    })
    await ctx.provider.transform(editor => editor.add({
      info: { ...Provider.Info.empty(Provider.ID.make("quota-fixture")), name: "Quota Fixture",
        integrationID: "quota-fixture", activation: "enabled", package: `aisdk:${import.meta.url}`,
        settings: { baseURL: process.env.QUOTA_FIXTURE_URL } },
      models: [Model.Info.default(Provider.ID.make("quota-fixture"), Model.ID.make("author"))],
    }))
    const blocked = Provider.ID.make("deepseek")
    await ctx.provider.transform(editor => editor.add({
      info: { ...Provider.Info.empty(blocked), name: "Blocked Quota Fixture", integrationID: "quota-fixture",
        activation: "enabled", package: "@opencode/ai/providers/deepseek",
        settings: { baseURL: "https://quota-proxy.example.invalid/v1" } },
      models: [Model.Info.default(blocked, Model.ID.make("quota-endpoint-fixture"))],
    }))
  },
})
