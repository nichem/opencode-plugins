import { Plugin } from "@opencode/plugin";
import { fileURLToPath } from "node:url";
import { loadAgents, registerAgents, renderAgentPlaceholders } from "./src/load.js";

// Resolve the bundled knowledge directory from the plugin's own install location; the
// npm cache path changes on update, so agent prompts only carry a placeholder.
const knowledgeRoot = fileURLToPath(new URL("./knowledge/fujiang/", import.meta.url))
    .replaceAll("\\", "/")
    .replace(/\/+$/, "");

export default Plugin.define({
    id: "opencode-agents",
    async setup(ctx) {
        // Only the documents bundled with this plugin. Never scan user config.
        const agents = await loadAgents(new URL("./agents/", import.meta.url));
        const rendered = agents.map(agent => renderAgentPlaceholders(agent, { FUJIANG_KB_ROOT: knowledgeRoot }));
        await ctx.agent.transform(editor => registerAgents(editor, rendered));
    },
});
