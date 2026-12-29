import baseCss from "./style.mjs";
import { chatScreen, chatSoloScreen, mChatScreen } from "./chat.mjs";
import { boardScreen, mBoardScreen, todoScreen, mTodoScreen, paletteScreen, orgScreen, utilityScreen, limitsScreen, settingsScreen } from "./pages.mjs";
import { css as calCss, calendarScreen, mCalendarScreen } from "./calendar.mjs";
import { css as conCss, consoleScreen, mConsoleScreen } from "./console.mjs";
import { css as viewCss, viewerScreen, mViewerScreen } from "./viewer.mjs";
import { css as pagesCss } from "./pages41.mjs";
import { screens as projectScreens } from "./projects.mjs";
import { screens as memoryScreens } from "./memory.mjs";
import { css as csCss } from "./calside.mjs";
import { css as stCss, calSideScreen, calRiskScreen, calMovedScreen, calGoogleScreen, calSeriesScreen, calDayoffScreen, boardPrivateScreen, mCalSheetScreen, mCalRiskScreen, mCalHomeScreen } from "./calstates.mjs";
import { screens as quickActionScreens } from "./quickactions.mjs";
const css = [baseCss, viewCss, conCss, calCss, pagesCss, stCss, csCss].join("\n");

export default {
  meta: {
    id: "hero-plus",
    name: "Hero · Advanced",
    tagline: "Hero, advanced: the same HeroUI theme and product layout, with one tab system for everything, an Orca-style context inspector, tabs grouped by Todo, and a scheduler whose runs you can review and undo.",
    rationale:
      "The operator picked Hero; this version keeps its grey canvas, rounded white panels and the shipped product's regions, and spends the v4 asks on capability rather than paint. Since v4.1 everything opens as a tab in one tab system: chats, consoles, the Todo, the board, the calendar, files and images, Settings, Org, Cron and Limits. The rail and the section sidebars only decide what you can open; the panes, their tabs and the two-thirds / one-third split stay exactly as they were when you move from Chats to Consoles to Calendar to Settings, and only the active tab changes. App pages sit at the front of the strip as icon tabs that show their name when active; Settings keeps its own section list inside the tab. A collapsible context inspector sits right of every chat (Todos, model, context window by source, workspace and changed files, teammates, attachments, skills and tools, spend, scheduled sends), so the composer shrinks to attach, text, Queue / Send now, voice, stop and a split send with Schedule. Tabs that belong to one Todo run together as a tinted group whose label is the Todo itself; chat tabs carry a running ring and an unread count; a hover card previews a chat before you switch; a layout menu snaps panes. Todo detail is one tab row (Overview, Comments, Activity, Sub-tasks, Sessions, Files) with Activity a history feed of field-change diffs and plain run lines, and a properties-only rail; consoles get their own sidebar and Take over; the calendar shows the scheduler as a collaborator (what it moved, to review or undo, capacity per day, at-risk flags on the blocks). It suits an operator who runs many agents at once and wants to see what each is working with without losing their layout.",
    tradeoffs: {
      accessibility:
        "Inherits Hero's AA token nudges and focus rings. Every new state carries text or a shape as well as colour: running is a spinning ring plus hidden text, unread is a counted badge, failed consoles say Exit 1, at-risk blocks say At risk, hard deadlines say Hard. Tab groups are labelled groups, the hover card is a tooltip, the Todo detail is one tab row, a real tablist (Overview, Comments, Activity, Sub-tasks, Sessions, Files). Phone targets are 44px, including tab-strip tabs, Todo chips, the day switcher and the terminal key row. Risk: the inspector adds a second dense column; it collapses with one control (⌘.).",
      density:
        "Higher than Safe where it pays. The work area splits two thirds / one third on every screen: beside a section sidebar the chat pane is about 720px (thread about 470px plus a 252px inspector) next to a 360px pane; without a sidebar the panes are about 900px and 450px. Tabs have a fixed text budget so the strip never reflows; full titles are in tooltips. The inspector shows a few sections open and the rest as one-line summaries, and remembers which are open per pane.",
      implementation:
        "More than twice Safe's cost, and v4.1 is the largest part of it. Every page the product routes today (/todos, /todos/:id, /settings, /org, /cron, /limits, the calendar) has to become a tab type inside the split-tree pane component and render well at a third and at two thirds of the work area; rail items and sidebars turn into open-or-focus-tab intents instead of route changes, and the layout (panes, tabs, sizes) must survive every section switch and reload. On top of Hero's token-only re-theme it also needs: a resizable, collapsible inspector column fed by a per-session context endpoint (model, window breakdown by source, workspace branch and changed files, spend, scheduled sends); tab groups keyed by Todo id plus the hover card and layout presets; an activity feed that interleaves field history and runs, with comments and sessions as tabs of their own; console tabs with read-only streaming and take-over; and the calendar's run review and undo flow and capacity maths. All of it is HeroUI v3 components (tabs, popovers, meters, switches, chips) on the existing React and Tailwind stack.",
    },
    nav: "The product's 56px icon rail on the canvas with Consoles and Calendar added (labels slide out as pills on hover and focus). The rail and the section sidebars (chats, consoles) only open things: every page opens as a tab in the shared panes, ⌘K palette on top; bottom tab bar Chat, Todos, Calendar, More on mobile, where the open-tab strip carries the same mixed set.",
    type: "Inter throughout (HeroUI's face): 14px body, 600 titles, 28px large titles; JetBrains Mono only for ids, paths, code and cron expressions.",
    shape: "24px surfaces inset 8px from the canvas with a canvas gutter between panes; pane tab strips are a grey well with raised white tabs, as HeroUI draws segmented tabs; Todo tab groups are tinted runs; 16px cards and wells, pill buttons and chips, HeroUI's soft surface shadow.",
    density: "medium",
    palette: {
      light: ["#f5f5f5", "#ffffff", "#18181b", "#006edf", "#17c964"],
      dark: ["#060607", "#18181b", "#fcfcfc", "#006edf", "#17c964"],
    },
    stylesheets: ["../vendor/heroui.min.css"],
  },
  css,
  screens: {
    chat: chatScreen,
    "chat-solo": chatSoloScreen,
    board: boardScreen,
    todo: todoScreen,
    palette: paletteScreen,
    org: orgScreen,
    utility: utilityScreen,
    limits: limitsScreen,
    settings: settingsScreen,
    "m-chat": mChatScreen,
    "m-board": mBoardScreen,
    viewer: viewerScreen,
    "m-viewer": mViewerScreen,
    console: consoleScreen,
    "m-console": mConsoleScreen,
    calendar: calendarScreen,
    "m-calendar": mCalendarScreen,
    "m-todo": mTodoScreen,
    "cal-side": calSideScreen,
    "cal-risk": calRiskScreen,
    "cal-moved": calMovedScreen,
    "cal-google": calGoogleScreen,
    "cal-series": calSeriesScreen,
    "cal-dayoff": calDayoffScreen,
    "board-private": boardPrivateScreen,
    "m-cal-home": mCalHomeScreen,
    "m-cal-sheet": mCalSheetScreen,
    "m-cal-risk": mCalRiskScreen,
    ...projectScreens,
    ...memoryScreens,
    ...quickActionScreens,
  },
};
