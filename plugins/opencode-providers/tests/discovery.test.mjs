import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import os from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import plugin from "../src/index.js";
import { setupQoder } from "../src/providers/qoder/index.js";
import { QODER_GLOBAL } from "../src/providers/qoder-global/constants.js";
import { providerState, waitFor } from "./provider-host.mjs";

const temporaryBase = os.tmpdir();
const temporaryHome = mkdtempSync(join(temporaryBase, "opencode-provider-discovery-"));
let homeMock;
before(() => {
    homeMock = mock.method(os, "homedir", () => temporaryHome);
    syncBuiltinESMExports();
});
after(() => {
    homeMock.mock.restore();
    syncBuiltinESMExports();
    assert.ok(temporaryHome.startsWith(join(temporaryBase, "opencode-provider-discovery-")));
    rmSync(temporaryHome, { recursive: true, force: true });
});

function host(keys, cache = new Map()) {
    const records = [], hooks = [];
    const ctx = {
        options: {},
        ...providerState(records, cache),
        integration: {
            async transform(fn) { fn({ update() {}, method: { update() {} } }); },
            connection: {
                async active(id) { return keys[id] ? { type: "credential", id } : undefined; },
                async resolve(connection) { return { type: "key", key: keys[connection.id] }; },
            },
        },
        aisdk: { async hook(name, run) { hooks.push(run); } },
        model: { async transform() {} },
    };
    return { ctx, records, hooks, cache };
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function mockNetwork(t, catalog) {
    t.mock.method(globalThis, "fetch", async (url, init) => {
        if (url.endsWith("/exchange")) return Response.json({ token: "fixture-job", expires_in: 3600 });
        if (url.endsWith("/userinfo")) return Response.json({ id: "fixture-user" });
        return catalog(url, init);
    });
}

test("startup finishes while both regions discover in the background; cleanup aborts them", { timeout: 3000 }, async t => {
    const signals = [];
    t.mock.method(globalThis, "fetch", async (_, { signal }) => {
        signals.push(signal);
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    const h = host({ qoder: "pt-background-cn", "qoder-global": "pt-background-global" });
    const stop = await plugin.setup(h.ctx);
    t.after(stop);
    assert.deepEqual(h.records.map(p => p.info.id), ["qoder", "qoder-global"]);
    assert.deepEqual(h.records.map(p => p.models.map(m => m.id)), [["auto", "qmodel_38max"], ["auto"]]);
    await waitFor(() => signals.length === 2);
    assert.ok(signals.every(signal => !signal.aborted), "Neither region waits for the other's timeout");
    stop();
    await waitFor(() => signals.every(signal => signal.aborted));
    assert.equal(h.cache.size, 0);
});

test("slow credential lookup cannot hold setup or publish after cleanup", async t => {
    const gate = deferred();
    const h = host({ qoder: "pt-delayed-lookup" });
    h.ctx.integration.connection.active = () => gate.promise;
    t.mock.method(globalThis, "fetch", () => assert.fail("Disposed discovery must not fetch"));
    const stop = await setupQoder(h.ctx);
    await delay(5);
    stop();
    gate.resolve({ type: "credential", id: "qoder" });
    await delay(10);
    assert.deepEqual(h.records[0].models.map(m => m.id), ["auto", "qmodel_38max"]);
});

test("cached models appear before network completes and refresh updates existing model instances", async t => {
    const cache = new Map();
    const keys = { "qoder-global": "pt-background-cached" };
    mockNetwork(t, async () => Response.json({ chat: [
        { key: "auto", is_reasoning: false, price_factor: 0.5 },
        { key: "fixture-old", display_name: "Old model" },
    ] }));
    const first = host(keys, cache);
    const stopFirst = await setupQoder(first.ctx, {}, QODER_GLOBAL);
    t.after(stopFirst);
    await waitFor(() => cache.size === 1);
    stopFirst();
    assert.ok(!JSON.stringify([...cache]).includes(keys["qoder-global"]));
    assert.ok(!JSON.stringify([...cache]).includes("fixture-job"));

    const gate = deferred();
    mockNetwork(t, async () => gate.promise);
    const second = host(keys, cache);
    t.after(await setupQoder(second.ctx, {}, QODER_GLOBAL));
    const event = { model: second.records[0].models[0], options: { fetch: async () => new Response("data: [DONE]\n\n") } };
    await second.hooks[0](event);
    await waitFor(() => second.records[0].models.some(m => m.id === "fixture-old"));
    assert.match(second.records[0].models[0].name, /0.5×/);
    const before = await event.language.doStream({ prompt: [] });
    assert.equal(before.request.body.model_config.is_reasoning, false);
    await Array.fromAsync(before.stream);

    gate.resolve(Response.json({ chat: [
        { key: "auto", is_reasoning: true, thinking_config: { enabled: { efforts: { high: {} } } } },
        { key: "fixture-new", display_name: "New model", max_input_tokens: 123456 },
    ] }));
    await waitFor(() => second.records[0].models.some(m => m.id === "fixture-new"));
    assert.equal(second.records[0].models.some(m => m.id === "fixture-old"), false);
    assert.equal(second.records[0].models[0].name.includes("×"), false, "Removed prices do not linger");
    const after = await event.language.doStream({ prompt: [], providerOptions: { "qoder-global": { reasoningEffort: "high" } } });
    assert.equal(after.request.body.model_config.is_reasoning, true);
    assert.equal(after.request.body.parameters.reasoning_effort, "high");
    await Array.fromAsync(after.stream);
});

test("network failure retains cached models; disabled discovery and other accounts cannot reuse them", async t => {
    const cache = new Map(), keys = { "qoder-global": "pt-background-isolation" };
    mockNetwork(t, async () => Response.json({ chat: [{ key: "fixture-private" }] }));
    const seed = host(keys, cache);
    const stopSeed = await setupQoder(seed.ctx, {}, QODER_GLOBAL);
    t.after(stopSeed);
    await waitFor(() => cache.size === 1);
    stopSeed();
    const saved = JSON.stringify([...cache]);
    let calls = 0;
    mockNetwork(t, async () => { calls++; return new Response("unavailable", { status: 503 }); });
    const cached = host(keys, cache);
    t.after(await setupQoder(cached.ctx, {}, QODER_GLOBAL));
    await waitFor(() => calls === 1);
    await delay(15);
    assert.ok(cached.records[0].models.some(m => m.id === "fixture-private"));
    assert.equal(JSON.stringify([...cache]), saved);
    const other = host({ "qoder-global": "pt-background-other" }, cache);
    t.after(await setupQoder(other.ctx, {}, QODER_GLOBAL));
    await waitFor(() => calls === 2);
    assert.deepEqual(other.records[0].models.map(m => m.id), ["auto"]);
    const disabled = host(keys, cache);
    assert.equal(await setupQoder(disabled.ctx, { discoverModels: false }, QODER_GLOBAL), undefined);
    assert.deepEqual(disabled.records[0].models.map(m => m.id), ["auto"]);
    assert.equal(calls, 2);
});

test("switching accounts or unloading during discovery discards the late result", async t => {
    for (const dispose of [false, true]) {
        const gate = deferred();
        let requested = false;
        mockNetwork(t, async () => { requested = true; return gate.promise; });
        const keys = { "qoder-global": `pt-background-race-${dispose}` };
        const h = host(keys);
        const stop = await setupQoder(h.ctx, {}, QODER_GLOBAL);
        t.after(stop);
        await waitFor(() => requested);
        if (dispose) stop();
        else keys["qoder-global"] = "pt-background-switched";
        gate.resolve(Response.json({ chat: [{ key: "fixture-late" }] }));
        await delay(20);
        assert.deepEqual(h.records[0].models.map(m => m.id), ["auto"]);
        assert.equal(h.cache.size, 0);
    }
});

test("expired or invalid cached metadata never prevents online refresh", async t => {
    for (const invalid of [false, true]) {
        const h = host({ "qoder-global": `pt-background-invalid-${invalid}` });
        h.ctx.storage.get = async () => ({ savedAt: Date.now() - (invalid ? 0 : 25 * 3600000),
            models: invalid ? [{ id: "broken" }] : [{ ...QODER_GLOBAL.models[0], id: "fixture-expired" }] });
        const gate = deferred();
        let requested = false;
        mockNetwork(t, async () => { requested = true; return gate.promise; });
        t.after(await setupQoder(h.ctx, {}, QODER_GLOBAL));
        await waitFor(() => requested);
        assert.deepEqual(h.records[0].models.map(m => m.id), ["auto"]);
        gate.resolve(Response.json({ chat: [{ key: "fixture-recovered" }] }));
        await waitFor(() => h.records[0].models.some(m => m.id === "fixture-recovered"));
    }
});
