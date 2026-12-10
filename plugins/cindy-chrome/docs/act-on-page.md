# Side panel agent acts on the current page

Status: built and verified in real Chrome. Low-risk steps run at once. Decision from the user: no
confirmation for simple, low-risk page actions; only actions with real consequences need an OK.

## Permission (2026-12-09, decision from the user)

The side panel offers the same two modes as a task in Cindy, one choice for every chat and not tied to
a site (the agent works on whichever sites the chat was allowed):

- Auto-review (default; chat task `permissionMode: 'auto'`): a step with consequences comes back as
  `CONFIRMATION_REQUIRED` with `review: true` and a `confirm` value: a readable account of the step
  (`kind: label`) and a one-time challenge (`#` and 24 hex digits). The challenge is kept in the
  extension's isolated world with the element, the action and its arguments, the address and a
  ten-minute deadline. The agent repeats the same step with `request.confirm`; the desktop approval
  policy sends any call carrying it to review (`prompt`), so Cindy's review model checks it against
  the user's request and asks the user when it wants to. The page runs it only for that same element,
  arguments and document, once; the readable part grants nothing.
- Full access (`permissionMode: 'bypassPermissions'`): ordinary steps run without asking, and tabs the agent
  opens itself may go to any site without the user allowing it first (2026-12-10, decision from the user). The
  user's own page still stays on its site, and a page step there is still refused once the user takes that
  tab elsewhere.
- Money steps and closing an account follow the mode like any other step, as a task in Cindy does
  (2026-12-10, decision from the user: align with the app): reviewed under auto-review, run with full
  access. Passwords, one-time codes and uploads are refused in both modes for the user to do on the page
  themselves, and none of them pass on a confirmation. A link to another site is refused too, except with
  full access in a tab the agent opened itself (the desktop marks such steps `own: true`).
- Tabs the agent opened stay the chat's own for its later turns (kept per task in the desktop's lease
  layer), still only on the sites the chat may use; before, each turn's new lease forgot them and the agent
  opened the same pages again.

A step is judged against what the element is when it takes effect. Its preparation (the pointer's
glide, the pointer coming over the element, the field taking focus) only looks at an allowance; the
element is judged again, hard limits included, and the allowance spent, after that and right before
the press, the written text or the key. A control that changes while it is pressed is not clicked, and
a field that turns into a password field as the text goes in is not submitted (the result says so).

Each turn keeps the mode it was asked in, with its run across an extension restart; the answer says
when Cindy ran it with less (`limited: 'review' | 'ask'`), whether it arrived at once or was read on
after the restart. A run kept by an older version has no recorded mode, so only `ask` is marked then;
an answer an older version marked `limited: true` reads as `review`.

When the plugin's AI settings allow less than the chosen mode, the chat's task is created with the
default permission and bound to the chat first (marked `asking`), then Cindy asks the user in its own
window. While Cindy waits, the side panel can open that task in Cindy, and Stop ends the turn without
sending the question. Only the user's no (`granted: false`) is a decision: it is kept, and no chat asks
again for a week. When Cindy could not ask at all (another request open, the task busy, Cindy not
ready, the account changed) or the plugin stopped meanwhile, nothing is decided: the turn runs with what
the task has, the answer says Cindy could not ask (`unasked`), and the same task tries again on the next
question. A task the user allowed while the plugin was away is not asked again.

Cindy says why it did not grant a request (`reason`, added 2026-12-09 next to `granted`): `declined` (the
user's no, now or remembered for that task), `pending` (a request for that task is still open: asked
again next time) or `failed` (an earlier request for that task failed; Cindy suppresses repeats and
offers its own retry in that chat, so the answer points there instead of promising the next question).
A bare `granted: false` from an older Cindy stops that task asking but holds no other chat back.

The source of truth is the permission Cindy runs the task with, read live for every page step
(`access: 'full' | 'review'` in the job). The side panel's switch only chooses the permission for the
next question: an answer under way keeps its own, and the chat then goes on in a new task with the new
permission. A chat task from before the two modes goes on with auto-review. A plugin whose AI settings
allow less gets its default permission; the agent is told the permission the task actually has, and
the side panel says so when full access could not be used.

