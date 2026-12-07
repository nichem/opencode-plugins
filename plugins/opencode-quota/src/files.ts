import { createHash, randomUUID } from "node:crypto"
import { chmod, copyFile, mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises"
import { constants } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Flock } from "@opencode/util/flock"
import { Path } from "@opencode/util/global"
import { parse, modify, applyEdits, type ParseError } from "jsonc-parser"
import { object, QuotaError } from "./data.ts"

const digest = (value: string) => createHash("sha256").update(value).digest("hex")
const conflict = () => new QuotaError("额度脚本或配置已变化，请重新运行 /quota-create 确认。")

function filename(providerID: string) {
  const portable = /^[a-z0-9][a-z0-9._-]{0,95}$/i.test(providerID)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(providerID)
  return (portable ? providerID : "provider-" + digest(providerID).slice(0, 20)) + ".mjs"
}

export type PluginSource = { type: "package"; target: string } | { type: "local"; path: string }
function matches(value: unknown, file: string, source: PluginSource) {
  if (typeof value !== "string") return false
  if (source.type === "package") return value === source.target
  if (!(isAbsolute(value) || value.startsWith(".") || value.startsWith("file:"))) return false
  const path = resolve(dirname(file), value.startsWith("file:") ? fileURLToPath(value) : value)
  const same = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b
  return same(path, resolve(source.path)) || same(join(path, "index.ts"), resolve(source.path))
}

function entryIn(original: string, file: string, source: PluginSource, id: string) {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : ""
  const content = original.slice(bom.length)
  const errors: ParseError[] = []
  const doc = parse(content, errors, { allowTrailingComma: true })
  if (errors.length || !object(doc)) throw new QuotaError("无法解析额度插件配置文件：" + file)
  if (!Array.isArray(doc.plugins)) return
  const indices = doc.plugins.flatMap((entry: unknown, i: number) =>
    matches(object(entry) ? entry.package : entry, file, source) ? [i] : [])
  if (!indices.length) return
  if (indices.length > 1) throw new QuotaError("同一文件含有重复额度插件条目，请先合并：" + file)
  const index = indices[0], entry = doc.plugins[index]
  const script = typeof entry === "string" ? undefined : entry.options?.providers?.[id]?.script
  return { file, index, entry, bom, content, script: typeof script === "string" ? script : undefined }
}

function matchesScript(configured: string | undefined, effective: string) {
  return configured === effective ||
    configured?.replace(/\{env:([^}]+)\}/g, (_, name: string) => process.env[name] ?? "") === effective
}

// Prefer the existing global installation. A project-only installation uses the file that configured it.
export function configFiles(directory: string, projectRoot: string) {
  const names = (dir: string) => ["opencode.jsonc", "opencode.json"].map(name => join(dir, name))
  const parents = []
  const within = relative(projectRoot, directory)
  const boundary = resolve(isAbsolute(within) || /^\.\.(?:[/\\]|$)/.test(within) ? directory : projectRoot)
  for (let dir = resolve(directory); ; dir = dirname(dir)) {
    parents.push(dir)
    if (!relative(dir, boundary) || dir === dirname(dir)) break
  }
  const user = [...(process.env.OPENCODE_CONFIG ? [resolve(process.env.OPENCODE_CONFIG)] : []),
    ...(process.env.OPENCODE_CONFIG_DIR ? names(resolve(process.env.OPENCODE_CONFIG_DIR)) : []), ...names(Path.config)]
  return { user, project: [...parents.flatMap(dir => names(join(dir, ".opencode"))), ...parents.flatMap(names)] }
}

export class QuotaFiles {
  private files: ReturnType<typeof configFiles>
  private source: PluginSource
  readonly directory: string
  private state: string
  constructor(files: ReturnType<typeof configFiles>, source: PluginSource,
    directory = join(Path.home, ".config", "opencode", "quota"), state = Path.state) {
    this.files = files
    this.source = source
    this.directory = directory
    this.state = state
  }

