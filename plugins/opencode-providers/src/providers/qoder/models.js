import { CONNECTION_PAT, resolveQoderCredentials } from "./auth.js";
import { buildAuthHeaders } from "./cosy.js";
import { QODER_CN, USER_AGENT } from "./constants.js";

function priceFactor(value) {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
    const factor = Number(value);
    return Number.isFinite(factor) && factor >= 0 ? factor : undefined;
}

export function bundledModels(region = QODER_CN) {
    return structuredClone(region.models);
}

// An unsuccessful refresh is distinct from an empty online catalog: keep a
// previously discovered inventory when authentication or networking fails.
export async function fetchModels(options = {}, region = QODER_CN, signal) {
    const models = new Map(bundledModels(region).map(model => [model.id, model]));
    if (options.discoverModels === false || !options[CONNECTION_PAT])
        return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const requestSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    try {
        requestSignal.throwIfAborted();
        const credentials = await resolveQoderCredentials(options, requestSignal, region);
        const headers = buildAuthHeaders("", region.modelListURL, {
            userID: credentials.userID, authToken: credentials.access,
            name: credentials.name, email: credentials.email, machineID: credentials.machineID,
        });
        const response = await fetch(region.modelListURL, {
            headers: { ...headers, Accept: "application/json", "User-Agent": USER_AGENT },
            signal: requestSignal,
        });
        if (!response.ok) return;
        const data = await response.json();
        if (!Array.isArray(data?.chat) && !Array.isArray(data?.models)
            && !(region.region === "global" && Array.isArray(data?.app))) return;
        const list = [...(Array.isArray(data?.chat) ? data.chat : Array.isArray(data?.models) ? data.models : [])];
        // Global advertises some callable models (including QoDuck) only in app.
        // Keep chat metadata authoritative for shared IDs; task-specific groups
        // such as quest/nap are not general chat model inventories.
        if (region.region === "global" && Array.isArray(data?.app)) {
            const primaryIDs = new Set(list.map(entry => entry?.key));
            list.push(...data.app.filter(entry => !primaryIDs.has(entry?.key)));
        }
        for (const entry of list) {
            if (!entry || typeof entry.key !== "string" || !entry.key.trim()) continue;
            const thinking = entry.thinking_config;
            const efforts = thinking?.enabled?.efforts && typeof thinking.enabled.efforts === "object"
                ? Object.keys(thinking.enabled.efforts) : [];
            if (thinking?.disabled && !efforts.includes("none")) efforts.push("none");
            const bundled = models.get(entry.key);
            models.set(entry.key, {
                id: entry.key,
                name: [entry.display_name, entry.displayName, entry.key].find(value => typeof value === "string" && value.trim()),
                priceFactor: priceFactor(entry.price_factor),
                originalPriceFactor: priceFactor(entry.original_price_factor),
                reasoning: typeof entry.is_reasoning === "boolean" ? entry.is_reasoning : bundled?.reasoning ?? false,
                supportsEffort: efforts.length > 0,
                efforts: thinking ? efforts : bundled?.efforts ?? [],
                input: entry.is_vl ? ["text", "image"] : ["text"],
                contextWindow: Number.isSafeInteger(entry.max_input_tokens) && entry.max_input_tokens > 0
                    ? entry.max_input_tokens : bundled?.contextWindow ?? 200000,
                maxTokens: bundled?.maxTokens ?? 32768,
            });
        }
        requestSignal.throwIfAborted();
        return [...models.values()];
    } catch {
        // The caller keeps its current inventory; never publish a partial refresh.
    } finally {
        clearTimeout(timer);
    }
}

export async function discoverModels(options = {}, region = QODER_CN) {
    return await fetchModels(options, region) ?? bundledModels(region);
}
