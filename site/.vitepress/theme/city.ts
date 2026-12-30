// The landing page is one tall painting, cut into floors. Every number here is in
// pixels of a 1440-wide page and matches where the painting leaves room.
const art = import.meta.glob<string>('../../art/*.webp', { eager: true, import: 'default', query: '?url' })
const shots = import.meta.glob<string>('../../../assets/screenshots/*-light.{webp,webm}', { eager: true, import: 'default', query: '?url' })

export type Box = readonly [x: number, y: number, w: number, h: number]
export type Link = readonly [text: string, page: string]

export const painting = (floor: string, size: 1440 | 2160 | 'phone') => art[`../../art/${floor}-${size}.webp`]
/** Size of each phone strip, so the page holds its place while they load. */
export const strips: Record<string, readonly [w: number, h: number]> = { board: [720, 468], decide: [720, 478], team: [720, 494], calendar: [720, 408], engines: [720, 482], workspace: [720, 452], reach: [720, 376], lobby: [720, 526], ground: [720, 412] }
export const picture = (name: string) => art[`../../art/${name}.webp`]
export const room = (name: string) => art[`../../art/${name}.webp`]
export const screenshot = (file: string) => shots[`../../../assets/screenshots/${file}`]

/** The parts of each floor that move: loops made from the painting itself, laid exactly over it. */
const clips = import.meta.glob<string>('../../art/loop-*.webm', { eager: true, import: 'default', query: '?url' })
export const loop = (name: string) => clips[`../../art/loop-${name}.webm`]
export const loops: Record<string, readonly { name: string; box: Box }[]> = {
  hero: [
    { name: 'hero-l', box: [0, 0, 269.33, 400] },
    { name: 'hero-r', box: [1152, 0, 224, 413.33] },
  ],
  board: [
    { name: 'board-top', box: [0, 0, 1440, 326.67] },
    { name: 'board-belt', box: [0, 846.67, 1440, 279.33] },
  ],
  decide: [
    { name: 'decide-top', box: [0, 0, 1440, 300] },
    { name: 'dec-r', box: [1384, 300, 56, 400] },
    { name: 'decide-low', box: [0, 860, 1440, 298] },
  ],
  team: [
    { name: 'team-top', box: [0, 0, 1440, 73.33] },
    { name: 'team-l', box: [40, 73.33, 180, 693.33] },
    { name: 'team-r', box: [1220, 73.33, 173.33, 693.33] },
    { name: 'team-rooms', box: [0, 766.67, 1440, 333.33] },
  ],
  calendar: [
    { name: 'orrery', box: [0, 0, 1440, 320] },
    { name: 'cal-l', box: [38.67, 320, 69.33, 520] },
    { name: 'cal-r', box: [1370.67, 320, 69.33, 520] },
    { name: 'garden', box: [0, 840, 1440, 302] },
  ],
  engines: [
    { name: 'engines-top', box: [0, 0, 1440, 86.67] },
    { name: 'eng-l', box: [38.67, 86.67, 61.33, 493.33] },
    { name: 'eng-r', box: [1306.67, 86.67, 133.33, 493.33] },
    { name: 'engines', box: [0, 580, 1440, 564] },
  ],
  workspace: [
    { name: 'desks', box: [0, 0, 1440, 300] },
    { name: 'workshop', box: [0, 900, 1440, 260] },
  ],
  reach: [
    { name: 'reach-top', box: [0, 0, 1440, 113.33] },
    { name: 'reach-l', box: [0, 320, 320, 646.67] },
    { name: 'reach-r', box: [1100, 320, 340, 646.67] },
    { name: 'station', box: [320, 797.33, 780, 182.67] },
    { name: 'stores', box: [0, 984, 1440, 210] },
  ],
  night: [
    { name: 'night-top', box: [0, 0, 1440, 226.67] },
    { name: 'shift', box: [0, 266.67, 1440, 300] },
    { name: 'night-low', box: [0, 873.33, 1440, 100.67] },
  ],
  lobby: [
    { name: 'lobby-top', box: [0, 0, 1440, 86.67] },
    { name: 'lob-l', box: [60, 86.67, 366.67, 553.33] },
    { name: 'lob-r', box: [993.33, 86.67, 396, 553.33] },
    { name: 'lob-hall', box: [0, 640, 1440, 364] },
  ],
  ground: [
    { name: 'park', box: [0, 0, 1440, 173.33] },
    { name: 'gr-l', box: [53.33, 173.33, 320, 493.33] },
    { name: 'gr-r', box: [1066.67, 173.33, 373.33, 493.33] },
    { name: 'cave', box: [0, 666.67, 1440, 440] },
  ],
}

