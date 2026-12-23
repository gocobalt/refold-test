// The button on a call that saved a document in Refold, and the side panel that shows the saved copy.
//
// The panel never draws what Claude wrote: it reads the document back from Refold, so what the user reads before
// approving a plan is what was saved: all of its text, header included, which is exactly what the approval covers
// (the flow diagram is not part of it). It only reads; the approval is Claude's question in the chat.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { DocumentRef, Shown } from '../types'

const PANE = 'refold-document'
const shown = atom({ plugin: 'refold-test', key: 'shown' } as const, null, { shape: 'shown-1' })

type Json = Record<string, unknown>
type Call = (server: string, tool: string, args: Json) => Promise<{ content: readonly unknown[]; isError: boolean }>

const LABEL = { plan: 'Implementation plan', mapping: 'Field mapping', report: 'Test report', file: 'Open document', map: 'Process map' } as const
// The project's process map: one JSON file per project, saved by Refold's process map hook when it is written.
const MAP_PATH = '/artifacts/process-map.json'
// Longest text the panel draws; the surface refuses a drawing over 100,000 characters.
const MAX_TEXT = 90_000
const READ_LINES = 2000
const MAPPING_PAGE = 200
const MAPPING_PAGES = 5

const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isJson) : [])
const cell = (v: string): string => v.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()

function rawText(output: unknown): string {
  if (typeof output === 'string') return output
  if (Array.isArray(output)) return output.map(b => (isJson(b) ? str(b.text) : str(b))).join('\n')
  if (isJson(output)) return 'content' in output ? rawText(output.content) : str(output.text) || JSON.stringify(output)
  return ''
}

/** The text of a tool's output, however the surface stored it: a string, content blocks, or a record holding them.
 * A server that declares structured output sends its text as `{"result": "…"}`. */
export function textOf(output: unknown): string {
  const text = rawText(output)
  const wrapped = text.startsWith('{"result":') ? jsonIn(text) : null
  return wrapped !== null && typeof wrapped.result === 'string' ? wrapped.result : text
}

/** The first JSON object in `text`: a tool's result, with Refold's hook lines around it. A brace in a hook line
 * before the result (`{name}`) does not hide it: each `{` is tried in turn. */
export function jsonIn(text: string): Json | null {
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    const found = objectAt(text, start)
    if (found !== null) return found
  }
  return null
}

function objectAt(text: string, start: number): Json | null {
  let depth = 0
  let isString = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (isString) {
      if (c === '\\') i++
      else if (c === '"') isString = false
    } else if (c === '"') isString = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) {
      try {
        const value: unknown = JSON.parse(text.slice(start, i + 1))
        return isJson(value) ? value : null
      } catch {
        return null
      }
    }
  }
  return null
}

/** The document a finished Refold call saved, or null. The server is read from the tool's own name, so a deployment's
 * tagged server (`refold-uat`) and the Refold connector in Claude both work. */
