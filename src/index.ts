/**
 * @bryan-cmf/dsh-infra-observability — Host half.
 *
 * Structural observability layer, the platform-side replacement for
 * self-reporting skill systems:
 *
 * - `tools/result` listener records every real tool execution (name, outcome)
 *   into a ring buffer plus per-day aggregates — the platform recorded it, so
 *   nothing depends on the model reporting itself.
 * - `agent/error` / `agent/status` listeners track error totals and live
 *   agents; a timer watchdog alerts when errors spike in a 5-minute window.
 * - Three tools expose the layer: `usage_report` (aggregates + recent trail),
 *   `audit_skills` (catalog health: counts, warnings, usage), `infra_health`
 *   (runtime snapshot).
 */
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Context } from '@deepseek-ai/cordis'
import type { SkillSummary } from '@deepseek-ai/dsh-skill'

const name = 'infra-observability'

const Config = z.object({
  /** Ring-buffer cap for recent execution records. */
  maxRecords: z.number().min(100).max(100000).default(5000),
  /** Watchdog check interval. */
  healthIntervalMs: z.number().min(5000).max(3600000).default(60000),
  /** Alert when this many agent errors occur within any 5-minute window. */
  errorAlertThreshold: z.number().min(1).max(1000).default(5),
})

interface ConfigType {
  maxRecords: number
  healthIntervalMs: number
  errorAlertThreshold: number
}

const inject = ['tools', 'timer', 'skills']

// ── minimal structural shapes of the events we consume ──────────────────────

interface ExecLike {
  name: string
  arguments: unknown
}
interface ResultLike {
  isError?: boolean
  error?: { code?: string; name?: string; message?: string }
}
interface ErrorEventPayload {
  agent?: { id?: unknown }
  turn?: number
  step?: number
  error?: unknown
}
interface StatusEventPayload {
  agent?: { id?: unknown }
  status?: string
}

/** Structural view of the timer mixin (cordis-plugin-timer). */
interface TimerLike {
  interval(callback: () => void, delay: number): unknown
}
interface ObsCtx extends Context {
  timer: TimerLike
}

interface UsageRecord {
  ts: number
  name: string
  ok: boolean
  code?: string
}
interface Counter {
  calls: number
  ok: number
  err: number
}
type Bucket = Map<string, Counter>
interface DayBucket {
  tools: Bucket
  skills: Bucket
}

const startedAt = Date.now()

function dayKey(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10)
}

function agentIdOf(agent: { id?: unknown } | undefined): string {
  return agent && typeof agent.id === 'string' ? agent.id : '?'
}

function skillNameOf(args: unknown): string {
  if (typeof args === 'object' && args !== null) {
    const record = args as Record<string, unknown>
    if (typeof record.name === 'string') return record.name
  }
  return ''
}

function fmtCounters(title: string, bucket: Bucket, max = 15): string[] {
  const rows = [...bucket.entries()].sort((a, b) => b[1].calls - a[1].calls).slice(0, max)
  if (rows.length === 0) return [`${title}: (none)`]
  const out = [`${title}:`]
  for (const [key, c] of rows) out.push(`  ${key}: ${c.calls} calls (${c.ok} ok / ${c.err} err)`)
  return out
}

