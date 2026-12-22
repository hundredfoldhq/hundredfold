// The landing page is one tall painting, cut into floors. Every number here is in
// pixels of a 1440-wide page and matches where the painting leaves room.
const art = import.meta.glob<string>('../../art/*.webp', { eager: true, import: 'default', query: '?url' })
const shots = import.meta.glob<string>('../../../assets/screenshots/*-light.{webp,webm}', { eager: true, import: 'default', query: '?url' })

export type Box = readonly [x: number, y: number, w: number, h: number]
export type Link = readonly [text: string, page: string]

export const painting = (floor: string, size: 1440 | 2160 | 'phone') => art[`../../art/${floor}-${size}.webp`]
/** Size of each phone strip, so the page holds its place while they load. */
export const strips: Record<string, readonly [w: number, h: number]> = { board: [880, 480], calendar: [1000, 480], decide: [1040, 540], engines: [1040, 512], ground: [1080, 733], lobby: [1040, 660], reach: [670, 400], team: [960, 540], workspace: [940, 430] }
export const layer = (name: string, size: 1440 | 2160) => art[`../../art/sky-${name}-${size}.webp`]
export const picture = (name: string) => art[`../../art/${name}.webp`]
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
  height: 1126,
  wall: [966, 306, 396, 542],
  title: 'Every job is on the board.',
  body: 'Work lives in Todos, not in a chat you have to keep open. Each one has an owner, a status, a discussion and a history. Agents take work from the board, hand parts to each other, and move it to In review when it’s ready for you.',
  links: [['Todos', '/todos'], ['Delegation', '/delegation']],
  shot: { file: 'todos-board-light.webp', alt: 'The Todo board, with cards in To do, Blocked, In progress, In review and Closed columns.', box: [88, 334, 830, 488], crop: [0, 0, 1], phone: [0.055, 0.2, 0.55] },
}

export const decide: Floor = {
  id: 'decide',
  height: 1158,
  wall: [64, 268, 340, 574],
  title: 'They ask when it’s your call.',
  body: 'An agent that needs a decision gives you the options, and can mark the one it recommends. Answer in the chat, on the Todo or by voice. Questions waiting for you sit in one list, called Attention.',
  links: [['What needs you', '/needs-you']],
  shot: { file: 'decision-light.webp', alt: 'An agent called Forge asks how late a member can skip next week’s box. It gives three options and recommends the first.', box: [430, 326, 936, 500], crop: [0.232, 0.135, 0.755], phone: [0.255, 0.41, 0.45] },
}

export const team: Floor = {
  id: 'team',
  height: 1100,
  wall: [236, 62, 970, 260],
  title: 'Every agent has a name, a job and a manager.',
  body: 'Group agents into departments, and give each one its own instructions and its own engine. Managers delegate, and results come back to whoever asked.',
  links: [['Agents', '/agents'], ['Departments', '/departments']],
  shot: { file: 'organization-light.webp', alt: 'The org map: an assistant called Atlas at the top, with the agents of four departments below.', box: [214, 377, 1010, 328], crop: [0.0597, 0.287, 0.926], phone: [0.622, 0.28, 0.373] },
}

export const calendar: Floor = {
  id: 'calendar',
  height: 1142,
  wall: [944, 300, 424, 522],
  title: 'Your week, planned around your life.',
  body: 'The calendar fits Todos around your meetings, your lunch and your days off. It warns you when a deadline is at risk, and plans again when something moves. You can connect Google Calendar too.',
  links: [['Plan your week', '/calendar-planning'], ['Google Calendar', '/calendar-google']],
  shot: { file: 'calendar-week-light.webp', alt: 'A week in the calendar, with Todos planned around packing day, lunch and the school run, and one deadline marked at risk.', box: [130, 330, 768, 480], crop: [0, 0, 1], phone: [0.04, 0.03, 0.42] },
}

export const engines: Floor = {
  id: 'engines',
  height: 1144,
  wall: [91, 66, 469, 489],
  title: 'Eight engines, side by side.',
  body: 'Hundredfold adds no AI of its own. It runs the real tools, on your own accounts. When one reaches its usage limit, a fallback chain moves the work to the next engine or account on your list.',
  links: [['Engines', '/engines'], ['Fallback chains', '/fallback-chains']],
  shot: { file: 'engines-light.webp', alt: 'The Engines page, showing how much of each usage limit is left for two Claude accounts and one Codex account.', box: [588, 88, 744, 464], crop: [0.13, 0.085, 0.775], phone: [0.135, 0.11, 0.53] },
}

/** One plaque under each painted machine: centre x, and the engine's name. */
export const plaques: readonly (readonly [x: number, name: string])[] = [
  [170, 'Claude'], [337, 'Codex'], [499, 'Grok'], [655, 'Antigravity'], [809, 'Pi'], [961, 'opencode'], [1114, 'Muse Code'], [1269, 'Hermes'],
]

