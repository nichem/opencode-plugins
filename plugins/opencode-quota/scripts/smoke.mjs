import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:net"
import { createServer as httpServer } from "node:http"
import { setTimeout as delay } from "node:timers/promises"

const executable = process.argv[2]
if (!executable) throw new Error("Pass the OpenCode 2.1.x executable path")
const root = await mkdtemp(join(tmpdir(), "opencode-quota-v2-"))
const project = join(root, "project"), config = join(root, "config", "opencode")
for (const directory of [project, config, join(root, "home")]) await mkdir(directory, { recursive: true })
const directory = fileURLToPath(new URL("..", import.meta.url)).replaceAll("\\", "/")
const plugin = process.argv[3] ?? directory
const script = join(root, "quota.mjs")
const source = `export default ({ modelID, credential }) => ({ title: 'Smoke Quota', items: [
  { label: modelID, used: modelID === 'one' ? 18 : 64, limit: 100, unit: '%' },
  { label: 'connection', value: credential?.key ? 'connected' : 'missing' },
  { label: 'redaction', value: credential?.key ?? 'none' }
] })`
await writeFile(script, source)
const configuredScript = "{env:QUOTA_FIXTURE_SCRIPT_PATH}"
const configValue = { permissions: [{ action: "*", resource: "*", effect: "allow" }], plugins: [{ package: plugin, options: { timeoutMs: 1000,
  providers: { "quota-fixture": { script: configuredScript } } } }, `${directory}/tests/mock-provider`] }
await writeFile(join(config, "opencode.json"), "\uFEFF" + JSON.stringify(configValue))
await writeFile(join(project, "opencode.json"), "{}")
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key) && !/^OPENCODE|^QODER/i.test(key)))
Object.assign(env, { XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"),
  XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"), OPENCODE_CONFIG_DIR: config,
  OPENCODE_TEST_HOME: join(root, "home"), OPENCODE_DB: join(root, "smoke.db"), QUOTA_FIXTURE_SCRIPT_PATH: script })
