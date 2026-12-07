import { Worker } from "node:worker_threads"
import { QuotaError, type Selection } from "./data.ts"

export function runScript(script: string, selection: Selection, credential: unknown, signal: AbortSignal, trial?: { origin?: string }): Promise<unknown> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./script-worker.js", import.meta.url), {
      workerData: { script, providerID: selection.providerID, modelID: selection.modelID, credential, trial }, stdout: true, stderr: true,
    })
    // User scripts must not accidentally print credentials into OpenCode logs.
    worker.stdout.resume()
    worker.stderr.resume()
    let settled = false
    const finish = (error?: unknown, data?: unknown) => {
      if (settled) return
      settled = true
      signal.removeEventListener("abort", abort)
      void worker.terminate().catch(() => {})
      if (error) reject(error)
      else resolve(data)
    }
    const abort = () => {
      worker.postMessage("abort")
      finish(signal.reason ?? new QuotaError("额度查询已取消"))
    }
    worker.on("message", message => {
      if (message?.ok === true) finish(undefined, message.data)
      else if (trial && Number.isInteger(message?.status) && message.status >= 100 && message.status <= 599)
        finish(new QuotaError(`额度脚本测试失败（HTTP ${message.status}），请核实鉴权、接口和响应字段。`))
      else if (trial && message?.noRequest)
        finish(new QuotaError("候选脚本未通过 fetch 完成成功的额度查询，请核实接口。"))
      else if (trial && !credential) finish(new QuotaError("候选脚本执行失败，当前供应商没有已保存的连接。如接口需要鉴权，请先使用 /connect。"))
      else finish(new QuotaError("额度脚本执行失败，请检查连接、脚本及 default 导出"))
    })
    worker.on("error", () => finish(new QuotaError("额度脚本加载失败，请检查路径及语法")))
    worker.on("exit", () => finish(new QuotaError("额度脚本退出，未返回数据")))
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
  })
}
