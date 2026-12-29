// The invented company every site screenshot shows: Larkfield Suppers, a small recipe-box business run by one person and
// a handful of agents. Nobody and nothing here is real. Keep it that way: no real people, customers, brands or figures.

export const COMPANY = 'Larkfield Suppers'
/** The day the shots are taken on, a Tuesday, in winter time so that the clock is UTC. */
export const DAY = '2027-03-09'
export const MORNING = `${DAY}T10:12:00Z`
/** The evening's gateway starts a little before the minute the chicken goes in, so that the oven is free at 18:20. */
export const DINNER_TIME = `${DAY}T17:39:15Z`
export const CHICKEN_IN = `${DAY}T17:40:02Z`

/** What the demo machine calls itself: the app names it on Engines and on a terminal, and the real one is nobody's business. */
export const MACHINE = 'larkfield'

export const DEPARTMENTS = [
  { slug: 'kitchen', name: 'Kitchen', description: 'Recipes, testing and what goes in the box.' },
  { slug: 'website', name: 'Website', description: 'The shop, the recipe pages and the member area.' },
  { slug: 'growth', name: 'Growth', description: 'The newsletter, photos and launches.' },
  { slug: 'operations', name: 'Operations', description: 'Suppliers, packing, deliveries and the books.' },
]

/** An agent's picture follows from its name, so the names were picked for theirs too.
 *  @type {{ department: string, name: string, display: string, rank: string, reportsTo?: string, model: string, engine?: string, account?: string, emoji?: string, persona: string }[]} */
export const AGENTS = [
  { department: 'kitchen', name: 'chef-kitchen', display: 'Chef', rank: 'manager', model: 'opus', emoji: '🧑‍🍳', persona: 'You plan recipes and cook alongside whoever is in the kitchen. Keep answers short enough to hear over a pan.' },
  { department: 'kitchen', name: 'recipe-taster', display: 'Taster', rank: 'employee', reportsTo: 'chef-kitchen', model: 'Gemini 3.1 Pro (High)', engine: 'antigravity', persona: 'You read a recipe as a first-time cook would and say where it goes wrong.' },
  { department: 'website', name: 'dev-forge', display: 'Forge', rank: 'manager', model: 'opus', persona: 'You build the shop and the recipe pages in small, reviewed changes.' },
  { department: 'website', name: 'pixel-site', display: 'Pixel', rank: 'senior', reportsTo: 'dev-forge', model: 'gpt-5.5', engine: 'codex', persona: 'You design pages people can cook from with wet hands.' },
  { department: 'website', name: 'proof-review', display: 'Proof', rank: 'senior', reportsTo: 'dev-forge', model: 'opus', account: 'studio', persona: 'You review every change before it ships and say plainly what is wrong.' },
  { department: 'growth', name: 'news-quill', display: 'Quill', rank: 'manager', model: 'sonnet', persona: 'You write the newsletter and the words on the box.' },
  { department: 'growth', name: 'scout-research', display: 'Scout', rank: 'employee', reportsTo: 'news-quill', model: 'sonnet', persona: 'You find out what people want to cook next, with sources.' },
  { department: 'operations', name: 'ops-ledger', display: 'Ledger', rank: 'manager', model: 'sonnet', persona: 'You keep the books and chase what is missing.' },
  { department: 'operations', name: 'ops-relay', display: 'Relay', rank: 'employee', reportsTo: 'ops-ledger', model: 'haiku', persona: 'You talk to suppliers and couriers, and warn early.' },
]

/** What the person says to Chef at dinner time: three messages typed, the last one spoken. */
export const HELLO = 'Evening, Chef.'
export const FREEZER_ASK = 'What have we got in the freezer?'
export const DINNER_ASK = 'Roast chicken tonight, on the table by seven. Can you plan it in Meal prep?'
export const DINNER_SPOKEN = 'The chicken’s in. Start the timer.'
export const DINNER_REPLY = /Started\. I’ve moved the potatoes to 18:20\./

export const FREEZER = [
  { meal: 'Lentil soup', portions: 4, cookedOn: '2027-03-07' },
  { meal: 'Chicken stock', portions: 2, cookedOn: '2027-03-02' },
  { meal: 'Berry crumble', portions: 3, cookedOn: '2027-02-27' },
]

export const LABELS = { 'spring box': '#3f9d5b', shop: '#3b82f6' }

/** Todos on the company's board. `due` is a day of the month; `under` makes a sub-Todo; `running` gives it a session at work;
 *  one in review was finished by its agent, whose `note` says how it went. */
