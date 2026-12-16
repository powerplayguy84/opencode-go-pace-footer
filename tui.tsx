/** @jsxImportSource @opentui/solid */
/** OpenCode Go quota meter and pace marker in the prompt footer (chat area). */
import { Plugin } from "@opencode/plugin/tui"
import { Database } from "bun:sqlite"
import { createMemo, createSignal, For, Show } from "solid-js"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

type WindowKey = "rolling" | "weekly" | "monthly"

type Meter = {
  percent: number
  status: string
  resetsAt: string
}

type Usage = Partial<Record<WindowKey, Meter>>

type Credential = {
  kind: "oauth" | "key"
  secret: string
  server: string
  orgID?: string
  active: boolean
  expires?: number
}

type Row = {
  key: WindowKey
  label: string
  used: number
  remainingPct: number
  status: string
  remaining: number
  elapsedPct: number
  /** Used percent minus elapsed percent of the window: positive means over sustainable pace. */
  paceDelta: number
}

const WINDOWS: ReadonlyArray<{ key: WindowKey; label: string }> = [
  { key: "rolling", label: "5h" },
  { key: "weekly", label: "wk" },
  { key: "monthly", label: "mo" },
]

const LABEL_WIDTH = 3

const WINDOW_SECONDS: Record<Exclude<WindowKey, "monthly">, number> = {
  rolling: 5 * 3600,
  weekly: 7 * 86400,
}

const MINUTE = 60
const HOUR = 3600
const DAY = 86400

function dataDirectory() {
  if (process.env.OPENCODE_DATA_DIR) return process.env.OPENCODE_DATA_DIR
  const base = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share")
  return path.join(base, "opencode")
}

function databaseFiles() {
  const explicit = process.env.OPENCODE_DB
  if (explicit?.startsWith("/")) return [explicit]
  try {
    const dir = dataDirectory()
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".db"))
      .map((name) => path.join(dir, name))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  } catch {
    return []
  }
}

/** The active OpenCode Console credential from the v2 SQLite database (OAuth or API key). */
function readCredential(): Credential | undefined {
  const found: Credential[] = []
  for (const file of databaseFiles()) {
    let rows: Array<{ active: number | null; value: string }> = []
    try {
      const db = new Database(file, { readonly: true })
      try {
        rows = db
          .query("select active, value from credential where integration_id = 'opencode'")
          .all() as Array<{ active: number | null; value: string }>
      } finally {
        db.close()
      }
    } catch {
      continue
    }
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.value) as {
          type?: string
          access?: string
          key?: string
          expires?: number
          metadata?: { server?: string; orgID?: string }
        }
        const kind = parsed.type === "oauth" ? "oauth" : parsed.type === "key" ? "key" : undefined
        const secret = kind === "oauth" ? parsed.access : kind === "key" ? parsed.key : undefined
        if (!kind || typeof secret !== "string" || secret.length === 0) continue
        if (kind === "oauth" && typeof parsed.expires === "number" && parsed.expires <= Date.now()) continue
        found.push({
          kind,
          secret,
          server: parsed.metadata?.server ?? "https://opencode.ai/console",
          orgID: parsed.metadata?.orgID,
          active: row.active === 1,
          expires: parsed.expires,
        })
      } catch {
        // A malformed credential row is skipped; another row or database may still work.
      }
    }
  }
  return found.find((credential) => credential.active) ?? found[0]
}

function parseUsage(body: unknown): Usage | undefined {
  const raw = (body as { usage?: unknown } | null | undefined)?.usage
  if (!raw || typeof raw !== "object") return undefined
  const usage: Usage = {}
  for (const { key } of WINDOWS) {
    const entry = (raw as Record<string, unknown>)[key]
    if (!entry || typeof entry !== "object") continue
    const candidate = entry as { percent?: unknown; status?: unknown; resetsAt?: unknown }
    if (typeof candidate.percent !== "number" || Number.isFinite(candidate.percent) === false) continue
    if (typeof candidate.resetsAt !== "string" || Number.isNaN(Date.parse(candidate.resetsAt))) continue
    usage[key] = {
      percent: candidate.percent,
      status: typeof candidate.status === "string" ? candidate.status : "",
      resetsAt: candidate.resetsAt,
    }
  }
  return Object.keys(usage).length > 0 ? usage : undefined
}

