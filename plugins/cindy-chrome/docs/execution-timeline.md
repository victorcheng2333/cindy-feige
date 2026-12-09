# Side panel execution process, aligned with the desktop app

Status: design, round 1 (2026-12-09). Owner: Cindy Chrome. Reviewers: the Agy review task
("Chrome插件设计与Agent主流程审核报告") and the user.

## 1. Problem

What the user sees today while the side panel's agent works, confirmed by hand and by the review:

- The work group lists one line per tool call, each `verb + detail`. Every browser call shows the same
  "浏览器 browser": the plugin reads the outer MCP name (`call_tool` → `name: "browser"`) and never the
  real action inside `args.action` (`snapshot`, `read`, `act`/`click`, `batch`, …) or its target.
- No state per step: nothing says which step is running, which finished, which failed or why.
- The agent's own words between tool calls ("calc() 已读到。接着点 clamp()。") appear only as the live
  preview and vanish when the final answer arrives; afterwards the group is a bare list.
- No thinking, no duration per step, a hard cap of 40 stateless lines.
- The desktop app shows the same run as a readable story: narration between grouped tool rows, a live
  row with a shimmer, results that open on demand, a "worked for" summary when it ends.

The run also wastes rounds before the first useful step (the review measured 25–33 s for one click):

- The prompt names the leased tab by Chrome's raw tab id (`tab 2069894892`); the browser tool expects
  its own target ids (`t1`, or none for the leased tab), so the first `snapshot` fails with
  "未知 targetId" every time and the agent must call `tabs` first.
- A refused page step gets two contradictory instructions: the extension says the side panel will ask
  the user and the step may then be retried once; the desktop rewrites it to "tell the user to do it
  themselves; do not retry". The approval card then shows but the agent has already given up.
- Local form choices (a radio button, a checkbox) are refused as consequential, and a control wrapped in
  a `<label>` is described as "a control".

## 2. Goals

1. The side panel shows a run the way the desktop app shows a turn: narration and steps in order, one
   readable line per real action, live state, failures with a short reason, kept after the answer.
2. Labels come from what the step did, in the user's language: "读取页面 · calc() – CSS | MDN",
   "点击 · clamp()", "输入 · 搜索框", "打开 · developer.mozilla.org/…", "搜索网页 · oklab".
3. No wasted first rounds caused by our own prompt, and one consistent story when a step needs the
   user's OK.
4. Nothing new crosses into Cindy that the plugin could not already read (no new desktop data API).

Non-goals for this round: two-way history sync with the desktop app, project/device routing,
pause-and-resume approvals inside a single tool call (needs host support; see §8).

## 3. Data: from "steps" to a timeline

### 3.1 Where it comes from

The plugin already reads its task's messages (`tasks.readMessages`, all roles, oldest first) to count
steps. Each run's messages are, in order:

| role          | content (as stored)                                                     | used for              |
| ------------- | ----------------------------------------------------------------------- | --------------------- |
| `thinking`    | `{kind:'thinking', text, durationMs}`                                   | "思考 3 秒" (no text)   |
| `assistant`   | plain text; every one before the last is narration                      | narration lines       |
| `tool_use`    | `{toolUseId, toolName, input}`                                          | a step (running)      |
| `tool_result` | decoded: the tool's JSON as an object; `<tool_use_error>…` string on failure | the step's outcome |

Cindy decodes stored content before handing it to a plugin, so a successful browser result arrives as
an object, not a string; only wrapped errors stay strings. Both are read.

Pairing. `readMessages` now returns each message's `toolUseId` (desktop change, additive), and a result
goes to the call with that id; a result whose id belongs to no shown call (ToolSearch, `list_tools`) is
let go. With an older desktop (no id on results) the fallback pairs by content: a browser result by its
`action` with the oldest open call of that action, any other result with the oldest open non-browser
call; calls that are not shown are never waited on, since some store no result.

### 3.2 Timeline items (plugin → extension)

```js
{ type: 'text',  text }                                   // narration, ≤ 600 chars, Markdown
{ type: 'step',  kind, detail, status, ms?, error? }
{ type: 'think', ms }                                     // shown only when ≥ 1 s
{ type: 'more',  count }                                  // first item: older steps folded away
```

- `kind`: `page | click | type | key | choose | hover | drag | scroll | open | tabs | shot | wait |
  close | upload` for browser steps, `search | fetch | run | read | find | edit | browse | agent | tool`
  for the rest. The side panel maps a kind to its localized verb; no display text crosses the wire.
- `detail`: the target (page title, element name from the snapshot, host + path, query); never typed
  text, a command line, a file's contents, or a placeholder name such as "(empty)"; a chosen option is
  shown only when it is short and does not look like an address or an account.
- `status`: `running` until its result arrives, then `done`, `failed`, `skipped` (a batch stopped
  before it) or `waiting` (the side panel asked the user to allow it). A run that ends leaves nothing
  `running`. One last read of the messages happens however the run ended, so a failed or stopped run
  keeps its last step and reason.