const probe = createServer()
await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve))
const port = probe.address().port
await new Promise(resolve => probe.close(resolve))
let calls = 0, failedTrials = 0
const quotaAPI = httpServer((req, res) => {
  if (req.url === "/unavailable") {
    failedTrials++
    res.writeHead(404).end()
    return
  }
  if (req.url !== "/quota" || req.method !== "GET" || req.headers.authorization !== "Bearer quota-smoke-fake-key-two") {
    res.writeHead(403).end()
    return
  }
  calls++
  res.setHeader("content-type", "application/json")
  res.end(JSON.stringify({ remaining: 37 }))
})
await new Promise(resolve => quotaAPI.listen(0, "127.0.0.1", resolve))
env.QUOTA_FIXTURE_URL = `http://127.0.0.1:${quotaAPI.address().port}/quota`
let logs = ""
function startHost() {
  logs = ""
  const child = spawn(executable, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: project, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  })
  child.stdout.on("data", chunk => { logs += chunk })
  child.stderr.on("data", chunk => { logs += chunk })
  child.on("error", error => { logs += String(error) })
  return child
}
let child = startHost()
async function api(path, body) {
  const url = new URL(path, `http://127.0.0.1:${port}`)
  url.searchParams.set("location[directory]", project)
  const password = /server password (\S+)/.exec(logs)?.[1]
  const response = await fetch(url, { method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(password ? { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) })
  const text = await response.text()
  assert.ok(response.ok, `${path}: HTTP ${response.status}`)
  if (!text) return
  const result = JSON.parse(text)
  return result.output ?? result.data ?? result
}
async function waitForPlugins() {
  let plugins = []
  const startupDeadline = Date.now() + (process.argv[3] ? 300000 : 20000)
  while (Date.now() < startupDeadline) {
    try {
      plugins = await api("/api/plugin")
      if (["opencode-quota", "quota-test-provider"].every(id => plugins.some(plugin => plugin.id === id && plugin.state.status === "active"))) break
    } catch {}
    if (child.exitCode !== null) throw new Error("Isolated OpenCode exited")
    await delay(200)
  }
  for (const id of ["opencode-quota", "quota-test-provider"])
    assert.equal(plugins.find(plugin => plugin.id === id)?.state.status, "active", `${id} did not activate`)
}
try {
  await waitForPlugins()
  const query = modelID => api("/api/rpc/opencode-quota/query", { input: { providerID: "quota-fixture", modelID } })
  await api("/api/integration/quota-fixture/connect/key", { key: "quota-smoke-fake-key-one" })
  const blocked = await api("/api/rpc/opencode-quota/query", {
    input: { providerID: "deepseek", modelID: "quota-endpoint-fixture" },
  })
  assert.equal(blocked.status, "unconfigured")
  assert.match(blocked.message, /额度脚本/)
  const one = await query("one")
  assert.equal(one.status, "ready", JSON.stringify(one))
  assert.equal(one.items[0].used, 18)
  assert.equal(one.items[1].value, "connected")
  assert.equal(one.items[2].value, "[已隐藏]")
  await api("/api/integration/quota-fixture/connect/key", { key: "quota-smoke-fake-key-two" })
  const two = await query("two")
  assert.equal(two.items[0].used, 64)
  assert.equal(two.items[2].value, "[已隐藏]")
  assert.equal((await api("/api/rpc/opencode-quota/query", { input: { providerID: "unsupported-fixture", modelID: "one" } })).status, "unconfigured")
  await writeFile(script, "export default () => { for (;;) {} }")
  const timeout = await query("two")
  assert.equal(timeout.status, "error")
  assert.equal(timeout.message, "额度查询超时")
  await writeFile(script, source)
  assert.equal((await query("one")).status, "ready")
  console.log("PASS: native OpenCode loaded the plugin, blocked built-in queries for a proxy model, resolved saved fixture credentials, queried scripts for two models, redacted secrets, and recovered after worker timeout")
  const selected = { providerID: "quota-fixture", modelID: "author" }
  const rpc = (method, input) => api("/api/rpc/opencode-quota/" + method, { input })
  const plan = await rpc("plan", selected)
  assert.deepEqual(plan.previous, [configuredScript])
  await assert.rejects(rpc("start", { ...selected, revision: plan.revision, confirmed: false }))
  const { sessionID } = await rpc("start", { ...selected, revision: plan.revision, confirmed: true })
  assert.ok(sessionID)
  let saved
  for (let i = 0; i < 150; i++) {
    const updated = await readFile(join(config, "opencode.json"), "utf8")
    assert.ok(updated.startsWith("\uFEFF"), "Configuration lost its UTF-8 BOM")
    saved = JSON.parse(updated.slice(1)).plugins[0].options.providers["quota-fixture"].script
    if (saved !== configuredScript) break
    await delay(100)
  }
  assert.notEqual(saved, configuredScript, "Authoring model did not activate a new script")
  assert.equal(dirname(saved), join(root, "home", ".config", "opencode", "quota"))
  assert.equal(await readFile(script, "utf8"), source)
  assert.equal(failedTrials, 1)
  assert.equal(calls, 1)
  assert.equal((await query("author")).items[0].value, "37")
  assert.equal(calls, 2)
  console.log("PASS: /quota-create confirmed the existing script, retried a failed quota endpoint with the offline model and enabled the tested script while preserving the original")
  const stopped = once(child, "exit")
  child.kill("SIGKILL")
  await stopped
  delete env.QUOTA_FIXTURE_SCRIPT_PATH
  child = startHost()
  await waitForPlugins()
  assert.equal((await query("author")).items[0].value, "37")
  console.log("PASS: restarted host loaded the saved absolute path from the BOM configuration with the original environment variable unset")
} catch (error) {
  await writeFile(join(root, "server.log"), logs.replace(/server password \S+/g, "server password [REDACTED]"))
  throw error
} finally {
  child.kill("SIGKILL")
  await new Promise(resolve => quotaAPI.close(resolve))
  console.log(`Isolated smoke data: ${root}`)
}