/** Which part of a screenshot fills its window, as fractions of the picture: left edge, top edge, width. */
/** Shares of the picture: left, top, width; and the shape to show it in, width over height, where the page doesn't set one. */
export type Crop = readonly [x: number, y: number, w: number, shape?: number]

export interface Floor {
  id: string
  height: number
  wall: Box
  title: string
  body: string
  links: readonly Link[]
  /** `crop` is the part shown beside the painting, `tablet` below that width, and `phone` on a phone, from a phone's own picture where there is one. */
  shot: { file: string; alt: string; box: Box; crop: Crop; tablet: Crop; phone: Crop; phoneFile?: string }
}

export const COMMAND =
  'Install Hundredfold on this computer and get it set up for me. Follow https://raw.githubusercontent.com/hundredfoldhq/hundredfold/main/INSTALL.md'

export const board: Floor = {
  id: 'board',
  height: 1126,
  wall: [966, 306, 396, 542],
  title: 'Every job is on the board.',
  body: 'Work lives in Todos, not in a chat you have to keep open. Each one has an owner, a status, a discussion and a history. Agents take work from the board, hand parts to each other, and move it to In review when it’s ready for you. A department can group its Todos into projects.',
  links: [['Todos', '/todos'], ['Projects', '/projects'], ['Delegation', '/delegation']],
  shot: { file: 'todos-board-light.webp', alt: 'The Todo board, with cards in To do, Blocked, In progress, In review and Closed columns.', box: [88, 334, 830, 488], crop: [0, 0, 1], tablet: [0.055, 0.2, 0.55, 1.333], phone: [0.243, 0.2, 0.355, 1.1] },
}

export const decide: Floor = {
  id: 'decide',
  height: 1158,
  wall: [64, 268, 340, 574],
  title: 'They ask when it’s your call.',
  body: 'An agent that needs a decision gives you the options, and can mark the one it recommends. Answer in the chat, on the Todo or by voice. Questions waiting for you sit in one list, called Attention.',
  links: [['What needs you', '/needs-you']],
  shot: { file: 'decision-light.webp', alt: 'An agent called Forge asks how late a member can skip next week’s box. It gives three options and recommends the first.', box: [430, 326, 936, 500], crop: [0.232, 0.135, 0.755], tablet: [0.252, 0.41, 0.695, 2.5], phoneFile: 'decision-phone-light.webp', phone: [0, 0.2265, 1, 0.85] },
}

export const team: Floor = {
  id: 'team',
  height: 1100,
  wall: [236, 62, 970, 260],
  title: 'Every agent has a name, a job and a manager.',
  body: 'Group agents into departments, and give each one its own instructions and its own engine. Managers delegate, and results come back to whoever asked. Turn on work grants, and builds and tests on a shared machine can take turns.',
  links: [['Agents', '/agents'], ['Departments', '/departments'], ['Work grants', '/work-grants']],
  shot: { file: 'organization-light.webp', alt: 'The org map: an assistant called Atlas at the top, with the agents of four departments below.', box: [214, 377, 1010, 328], crop: [0.0625, 0.284, 0.932], tablet: [0.585, 0.284, 0.409, 1.36], phone: [0.585, 0.284, 0.409, 1.36] },
}

export const calendar: Floor = {
  id: 'calendar',
  height: 1142,
  wall: [944, 300, 424, 522],
  title: 'Your week, planned around your life.',
  body: 'The calendar fits Todos around your meetings, your lunch and your days off. It warns you when a deadline is at risk, and plans again when something moves. You can connect Google Calendar too.',
  links: [['Plan your week', '/calendar-planning'], ['Google Calendar', '/calendar-google']],
  shot: { file: 'calendar-week-light.webp', alt: 'A week in the calendar, with Todos planned around packing day, lunch and the school run, and one deadline marked at risk.', box: [130, 330, 768, 480], crop: [0, 0, 1], tablet: [0.04, 0.045, 0.405, 1.2], phone: [0.04, 0.045, 0.309, 0.82] },
}

export const engines: Floor = {
  id: 'engines',
  height: 1144,
  wall: [91, 66, 469, 489],
  title: 'Eight engines, side by side.',
  body: 'Hundredfold adds no AI of its own. It runs the real tools, on your own accounts. When one reaches its usage limit, a fallback chain moves the work to the next engine or account on your list.',
  links: [['Engines', '/engines'], ['Fallback chains', '/fallback-chains'], ['Limit resets', '/usage-limits#use-claude-s-weekly-limit-reset-automatically']],
  shot: { file: 'engines-light.webp', alt: 'The Engines page, showing how much of each account’s usage limits has been used.', box: [588, 88, 744, 464], crop: [0.13, 0.085, 0.775], tablet: [0.135, 0.11, 0.508, 1.52], phoneFile: 'engines-phone-light.webp', phone: [0, 0.172, 1, 0.697] },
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
  shot: { file: 'terminal-light.webp', alt: 'The workspace split three ways: a chat on the left, a terminal with passing tests at the top right, and a Todo below it.', box: [510, 346, 842, 500], crop: [0, 0, 1], tablet: [0.515, 0, 0.485, 1.08], phone: [0.515, 0, 0.485, 1.08] },
}

