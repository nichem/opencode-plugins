import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"
import { parse } from "jsonc-parser"
import type { Plugin } from "@opencode/plugin/tui"
import { createCommand } from "../src/create-command.ts"
import { QuotaFiles } from "../src/files.ts"
import { QuotaService } from "../src/service.ts"

const pkg = "git+https://github.com/nichem/opencode-plugins.git#fixture::path:plugins/opencode-quota"
const signal = new AbortController().signal
const permit = async () => {}
async function fixture(t: TestContext, entry: unknown) {
  const root = await mkdtemp(join(tmpdir(), "quota-create-test-"))
  t.after(async () => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))
    await rm(root, { recursive: true, force: true })
  })
  const directory = join(root, "quota"), state = join(root, "state"), file = join(root, "opencode.jsonc")
  const original = '{\n  // retain comment\n  "plugins": ["before", ' + JSON.stringify(entry) + ', "after"],\n}'
  await writeFile(file, original)
  const files = new QuotaFiles({ user: [file], project: [] }, { type: "package", target: pkg }, directory, state)
  return { directory, state, file, root, original, files }
}

test("a bare package entry is expanded only after a successful trial and backed up verbatim", async t => {
  const f = await fixture(t, pkg)
  const { revision, previous } = await f.files.inspect("p")
  assert.deepEqual(previous, [])
  const saved = await f.files.install("p", undefined, revision, "// fixture", async candidate => {
    assert.equal(await readFile(candidate, "utf8"), "// fixture")
    assert.equal(await readFile(f.file, "utf8"), f.original)
  }, signal, permit)
  assert.equal(saved, join(f.directory, "p.mjs"))
  assert.ok(isAbsolute(saved))
  assert.deepEqual(await readdir(f.directory), ["p.mjs"])
  const config = await readFile(f.file, "utf8")
  assert.ok(config.includes("// retain comment"))
  assert.deepEqual(parse(config).plugins, ["before", { package: pkg, options: { providers: { p: { script: saved } } } }, "after"])
  const backups = join(f.state, "opencode-quota", "backups")
  const names = await readdir(backups)
  assert.equal(names.length, 1)
  assert.equal(await readFile(join(backups, names[0]), "utf8"), f.original)
})

test("editing UTF-8 BOM JSONC preserves its BOM, comments, CRLF and original backup bytes", async t => {
  const f = await fixture(t, pkg)
  const original = Buffer.from("\uFEFF" + f.original.replaceAll("\n", "\r\n"), "utf8")
  await writeFile(f.file, original)
  const plan = await f.files.inspect("p")
  const saved = await f.files.install("p", undefined, plan.revision, "// fixture", async () => {}, signal, permit)
  const updated = await readFile(f.file, "utf8")
  assert.ok(updated.startsWith("\uFEFF{\r\n  // retain comment\r\n"))
  assert.doesNotMatch(updated, /(?<!\r)\n/)
  assert.equal(parse(updated.slice(1)).plugins[1].options.providers.p.script, saved)
  assert.equal((await f.files.inspect("p", saved)).configured, saved)
  const backups = join(f.state, "opencode-quota", "backups")
  const [backup] = await readdir(backups)
  assert.deepEqual(await readFile(join(backups, backup)), original)
})

test("env paths match the active script, keep confirmation tied to the original expression and preserve other placeholders", async t => {
  const variable = "QUOTA_PATH_" + randomUUID().replaceAll("-", "")
  const placeholder = "{env:" + variable + "}"
  const providers = { p: { script: placeholder }, other: { script: placeholder } }
  const f = await fixture(t, { package: pkg, options: { providers } })
  const old = join(f.root, "old.mjs")
  await writeFile(old, "// old")
  process.env[variable] = old
  t.after(() => { delete process.env[variable] })
  const plan = await f.files.inspect("p", old)
  assert.deepEqual(plan.previous, [placeholder])
  process.env[variable] = join(f.root, "different.mjs")
  await assert.rejects(f.files.install("p", old, plan.revision, "// stale", async () => assert.fail(), signal, permit), /覆盖|已变化/)
  assert.equal(await readFile(f.file, "utf8"), f.original)

  process.env[variable] = f.root
  const template = join(placeholder, "old.mjs")
  await writeFile(f.file, f.original.replace(JSON.stringify(placeholder), () => JSON.stringify(template)))
  await assert.rejects(f.files.install("p", old, plan.revision, "// stale", async () => assert.fail(), signal, permit), /已变化/)
  const confirmed = await f.files.inspect("p", old)
  assert.deepEqual(confirmed.previous, [template])
  const saved = await f.files.install("p", old, confirmed.revision, "// new", async () => {}, signal, permit)
  assert.equal(await readFile(old, "utf8"), "// old")
  assert.deepEqual(parse(await readFile(f.file, "utf8")).plugins[1].options.providers,
    { p: { script: saved }, other: { script: placeholder } })
})

