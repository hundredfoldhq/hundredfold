// Three chats that hold every kind of row a transcript draws beside plain messages: the gateway's notices, the
// receipts of a Todo or a workflow, and the work of a turn (tools, thinking, files). Every string is generic.
import crypto from 'node:crypto'

const MINUTE = 60_000

const NOTICE_ROWS = [
  ['user', 'Tell me when something happens on the release checklist.'],
  ['notification', '🏷️ SAN-1 · Alex\nCould you check the print stylesheet before the candidate goes out? The footer overlaps the last table row on Letter paper, and the heading sizes look different from the screen version.'],
  ['notification', '💬 SAN-2 · Reviewer\nThe copy reads well. One question on the second paragraph.'],
  ['notification', '🌿 2 child Todos settled · SAN-1\nSAN-3 Collect the open issues: done\nSAN-4 Cut the release candidate: in review'],
  ['notification', '📋 SAN-5 · delegated to you\nInvestigate slow search results'],
  ['notification', '⏰ Check whether the smoke suite has finished.'],
  ['notification', '⏸ SAN-5 quiet for 20 min: asked to carry on'],
  ['notification', '⚠️ SAN-5 stalled: quiet after a nudge'],
  ['notification', 'Decision answered: Ship it on Thursday'],
  ['notification', '🗜️ Auto-compacted this session before the next message (168k tokens, past its budget of 160k).'],
  ['notification', '🔀 Switched from Claude Opus to Claude Sonnet (from the next message)'],
  ['notification', '⏳ Claude usage limit reached. This chat resumes at 16:00.'],
  ['notification', '✅ Claude usage limit has reset.'],
  ['notification', 'This chat was renamed.'],
  ['notification', 'Fell back to another model', { fallbackHop: {
    from: 'claude||opus', fromLabel: 'Claude Opus', to: 'claude||sonnet', toLabel: 'Claude Sonnet', reason: 'rate-limit',
    skipped: [{ key: 'codex||gpt-5', reason: 'unavailable' }],
  } }],
  ['assistant', 'I will pass each of these on as it comes in.', { assistantPhase: 'final' }],
]

// A block's own status, which the gateway asks for, beside the Todo's or the run's.
const BLOCK_STATUS = { executing: 'running', in_review: 'waiting', done: 'done', blocked: 'waiting', parked: 'waiting' }

const todo = (id, title, status, extra = {}) => ({
  id: `rows-${id}`, type: 'todo-activity', version: 1, status: BLOCK_STATUS[status], title,
  payload: { todoId: id, rootId: id, action: 'status', status, assignee: 'reviewer', updatedAt: '2026-03-02T09:30:00.000Z', preview: 'Moved by the reviewer', ...extra },
})
const created = (id, title, parentId) => ({
  id: `rows-made-${id}`, type: 'todo-activity', version: 1, status: parentId ? 'queued' : 'running', title,
  payload: { todoId: id, rootId: 'SAN-6', ...(parentId ? { parentId } : {}), action: 'created', status: parentId ? 'backlog' : 'executing', assignee: 'reviewer' },
})
const workflow = (id, title, runStatus, extra) => ({
  id: `rows-${id}`, type: 'workflow-run', version: 1, status: BLOCK_STATUS[runStatus], title,
  payload: { workflowId: 'release', runId: id, action: 'run', runStatus, startedAt: '2026-03-02T09:30:00.000Z', completedSteps: 12, totalSteps: 25, ...extra },
})

const RECEIPTS = [
  todo('SAN-1', 'Draft the release checklist', 'executing'),
  todo('SAN-2', 'Review the onboarding copy', 'in_review', { parentId: 'SAN-1' }),
  todo('SAN-7', 'Publish the changelog', 'done'),
  todo('SAN-5', 'Investigate slow search results with a title long enough to need cutting short', 'blocked', { latestError: 'The search index could not be read.' }),
  workflow('run-1', 'Release candidate', 'parked', { parkedDescription: 'Approve the candidate build' }),
  { id: 'rows-flow', type: 'workflow-definition', version: 3, status: 'done', title: 'Weekly digest', payload: { workflowId: 'digest', action: 'updated', definitionStatus: 'active', preview: 'Added a summary step' } },
]
const BURST = [
  created('SAN-6', 'Prepare the release'),
  ...['Freeze the branch', 'Run the smoke suite', 'Write the notes', 'Tag the candidate', 'Publish the packages', 'Tell the team', 'Close the milestone', 'Tidy the board']
    .map((title, i) => created(`SAN-${i + 10}`, title, 'SAN-6')),
]
const ACTIVITY_ROWS = [
  ['user', 'Set up the release and keep me posted.'],
  ...RECEIPTS.map((block) => ['assistant', block.title, null, { blocks: [block] }]),
  ...BURST.map((block) => ['assistant', block.title, null, { blocks: [block] }]),
]