export const phones: readonly { file: string; alt: string; box: Box }[] = [
  { file: 'chat-phone-light.webp', alt: 'A chat with an agent on a phone.', box: [362, 418, 206, 362] },
  { file: 'todos-board-phone-light.webp', alt: 'The Todo board on a phone.', box: [618, 416, 204, 364] },
  { file: 'calendar-week-phone-light.webp', alt: 'The calendar on a phone.', box: [872, 417, 208, 364] },
]

export const night: readonly { room: string; size: readonly [w: number, h: number]; x: number; title: string; body: string; link: Link }[] = [
  { room: 'night-1', size: [720, 654], x: 70, title: 'Cron jobs', body: 'Run an agent on a schedule, and keep the history of every run.', link: ['Set a schedule', '/cron'] },
  { room: 'night-2', size: [720, 654], x: 401, title: 'Heartbeats', body: 'Let a chat wake itself up to check on something that takes a while.', link: ['How heartbeats work', '/heartbeats'] },
  { room: 'night-3', size: [720, 654], x: 729, title: 'Board hooks', body: 'When a Todo changes, start an agent, run a command or send a message.', link: ['Set up a hook', '/board-hooks'] },
  { room: 'night-4', size: [720, 654], x: 1057, title: 'Auto-Dispatch', body: 'Start work that’s ready when you have usage to spare. Each hourly check uses a little of it.', link: ['How it decides', '/auto-dispatch'] },
]

export const directory: readonly { title: string; links: readonly Link[] }[] = [
  { title: 'Your agents', links: [['Agents', '/agents'], ['Delegation', '/delegation'], ['Departments', '/departments'], ['Skills', '/skills'], ['Notes', '/notes']] },
  { title: 'The work', links: [['Todos', '/todos'], ['Projects', '/projects'], ['What needs you', '/needs-you'], ['Board hooks', '/board-hooks'], ['Auto-Dispatch', '/auto-dispatch'], ['Stalled work', '/stalled-work']] },
  { title: 'Calendar', links: [['Plan your week', '/calendar-planning'], ['Deadlines', '/calendar-deadlines'], ['Repeating Todos', '/calendar-repeating'], ['Days off', '/calendar-time-off'], ['Google Calendar', '/calendar-google']] },
  { title: 'Talk and see', links: [['Custom apps', '/apps'], ['Voice mode', '/voice'], ['Workspace', '/workspace'], ['Search', '/search'], ['Files', '/files']] },
  { title: 'Engines', links: [['All eight engines', '/engines'], ['Accounts', '/accounts'], ['Usage limits', '/usage-limits'], ['Fallback chains', '/fallback-chains'], ['Statistics', '/statistics'], ['Spending caps', '/spending-caps']] },
  { title: 'Connections', links: [['Slack', '/connector-slack'], ['Discord', '/connector-discord'], ['Telegram', '/connector-telegram'], ['WhatsApp', '/connector-whatsapp'], ['MCP servers', '/mcp-servers'], ['Use it from Claude', '/remote-mcp']] },
  { title: 'People', links: [['People', '/people'], ['Private boards', '/private-boards'], ['Sign-in', '/sign-in'], ['Security', '/security'], ['Alerts', '/alerts']] },
  { title: 'Running it', links: [['Docker', '/docker'], ['Other machines', '/remote-execution'], ['Work grants', '/work-grants'], ['Desktop and phone', '/desktop-and-mobile'], ['Backups', '/backups'], ['Upgrades', '/upgrading'], ['Command line', '/cli']] },
]

/** The clear stretch of each glass tube, for parcels to slide down. */
export const tubes: Record<string, readonly Box[]> = {
  hero: [[1382, 0, 52, 360]],
  board: [[4, 66, 50, 762], [1379, 66, 52, 762], [4, 906, 50, 150], [1379, 906, 52, 150]],
  decide: [[5, 118, 54, 764], [1389, 724, 48, 340]],
  team: [[4, 122, 45, 850], [1388, 122, 49, 850]],
  calendar: [[4, 126, 45, 736], [1403, 604, 35, 454]],
  engines: [[4, 106, 48, 716]],
  workspace: [[3, 116, 44, 796], [1391, 300, 45, 800]],
  night: [[3, 222, 38, 630], [1383, 222, 54, 630]],
  lobby: [[4, 84, 56, 770], [1378, 84, 58, 770]],
  ground: [[2, 190, 51, 500], [1385, 322, 53, 408]],
}