async function fetchUsage(credential: Credential, userAgent: string): Promise<Usage> {
  const origin = new URL(credential.server).origin
  const headers: Record<string, string> = {
    authorization: `Bearer ${credential.secret}`,
    accept: "application/json",
    "user-agent": userAgent,
    ...(credential.orgID === undefined ? {} : { "x-opencode-org-id": credential.orgID }),
  }
  const urls = [`${origin}/inference/go/v1/usage`, `${origin}/zen/go/v1/usage`]
  let lastError = "usage request failed"
  for (const url of urls) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(8_000) })
      if (!response.ok) {
        lastError = `HTTP ${response.status}`
        continue
      }
      const usage = parseUsage(await response.json())
      if (usage) return usage
      lastError = "unexpected usage payload"
    } catch (error) {
      lastError = (error as Error)?.name === "TimeoutError" ? "usage timeout" : "usage request failed"
    }
  }
  throw new Error(lastError)
}

function minusMonth(dt: Date): Date {
  const month = (dt.getUTCMonth() + 11) % 12
  const year = dt.getUTCMonth() === 0 ? dt.getUTCFullYear() - 1 : dt.getUTCFullYear()
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const shifted = new Date(dt.getTime())
  shifted.setUTCFullYear(year, month, Math.min(dt.getUTCDate(), lastDay))
  return shifted
}

function windowStart(key: WindowKey, reset: Date): Date {
  if (key === "monthly") return minusMonth(reset)
  return new Date(reset.getTime() - WINDOW_SECONDS[key] * 1000)
}

function humanize(seconds: number): string {
  const total = Math.max(0, Math.trunc(seconds))
  const days = Math.trunc(total / DAY)
  const hours = Math.trunc((total % DAY) / HOUR)
  const mins = Math.trunc((total % HOUR) / MINUTE)
  if (days) return hours ? `${days}d ${hours}h` : `${days}d`
  if (hours) return mins ? `${hours}h ${mins}m` : `${hours}h`
  return `${mins}m`
}

function buildRows(usage: Usage, now: number): Row[] {
  const rows: Row[] = []
  for (const { key, label } of WINDOWS) {
    const meter = usage[key]
    if (!meter) continue
    const resetMs = Date.parse(meter.resetsAt)
    if (Number.isNaN(resetMs)) continue
    const start = windowStart(key, new Date(resetMs))
    const totalSeconds = (resetMs - start.getTime()) / 1000
    const elapsedSeconds = Math.max(0, (now - start.getTime()) / 1000)
    const remainingSeconds = Math.max(0, (resetMs - now) / 1000)
    const elapsedPct = totalSeconds > 0 ? Math.min(100, (elapsedSeconds / totalSeconds) * 100) : 0
    const used = Math.max(0, Math.min(100, meter.percent))
    rows.push({
      key,
      label,
      used,
      remainingPct: 100 - used,
      status: meter.status,
      remaining: remainingSeconds,
      elapsedPct,
      paceDelta: used - elapsedPct,
    })
  }
  return rows
}

