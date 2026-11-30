// Usage: node scripts/smoke-discovery.mjs /absolute/path/to/opencode.exe
// Real host, temporary home/config/database, fictional PAT and local HTTP only.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const executable = process.argv[2];
if (!executable) throw new Error("Pass the path to an OpenCode 2.x executable");
const root = mkdtempSync(join(tmpdir(), "opencode-discovery-smoke-"));
for (const dir of ["home", "config", "project", "fixture"]) mkdirSync(join(root, dir));
let pending, disconnected = false;
const upstream = createServer((request, response) => {
    request.resume();
    response.setHeader("content-type", "application/json");
    if (request.url === "/exchange") {
        pending = response;
        response.on("close", () => { if (!response.writableEnded) disconnected = true; });
        return;
    }
    response.end(JSON.stringify(request.url === "/userinfo" ? { id: "fixture-user" } : { chat: [
        { key: "fixture-discovered", display_name: "Discovered fixture", price_factor: 0.5, max_input_tokens: 123456 },
    ] }));
});
await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${upstream.address().port}`;
writeFileSync(join(root, "fixture", "package.json"), JSON.stringify({ name: "fixture-qoder-discovery", type: "module", main: "index.js" }));
writeFileSync(join(root, "fixture", "index.js"), `
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { setupQoder } from ${JSON.stringify(new URL("../src/providers/qoder/index.js", import.meta.url).href)};
import { QODER_GLOBAL } from ${JSON.stringify(new URL("../src/providers/qoder-global/constants.js", import.meta.url).href)};
os.homedir = () => ${JSON.stringify(join(root, "home"))};
syncBuiltinESMExports();
export default {
    id: "fixture-qoder-discovery",
    setup(ctx) {
        return setupQoder({ ...ctx, integration: { ...ctx.integration, connection: {
            active: async () => ({ type: "credential", id: "fixture-connection" }),
            resolve: async () => ({ type: "key", key: "pt-smoke-fixture-only" }),
        } } }, {}, { ...QODER_GLOBAL, id: "qoder-fixture", exchangeURL: ${JSON.stringify(origin + "/exchange")},
            userInfoURL: ${JSON.stringify(origin + "/userinfo")}, modelListURL: ${JSON.stringify(origin + "/models")} });
    },
};
`);
writeFileSync(join(root, "config", "opencode.json"), JSON.stringify({ plugins: [join(root, "fixture").replaceAll("\\", "/")] }));
const password = randomBytes(32).toString("hex");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key) && !/^OPENCODE|^QODER|^OTEL/i.test(key)));
Object.assign(env, {
    XDG_CONFIG_HOME: join(root, "config-root"), XDG_DATA_HOME: join(root, "data"),
    XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"),
    OPENCODE_CONFIG_DIR: join(root, "config"), OPENCODE_TEST_HOME: join(root, "home"),
    OPENCODE_DB: join(root, "smoke.db"), OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_PASSWORD: password, OPENCODE_SERVER_PASSWORD: password,
});
const child = spawn(executable, ["serve", "--stdio", "--port", "0", "--hostname", "127.0.0.1"], {
    cwd: join(root, "project"), env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
});
let base, output = "", stderr = "", exitCode;
child.stdout.on("data", data => {
    output += data;
    for (const line of output.split(/\r?\n/)) { try { base ??= JSON.parse(line).url; } catch {} }
});
child.stderr.on("data", data => { stderr += data; });
const exited = new Promise(resolve => child.once("exit", code => { exitCode = code; resolve(); }));
const headers = { authorization: "Basic " + Buffer.from(`opencode:${password}`).toString("base64") };
async function poll(fn) {
    const started = Date.now();
    while (Date.now() - started < 15000) {
        const result = await fn();
        if (result) return result;
        if (exitCode !== undefined) throw new Error(`Server exited: ${exitCode}`);
        await delay(40);
    }
    throw new Error("Timed out waiting for the isolated host");
}
async function get(endpoint) {
    const response = await fetch(new URL(endpoint, base), { headers, signal: AbortSignal.timeout(10000) });
    assert.equal(response.status, 200);
    const result = await response.json();
    return result.data ?? result;
}
try {
    await poll(() => base);
    const started = performance.now();
    await poll(async () => (await get("/api/plugin")).some(p => p.id === "fixture-qoder-discovery" && p.state.status === "active"));
    const setupMs = Math.round(performance.now() - started);
    await poll(() => pending);
    assert.equal(disconnected, false, "Setup must complete before the discovery timeout");
    const initial = (await get("/api/model")).filter(m => m.providerID === "qoder-fixture");
    assert.deepEqual(initial.map(m => m.id), ["auto"]);
    pending.end(JSON.stringify({ token: "fixture-job", expires_in: 3600 }));
    const models = await poll(async () => {
        const models = (await get("/api/model")).filter(m => m.providerID === "qoder-fixture");
        return models.some(m => m.id === "fixture-discovered") && models;
    });
    const live = models.find(m => m.id === "fixture-discovered");
    assert.equal(live.limit.context, 123456);
    assert.equal(live.name, "Discovered fixture · 0.5×");
    console.log(`Provider active in ${setupMs} ms while discovery was still pending; background models and prices then appeared in the real host.`);
} finally {
    child.stdin.end();
    await Promise.race([exited, delay(8000, undefined, { ref: false })]);
    if (exitCode === undefined) {
        const kill = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        await new Promise(resolve => kill.once("exit", resolve));
        await exited;
    }
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
    writeFileSync(join(root, "stderr.log"), stderr);
    console.log(`Isolated verification data: ${root}`);
}