export const TODOS = [
  { key: 'spring', department: 'kitchen', agent: 'chef-kitchen', title: 'Spring box: six new recipes', priority: 3, status: 'executing', due: 19, running: true, labels: ['spring box'],
    body: 'Six dinners for the April boxes, each cooked in under 40 minutes with one tray or one pan.\n\n- Two vegetarian, one vegan\n- Nothing that needs a blender\n- Cost each one before it goes on a card' },
  { key: 'risotto', under: 'spring', department: 'kitchen', agent: 'recipe-taster', title: 'Test the wild garlic risotto', priority: 2, status: 'done' },
  { key: 'card', under: 'spring', department: 'kitchen', agent: 'recipe-taster', title: 'Write up the lemon chicken card', priority: 2, status: 'done' },
  { key: 'cost', under: 'spring', department: 'operations', agent: 'ops-ledger', title: 'Cost the six recipes', priority: 2, status: 'in_review', note: 'All six come in under the budget. The risotto is the closest to it.' },
  { key: 'plates', under: 'spring', department: 'website', agent: 'pixel-site', title: 'Photograph the finished plates', priority: 1 },
  { key: 'skip', department: 'website', agent: 'dev-forge', title: 'Let members skip a week', priority: 3, status: 'executing', due: 12, running: true, labels: ['shop'],
    body: 'A member can skip next week’s box from their account page, up to a cut-off, and take it back again.' },
  { key: 'phones', department: 'website', agent: 'proof-review', title: 'Recipe pages load slowly on older phones', priority: 3, status: 'in_review', labels: ['shop'], note: 'Photos are now sized for the screen that asks for them. The page needs a quarter of the data it did.' },
  { key: 'print', department: 'website', agent: 'pixel-site', title: 'A print view for recipe cards', priority: 2, labels: ['shop'] },
  { key: 'gift', department: 'website', agent: 'dev-forge', title: 'Sell a gift box at checkout', priority: 2, status: 'blocked', waits: 'Waiting for the gift box samples, which the printer is sending on Friday.', due: 26, labels: ['shop'] },
  { key: 'reset', department: 'website', agent: 'dev-forge', title: 'Password reset link fails the second time', priority: 3, status: 'done', labels: ['shop'] },
  { key: 'letter', department: 'growth', agent: 'news-quill', title: 'Spring launch newsletter', priority: 3, status: 'blocked', due: 11, labels: ['spring box'],
    body: 'Goes to every member on Thursday morning. One photo, the six recipes in a line each, and how to skip or swap.' },
  { key: 'trends', department: 'growth', agent: 'scout-research', title: 'What people want to cook in April', priority: 1, status: 'executing', running: true, labels: ['spring box'] },
  { key: 'brief', department: 'growth', agent: 'news-quill', title: 'Photo brief for the spring box', priority: 2, status: 'done', labels: ['spring box'] },
  { key: 'quotes', department: 'operations', agent: 'ops-relay', title: 'Compare the three quotes for new boxes', priority: 2, status: 'in_review', due: 10, note: 'The second quote is the best fit: it holds the cold longest and folds flat. Samples arrive on Friday.' },
  { key: 'courier', department: 'operations', agent: 'ops-relay', title: 'Tell members about the Friday delivery change', priority: 3, status: 'executing', due: 10, running: true },
  { key: 'allergens', department: 'kitchen', agent: 'chef-kitchen', title: 'Allergen list for the spring box', priority: 3, status: 'in_review', labels: ['spring box'], note: 'Every recipe is checked against its ingredients. Two need a line about nuts on the card.' },
  { key: 'asparagus', department: 'kitchen', agent: 'chef-kitchen', title: 'Swap for asparagus until the first crop is in', priority: 2, labels: ['spring box'] },
  { key: 'vat', department: 'operations', agent: 'ops-ledger', title: 'Get the quarter’s receipts in order', priority: 1, due: 31 },
  { key: 'books', department: 'operations', agent: 'ops-ledger', title: 'Close the February books', priority: 2, status: 'done' },
]
export const SPRINT = { name: 'Spring box launch', goal: 'Six recipes, a newsletter and a way to skip a week', holds: ['spring', 'skip', 'letter', 'quotes', 'trends', 'phones'] }

/** The decision that blocks the newsletter, asked on its Todo. */
export const LETTER_DECISION = {
  question: 'Which subject line should the spring newsletter go out with?',
  options: [
    { label: 'Six dinners that taste of April', detail: 'Says what is in the box and when. The plainest of the three.' },
    { label: 'The wild garlic is back', detail: 'Leads with the recipe members asked about most.' },
    { label: 'Your spring box is nearly here', detail: 'Safe, but it reads like last year’s.' },
  ],
  recommended: 2,
  context: 'It goes out on Thursday at 08:00. The draft is ready apart from this.',
}

