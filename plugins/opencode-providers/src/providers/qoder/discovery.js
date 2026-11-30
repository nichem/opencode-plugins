import { createHash } from "node:crypto";
import { CONNECTION_PAT } from "./auth.js";
import { fetchModels } from "./models.js";

const CACHE_MAX_AGE = 24 * 60 * 60 * 1000;

function validModels(models) {
    return Array.isArray(models) && models.length > 0 && models.every(model =>
        model && typeof model.id === "string" && model.id.trim()
        && typeof model.name === "string" && model.name.trim()
        && typeof model.reasoning === "boolean" && typeof model.supportsEffort === "boolean"
        && Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0
        && Number.isSafeInteger(model.maxTokens) && model.maxTokens > 0
        && Array.isArray(model.input) && model.input.every(type => ["text", "image"].includes(type))
        && (model.efforts === undefined || Array.isArray(model.efforts) && model.efforts.every(effort => typeof effort === "string"))
        && [model.priceFactor, model.originalPriceFactor].every(value => value === undefined || typeof value === "number" && Number.isFinite(value) && value >= 0));
}

// Schedule after setup returns. Neither credential lookup, storage nor remote
// discovery belongs on the host's sequential plugin activation path.
export function startModelDiscovery({ ctx, id, region, resolveOptions, publish }) {
    const controller = new AbortController();
    const { signal } = controller;
    const refresh = async () => {
        const options = await resolveOptions();
        const pat = options[CONNECTION_PAT];
        if (signal.aborted || !pat) return;
        // Store model metadata only. No PAT, exchanged token or profile is saved.
        const digest = createHash("sha256").update(pat).digest("hex");
        const key = `model-catalog/v1/${region.region}/${encodeURIComponent(id)}/${digest}`;
        const current = async () => !signal.aborted
            && (await resolveOptions())[CONNECTION_PAT] === pat && !signal.aborted;
        let cached;
        try { cached = await ctx.storage.get(key); } catch { /* cache is optional */ }
        if (cached && Number.isFinite(cached.savedAt) && cached.savedAt <= Date.now()
            && Date.now() - cached.savedAt < CACHE_MAX_AGE && validModels(cached.models)
            && await current()) {
            await publish(cached.models);
        }
        if (!await current()) return;
        const models = await fetchModels(options, region, signal);
        if (!models || !validModels(models) || !await current()) return;
        await publish(models);
        if (!await current()) return;
        try {
            await ctx.storage.set(key, JSON.parse(JSON.stringify({ savedAt: Date.now(), models })));
        } catch { /* a cache write failure must not undo a successful refresh */ }
    };
    const timer = setTimeout(() => {
        // Credential/storage errors cannot disable an already registered provider.
        void refresh().catch(() => {});
    }, 0);
    return () => {
        clearTimeout(timer);
        controller.abort();
    };
}