- `error`: for a known failure only its code (`CONFIRMATION_REQUIRED`, `PAGE_LEASE_FORBIDDEN`,
  `CONTENT_NOT_READY`, `STALE_REF`, `ELEMENT_NOT_FOUND`, …), which the panel words for people ("这一步需要
  你在页面上自己完成", "等了一会儿，页面内容还没出现"); Cindy's own text there is advice to the agent and is
  never shown. Otherwise the first sentence of the result's message (what happened, not what the agent
  should do next), ≤ 160 chars, no stack, no page text, addresses without their query.
- `ms`: from the call's and the result's `createdAt`.

Caps: 80 items per run, narration ≤ 600 chars each, 4 KB of narration in total. A longer run keeps its
newest 80 items (what runs now, the last failure, a held step) and starts with one `more` item counting
the steps folded away. While an answer is being written, the panel leaves the last narration item out
of the group so the same words are not shown twice.

Storage: the side panel keeps the full timeline on its 8 latest answers and only the plain step list on
older ones, never both.

The old `steps: [{kind, detail}]` field stays, derived from the timeline, so an older side panel keeps
working; the new panel reads `timeline` and falls back to `steps`.

Transport. The final answer's result crosses the desktop bridge whole (`relayResult`, size-capped
only), so the finished timeline needs no desktop change. Live progress does: `relayProgress` keeps a
whitelist (`stage`, `text`, `steps`, `waiting`, `interaction`) and checks `steps` against nine fixed
kinds. The desktop adds `parseRelayProgressTimeline` (types, kinds, caps above; anything else drops the
whole field, never the progress) and advertises `learning-timeline-v1`. With an older desktop the live
view shows today's step list and the full timeline appears when the answer lands.

### 3.3 Naming a browser step

`cindy_browser`'s `call_tool` carries `{name: 'browser', args: {action, …}}`. The step is named by
`args.action`, refined by its arguments and, once it arrives, its result:

| action / kind                 | label (zh)  | detail                                                         |
| ----------------------------- | ----------- | -------------------------------------------------------------- |
| `snapshot`, `read`, `readResult` | 读取页面  | result title, else host + path of the target                   |
| `act` click / clickCoords     | 点击        | element name from the snapshot ref when known, else selector   |
| `act` type / fill             | 输入        | the field's name; never the typed text                         |
| `act` press                   | 按键        | the key ("Enter")                                              |
| `act` select                  | 选择        | the option values                                              |
| `act` hover / scroll / drag   | 悬停 / 滚动 / 拖动 | element name                                          |
| `act` wait                    | 等待        | what it waits for                                              |
| `navigate`, `open`            | 打开        | host + path                                                    |
| `tabs`, `focus`, `close`      | 查看标签页 / 切到标签页 / 关闭标签页 | title                                 |
| `screenshot`                  | 截图        | title                                                          |
| `batch`                       | one row per inner step, as above                                             |
| `status`, `list_tools`, `ToolSearch` | hidden (bookkeeping)                                    |

Element names: the agent clicks by `ref`, which means nothing to a person. The plugin keeps the last
snapshot's text per run (only in memory) and looks up the ref's line (`- link "calc()" [ref=8ba3…]`) to
name the element; when that fails, the detail is the page title. Typed text and field values are never
shown or stored (they may be passwords or personal data).

Other tools keep today's rules (search, fetch, run, file read/edit, find, agent) with the same labels as
the desktop app.

## 4. Rendering in the side panel

Matched to the desktop renderer (`WorkGroupBlock.tsx`, `AgentActionRow.tsx`, `ToolActivityRow.tsx`,
`packages/maker-shared/src/workRunGrouping.ts`, `workActivityProjection.ts`, `globals.css` work-step rules):

```
 ◌ 正在工作…  12s                                   ›   ← header: rotating ring, title, live timer
   找到了左侧列表里的 calc()，先点开它。                  ← latest narration, outside the fold
 │ ● 点击  calc()                                      ← last 3 steps of the live tail
 │ ● 等待  calc() CSS function
 │ ◉ 读取页面  calc() – CSS | MDN   ░░shimmer░░   4s   ← live step: dark dot, sheen, timer after 3 s
```

```
 • 已工作 1m 23s                                     ›   ← done: filled dot, collapsed by default
   (open)
   共 17 步 · 查看 9 · 操作 6 · 出错 2                    ← overview, 12 px secondary; "出错 N" danger
   ● 读取页面  color-mix() – CSS | MDN
   │                                                     ← rail segment, gap around each dot
   ■ 读取页面                                            ← failed: red square dot
       等了一会儿，页面内容还没出现                       ← reason in people's words, danger colour
   找到了左侧列表里的 calc()，先点开它。                  ← narration (secondary) breaks the rail
   ● 点击  calc()
   ● 思考 2s                                             ← thinking: italic, tertiary
   ● 点击  Submit order                                  ← held for the user: amber dot
       已请你确认
```