export default Plugin.define({
  id: "go-pace-footer",
  setup(context) {
    const [usage, setUsage] = createSignal<Usage>()
    const [errorText, setErrorText] = createSignal<string>()
    const [tick, setTick] = createSignal(0)
    let busy = false
    const userAgent = `opencode/${String(context.app?.version ?? "2").replace(/^v/, "")}`

    const rows = createMemo(() => {
      tick()
      const current = usage()
      return current ? buildRows(current, Date.now()) : []
    })

    const muted = () => context.theme?.text?.muted ?? context.theme?.text?.subdued ?? "#808080"
    const feedback = () => context.theme?.text?.feedback ?? {}
    const pick = (token: any, fallback: string) => token?.base ?? token?.default ?? fallback
    const success = () => pick(feedback().success, "#7fd37f")
    const warning = () => pick(feedback().warning, "#ffcc66")
    const danger = () => pick(feedback().error, "#ff6b6b")

    // Same thresholds as agy-powerline: caution at 30% remaining, danger at 10%.
    const remainingColor = (row: Row) =>
      row.status === "rate-limited" || row.remainingPct <= 10
        ? danger()
        : row.remainingPct <= 30
          ? warning()
          : success()
    const base = () => context.theme?.text?.base ?? "#ffffff"
    const paceMark = (row: Row) => {
      if (row.paceDelta >= 0.5) return `⇡${Math.round(row.paceDelta)}%`
      if (row.paceDelta <= -0.5) return `⇣${Math.round(-row.paceDelta)}%`
      return ""
    }
    // Responsive layout: shrink the bars, drop "rem", then fall back to the tightest window.
    const currentColumns = () => {
      const out = process.stdout.columns
      if (typeof out === "number" && out > 0) return out
      const renderer = (context.renderer as any)?.width
      return typeof renderer === "number" && renderer > 0 ? renderer : 120
    }
    const [columns, setColumns] = createSignal(currentColumns())
    const onResize = () => setColumns(currentColumns())
    process.stdout.on?.("resize", onResize)
    process.on?.("SIGWINCH", onResize)

    type Layout = { cells: number; all: boolean; rem: boolean; arrow: boolean; prefix: boolean }
    const isHome = () => {
      try {
        return context.ui.router.current()?.type === "home"
      } catch {
        return false
      }
    }
    const layout = createMemo<Layout>(() => {
      const width = columns()
      if (isHome()) {
        if (width >= 88) return { cells: 5, all: false, rem: true, arrow: true, prefix: true }
        if (width >= 64) return { cells: 3, all: false, rem: true, arrow: true, prefix: false }
        return { cells: 0, all: false, rem: true, arrow: true, prefix: false }
      }
      // The footer shares its row with the cwd, context/usage widgets, and shortcuts,
      // so the thresholds leave headroom for them instead of using the whole terminal width.
      if (width >= 170) return { cells: 10, all: true, rem: true, arrow: false, prefix: true }
      if (width >= 148) return { cells: 8, all: true, rem: true, arrow: false, prefix: true }
      if (width >= 141) return { cells: 6, all: true, rem: true, arrow: false, prefix: true }
      if (width >= 123) return { cells: 4, all: true, rem: false, arrow: false, prefix: true }
      if (width >= 100) return { cells: 5, all: false, rem: true, arrow: true, prefix: true }
      if (width >= 78) return { cells: 3, all: false, rem: true, arrow: true, prefix: false }
      return { cells: 0, all: false, rem: true, arrow: true, prefix: false }
    })
    const shownRows = createMemo(() => {
      const current = rows()
      if (layout().all || current.length <= 1) return current
      return [...current]
        .sort((a, b) => a.remainingPct - b.remainingPct || b.paceDelta - a.paceDelta)
        .slice(0, 1)
    })

    // Compact agy-style meter: filled blocks = used, white ┃ = elapsed-time pace marker.
    const barRuns = (row: Row) => {
      const cellsCount = layout().cells
      if (cellsCount <= 0) return []
      const usedCells = row.used > 0 ? Math.max(1, Math.round((row.used / 100) * cellsCount)) : 0
      const marker = Math.round((row.elapsedPct / 100) * cellsCount)
      const markerIndex = Math.max(0, Math.min(cellsCount - 1, marker))
      const fillColor = remainingColor(row)
      const cells = Array.from({ length: cellsCount }, (_, index) => {
        if (index === markerIndex) return { glyph: "┃", color: base() }
        if (index < usedCells) return { glyph: "█", color: fillColor }
        return { glyph: "░", color: muted() }
      })
      const runs: Array<{ text: string; color: string }> = []
      for (const cell of cells) {
        const last = runs[runs.length - 1]
        if (last && last.color === cell.color) last.text += cell.glyph
        else runs.push({ text: cell.glyph, color: cell.color })
      }
      return runs
    }
    const pctText = (row: Row) => {
      const pct = `${String(Math.round(row.remainingPct)).padStart(4)}%`
      return layout().rem ? `${pct} rem` : pct
    }
    const arrowText = (row: Row) => {
      const mark = paceMark(row)
      return layout().arrow && mark.length > 0 ? ` ${mark}` : ""
    }
    const columnWidth = (row: Row) => LABEL_WIDTH + layout().cells + pctText(row).length + arrowText(row).length
    const topSegments = createMemo(() => {
      const current = shownRows()
      const segments: Array<{ text: string; color: string }> = []
      if (layout().prefix) segments.push({ text: "go ", color: muted() })
      current.forEach((row, index) => {
        if (index > 0) segments.push({ text: " · ", color: muted() })
        segments.push({ text: row.label.padEnd(LABEL_WIDTH), color: remainingColor(row) })
        for (const run of barRuns(row)) segments.push(run)
        segments.push({ text: pctText(row), color: remainingColor(row) })
        const arrow = arrowText(row)
        if (arrow) {
          segments.push({ text: arrow, color: row.paceDelta >= 0.5 ? warning() : muted() })
        }
      })
      if (current.some((row) => row.status === "rate-limited")) {
        segments.push({ text: " (!)", color: danger() })
      }
      if (current.length === 0) {
        segments.push({ text: errorText() ? "n/a" : "…", color: muted() })
      }
      return segments
    })
    const resetLine = createMemo(() => {
      const current = shownRows()
      if (current.length === 0) return ""
      const prefix = layout().prefix ? " ".repeat(3) : ""
      const blocks = current.map((row) => {
        const available = Math.max(1, columnWidth(row) - LABEL_WIDTH)
        let reset = `↻ ${humanize(row.remaining)}`
        if (reset.length > available) reset = `↻${humanize(row.remaining)}`
        if (reset.length > available) reset = reset.slice(0, available)
        return " ".repeat(LABEL_WIDTH) + reset.padEnd(available)
      })
      return prefix + blocks.join("   ")
    })

    const refresh = async () => {
      if (busy) return
      busy = true
      try {
        const credential = readCredential()
        if (!credential) {
          setErrorText("no active OpenCode Console credential")
          return
        }
        const next = await fetchUsage(credential, userAgent)
        setUsage(next)
        setErrorText(undefined)
      } catch (error) {
        setErrorText((error as Error)?.message ?? "usage request failed")
      } finally {
        busy = false
      }
    }

    const details = () => {
      const current = rows()
      if (current.length === 0) {
        return `No OpenCode Go usage data${errorText() ? `: ${errorText()}` : "."}`
      }
      const lines = current.map((row) => {
        const head = `${row.label}: ${Math.round(row.remainingPct)}% remaining (${Math.round(row.used)}% used); ${Math.round(row.elapsedPct)}% of window elapsed, resets in ${humanize(row.remaining)}`
        if (row.status === "rate-limited") return `${head}\n  rate limited — ${paceMark(row) || "no headroom"}`
        if (row.paceDelta <= -0.5) {
          const headroom = Math.round(-row.paceDelta)
          return `${head}\n  ${headroom}% of headroom — you can spend up to ${headroom}% more now and still be on pace for reset (${paceMark(row)})`
        }
        if (row.paceDelta >= 0.5) {
          const over = Math.round(row.paceDelta)
          return `${head}\n  ${over}% over sustainable pace — slow down by about ${over}% to last until reset (${paceMark(row)})`
        }
        return `${head}\n  on pace for reset`
      })
      return `${lines.join("\n")}\n\nBar: █ used, ░ left, ┃ pace marker (window time elapsed). Fill behind ┃ = under pace, fill past ┃ = over pace. ⇣ = headroom, ⇡ = over pace.`
    }

    const showDetails = () => {
      const dialog = context.ui.dialog as any
      if (typeof dialog.alert === "function") {
        const result = dialog.alert({ title: "OpenCode Go usage & pace", message: details() })
        if (result && typeof result.catch === "function") result.catch(() => undefined)
      } else {
        context.ui.toast.show({ title: "OpenCode Go usage & pace", message: details() })
      }
    }

    const renderFooter = () => (
      <box flexDirection="column" gap={0}>
        <box flexDirection="row" gap={0}>
          <For each={topSegments()}>
            {(segment) => (
              <text wrapMode="none" fg={segment.color} onMouseUp={showDetails}>
                {segment.text}
              </text>
            )}
          </For>
        </box>
        <Show when={shownRows().length > 0}>
          <text wrapMode="none" fg={muted()} onMouseUp={showDetails}>
            {resetLine()}
          </text>
        </Show>
      </box>
    )

    const unregister = context.ui.slot({
      append: "prompt.footer.status",
      render: renderFooter,
    })

    const tickTimer = setInterval(() => setTick((value) => value + 1), 30_000)
    const refreshTimer = setInterval(() => void refresh(), 60_000)
    const stopSwitched = context.data.on("credential.switched", () => void refresh())
    const stopUpdated = context.data.on("credential.updated", () => void refresh())
    void refresh()

    return () => {
      clearInterval(tickTimer)
      clearInterval(refreshTimer)
      process.stdout.off?.("resize", onResize)
      process.off?.("SIGWINCH", onResize)
      stopSwitched()
      stopUpdated()
      unregister()
    }
  },
})