function apply(ctx: Context, config: ConfigType): void {
  const recent: UsageRecord[] = []
  const byDay = new Map<string, DayBucket>()
  const activeAgents = new Set<string>()
  const errorLog: Array<{ ts: number; text: string }> = []
  let errorTotal = 0

  function bucketOf(day: string): DayBucket {
    let b = byDay.get(day)
    if (!b) {
      b = { tools: new Map(), skills: new Map() }
      byDay.set(day, b)
    }
    return b
  }
  function bump(bucket: Bucket, key: string, ok: boolean): void {
    let c = bucket.get(key)
    if (!c) {
      c = { calls: 0, ok: 0, err: 0 }
      bucket.set(key, c)
    }
    c.calls += 1
    if (ok) c.ok += 1
    else c.err += 1
  }
  function recentErrorCount(windowMs: number): number {
    const cutoff = Date.now() - windowMs
    let n = 0
    for (const e of errorLog) if (e.ts >= cutoff) n += 1
    return n
  }

  // ── structural recording ──────────────────────────────────────────────────
  ctx.on('tools/result', (exec: ExecLike, result: ResultLike) => {
    try {
      const ok = result?.isError !== true
      const rec: UsageRecord = { ts: Date.now(), name: exec.name, ok }
      if (!ok) rec.code = result?.error?.code ?? result?.error?.name ?? 'error'
      recent.push(rec)
      if (recent.length > config.maxRecords) recent.shift()
      const b = bucketOf(dayKey())
      bump(b.tools, exec.name, ok)
      if (exec.name === 'skill') {
        const skill = skillNameOf(exec.arguments)
        if (skill !== '') bump(b.skills, skill, ok)
      }
    } catch {
      // observe only — never let the recorder break the pipeline
    }
  })

  // ── agent lifecycle ───────────────────────────────────────────────────────
  ctx.on('agent/error', (payload: ErrorEventPayload) => {
    errorTotal += 1
    const text = `agent ${agentIdOf(payload?.agent)} turn ${payload?.turn ?? '?'} step ${payload?.step ?? '?'}: ${String(payload?.error ?? '')}`
    errorLog.push({ ts: Date.now(), text: text.slice(0, 300) })
    if (errorLog.length > 200) errorLog.shift()
  })

  ctx.on('agent/status', (payload: StatusEventPayload) => {
    const id = agentIdOf(payload?.agent)
    if (id === '?') return
    if (payload?.status === 'running') activeAgents.add(id)
    else if (payload?.status === 'idle') activeAgents.delete(id)
  })

  // ── watchdog ──────────────────────────────────────────────────────────────
  const obs = ctx as unknown as ObsCtx
  obs.timer.interval(() => {
    const n = recentErrorCount(5 * 60 * 1000)
    if (n >= config.errorAlertThreshold) {
      console.error(`[infra-observability] ${n} agent error(s) in the last 5 minutes (threshold ${config.errorAlertThreshold})`)
    }
  }, config.healthIntervalMs)

  // ── usage_report ──────────────────────────────────────────────────────────
  ctx.tools.register(defineTool({
    name: 'usage_report',
    description: 'Aggregated tool/skill usage recorded from real executions (structural; the platform recorded it, not the model).',
    parameters: { days: { type: 'number', description: 'Days of history to include (default 1, max 30).' } },
    output: { schema: { type: 'string' }, render(_a, v) { return [{ type: 'text', text: v }] } },
    async execute(args) {
      const days = typeof args.days === 'number' && args.days > 0 ? Math.min(Math.floor(args.days), 30) : 1
      const keys = [...byDay.keys()].sort().slice(-days)
      const lines: string[] = []
      if (keys.length === 0) {
        lines.push('no usage recorded yet in this process')
        return lines.join('\n')
      }
      for (const day of keys) {
        const b = bucketOf(day)
        lines.push(`== ${day} ==`)
        lines.push(...fmtCounters('tools', b.tools))
        lines.push(...fmtCounters('skills', b.skills))
      }
      lines.push(`-- last ${Math.min(recent.length, 10)} executions --`)
      for (const r of recent.slice(-10)) {
        lines.push(`  ${new Date(r.ts).toISOString().slice(11, 19)} ${r.name} ${r.ok ? 'ok' : `ERR:${r.code ?? ''}`}`)
      }
      return lines.join('\n')
    },
  }))

  // ── audit_skills ──────────────────────────────────────────────────────────
  ctx.tools.register(defineTool({
    name: 'audit_skills',
    description: 'Audit the mounted skill catalog: totals, provider spread, warnings (missing description / non-kebab name), and today\'s skill usage.',
    parameters: {},
    output: { schema: { type: 'string' }, render(_a, v) { return [{ type: 'text', text: v }] } },
    async execute() {
      let skills: SkillSummary[] = []
      try {
        skills = await ctx.skills.list({})
      } catch (error) {
        return `ERROR: skills service unavailable: ${String(error)}`
      }
      const warn: string[] = []
      const providers = new Map<string, number>()
      for (const s of skills) {
        providers.set(s.provider, (providers.get(s.provider) ?? 0) + 1)
        if (s.description === '') warn.push(`${s.name}: missing description`)
        if (!/^[a-z0-9][a-z0-9-]*$/.test(s.name)) warn.push(`${s.name}: non-kebab name`)
      }
      const today = bucketOf(dayKey())
      const usedSkills = [...today.skills.entries()]
        .sort((a, b) => b[1].calls - a[1].calls)
        .slice(0, 15)
      const lines = [
        `skills total: ${skills.length}`,
        `providers: ${[...providers.entries()].map(([p, n]) => `${p}×${n}`).join(', ') || '(none)'}`,
        `warnings: ${warn.length}`,
        ...warn.slice(0, 10).map((w) => `  ⚠ ${w}`),
        `today's skill usage: ${usedSkills.length === 0 ? '(none)' : ''}`,
        ...usedSkills.map(([s, c]) => `  ${s}: ${c.calls} calls (${c.ok} ok / ${c.err} err)`),
      ]
      return lines.join('\n')
    },
  }))

  // ── infra_health ──────────────────────────────────────────────────────────
  ctx.tools.register(defineTool({
    name: 'infra_health',
    description: 'Health snapshot of the observability layer and the runtime it watches.',
    parameters: {},
    output: { schema: { type: 'string' }, render(_a, v) { return [{ type: 'text', text: v }] } },
    async execute() {
      let skillCount = -1
      try {
        skillCount = (await ctx.skills.list({})).length
      } catch {
        // keep -1 = unavailable
      }
      return [
        `uptime: ${Math.round((Date.now() - startedAt) / 1000)}s`,
        `records kept: ${recent.length} / ${config.maxRecords}`,
        `days tracked: ${byDay.size}`,
        `agent errors (process): ${errorTotal} (last 5min: ${recentErrorCount(5 * 60 * 1000)})`,
        `agents currently running: ${activeAgents.size}`,
        `skills in catalog: ${skillCount === -1 ? 'unavailable' : String(skillCount)}`,
        `watchdog: every ${config.healthIntervalMs}ms, alert ≥ ${config.errorAlertThreshold} errors/5min`,
      ].join('\n')
    },
  }))
}

export { Config, apply, inject, name }
