// The landing page is one tall painting, cut into floors. Every number here is in
// pixels of a 1440-wide page and matches where the painting leaves room.
const art = import.meta.glob<string>('../../art/*.webp', { eager: true, import: 'default', query: '?url' })
const shots = import.meta.glob<string>('../../../assets/screenshots/*-light.{webp,webm}', { eager: true, import: 'default', query: '?url' })

export type Box = readonly [x: number, y: number, w: number, h: number]
export type Link = readonly [text: string, page: string]

export const painting = (floor: string, size: 1440 | 2160 | 'phone') => art[`../../art/${floor}-${size}.webp`]
export const room = (name: string) => art[`../../art/${name}.webp`]
export const screenshot = (file: string) => shots[`../../../assets/screenshots/${file}`]

/** Which part of a screenshot fills its window, as fractions of the picture: left edge, top edge, width. */
export type Crop = readonly [x: number, y: number, w: number]

export interface Floor {
  id: string
  height: number
  wall: Box
  title: string
  body: string
  links: readonly Link[]
  shot: { file: string; alt: string; box: Box; crop: Crop; phone: Crop }
}

export const COMMAND =
  'Install Hundredfold on this computer and get it set up for me. Follow https://raw.githubusercontent.com/hundredfoldhq/hundredfold/main/INSTALL.md'

export const board: Floor = {
  id: 'board',
  height: 1162,
  wall: [966, 306, 396, 542],
  title: 'Every job is on the board.',
  body: 'Work lives in Todos, not in a chat you have to keep open. Each one has an owner, a status, a discussion and a history. Agents take work from the board, hand parts to each other, and move it to In review when it’s ready for you.',
  links: [['Todos', '/todos'], ['Delegation', '/delegation']],
  shot: { file: 'todos-board-light.webp', alt: 'The Todo board, with cards in To do, Blocked, In progress, In review and Closed columns.', box: [88, 334, 830, 488], crop: [0, 0, 1], phone: [0.055, 0.2, 0.55] },
}

export const decide: Floor = {
  id: 'decide',
  height: 1208,
  wall: [64, 268, 340, 574],
  title: 'They ask when it’s your call.',
  body: 'An agent that needs a decision gives you the options and says which one it would pick. Answer in the chat, on the Todo or by voice. Everything that’s waiting on you sits in one list, called Attention.',
  links: [['What needs you', '/needs-you']],
  shot: { file: 'decision-light.webp', alt: 'An agent called Forge asks how late a member can skip next week’s box. It gives three options and recommends the first.', box: [430, 326, 936, 500], crop: [0.232, 0.135, 0.755], phone: [0.255, 0.41, 0.45] },
}

export const team: Floor = {
  id: 'team',
  height: 1060,
  wall: [240, 68, 962, 172],
  title: 'Every agent has a name, a job and a manager.',
  body: 'Group agents into departments, and give each one its own instructions and its own engine. Managers delegate, and results come back to whoever asked.',
  links: [['Agents', '/agents'], ['Departments', '/departments']],
  shot: { file: 'organization-light.webp', alt: 'The org map: an assistant called Atlas at the top, with the agents of four departments below.', box: [214, 297, 1010, 328], crop: [0.0597, 0.285, 0.926], phone: [0.055, 0.285, 0.4] },
}

export const calendar: Floor = {
  id: 'calendar',
  height: 1186,
  wall: [944, 300, 424, 522],
  title: 'Your week, planned around your life.',
  body: 'The calendar fits Todos around your meetings, your lunch and your days off. It warns you when a deadline is at risk, and plans again when something moves. You can connect Google Calendar too.',
  links: [['Plan your week', '/calendar-planning'], ['Google Calendar', '/calendar-google']],
  shot: { file: 'calendar-week-light.webp', alt: 'A week in the calendar, with Todos planned around packing day, lunch and the school run, and one deadline marked at risk.', box: [130, 330, 768, 480], crop: [0, 0, 1], phone: [0.04, 0.03, 0.42] },
}

export const engines: Floor = {
  id: 'engines',
  height: 1106,
  wall: [91, 66, 469, 407],
  title: 'Eight engines, side by side.',
  body: 'Hundredfold adds no AI of its own. It runs the real tools, on your own accounts. When one reaches its usage limit, a fallback chain moves the work to the next engine or account on your list.',
  links: [['Engines', '/engines'], ['Fallback chains', '/fallback-chains']],
  shot: { file: 'engines-light.webp', alt: 'The Engines page, showing how much of each usage limit is left for two Claude accounts and one Codex account.', box: [588, 88, 744, 382], crop: [0.13, 0.1, 0.775], phone: [0.135, 0.11, 0.53] },
}

/** One plaque under each painted machine: centre x, and the engine's name. */
export const plaques: readonly (readonly [x: number, name: string])[] = [
  [170, 'Claude'], [337, 'Codex'], [499, 'Grok'], [655, 'Antigravity'], [809, 'Pi'], [961, 'opencode'], [1114, 'Muse Code'], [1269, 'Hermes'],
]

export const workspace: Floor = {
  id: 'workspace',
  height: 1200,
  wall: [50, 290, 422, 588],
  title: 'Chats, Todos and terminals in one window.',
  body: 'Split the screen however you like. Open a real terminal next to the chat, or type straight into the engine’s own terminal view, which most engines have.',
  links: [['The workspace', '/workspace'], ['Terminals', '/terminals']],
  shot: { file: 'terminal-light.webp', alt: 'The workspace split three ways: a chat on the left, a terminal with passing tests at the top right, and a Todo below it.', box: [510, 346, 842, 500], crop: [0, 0, 1], phone: [0.515, 0.0, 0.485] },
}