const tool = (name, input, output, extra = {}) => ['assistant', `Used ${name}`, { tool: { input, output, ...extra } }, { tool: name }]
const WORK_ROWS = [
  ['user', 'Find out why the smoke suite is slow.'],
  ['thinking', 'The suite starts a browser for each file.\nSharing one should help.'],
  tool('Read', { file_path: 'tests/smoke.config.ts' }, 'export const workers = 1'),
  tool('Bash', { command: 'pnpm test:smoke --list' }, '42 tests in 9 files'),
  ['assistant', 'The suite runs on one worker. I will raise it and time both.'],
  tool('Edit', { file_path: 'tests/smoke.config.ts', old_string: 'workers = 1', new_string: 'workers = 4' }, 'Edit applied successfully.'),
  ['assistant', [
    '## What I found', '', 'The suite ran on **one worker**. With four it takes a third of the time.', '',
    '| Workers | Time |', '| --- | --- |', '| 1 | 9m 10s |', '| 4 | 3m 02s |', '',
    '<analysis>', 'Eight workers gave nothing more on this machine.', '</analysis>', '',
    '### Next', '- Keep the setting in `tests/smoke.config.ts`', '- Watch the first run on the slower machine',
  ].join('\n'), { assistantPhase: 'final' }, { media: [{ type: 'file', url: '/api/files/rows-timings', name: 'timings.csv', mimeType: 'text/csv', size: 2048 }] }],
  ['user', 'Here is the log from the slower machine.', null, { media: [{ type: 'file', url: '/api/files/rows-log', name: 'smoke-run.log', mimeType: 'text/plain', size: 48_128 }, { type: 'audio', url: '/api/files/rows-clip', name: 'note.webm', mimeType: 'audio/webm', duration: 14, waveform: Array.from({ length: 40 }, (_, i) => 0.25 + 0.6 * Math.abs(Math.sin(i / 3))) }] }],
  ['thinking', 'The log says the browser download is what takes the time.'],
  ...Array.from({ length: 11 }, (_, i) => tool('Grep', { pattern: `step ${i + 1}`, path: 'logs' }, `logs/smoke-run.log:${i + 1}: step ${i + 1}`)),
  tool('Bash', { command: 'pnpm exec playwright install' }, 'The download timed out.', { isError: true }),
  ['assistant', 'Steps for the slower machine', null, { blocks: [{ id: 'rows-tasks', type: 'task-list', version: 1, status: 'running', title: 'Steps for the slower machine', payload: { items: [
    { id: 'a', text: 'Cache the browser download', status: 'done' },
    { id: 'b', text: 'Run the suite twice', status: 'running' },
    { id: 'c', text: 'Compare the timings', status: 'queued' },
  ] } }] }],
  tool('Edit', { file_path: 'tests/smoke.config.ts', old_string: "retries = 0\nworkers = 4", new_string: "retries = 1\nworkers = 4" }, 'Edit applied successfully.'),
]

const CHATS = [[13, 'Chat notices', NOTICE_ROWS], [14, 'Chat receipts', ACTIVITY_ROWS], [15, 'Chat work', WORK_ROWS]]

/** Where each chat is found again once the gateway is up: the fixture's key, its sandbox number and its title. */
export const CHAT_ROWS_FIXTURES = [['chatNoticesSession', 13, 'Chat notices'], ['chatReceiptsSession', 14, 'Chat receipts'], ['chatWorkSession', 15, 'Chat work']]

const json = (value) => (value ? JSON.stringify(value) : null)

export function seedChatRows(db) {
  const now = Date.now()
  const stamp = new Date(now).toISOString()
  const session = db.prepare(`
    INSERT INTO sessions (
      id, engine, source, source_ref, connector, session_key, model, title,
      prompt_excerpt, status, total_cost, total_turns, last_context_tokens,
      created_at, last_activity
    ) VALUES (?, 'claude', 'web', ?, 'web', ?, 'opus', ?, ?, 'idle', 0, 2, 900, ?, ?)
  `)
  const columns = new Set(db.prepare('PRAGMA table_info(messages)').all().map((column) => column.name))
  if (!columns.has('media')) throw new Error('the messages table has no media column')
  const message = db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, seq, tool_call, tool_id, meta, blocks, media) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  for (const [n, title, rows] of CHATS) {
    const id = crypto.randomUUID()
    session.run(id, `sandbox:${n}`, `web:sandbox:${n}`, title, title, stamp, stamp)
    rows.forEach(([role, content, meta, extra], i) => message.run(
      crypto.randomUUID(), id, role, content, now - 4 * MINUTE + i * 1_000, i + 1,
      extra?.tool ?? null, extra?.tool ? `rows-tool-${i}` : null, json(meta), json(extra?.blocks), json(extra?.media),
    ))
  }
}