test("confirmed regeneration preserves configured and discovered scripts plus unrelated changes during the trial", async t => {
  const options = { timeoutMs: 5000, providers: { other: { script: "./keep.js" }, p: { script: "./old.js", note: "keep" } } }
  const f = await fixture(t, { package: pkg, options })
  await mkdir(f.directory)
  const old = join(f.directory, "p.js")
  await writeFile(old, "// keep file")
  const plan = await f.files.inspect("p", "./old.js")
  assert.deepEqual(plan.previous, ["./old.js", old])
  const saved = await f.files.install("p", "./old.js", plan.revision, "// version 2", async () => {
    await writeFile(f.file, f.original.replace('"after"', '"user-added", "after"'))
  }, signal, permit)
  assert.equal(dirname(saved), f.directory)
  assert.notEqual(saved, old)
  assert.equal(await readFile(old, "utf8"), "// keep file")
  assert.deepEqual(parse(await readFile(f.file, "utf8")).plugins, ["before", { package: pkg, options: {
    ...options, providers: { ...options.providers, p: { script: saved, note: "keep" } },
  } }, "user-added", "after"])
  await writeFile(f.file, f.original)
  assert.ok((await f.files.inspect("p", "./old.js")).previous.includes(saved))
})

test("failed trials, stale confirmations and concurrent edits leave the other writer's file intact", async t => {
  const f = await fixture(t, pkg)
  const plan = await f.files.inspect("p")
  await assert.rejects(f.files.install("p", undefined, plan.revision, "// fail", async () => {
    throw new Error("failed trial")
  }, signal, permit), /failed trial/)
  assert.deepEqual(await readdir(f.directory), [])
  assert.equal(await readFile(f.file, "utf8"), f.original)
  const old = join(f.directory, "p.mjs")
  await writeFile(old, "// appeared while asking")
  await assert.rejects(f.files.install("p", undefined, plan.revision, "// stale", async () => assert.fail(), signal, permit), /已变化/)
  assert.equal(await readFile(old, "utf8"), "// appeared while asking")
  const next = await f.files.inspect("p")
  const modified = JSON.stringify({ plugins: [{ package: pkg, options: { providers: { p: { script: "changed.js" } } } }] })
  await assert.rejects(f.files.install("p", undefined, next.revision, "// stale", async () => {
    await writeFile(f.file, modified)
  }, signal, permit), /已变化/)
  assert.equal(await readFile(f.file, "utf8"), modified)
  assert.deepEqual(await readdir(f.directory), ["p.mjs"])
})

test("a trial rejects invented quota and hides arbitrary errors from the credential store", async t => {
  const f = await fixture(t, pkg)
  const candidate = join(f.root, "static.mjs")
  await writeFile(candidate, 'export default () => ({ items: [{ label: "balance", value: "42" }] })')
  const config = { timeoutMs: 2000, providers: new Map() }, selection = { providerID: "p", modelID: "m" }
  const service = new QuotaService(config, { resolve: async () => undefined })
  await assert.rejects(service.testCandidate(selection, candidate, signal), /fetch/)
  const broken = new QuotaService(config, { resolve: async () => { throw new Error("private fixture text") } })
  await assert.rejects(broken.testCandidate(selection, candidate, signal), { message: "无法读取当前供应商的连接，请检查 /connect 后重试。" })
})

test("two authoring sessions confirmed against the same revision cannot both install", async t => {
  const f = await fixture(t, pkg)
  const plan = await f.files.inspect("p")
  const bothTesting = Promise.withResolvers<void>()
  let count = 0
  const trial = async () => {
    if (++count === 2) bothTesting.resolve()
    await bothTesting.promise
  }
  const results = await Promise.allSettled(["first", "second"].map(source =>
    f.files.install("p", undefined, plan.revision, source, trial, signal, permit)))
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1)
  const failure = results.find(result => result.status === "rejected")
  assert.match(String(failure?.reason), /已变化/)
  assert.deepEqual(await readdir(f.directory), ["p.mjs"])
  assert.equal(parse(await readFile(f.file, "utf8")).plugins[1].options.providers.p.script, join(f.directory, "p.mjs"))
})

test("slash command binds to the selected model and opens a session only after the requested confirmation", async () => {
  let choice: string | undefined, changeModel = false, previous = ["./old.js"]
  let model = { providerID: "p", modelID: "m", variant: "v" }
  const location = { directory: "fixture-location" }, started: unknown[] = [], notices: string[] = [], navigations: unknown[] = []
  const ctx = {
    ui: { model: { current: () => model }, router: { current: () => ({ type: "session", sessionID: "old" }),
      navigate: (route: unknown) => navigations.push(route) }, toast: { show: ({ message }: { message: string }) => notices.push(message) },
      dialog: { select: async (dialog: { current: string }) => {
        assert.equal(dialog.current, "keep")
        if (changeModel) model = { ...model, modelID: "switched" }
        return choice
      } } },
    data: { session: { sync: async () => {} } },
    client: { session: { get: async () => ({ location }) }, rpc: () => ({
      plan: async (input: unknown, options: unknown) => {
        assert.deepEqual(input, { providerID: model.providerID, modelID: model.modelID })
        assert.deepEqual(options, { location })
        return { previous, revision: "rev" }
      },
      start: async (input: unknown) => { started.push(input); return { sessionID: "new" } },
    }) },
  }
  const run = createCommand(ctx as unknown as Plugin.Context)
  await run() // Esc
  choice = "keep"
  await run()
  assert.equal(started.length, 0)
  choice = "create"
  changeModel = true
  await run()
  assert.equal(started.length, 0)
  assert.match(notices[0], /已变化/)
  changeModel = false
  await run()
  assert.deepEqual(started[0], { providerID: "p", modelID: "switched", variant: "v", revision: "rev", confirmed: true })
  previous = []
  choice = "keep"
  await run()
  assert.deepEqual(started[1], { providerID: "p", modelID: "switched", variant: "v", revision: "rev", confirmed: false })
  assert.deepEqual(navigations, Array(2).fill({ type: "session", sessionID: "new" }))
})