## Delivery to Cindy (2026-12-09, decision from the user)

A side panel chat's task shows in Cindy's task list by default, delivered quietly: right after the task is
created, and before its first question is sent, the plugin mutes its notifications (`setNotificationsMuted`,
the same switch as "Mute notifications" in a task's menu), so answers arrive without desktop notifications,
attention marks or phone pushes. An older chat is moved over once under the same rule: one still in the
background stays there until muting works; a visible one goes back to the background, unless the user
opened it in Cindy, in which case its question waits (`TASK_NOT_QUIET`) rather than go out with
notifications; a chat the user unmutes in Cindy after that stays unmuted. A Cindy without `setNotificationsMuted` keeps chats in the
background, as before. Webpage translation and subtitle tasks stay background tasks.

A quietly delivered chat goes on in Cindy too: each answer says the chat is in Cindy's task list (with its
task and where its answer was), so the side panel reads back what is asked there from then on, without the
chat being opened from the side panel first; a chat that moved to another task reads that one. When the
plugin can confirm neither that a new chat's task is muted nor that it is hidden, the question is not sent
(`TASK_NOT_QUIET`): it stays with the chat, and asking again tries the same task again.

The side panel's mode menu is as wide as Cindy's own (300 px, notes wrapping), and pressing the mode button
again closes it.

## Goal

Like Claude for Chrome: the side panel's agent can click, type, scroll and navigate in the tab the
user is looking at. Low-risk actions run at once. Consequential ones (submitting forms that send, buy,
post, delete or change settings; payments; sending messages; uploads; deleting; credentials) wait for
the user's OK.

## Path

Reuse Cindy's `cindy_browser` tool on the user-browser backend (the extension already runs page
operations by tab id and shows Cindy's pointer on the operated page per task), scoped by a per-task tab lease.
The page gets no veil or glow: like ChatGPT's agent and Cindy's computer-use cursor, a "Cindy" pointer glides to
each step before it happens and ripples where it clicks; a quiet dark label at the bottom carries Stop.

- The plugin's own browser tools are not usable: once the plugin provides page control Cindy hides
  them, and a plugin tool call does not carry the calling task's id.
- `cindy_browser` stamps calls with the session id, which reaches the extension as `job.taskId`;
  plugin-created tasks are ordinary sessions.
- Gaps: the backend is one global setting; the tab list tells the agent never to touch the user's
  own tabs; tab ids exist only after `tabs`/`open`.

## Binding the tab

1. The panel already has the checked tab id and document id for a question; put
   `{tab:{id,documentId}}` into the existing `context` string (Cindy passes it through; the plugin
   parses it in `learning-service.js`). No relay change.
2. The plugin sends `leaseTab {taskId, tabId}` / `releaseTab` over its host channel (`main.js`).
3. The desktop (`browserExtensionSlot.ts`) checks the plugin owns the task, records the lease, and
   routes that task's `cindy_browser` calls to the user-browser backend (`controller.ts`) limited to
   the leased tab plus tabs the task opened itself (`user-browser-backend.ts`).

## Risk split (both layers)

- Extension, before dispatching a guarded act (`background.js` page operation, `page-risk.js`):
  an allow-list, after a security review showed a block-list was easy to get around (method-less
  forms, an icon or a span inside a submit button, image submits, Ctrl/Cmd+Enter, checkboxes,
  untranslated words). Allowed: real http(s) links that do not log out, unsubscribe, delete or
  confirm; summary, disclosure and tab controls; search forms (`role=search` or a search input);
  buttons and script links whose label only reveals or pages (next, more, show, filter, sort);
  typing into an empty ordinary field, or any search field; navigation keys; sort/filter selects that
  no POST form saves; scroll and hover. Everything else, including steps on elements it cannot
  identify, returns `{ok:false,error:'CONFIRMATION_REQUIRED',execution:'not_executed',message,kind,
  label,site}` without acting.