/** Chats: what was asked and what came back. `run` is what the agent runs on the way, for real, in the shop's folder. */
export const CHATS = [
  { key: 'skip', agent: 'dev-forge', title: 'Skip a week', ask: 'Can you build “skip a week”? A member should be able to skip next week’s box and change their mind.',
    run: [['cd ~/shop && git log --oneline -3', 'See what changed last'], ['cd ~/shop && cat skip-week.mjs', 'Read the skip rules'], ['cd ~/shop && node --test', 'Run the tests']],
    reply: 'The rules are in and their tests pass:\n\n- Skipping moves the next box on by a week, and undoing it puts the box back.\n- A skipped week is never charged.\n- After the cut-off the button explains why, instead of disappearing.\n\nOne thing is yours to call before I build the page: how late somebody can skip.',
    decision: {
      question: 'How late can a member skip next week’s box?',
      options: [
        { label: 'Tuesday at 18:00', detail: 'The packing list is printed at 18:00, so nothing is wasted.' },
        { label: 'Monday at noon', detail: 'Gives the growers a day more, and members a day less.' },
        { label: 'Any time, for a credit', detail: 'Kindest to members. We would throw some food away.' },
      ],
      recommended: 1,
    } },
  // On the studio account while it still has room, so that its reading is known.
  { key: 'checkout', first: true, agent: 'proof-review', title: 'Checkout wording', ask: 'Does the checkout page say what happens when a week is skipped?', reply: 'Not yet. It says the box is weekly and nothing about skipping. I have suggested one line to Forge.' },
  { key: 'photos', agent: 'proof-review', title: 'Photo sizes review', ask: 'Please review the change that sizes recipe photos to the screen.',
    reply: 'It is good to ship. I checked it on a small phone, a tablet and a laptop:\n\n1. Each one downloads a photo close to its own width, not the full-size original.\n2. Photos keep their shape while they load, so the method no longer jumps down the page.\n3. The print view still gets the large photo.\n\nOne small thing for later: the oldest twelve recipes have no text description on their photo.' },
  { key: 'letter', agent: 'news-quill', title: 'Spring newsletter draft', ask: 'Draft the spring newsletter. Short, and hungry.', reply: 'The draft is on the Todo. It opens with the wild garlic risotto, gives each recipe one line, and ends with how to skip or swap. I need a subject line from you.' },
  { key: 'quotes', agent: 'ops-relay', title: 'Quotes for new boxes', ask: 'Where are we with the new boxes?', reply: 'All three quotes are in and compared on the Todo. The second one holds the cold longest and folds flat. Samples arrive on Friday.' },
  { key: 'april', agent: 'scout-research', title: 'April cooking ideas', ask: 'What should we be cooking in April?', reply: 'Three things come up again and again: one-tray dinners, anything with wild garlic, and lighter puddings. I am turning the notes into a short list for Chef.' },
  { key: 'books', agent: 'ops-ledger', title: 'February books', ask: 'Are the February books closed?', reply: 'Closed this morning. Two receipts were missing and both have turned up.' },
]

/** The owner's own week, on the board of what it is for, or their personal one. `minutes` is the estimate; `at` pins it to a time. */
export const MY_WEEK = [
  { title: 'Write the founder’s note for spring', department: 'growth', minutes: 90, due: 10, priority: 3 },
  { title: 'Finish the food grant application', minutes: 720, due: 10, priority: 3 },
  { title: 'Choose the spring box photos', department: 'growth', minutes: 60, due: 12, priority: 2 },
  { title: 'Plan the May boxes', department: 'kitchen', minutes: 240, due: 16, priority: 2 },
  { title: 'Go through the packing rota', department: 'operations', minutes: 45, due: 15, priority: 2 },
  { title: 'Read through the new checkout', department: 'website', minutes: 60, due: 17, priority: 2 },
  { title: 'Taste the spring box with Chef', department: 'kitchen', minutes: 60, at: `2027-03-11T14:00` },
]
const weekdays = (...days) => ({ freq: 'weekly', interval: 1, days })
export const MY_TIME = [
  { title: 'Lunch', start: '2027-03-08T12:30', end: '2027-03-08T13:15', repeat: weekdays('mon', 'tue', 'wed', 'thu', 'fri') },
  { title: 'School run', start: '2027-03-08T15:00', end: '2027-03-08T15:45', repeat: weekdays('mon', 'tue', 'thu') },
  { kind: 'event', title: 'Week ahead', start: '2027-03-08T09:30', end: '2027-03-08T10:15', repeat: weekdays('mon') },
  { kind: 'event', title: 'Call with the orchard', start: '2027-03-10T11:00', end: '2027-03-10T11:45' },
  { kind: 'event', title: 'Packing day', start: '2027-03-12T09:00', end: '2027-03-12T12:00' },
]
