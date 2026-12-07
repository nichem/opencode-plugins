import { parentPort, workerData } from "node:worker_threads"
import { pathToFileURL } from "node:url"

const controller = new AbortController()
parentPort.on("message", message => { if (message === "abort") controller.abort() })
let status
if (workerData.trial) {
  const fetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    if (!(url.protocol === "https:" || url.protocol === "http:" && url.origin === workerData.trial.origin)
        || !["GET", "HEAD", "POST"].includes(method)) throw new Error("Unsupported quota request")
    const response = await fetch(input, { ...init, redirect: "error" })
    status = response.status
    return response
  }
}
try {
  const module = await import(pathToFileURL(workerData.script).href)
  if (typeof module.default !== "function") throw new Error("missing default export")
  const data = await module.default({
    providerID: workerData.providerID,
    modelID: workerData.modelID,
    credential: workerData.credential,
    signal: controller.signal,
  })
  if (workerData.trial && !(status >= 200 && status < 300))
    parentPort.postMessage({ ok: false, status, noRequest: status === undefined })
  else parentPort.postMessage({ ok: true, data })
} catch {
  // Never send arbitrary exception text or stack traces to the TUI or logs.
  parentPort.postMessage({ ok: false, status })
} finally {
  parentPort.close()
}