  private async configuration(id: string, effective?: string) {
    // A project-level provider override must be updated in its own file to take effect.
    let first, user
    for (const file of new Set([...this.files.project, ...this.files.user])) {
      let original: string
      try { original = await readFile(file, "utf8") } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue
        throw e
      }
      const match = entryIn(original, file, this.source, id)
      if (!match) continue
      first ??= match
      if (this.files.user.includes(file)) user ??= match
      if (effective !== undefined && matchesScript(match.script, effective)) return match
    }
    if (!first) throw new QuotaError("找不到当前额度插件对应的服务端配置条目，请检查 opencode.json / opencode.jsonc。")
    if (effective !== undefined)
      throw new QuotaError("当前供应商的脚本由其他配置来源覆盖，请检查对应的 providers 配置。")
    return user ?? first
  }

  async inspect(id: string, effective?: string) {
    const config = await this.configuration(id, effective)
    const base = join(this.directory, filename(id))
    const stem = basename(base, ".mjs")
    const prefix = process.platform === "win32" ? stem.toLowerCase() : stem
    const names = await readdir(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return []
      throw error
    })
    const onDisk = names.filter(name => {
      const value = process.platform === "win32" ? name.toLowerCase() : name
      return value === prefix + ".mjs" || value === prefix + ".js" ||
        (value.startsWith(prefix + "@") && /^[\da-f-]{36}\.mjs$/.test(value.slice(prefix.length + 1)))
    }).sort().map(name => join(this.directory, name))
    const previous = [...new Set([config.script, ...onDisk].filter((v): v is string => !!v))]
    return { file: config.file, configured: config.script, base, previous, revision: digest(JSON.stringify([id, config.file, config.script, effective, onDisk])) }
  }

  async install(id: string, effective: string | undefined, revision: string, source: string,
    test: (candidate: string) => Promise<void>, signal: AbortSignal,
    authorize: (target: string, config: string) => Promise<void>) {
    const plan = await this.inspect(id, effective)
    if (plan.revision !== revision) throw conflict()
    const suffix = randomUUID()
    const target = plan.previous.length ? join(this.directory, basename(plan.base, ".mjs") + "@" + suffix + ".mjs") : plan.base
    const file = await realpath(plan.file)
    await authorize(target, file)
    signal.throwIfAborted()
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const candidate = join(this.directory, ".quota-test-" + suffix + ".mjs")
    await writeFile(candidate, source, { flag: "wx", mode: 0o600 })
    try {
      await test(candidate)
      signal.throwIfAborted()
      await Flock.withLock(file, async () => {
        if ((await this.inspect(id, effective)).revision !== revision) throw conflict()
        const original = await readFile(file, "utf8")
        const config = entryIn(original, plan.file, this.source, id)
        if (!config || config.script !== plan.configured) throw conflict()
        const path = ["plugins", config.index]
        const value = typeof config.entry === "string"
          ? { package: config.entry, options: { providers: { [id]: { script: target } } } } : target
        if (typeof config.entry !== "string") path.push("options", "providers", id, "script")
        const next = config.bom + applyEdits(config.content, modify(config.content, path, value, {
          formattingOptions: { insertSpaces: true, tabSize: 2, eol: original.includes("\r\n") ? "\r\n" : "\n" },
        }))
        if (entryIn(next, plan.file, this.source, id)?.script !== target) throw new Error("额度配置写入校验失败")
        const backups = join(this.state, "opencode-quota", "backups")
        await mkdir(backups, { recursive: true, mode: 0o700 })
        await writeFile(join(backups, basename(file) + "-" + suffix + ".bak"), original, { flag: "wx", mode: 0o600 })
        const temporary = join(dirname(file), ".quota-" + suffix + ".tmp")
        try {
          await writeFile(temporary, next, { flag: "wx", mode: 0o600 })
          if (process.platform !== "win32") await chmod(temporary, (await stat(file)).mode & 0o777)
          await copyFile(candidate, target, constants.COPYFILE_EXCL)
          try {
            if (await readFile(target, "utf8") !== source) throw new QuotaError("候选脚本在测试期间已被修改，请重新测试。")
            if (await readFile(file, "utf8") !== original || await realpath(plan.file) !== file) throw conflict()
            signal.throwIfAborted()
            await rename(temporary, file)
          } catch (error) { await unlink(target); throw error }
        } finally { await unlink(temporary).catch(e => { if (e.code !== "ENOENT") throw e }) }
      }, { dir: join(this.state, "locks"), signal })
      return target
    } finally { await unlink(candidate) }
  }
}
