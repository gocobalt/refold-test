// The button on a call that saved a document in Refold, and the side panel that shows the saved copy.
//
// The panel never draws what Claude wrote: it draws what Refold returned when Claude read the document back, so what
// the user reads before approving a plan is what was saved: all of its text, header included, which is exactly what
// the approval covers (the flow diagram is not part of it). The panel calls no tool itself: its button puts the read
// request in the prompt box, and the user sends it.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { DocumentRef, Shown } from '../types'

const PANE = 'refold-document'
const shown = atom({ plugin: 'refold-test', key: 'shown' } as const, null, { shape: 'shown-1' })

type Json = Record<string, unknown>

const LABEL = { plan: 'Implementation plan', mapping: 'Field mapping', report: 'Test report', file: 'Open document', map: 'Process map' } as const
// The project's process map: one JSON file per project, saved by Refold's process map hook when it is written.
const MAP_PATH = '/artifacts/process-map.json'
// Longest text the panel draws; the surface refuses a drawing over 100,000 characters.
const MAX_TEXT = 90_000
const READ_LINES = 2000
const MAPPING_PAGE = 200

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

/** What Claude is asked to call to read the document back from Refold. */
export function readRequest(ref: DocumentRef): string {
  const how =
    ref.kind === 'plan'
      ? `MANAGE_CONTEXT with action=get, include_plan=true, target=workflow:${ref.workflowId}`
      : ref.kind === 'report'
        ? `MANAGE_TEST_REPORT with action=get, report_id=${ref.reportId}${ref.workflowId ? `, target=test:${ref.workflowId}` : ''}`
        : ref.kind === 'mapping'
          ? `GET_MAPPING with policy_id=${ref.policyId}, limit=${MAPPING_PAGE}, offset=0`
          : `read_file with file_path=${ref.path}, limit=${READ_LINES}${ref.target ? `, target=${ref.target}` : ''}`
  return `Show "${ref.title}" in the Refold panel: call ${how}. The panel shows the result, so don't repeat it in the chat.`
}

function finished(ref: DocumentRef, note: string, text: string): Shown {
  const isCut = text.length > MAX_TEXT
  const cut = ref.kind === 'plan' ? 'Too long to show here in full: read it on the project\'s Documents page before approving.' : 'Too long to show here in full: the rest is in Refold.'
  return { ref, status: 'ready', note: isCut ? `${note} · ${cut}` : note, text: withoutImages(isCut ? `${text.slice(0, MAX_TEXT)}\n\n…${cut}` : text) }
}

/** The open document, from a finished Refold read call Claude made; null when the call read something else. */
export function readBy(ref: DocumentRef, tool: string, input: Json, text: string, isError: boolean): Shown | null {
  const named = /^mcp__(.*refold.*)__(MANAGE_CONTEXT|MANAGE_TEST_REPORT|GET_MAPPING|read_file)$/i.exec(tool)
  if (!named || named[1] !== ref.server) return null
  const name = named[2]
  const isMine =
    ref.kind === 'plan'
      ? name === 'MANAGE_CONTEXT' && input.include_plan === true && str(input.target) === `workflow:${ref.workflowId}`
      : ref.kind === 'report'
        ? name === 'MANAGE_TEST_REPORT' && str(input.report_id) === ref.reportId
        : ref.kind === 'mapping'
          ? name === 'GET_MAPPING' && str(input.policy_id) === ref.policyId
          : name === 'read_file' && str(input.file_path) === ref.path
  if (!isMine) return null
  const failed = (why: string): Shown => ({ ref, status: 'failed', note: '', text: why.slice(0, 300) })
  if (isError) return failed(text || 'Refold did not answer')
  if (ref.kind === 'plan') {
    const plan = jsonIn(text)?.plan
    return isJson(plan) && str(plan.content) ? finished(ref, planNote(plan), planText(plan)) : failed('This workflow has no saved plan')
  }
  if (ref.kind === 'report') {
    const report = jsonIn(text)?.report
    if (!isJson(report)) return failed('Refold sent no test report')
    return finished(ref, `${str(report.overall).replace(/_/g, ' ')} · ${str(report.met)} met, ${str(report.failed)} failed, ${str(report.not_verified)} not verified`, reportText(report))
  }
  if (ref.kind === 'mapping') {
    const body = jsonIn(text)
    if (body === null) return failed('Refold sent no mapping')
    const entities = list(body.entities).filter(e => list(e.field_mappings).length > 0)
    const count = entities.reduce((n, e) => n + list(e.field_mappings).length, 0)
    const note = typeof body.next_offset === 'number' ? `The first ${body.next_offset} fields: ask Claude for the next page` : `${count} ${count === 1 ? 'field' : 'fields'} mapped`
    return finished(ref, note, mappingText(entities))
  }
  // read_file answers a refusal (a missing file, another session's artifact) as plain text, not as an error.
  if (/^\s*(error|\[blocked)/i.test(text)) return failed(text.replace(/^\s*error:\s*/i, ''))
  const lines = text.split('\n')
  const isNumbered = /^\s*\d+(\t|→)/.test(lines[0] ?? '')
  const body = isNumbered ? lines.map(l => l.replace(/^\s*\d+(\t|→)/, '')).join('\n') : text
  const isCut = lines.filter(l => /^\s*\d+(\t|→)/.test(l)).length >= READ_LINES
  if (ref.kind === 'map') {
    const map = jsonIn(body)
    return map === null ? failed(isCut ? 'The process map is too long to show here: open it in Refold' : 'Refold sent a process map that could not be read') : finished(ref, mapNote(map), mapText(map))
  }
  return finished(ref, isCut ? `${ref.path} · Too long to show here in full: the rest is in Refold.` : ref.path, body.replace(/^---\n[\s\S]*?\n---\n/, ''))
}

const isSame = (a: DocumentRef, b: DocumentRef): boolean => JSON.stringify({ ...a, title: '' }) === JSON.stringify({ ...b, title: '' })

/** Opens the document as waiting, and puts the read request in the prompt box: the user sends it, Claude reads the
 * document from Refold, and the tool.call hook below draws the result. The panel itself calls no tool. */
async function show($: EngineInterface, ref: DocumentRef): Promise<void> {
  await update($, shown, was => (was !== null && isSame(was.ref, ref) ? { ...was, ref } : { ref, status: 'loading' as const, note: '', text: '' }))
  await $.prompt.fill({ text: readRequest(ref) })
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
  // The open document follows Claude's own read calls: the first one the panel asked for, and any later one (a
  // refresh is Claude reading it again). Nothing here calls a tool or sends anything.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if ('deny' in ran && ran.deny) return ran
    const open = await read($, shown)
    if (open === null) return ran
    const got = readBy(open.ref, e.tool, e as unknown as Json, textOf(ran.text ?? ran.result), ran.isError === true)
    if (got !== null) await update($, shown, now => (now !== null && isSame(now.ref, open.ref) ? got : now))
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
    const { Box, Markdown, Text } = $.ui.resolve(e)
    const doc = await read($, shown)
    if (doc === null) return <Text dimColor>No document is open.</Text>
    return (
      <Box flexDirection="column" gap={1}>
        <Text bold>{doc.ref.title}</Text>
        {doc.note !== '' && <Text dimColor>{doc.note}</Text>}
        {doc.status === 'loading' && <Text dimColor>Send the request in the prompt box: Claude reads it from Refold, and it shows here.</Text>}
        {doc.status === 'failed' && <Text color="error">Could not load it from Refold: {doc.text}</Text>}
        {doc.status === 'ready' && <Markdown text={doc.text} />}
      </Box>
    )
  })
}