- Allowing a refused step: the extension tells the tab's side panel chat, which shows a card (the
  step, the site, Allow this step / Not now). Allow keeps a single-use allowance in the extension for
  that tab, step and site for two minutes and sends "I allow this step" into the same chat; the agent
  retries the step, the extension hands the allowance to the page's isolated world for that job only,
  and `page-risk.js` spends it on the first step that matches exactly. Only a click allows (Enter
  does not); passwords, codes, uploads, leaving the site and unknown steps can never be allowed. The
  page and the agent cannot grant it: the allowance never passes through job arguments or the page's
  own world.

## Guards

- A leased task stays on the leased page's site: no navigating or opening tabs elsewhere, so page
  content cannot be carried to another site.
- Refuse script evaluation, network bodies and request logs, console reads, debugger commands and
  auto-accepting native dialogs on the leased tab.
- Before each step, check the leased tab is still on the lease's site; if the user moved it
  elsewhere, end the lease (`PAGE_LEASE_ENDED`).
- Never type into password / one-time-code / card security fields; use the existing sign-in handoff.
- If the extension lacks the risk check, refuse to act.

## Side panel

- Steps show the action and the site, never typed text.
- The confirmation shows as an Allow / Deny waiting card (Allow still confirms in Cindy's window).
- Keep the chat on its tab and relax "page changed" while the agent itself navigates.
- The working badge sits at the bottom centre, clear of sites' headers and search bars. While the
  tab's side panel chat waits for its answer, the badge offers Stop (same as Stop in the panel)
  instead of View task.
- Page reads say whether each field is empty or filled, whether a box is ticked and which option is
  chosen, never the text itself; typing reports whether the field holds exactly what was typed; a
  followed link says it is still loading. Without these, the agent in real Chrome asked the user to
  confirm its own typing and took a working link click for a failed one.

## Work plan

1. Extension: tab in `context`; relaxed page-changed check during agent navigation; `page-risk.js`;
   validate new job fields in `policy.js`; Stop on the page label.
2. Plugin: prompt allows acting on the bound tab (it currently says not to act unless asked);
   `leaseTab` before send, `releaseTab` after; action labels in steps.
3. Desktop: `leaseTab` in `browserExtensionSlot.ts`; lease, scope, guard and confirmation in
   `user-browser-backend.ts`; routing in `controller.ts`; confirmation wiring; card mapping in
   `pluginCompanionHost.ts`; job fields in `browser-extension/policy.ts`.
4. Cross-end: plugin -> desktop `leaseTab` / `releaseTab` (older Cindy rejects them and the plugin
   stays read-only); desktop -> extension job fields `guard`, `confirmed` and the
   `CONFIRMATION_REQUIRED` result.

Tests: engine (lease order, bound tab in prompt, step labels); harness (confirmation card, chat
survives agent navigation, Stop); risk fixtures (search form, checkout, password, Enter in an editable
box); desktop vitest (scope, guard, confirm-then-resend, old extension, lease ownership).

## The user's own Chrome, with or without a page (2026-12-10, decision from the user)

Browsing for a side panel chat always happens in the user's own Chrome, never in Cindy's separate browser.
A chat asked without a page (a new tab, a Chrome page, or a question sent without the page) still gets a
lease, only without a tab (`leaseTab` without `tabId`): the agent then works only in tabs it opens, on the
sites the user allowed for the chat, or on any site with full access. Asking it to act with no tab named
says to open a page first (`PAGE_LEASE_NO_TAB`).

## The panel's own tab (2026-12-10)

Chrome opens the panel for one tab with that tab in its address (`sidepanel.html?tab=<id>`). The panel shows
and asks about that tab only, wherever it goes, instead of the active tab of the window it started in: a
panel that took another tab for its own had sent that tab's page with the user's question.

## Local projects (2026-12-10, decision from the user)

The composer has a project choice next to the mode: none (the chat goes to Chats in Cindy, as before) or one of
the user's projects in Cindy. The last choice is kept for every chat (`cindyProject` in `chrome.storage.local`),
like the mode, and read again when a question is sent. A chat in a project is made through Cindy's shared
project API (`imProject` with `imOverride` for the chosen model and permission; the plugin declares
`agent.targets`): its task shows in that project and works in its folder, and the agent is told so. A project
whose own setting allows less than the chosen mode asks the user once in Cindy's window; without that yes the
task starts with Cindy's default permission. Choosing another project, or none, goes on in a new task.