export const phones: readonly { file: string; alt: string; box: Box }[] = [
  { file: 'chat-phone-light.webp', alt: 'A chat with an agent on a phone.', box: [362, 377, 206, 364] },
  { file: 'todos-board-phone-light.webp', alt: 'The Todo board on a phone.', box: [618, 376, 204, 364] },
  { file: 'calendar-week-phone-light.webp', alt: 'The calendar on a phone.', box: [872, 377, 208, 364] },
]

export const night: readonly { room: string; x: number; title: string; body: string; link: Link }[] = [
  { room: 'night-1', x: 70, title: 'Cron jobs', body: 'Run an agent on a schedule, and keep the history of every run.', link: ['Set a schedule', '/cron'] },
  { room: 'night-2', x: 401, title: 'Heartbeats', body: 'Let a chat wake itself up to check on something that takes a while.', link: ['How heartbeats work', '/heartbeats'] },
  { room: 'night-3', x: 729, title: 'Board hooks', body: 'When a Todo changes, start an agent, run a command or send a message.', link: ['Set up a hook', '/board-hooks'] },
  { room: 'night-4', x: 1057, title: 'Auto-Dispatch', body: 'Start work that’s ready when you have usage to spare. Each hourly check uses a little of it.', link: ['How it decides', '/auto-dispatch'] },
]

export const directory: readonly { title: string; links: readonly Link[] }[] = [
  { title: 'Your agents', links: [['Agents', '/agents'], ['Delegation', '/delegation'], ['Departments', '/departments'], ['Skills', '/skills'], ['Notes', '/notes']] },
  { title: 'The work', links: [['Todos', '/todos'], ['What needs you', '/needs-you'], ['Board hooks', '/board-hooks'], ['Auto-Dispatch', '/auto-dispatch'], ['Stalled work', '/stalled-work']] },
  { title: 'Calendar', links: [['Plan your week', '/calendar-planning'], ['Deadlines', '/calendar-deadlines'], ['Repeating Todos', '/calendar-repeating'], ['Days off', '/calendar-time-off'], ['Google Calendar', '/calendar-google']] },
  { title: 'Talk and see', links: [['Custom apps', '/apps'], ['Voice mode', '/voice'], ['Workspace', '/workspace'], ['Search', '/search'], ['Files', '/files']] },
  { title: 'Engines', links: [['All eight engines', '/engines'], ['Accounts', '/accounts'], ['Usage limits', '/usage-limits'], ['Fallback chains', '/fallback-chains'], ['Statistics', '/statistics'], ['Spending caps', '/spending-caps']] },
  { title: 'Connections', links: [['Slack', '/connector-slack'], ['Discord', '/connector-discord'], ['Telegram', '/connector-telegram'], ['WhatsApp', '/connector-whatsapp'], ['MCP servers', '/mcp-servers'], ['Use it from Claude', '/remote-mcp']] },
  { title: 'People', links: [['People', '/people'], ['Private boards', '/private-boards'], ['Sign-in', '/sign-in'], ['Security', '/security'], ['Alerts', '/alerts']] },
  { title: 'Running it', links: [['Docker', '/docker'], ['Other machines', '/remote-execution'], ['Desktop and phone', '/desktop-and-mobile'], ['Backups', '/backups'], ['Upgrades', '/upgrading'], ['Command line', '/cli']] },
]

/** Light laid over the painting: a pulse running down a parcel tube, or a glow that breathes. */
export const lights: Record<string, readonly { box: Box; glow?: string; seconds: number }[]> = {
  hero: [
    { box: [3, 182, 40, 500], seconds: 5 },
    { box: [1382, 590, 52, 420], seconds: 4.4 },
    { box: [1262, 70, 110, 90], glow: '#ffd27a', seconds: 0.45 },
  ],
  board: [{ box: [4, 100, 48, 960], seconds: 7 }, { box: [1380, 90, 48, 970], seconds: 8 }],
  decide: [{ box: [4, 104, 50, 800], seconds: 6.5 }],
  calendar: [{ box: [4, 100, 44, 780], seconds: 6.5 }],
  engines: [
    { box: [4, 60, 46, 700], seconds: 6 },
    { box: [300, 780, 90, 110], glow: '#ffb14a', seconds: 2.2 },
    { box: [435, 660, 110, 280], glow: '#7fdcff', seconds: 3.4 },
    { box: [760, 660, 110, 280], glow: '#ffa25e', seconds: 2.8 },
    { box: [1190, 710, 150, 150], glow: '#6fc4ff', seconds: 4 },
  ],
  workspace: [{ box: [4, 100, 40, 830], seconds: 6.5 }, { box: [1392, 280, 42, 820], seconds: 7.5 }, { box: [560, 1030, 80, 80], glow: '#a9e4ff', seconds: 0.4 }],
  night: [{ box: [1, 210, 40, 660], seconds: 6 }, { box: [1396, 210, 40, 660], seconds: 7 }, { box: [440, 380, 90, 90], glow: '#ffc26b', seconds: 1.3 }],
  lobby: [{ box: [2, 66, 40, 780], seconds: 6 }, { box: [1396, 66, 40, 780], seconds: 7 }],
}