export const workspace: Floor = {
  id: 'workspace',
  height: 1160,
  wall: [50, 290, 422, 588],
  title: 'Chats, Todos and terminals in one window.',
  body: 'Split the screen however you like. Open a real terminal next to the chat. On a computer you can also type straight into the engine’s own terminal view, which most engines have.',
  links: [['The workspace', '/workspace'], ['Terminals', '/terminals']],
  shot: { file: 'terminal-light.webp', alt: 'The workspace split three ways: a chat on the left, a terminal with passing tests at the top right, and a Todo below it.', box: [510, 346, 842, 500], crop: [0, 0, 1], phone: [0.515, 0.0, 0.485] },
}

export const phones: readonly { file: string; alt: string; box: Box }[] = [
  { file: 'chat-phone-light.webp', alt: 'A chat with an agent on a phone.', box: [362, 418, 206, 362] },
  { file: 'todos-board-phone-light.webp', alt: 'The Todo board on a phone.', box: [618, 416, 204, 364] },
  { file: 'calendar-week-phone-light.webp', alt: 'The calendar on a phone.', box: [872, 417, 208, 364] },
]

export const night: readonly { room: string; size: readonly [w: number, h: number]; x: number; title: string; body: string; link: Link }[] = [
  { room: 'night-1', size: [648, 552], x: 70, title: 'Cron jobs', body: 'Run an agent on a schedule, and keep the history of every run.', link: ['Set a schedule', '/cron'] },
  { room: 'night-2', size: [612, 552], x: 401, title: 'Heartbeats', body: 'Let a chat wake itself up to check on something that takes a while.', link: ['How heartbeats work', '/heartbeats'] },
  { room: 'night-3', size: [612, 552], x: 729, title: 'Board hooks', body: 'When a Todo changes, start an agent, run a command or send a message.', link: ['Set up a hook', '/board-hooks'] },
  { room: 'night-4', size: [640, 552], x: 1057, title: 'Auto-Dispatch', body: 'Start work that’s ready when you have usage to spare. Each hourly check uses a little of it.', link: ['How it decides', '/auto-dispatch'] },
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

/** Light laid over the painting: machines and sparks that glow. */
export const lights: Record<string, readonly { box: Box; glow: string; seconds: number }[]> = {
  engines: [
    { box: [300, 862, 90, 110], glow: '#ffb14a', seconds: 2.2 },
    { box: [435, 742, 110, 280], glow: '#7fdcff', seconds: 3.4 },
    { box: [760, 742, 110, 280], glow: '#ffa25e', seconds: 2.8 },
    { box: [1190, 792, 150, 150], glow: '#6fc4ff', seconds: 4 },
  ],
  workspace: [{ box: [560, 1030, 80, 80], glow: '#a9e4ff', seconds: 0.4 }],
  night: [{ box: [440, 380, 90, 90], glow: '#ffc26b', seconds: 1.3 }],
  ground: [{ box: [395, 830, 100, 100], glow: '#ffc26b', seconds: 2.6 }],
}

/** The clear stretch of each glass tube, for parcels to slide down. */
export const tubes: Record<string, readonly Box[]> = {
  hero: [[1382, 0, 52, 360]],
  board: [[4, 345, 50, 470], [1379, 345, 52, 470]],
  decide: [[5, 118, 54, 764]],
  team: [[4, 122, 45, 850], [1388, 122, 49, 850]],
  calendar: [[4, 126, 45, 736]],
  engines: [[4, 106, 48, 716]],
  workspace: [[3, 116, 44, 796], [1391, 300, 45, 800]],
  night: [[3, 222, 38, 630], [1383, 222, 54, 630]],
  lobby: [[4, 84, 56, 770], [1378, 84, 58, 770]],
  ground: [[2, 190, 51, 500], [1385, 322, 53, 408]],
}

const robot = (colour: string, ratio: number) => ({ src: art[`../../art/robot-${colour}.webp`], ratio })
export const sprites = {
  yellow: robot('yellow', 0.6024),
  teal: robot('teal', 0.5133),
  coral: robot('coral', 0.6024),
  violet: robot('violet', 0.5133),
  drone: { src: art['../../art/drone.webp'], ratio: 1.4074 },
}

/** A robot crossing a floor: feet at `y`, `size` tall, walking from one x to another. */
export interface Walker { robot: 'yellow' | 'teal' | 'coral' | 'violet'; y: number; size: number; from: number; to: number; start?: number; pace?: number }
export const life: Record<string, readonly Walker[]> = {
  sky: [
    { robot: 'yellow', y: 822, size: 106, from: -90, to: 1500, start: 11 },
    { robot: 'teal', y: 818, size: 98, from: 1520, to: -80, start: 9, pace: 0.85 },
    { robot: 'coral', y: 822, size: 102, from: -110, to: 1520, start: 25, pace: 0.9 },
    { robot: 'violet', y: 818, size: 96, from: 1500, to: -90, start: 31 },
  ],
  lobby: [
    { robot: 'coral', y: 868, size: 118, from: 390, to: 1130, start: 5 },
    { robot: 'teal', y: 884, size: 122, from: 1140, to: 400, start: 14, pace: 0.9 },
  ],
}
