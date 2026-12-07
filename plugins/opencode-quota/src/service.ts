import type { Credential } from "@opencode/plugin"
import { builtins, QuotaEndpointError } from "./builtins.ts"
import { normalize, QuotaError, type QuotaData, type QuotaResult, type Selection } from "./data.ts"
import { absoluteScript, type Options } from "./options.ts"
import { runScript } from "./script.ts"

export type Credentials = {
  // A model ID requires endpoint validation before resolving a built-in credential.
  resolve(providerID: string, modelID?: string): Promise<Credential.Value | undefined>
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
    if (signal.aborted) abort()
  })
}

export class QuotaService {
  private closed = new AbortController()
  constructor(privateOptions: Options, credentials: Credentials) {
    this.config = privateOptions
    this.credentials = credentials
  }
  private config: Options
  private credentials: Credentials

  close() { this.closed.abort() }

  async testCandidate(selection: Selection, candidate: string, requestSignal: AbortSignal, origin?: string) {
    const signal = AbortSignal.any([requestSignal, this.closed.signal, AbortSignal.timeout(this.config.timeoutMs)])
    try {
      signal.throwIfAborted()
      const credential = await abortable(this.credentials.resolve(selection.providerID).catch(() => {
        throw new QuotaError("无法读取当前供应商的连接，请检查 /connect 后重试。")
      }), signal)
      normalize(await runScript(candidate, selection, credential, signal, { origin }))
    } catch (error) {
      if (signal.aborted && !requestSignal.aborted && !this.closed.signal.aborted)
        throw new QuotaError("额度脚本测试超时，请核实接口或调整额度插件 timeoutMs。")
      throw error
    }
  }

  async query(selection: Selection, requestSignal: AbortSignal): Promise<QuotaResult> {
    const configured = this.config.providers.get(selection.providerID)
    const script = configured && absoluteScript(configured)
    if (configured && !script)
      return { ...selection, status: "unconfigured", items: [],
        message: `已跳过相对路径额度脚本 ${configured.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")}。请改用绝对路径、~/ 开头的路径，或运行 /quota-create。` }
    const builtin = builtins.get(selection.providerID)
    if (!script && !builtin)
      return { ...selection, status: "unconfigured", items: [], message: "此供应商尚未配置额度脚本，可运行 /quota-create 创建" }
    const signal = AbortSignal.any([requestSignal, this.closed.signal, AbortSignal.timeout(this.config.timeoutMs)])
    try {
      signal.throwIfAborted()
      const credential = await abortable(this.credentials.resolve(selection.providerID, script ? undefined : selection.modelID), signal)
      signal.throwIfAborted()
      let data: QuotaData
      if (script) data = normalize(await runScript(script, selection, credential, signal))
      else {
        const key = credential?.type === "key" ? credential.key
          : builtin?.oauth && credential?.type === "oauth" ? credential.access : undefined
        if (!builtin || !key?.trim()) throw new QuotaError(`请先通过 /connect 连接 ${builtin?.name ?? selection.providerID}`)
        data = await builtin.query(key, signal)
      }
      // Protect against scripts accidentally returning raw connection secrets.
      const secrets = credential?.type === "key" ? [credential.key]
        : credential?.type === "oauth" ? [credential.access, credential.refresh] : []
      const hide = (value: string) => secrets.filter(Boolean).reduce((text, secret) => text.split(secret).join("[已隐藏]"), value)
      // Redact string values only: a short/oddly-shaped secret must not change
      // JSON field names or invalidate the RPC payload.
      return { ...selection, ...data, ...(data.title === undefined ? {} : { title: hide(data.title) }),
        items: data.items.map(item => ({ ...item, label: hide(item.label),
          ...(item.value === undefined ? {} : { value: hide(item.value) }),
          ...(item.unit === undefined ? {} : { unit: hide(item.unit) }),
        })), status: "ready", updatedAt: Date.now() }
    } catch (error) {
      if (requestSignal.aborted || this.closed.signal.aborted) throw error
      return { ...selection, status: !signal.aborted && error instanceof QuotaEndpointError ? "unconfigured" : "error",
        items: [], message: signal.aborted ? "额度查询超时"
        : error instanceof QuotaError ? error.message : "额度查询失败，请检查供应商连接" }
    }
  }
}
