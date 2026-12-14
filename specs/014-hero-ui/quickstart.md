# Quickstart: verify Hero UI and the tab system

Run an isolated instance (own port, own temporary home, test credentials; never the live gateway or
its data):

```
scripts/hundredfold-sandbox.sh create <inst> --port <free port> --build
```

Seed a few sessions, a Todo with comments, runs, sub-tasks and an attachment, and a terminal.

1. **Theme (U1a, U1b)**: every screen in light, dark and System; no glass; contrast check green.
2. **Tabs (U2)**: open two panes (chat + Todo + board left; chat + image right). Visit every rail
   destination; the layout is unchanged except the focused tab. Reload: same layout. Back/Forward
   moves focus. Open `/settings/engines`, `/cron/<id>`, `/todos/<id>` in the address bar: each opens
   or focuses its tab. Load a v1 layout (from `main`'s build) and upgrade: every tab kept.
3. **Todo (U3)**: the description above one tab row, on every tab; Activity shows runs as "<who> worked on this · <outcome>"; rail holds
   properties only; at 360px the rail folds into "All properties".
4. **Inspector (U4)**: each section matches the gateway; Switch and Compact now work; the composer
   holds only its six controls.
5. **Polish (U5)**: a Todo's tabs group; a background turn shows the ring and unread count; hover
   card; layout menu snaps.
6. **Consoles (U6)**: Consoles rail item and sidebar; the chat list has no Terminals; a console
   opens as a tab.
7. **Phone**: repeat 1–6 at 390×844 (DevTools device mode) and on the PWA where possible.