- Header (as the desktop work group): a 16 px glyph (rotating ring while running, a 6 px filled dot
  when done), the title "正在工作…" / "已工作 {duration}" in 14 px secondary-mid, a 12 px tabular live
  timer while running, a chevron that turns when open. No step count in the header; it is the first
  line of the open group ("共 N 步 · 查看 · 操作 · 出错", the desktop's overview line).
- While running, earlier work stays folded and the tail shows outside the fold: the latest narration and
  the last three steps of the work after it (the desktop's open tail and live preview). Opening the group
  shows everything. When the answer arrives the group collapses to "已工作 …" above it and stays
  expandable from history.
- Rows (the desktop's work-step timeline): a 5 px dot per step, joined to the next step's dot by a 1 px
  rail segment with a gap around each dot (narration breaks the rail), content indented; dot states:
  done = solid at 60 % opacity, live = primary, failed = red square, not run (a batch stopped before
  it, or Stop cut it off) = hollow ring, held for the user's OK = amber with "已请你确认".
  Text = verb (14 px, secondary-mid) + target (14 px medium, one line, ellipsis, full text on hover).
  The live step's label gets the desktop's sheen and, after 3 s, an elapsed timer. Finished rows show no
  duration (as the desktop).
- A failed row keeps its reason on a second line (12 px, danger colour), because the side panel has no
  room for the desktop's inline input/output expansion.
- Narration inside the open group renders as Markdown in body size and the secondary colour, between
  the rows where it was said; an open group keeps 12 px from the answer below it.
- Thinking shows as an italic tertiary line "思考 3s" (the desktop shows the thinking text; Claude's is
  empty or redacted here and it would be noise in a side panel).
- A step that waits for the user's OK keeps today's approval card right under the group.
- Reduced motion: no ring rotation, no sheen.

Departure from the desktop, on purpose: browser calls are named by their real action and target
("点击 calc()"); the desktop still shows "调用 cindy_browser · call tool". The same naming should move
into `packages/maker-shared/src/toolUseDescriptor.ts` later so both match.

## 5. Fewer wasted rounds

1. The leased backend takes the leased tab's own Chrome tab id as a `targetId` (today only `t1`-style
   ids and full keys resolve, so the id the prompt gives always fails), and the prompt says to pass that
   id as the `targetId`. It does not suggest leaving the target out: some actions require one.
2. It tells the agent to read the page with `snapshot` first and to batch obvious sequences, so one
   question costs fewer rounds.
3. The first-round `ToolSearch` (Claude Code loads MCP tools on demand) is a host matter: kept out of
   this round, listed in §8.

## 6. One story when a step needs the user

- The extension refuses a consequential step and, when the step can be approved, says so in its
  result (`approval` token present).
- The desktop's `confirmationRequired` keeps "do not retry or work around it" but, when the refusal
  carries an approval, replaces "tell the user to do it themselves" with "the side panel is asking the
  user now; end your answer with one sentence saying what the step would do; if they allow it you will
  get a message and may take exactly this step once". Without an approval token the old wording stays.
- Local form choices stop asking: choosing a radio button, ticking a checkbox and picking an option in a
  native `select` are low risk only when all of these hold (they change nothing until the form is sent,
  which still asks):
  1. the control is in a real `<form>` that has its own send button and no attribute that sends it by
     script (`hx-*`, `data-turbo*`, `data-remote`, `onchange`, `@change`, `data-action`, …) — a settings
     page that saves on change has no send button;
  2. the control is not a `role=switch`, not disabled, and carries no click/change binding itself;
  3. neither the chosen option nor the control's name is worded as an action ("Move to Trash",
     "Delete …") or a commitment ("terms", "consent", "public", "newsletter", "renew", 同意, 公开, 条款…).
  Anything else still asks. A filter ticked in a search form still makes that search ask before it is
  sent (the form is no longer as the page set it), which keeps a bulk action from riding along.
- A control is named by its `aria-label`, the text it is labelled by, its `<label>` (wrapping or
  `for=`), its title or its value, prefixed by its group's `<legend>` ("Crust · Thin"), so the card no
  longer says "a control".

## 7. Plan and review

| round | content                                                   | review                         |
| ----- | --------------------------------------------------------- | ------------------------------ |
| 1     | this design                                               | Agy task, before any code      |
| 2     | timeline in the plugin + rendering in the panel (§3, §4)  | Agy task + an independent agent |
| 3     | prompt, confirmation wording, form risk, control names (§5, §6) | Agy task                 |

Each round ends with: unit tests (engine, side panel harness, desktop vitest where touched), install,
a real Chrome run on MDN and on a form page, screenshots, commit.

## 8. Later (needs the host or a product decision)

- Preloaded browser tools for side panel tasks (no first-round `ToolSearch`).
- Pause-and-resume approvals inside one tool call instead of ending the turn.
- Two-way history with the desktop app, sending a page to an existing task, project/device routing.