export function savedBy(tool: string, input: unknown, output: unknown): DocumentRef | null {
  const named = /^mcp__(.*refold.*)__(GEN_DOC|FINALIZE_MAPPING|SAVE_TEST_REPORT|write_file|edit_file)$/i.exec(tool)
  if (!named) return null
  const [, server = '', name] = named
  const args = isJson(input) ? input : {}
  const text = textOf(output)
  if (name === 'write_file' || name === 'edit_file') {
    // As Refold's file tools read it: `/artifacts//process-map.json` and `/artifacts/./process-map.json` are the map.
    const path = str(args.file_path).replace(/\/\.(?=\/)/g, '').replace(/\/{2,}/g, '/')
    if (path === MAP_PATH) {
      // The hook refuses a map that is off its schema, or undoes the write, and says "[process map] Not saved".
      const isSaved = text !== '' && !/^\s*(error|\[blocked)/i.test(text) && !/\[process map\] not saved/i.test(text)
      return isSaved ? { kind: 'map', server, path, target: str(args.target), title: 'Process map' } : null
    }
  }
  if (name === 'edit_file') return null
  if (name === 'write_file') {
    const path = str(args.file_path)
    const isSaved = /^\/artifacts\/[^/].*\.md$/.test(path) && text !== '' && !/^\s*(error|\[blocked)/i.test(text)
    return isSaved ? { kind: 'file', server, path, target: str(args.target), title: path.split('/').pop() ?? path } : null
  }
  const result = jsonIn(text)
  if (result?.success !== true) return null
  const workflowId = str(result.workflow_id) || (/^(?:workflow|test):(.+)$/.exec(str(args.target))?.[1] ?? '')
  // A plan names its workflow: read back by the session's target instead, it could be another workflow's plan.
  if (name === 'GEN_DOC') return workflowId ? { kind: 'plan', server, workflowId, title: str(result.title) || 'Implementation plan' } : null
  if (name === 'SAVE_TEST_REPORT') {
    const reportId = str(result.report_id)
    return reportId ? { kind: 'report', server, workflowId, reportId, title: str(args.title) || 'Test report' } : null
  }
  const policyId = str(result.policy_id)
  const apps = [str(result.source_app), str(result.target_app)].filter(Boolean).join(' → ')
  return policyId ? { kind: 'mapping', server, policyId, title: apps ? `Field mapping: ${apps}` : 'Field mapping' } : null
}

export function planNote(plan: Json): string {
  const version = plan.revision ? `Version ${str(plan.revision)}` : 'Saved'
  if (plan.status === 'approved') return `${version} · Approved${plan.decided_by ? ` by ${str(plan.decided_by)}` : ''}`
  if (plan.status === 'changes_requested') return `${version} · Changes requested`
  return plan.status === 'draft' ? `${version} · Waiting for your approval. Answer Claude's question in the chat.` : version
}

/** The plan as saved, all of it: its file header shown as a block, since an approval covers that text too. */
export function planText(plan: Json): string {
  const text = str(plan.content).trim()
  const header = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  return header ? `\`\`\`yaml\n${header[1]}\n\`\`\`\n\n${text.slice(header[0].length).trim()}` : text
}

/** Markdown with its images as links: a picture is never fetched when the panel opens, so a document cannot send
 * anything to the address in it. */
export function withoutImages(text: string): string {
  // Every image form becomes a link: inline `![a](u)` and reference `![a][r]` alike (`![` → `[image: `), and an HTML
  // `<img>` is shown as text.
  return text.replace(/!\[/g, '[image: ').replace(/<(img|image|picture|source|svg|iframe|object|embed|video|audio)\b/gi, '&lt;$1')
}

export function mappingText(entities: Json[]): string {
  const how = (t: unknown): string => {
    if (!isJson(t)) return str(t)
    const rest = Object.entries(t).filter(([k, v]) => k !== 'type' && v !== null && v !== '')
    return [str(t.type).replace(/_/g, ' '), ...rest.map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)].filter(Boolean).join(', ')
  }
  return entities
    .map(e => {
      const rows = list(e.field_mappings).map(f => {
        const from = Array.isArray(f.source) ? f.source.map(str).join(', ') : str(f.source)
        return `| ${cell(from) || '—'} | ${cell(str(f.destination))} | ${cell(how(f.transformation))} | ${f.needs_review ? 'yes' : ''} |`
      })
      return [`## ${str(e.entity_name) || 'Fields'}`, '', '| From | To | How | Needs review |', '| --- | --- | --- | --- |', ...rows].join('\n')
    })
    .join('\n\n')
}

const STATE = { open: 'Open', confirmed: 'Confirmed', struck: 'Struck' } as const

/** The process map as Markdown: its workflows in build order, then what is still open, decided and connected. */
export function mapText(map: Json): string {
  const order = (r: Json): number => (typeof r.build_order === 'number' ? r.build_order : Number.MAX_SAFE_INTEGER)
  const rows = list(map.rows).sort((a, b) => Number(a.state === 'struck') - Number(b.state === 'struck') || order(a) - order(b) || str(a.id).localeCompare(str(b.id)))
  const status = (r: Json): string => {
    if (r.state === 'struck') return `Struck${r.struck_reason ? `: ${str(r.struck_reason)}` : ''}`
    if (isJson(r.skip)) return `Skipped${r.skip.reason ? `: ${str(r.skip.reason)}` : ''}`
    const state = isJson(r.approved) ? 'Approved' : (STATE[str(r.state) as keyof typeof STATE] ?? 'Open')
    return [state, r.workflow_id ? 'built' : '', ['tested', 'tested_test_mode', 'traced'].includes(str(r.evidence)) ? str(r.evidence).replace(/_/g, ' ') : ''].filter(Boolean).join(', ')
  }
  // One short block per workflow, not a table: a side panel is too narrow for five columns.
  const blocks = rows.map(r => {
    const trigger = isJson(r.trigger) ? [str(r.trigger.type).replace(/_/g, ' '), str(r.trigger.detail)].filter(Boolean).join(': ') : ''
    const objects = [str(r.source_object), str(r.target_object)].filter(Boolean).join(' → ')
    const moves = [str(r.direction), objects && `${objects}${r.operation ? ` (${str(r.operation)})` : ''}`].filter(Boolean).join(' · ')
    const name = str(r.name) || objects || str(r.id)
    const order = typeof r.build_order === 'number' ? `${r.build_order}. ` : ''
    return [`### ${order}${name} (${str(r.id)})`, '', `**${status(r)}**`, ...(moves ? [`- Moves: ${moves}`] : []), ...(trigger ? [`- Trigger: ${trigger}`] : [])].join('\n')
  })
  const parts = ['## Workflows', '', ...(rows.length === 0 ? ['No workflows on the map yet.'] : blocks.flatMap((b, i) => (i === 0 ? [b] : ['', b])))]
  const questions = list(map.open_questions).map(q => `- ${str(q.question)}${q.blocking === false ? '' : ' **(blocking)**'}${Array.isArray(q.rows) && q.rows.length > 0 ? ` · ${q.rows.map(str).join(', ')}` : ''}`)
  const decisions = list(map.decisions).map(d => `- ${str(d.question)} **${str(d.answer)}**`)
  const systems = list(map.systems).map(s => `- ${str(s.app)}${s.environment && s.environment !== 'unknown' ? ` · ${str(s.environment)}` : ''}${s.identity ? ` · ${str(s.identity)}` : ''}`)
  for (const [title, lines] of [['Open questions', questions], ['Decisions', decisions], ['Systems', systems]] as const)
    if (lines.length > 0) parts.push('', `## ${title}`, '', ...lines)
  return parts.join('\n')
}

export function mapNote(map: Json): string {
  const rows = list(map.rows).filter(r => r.state !== 'struck')
  const approved = rows.filter(r => isJson(r.approved)).length
  const openCount = list(map.open_questions).length
  const counts = [`${rows.length} ${rows.length === 1 ? 'workflow' : 'workflows'}`, `${approved} approved`, openCount ? `${openCount} open ${openCount === 1 ? 'question' : 'questions'}` : ''].filter(Boolean).join(', ')
  return `${typeof map.version === 'number' && map.version > 0 ? `Version ${map.version}` : 'Saved'} · ${counts}`
}

export function reportText(report: Json): string {
  const rows = list(report.acceptance_results).map(r => {
    const why = r.status === 'FAILED' ? r.headline : r.status === 'MET' ? '' : r.not_verified_reason
    return `| ${cell(str(r.acceptance_id))} | ${cell(str(r.statement))} | ${cell(str(r.status).replace(/_/g, ' '))} | ${cell(str(why))} |`
  })
  return [str(report.summary), '', '| Id | Expected | Result | Why |', '| --- | --- | --- | --- |', ...rows].join('\n').trim()
}

async function resultOf(call: Call, server: string, tool: string, args: Json): Promise<string> {
  const { content, isError } = await call(server, tool, args)
  const text = textOf(content)
  if (isError) throw new Error(text.slice(0, 300) || 'Refold did not answer')
  return text
}

async function jsonOf(call: Call, server: string, tool: string, args: Json): Promise<Json> {
  const body = jsonIn(await resultOf(call, server, tool, args))
  if (body === null || body.success === false) throw new Error(str(body?.error) || 'Refold sent no document')
  return body
}

/** The document as it is saved in Refold now. */
export async function load(call: Call, ref: DocumentRef): Promise<Pick<Shown, 'note' | 'text'>> {
  if (ref.kind === 'plan') {
    const { plan } = await jsonOf(call, ref.server, 'MANAGE_CONTEXT', { action: 'get', include_plan: true, target: `workflow:${ref.workflowId}` })
    if (!isJson(plan) || !str(plan.content)) throw new Error('This workflow has no saved plan')
    return { note: planNote(plan), text: planText(plan) }
  }
  if (ref.kind === 'report') {
    const target = ref.workflowId ? { target: `test:${ref.workflowId}` } : {}
    const { report } = await jsonOf(call, ref.server, 'MANAGE_TEST_REPORT', { action: 'get', report_id: ref.reportId, ...target })
    if (!isJson(report)) throw new Error('Refold sent no test report')
    return { note: `${str(report.overall).replace(/_/g, ' ')} · ${str(report.met)} met, ${str(report.failed)} failed, ${str(report.not_verified)} not verified`, text: reportText(report) }
  }
  if (ref.kind === 'mapping') {
    const entities: Json[] = []
    let offset: unknown = 0
    let note = ''
    for (let page = 0; page < MAPPING_PAGES && typeof offset === 'number'; page++) {
      const body = await jsonOf(call, ref.server, 'GET_MAPPING', { policy_id: ref.policyId, limit: MAPPING_PAGE, offset })
      entities.push(...list(body.entities).filter(e => list(e.field_mappings).length > 0))
      offset = body.next_offset
      note = typeof offset === 'number' ? `The first ${offset} fields` : ''
    }
    const count = entities.reduce((n, e) => n + list(e.field_mappings).length, 0)
    return { note: note || `${count} ${count === 1 ? 'field' : 'fields'} mapped`, text: mappingText(entities) }
  }
  const text = await resultOf(call, ref.server, 'read_file', { file_path: ref.path, limit: READ_LINES, ...(ref.target ? { target: ref.target } : {}) })
  // read_file answers a refusal (a missing file, another session's artifact) as plain text, not as an error.
  if (/^\s*(error|\[blocked)/i.test(text)) throw new Error(text.replace(/^\s*error:\s*/i, '').slice(0, 300))
  const lines = text.split('\n')
  const isNumbered = /^\s*\d+(\t|→)/.test(lines[0] ?? '')
  const body = isNumbered ? lines.map(l => l.replace(/^\s*\d+(\t|→)/, '')).join('\n') : text
  // read_file returns at most READ_LINES lines: a file that fills them may go on.
  const isCut = lines.filter(l => /^\s*\d+(\t|→)/.test(l)).length >= READ_LINES
  if (ref.kind === 'map') {
    const map = jsonIn(body)
    if (map === null) throw new Error(isCut ? 'The process map is too long to show here: open it in Refold' : 'Refold sent a process map that could not be read')
    return { note: mapNote(map), text: mapText(map) }
  }
  return { note: isCut ? `${ref.path} · Too long to show here in full: the rest is in Refold.` : ref.path, text: body.replace(/^---\n[\s\S]*?\n---\n/, '') }
}

const isSame = (a: DocumentRef, b: DocumentRef): boolean => JSON.stringify({ ...a, title: '' }) === JSON.stringify({ ...b, title: '' })

// Loads can overlap (Refresh, the refresh after an answer): only the newest one started is drawn.
let loads = 0

async function show($: EngineInterface, ref: DocumentRef): Promise<void> {
  const load_ = ++loads
  await update($, shown, was => (was !== null && isSame(was.ref, ref) ? { ...was, ref } : { ref, status: 'loading' as const, note: '', text: '' }))
  let next: Shown
  try {
    const { note, text } = await load((s, t, a) => $.mcp.call(s, t, a), ref)
    const isCut = text.length > MAX_TEXT
    const cut = ref.kind === 'plan' ? 'Too long to show here in full: read it on the project\'s Documents page before approving.' : 'Too long to show here in full: the rest is in Refold.'
    next = { ref, status: 'ready', note: isCut ? `${note} · ${cut}` : note, text: withoutImages(isCut ? `${text.slice(0, MAX_TEXT)}\n\n…${cut}` : text) }
  } catch (error) {
    next = { ref, status: 'failed', note: '', text: error instanceof Error ? error.message : String(error) }
  }
  // Another document may have been opened, or a newer load started, while this one loaded.
  await update($, shown, now => (load_ === loads && now !== null && isSame(now.ref, ref) ? next : now))
}

async function openPanel($: EngineInterface, ref: DocumentRef): Promise<void> {
  const loading = show($, ref)
  const { isPlaced } = await $.ui.open({ id: PANE, title: LABEL[ref.kind] })
  if (!isPlaced) $.ui.toast('The panel needs a wider window')
  await loading
}

type DrawnCall = { tool: string; input: unknown; output?: unknown; isRunning: boolean; isErrored: boolean; isInterrupted: boolean }

const savedByCall = (c: DrawnCall): DocumentRef | null => (c.isRunning || c.isErrored || c.isInterrupted ? null : savedBy(c.tool, c.input, c.output))
const labelOf = (ref: DocumentRef): string => (ref.kind === 'file' ? ref.title : LABEL[ref.kind])

// Every document button wears the Refold palette, the same for each kind: a charcoal chip with a blue edge and white
// text. Only its mark, in cyan, says what it opens. Hex, not theme keys: the chip paints its own fill, so it reads
// the same in a light or dark theme.
const CHIP = { fill: '#191B20', edge: '#0057FF', mark: '#04CFFF', text: '#FFFFFF' } as const
const MARK = { plan: '▤', mapping: '⇄', report: '✓', file: '▢', map: '⇶' } as const

/** The button that opens a saved document: a coloured chip on the desktop and in the terminal; VS Code and the
 * mobile apps draw its label alone. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function openButton(els: any, key: string, ref: DocumentRef, onPress: () => void) {
  const { Box, Button, Text } = els
  const label = labelOf(ref)
  return (
    <Button key={key} label={label} plain onPress={onPress}>
      <Box backgroundColor={CHIP.fill} borderStyle="round" borderColor={CHIP.edge} paddingX={1} gap={1}>
        <Text color={CHIP.mark} bold>
          {MARK[ref.kind]}
        </Text>
        <Text color={CHIP.text} bold>
          {label}
        </Text>
      </Box>
    </Button>
  )
}

export const register: Register = on => {
  // An open plan follows what happens to it: a new version, or the user's answer (recorded just after the question).
  // A new plan saved while one is open replaces it, so the panel shows the plan Claude is about to ask about.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    const tool: string = e.tool
    const openDoc = await read($, shown)
    if (openDoc === null || openDoc.ref.kind !== 'plan') return ran
    if (/__GEN_DOC$/.test(tool)) {
      const saved = 'deny' in ran && ran.deny ? null : ran.isError ? null : savedBy(tool, e, ran.result ?? ran.content) // an MCP call's arguments are on `e` itself
      if (saved !== null) $.clock.after(1500, () => show($, saved))
    } else if (tool === 'AskUserQuestion') {
      // Refold records the answer just after the question returns; a slow save is caught by the second read.
      for (const ms of [1500, 5000]) $.clock.after(ms, () => show($, openDoc.ref))
    }
    return ran
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const row = await next(e)
    const ref = savedByCall(e.props)
    if (ref === null) return row
    const els = $.ui.resolve(e)
    const { Box } = els
    return (
      <Box flexDirection="column">
        {row}
        <Box>
          {openButton(els, `refold-open-${e.props.tool_use_id}`, ref, () => openPanel($, ref))}
        </Box>
      </Box>
    )
  })

  // Claude folds a run of calls into one line ("Called plugin:refold:refold"), which hides their rows: the buttons go
  // under that line, one for each document the run saved.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const line = await next(e)
    if (e.props.isExpanded) return line
    const refs: DocumentRef[] = []
    for (const call of e.props.calls) {
      const ref = savedByCall(call)
      if (ref !== null) refs.splice(0, refs.length, ...refs.filter(r => !isSame(r, ref)), ref)
    }
    if (refs.length === 0) return line
    const els = $.ui.resolve(e)
    const { Box } = els
    return (
      <Box flexDirection="column">
        {line}
        <Box gap={1}>
          {refs.map((ref, i) => openButton(els, `refold-open-${i}`, ref, () => openPanel($, ref)))}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Markdown, Text } = $.ui.resolve(e)
    const doc = await read($, shown)
    if (doc === null) return <Text dimColor>No document is open.</Text>
    return (
      <Box flexDirection="column" gap={1}>
        <Box gap={1} justifyContent="space-between">
          <Text bold>{doc.ref.title}</Text>
          <Button key="refresh" label="Refresh" onPress={() => show($, doc.ref)} />
        </Box>
        {doc.note !== '' && <Text dimColor>{doc.note}</Text>}
        {doc.status === 'loading' && <Text dimColor>Loading from Refold…</Text>}
        {doc.status === 'failed' && <Text color="error">Could not load it from Refold: {doc.text}</Text>}
        {doc.status === 'ready' && <Markdown text={doc.text} />}
      </Box>
    )
  })
}
