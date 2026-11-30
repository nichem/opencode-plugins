import { Plugin } from "@opencode/plugin";
import { setupQoder } from "./providers/qoder/index.js";
import { setupQoderGlobal } from "./providers/qoder-global/index.js";

// Each provider owns its authentication, model discovery and transport.
const providers = new Map([["qoder", setupQoder], ["qoder-global", setupQoderGlobal]]);

export default Plugin.define({
    id: "opencode-providers",
    async setup(ctx) {
        const options = ctx.options.providers ?? {};
        if (typeof options !== "object" || options === null || Array.isArray(options))
            throw new Error("opencode-providers: providers must be an object");
        for (const name of Object.keys(options)) {
            // Ignore removed provider options so existing Qoder installations still load.
            if (name === "krill") continue;
            if (!providers.has(name))
                throw new Error(`opencode-providers: unknown provider '${name}'`);
        }
        const cleanups = [];
        const cleanup = () => { for (const stop of cleanups.toReversed()) stop(); };
        try {
            for (const [name, setup] of providers) {
                const config = options[name] ?? {};
                if (config === null || typeof config !== "object" || Array.isArray(config))
                    throw new Error(`opencode-providers: providers.${name} must be an object`);
                if (config.enabled === false) continue;
                const stop = await setup(ctx, config);
                if (stop) cleanups.push(stop);
            }
        } catch (error) {
            cleanup();
            throw error;
        }
        return cleanup;
    },
});
