/**
 * @bryan-cmf/dsh-infra-observability — Client half.
 *
 * Registers an "觀測" view tab (order 20, right of chat/trajectory in the
 * conversation view ring) rendering a live dashboard from the `infraView`
 * session projection: turn counts, per-tool/per-skill usage with success
 * rates, failure count, and the recent execution trail.
 */
import { createElement, type CSSProperties, type ReactNode } from 'react'

const name = 'infra-observability-client'
const inject = ['slots']

interface SlotsService {
  inject(key: string, fn: () => unknown): unknown
  register(registration: unknown, component: unknown): unknown
}
interface ClientCtx {
  slots: SlotsService
}
interface ViewProps {
  useProjection?: <K extends string>(key: K) => unknown
}

interface WireItem {
  name: string
  calls: number
  ok: number
  err: number
}
interface InfraWire {
  turns: { started: number; ended: number }
  errors: number
  tools: WireItem[]
  skills: WireItem[]
  recent: Array<{ seq: number; name: string; ok: boolean; code: string }>
}

const page: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: '16px 20px',
  fontSize: 13,
  color: 'var(--dsw-alias-label-primary)',
}
const card: CSSProperties = {
  background: 'var(--dsw-alias-bg-layer-1)',
  border: '1px solid var(--dsw-alias-border-l1)',
  borderRadius: 10,
  padding: '12px 14px',
}
const cardTitle: CSSProperties = { fontSize: 12, fontWeight: 600, marginBottom: 8, color: 'var(--dsw-alias-label-secondary)' }
const statsRow: CSSProperties = { display: 'flex', gap: 16, flexWrap: 'wrap' }
const stat: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 2 }
const statValue: CSSProperties = { fontSize: 20, fontWeight: 700 }
const statLabel: CSSProperties = { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' }
const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }
const nameCell: CSSProperties = { minWidth: 160, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
const barWrap: CSSProperties = { flex: 1, background: 'var(--dsw-alias-bg-layer-2)', borderRadius: 4, height: 8, overflow: 'hidden' }
const bar: CSSProperties = { height: '100%', background: 'var(--dsw-alias-brand-primary)', borderRadius: 4 }
const countCell: CSSProperties = { minWidth: 110, textAlign: 'right', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' }
const okColor: CSSProperties = { color: 'var(--dsw-alias-state-success-primary)' }
const errColor: CSSProperties = { color: 'var(--dsw-alias-state-error-primary)' }

function itemRow(item: WireItem): ReactNode {
  const total = item.calls || 1
  const okPct = Math.round((item.ok / total) * 100)
  const count = `${item.calls} 次 · ${okPct}% 成功`
  return createElement(
    'div',
    { key: item.name, style: row },
    createElement('span', { style: nameCell }, item.name),
    createElement('div', { style: barWrap }, createElement('div', { style: { ...bar, width: `${okPct}%` } })),
    createElement('span', { style: countCell }, count),
  )
}

function recentRow(r: InfraWire['recent'][number]): ReactNode {
  return createElement(
    'div',
    { key: String(r.seq), style: row },
    createElement('span', { style: { ...nameCell, minWidth: 56, color: 'var(--dsw-alias-label-secondary)' } }, `#${r.seq}`),
    createElement('span', { style: { ...nameCell, flex: 1 } }, r.name),
    createElement('span', { style: r.ok ? okColor : errColor }, r.ok ? '✓ ok' : `✗ ${r.code || 'error'}`),
  )
}

function apply(ctx: ClientCtx): void {
  ctx.slots.inject('conversation.view', () => ctx.slots.register(
    { name: 'conversation.view', id: 'observability', order: 20, label: '觀測' },
    (props: ViewProps) => {
      const wire = props.useProjection ? (props.useProjection('infraView') as InfraWire | undefined) : undefined
      if (!wire) {
        return createElement('div', { style: page }, '觀測數據尚未就緒(infraView 投影未回填)…')
      }
      const toolTotal = wire.tools.reduce((acc, t) => acc + t.calls, 0)
      const skillTotal = wire.skills.reduce((acc, s) => acc + s.calls, 0)
      const sections: ReactNode[] = [
        createElement('div', { key: 'stats', style: card },
          createElement('div', { style: cardTitle }, '概覽'),
          createElement('div', { style: statsRow },
            createElement('div', { style: stat },
              createElement('span', { style: statValue }, String(wire.turns.started)),
              createElement('span', { style: statLabel }, '回合')),
            createElement('div', { style: stat },
              createElement('span', { style: statValue }, String(toolTotal)),
              createElement('span', { style: statLabel }, '工具呼叫')),
            createElement('div', { style: stat },
              createElement('span', { style: { ...statValue, ...errColor } }, String(wire.errors)),
              createElement('span', { style: statLabel }, '失敗')),
            createElement('div', { style: stat },
              createElement('span', { style: statValue }, String(skillTotal)),
              createElement('span', { style: statLabel }, '技能使用'))),
        ),
        createElement('div', { key: 'tools', style: card },
          createElement('div', { style: cardTitle }, `工具 TOP ${Math.min(wire.tools.length, 10)}`),
          ...(wire.tools.length === 0
            ? [createElement('div', { key: 'none', style: { color: 'var(--dsw-alias-label-secondary)' } }, '尚無工具呼叫')]
            : wire.tools.slice(0, 10).map(itemRow)),
        ),
        createElement('div', { key: 'skills', style: card },
          createElement('div', { style: cardTitle }, `技能 TOP ${Math.min(wire.skills.length, 8)}`),
          ...(wire.skills.length === 0
            ? [createElement('div', { key: 'none', style: { color: 'var(--dsw-alias-label-secondary)' } }, '尚無技能使用')]
            : wire.skills.slice(0, 8).map(itemRow)),
        ),
        createElement('div', { key: 'recent', style: card },
          createElement('div', { style: cardTitle }, '最近執行'),
          ...(wire.recent.length === 0
            ? [createElement('div', { key: 'none', style: { color: 'var(--dsw-alias-label-secondary)' } }, '尚無執行記錄')]
            : wire.recent.slice().reverse().map(recentRow)),
        ),
      ]
      return createElement('div', { style: page }, ...sections)
    },
  ))
}

export { apply, inject, name }
