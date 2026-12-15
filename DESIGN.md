# DESIGN.md
# Enterprise Multi-Agent Workspace — UI Design & Implementation Specification

> Version: V1.0  
> Status: Ready for Coding Agent  
> Language: Chinese  
> Scope: Frontend visual system, application shell, page structure, reusable components, interaction behavior, and visual acceptance criteria.  
> Primary reference: The three user-provided UI screenshots in this conversation.

---

## 0. Purpose and Rules for Coding Agents

This file is the implementation-level design contract for the frontend. It translates the three reference screens into reusable, explicit UI rules.

The three reference screens establish the following product experience:

1. **Messages / coordinator conversation** — a conversation-first entry point where a user tells a coordinator what needs to be done, sees suggested workflows, and tracks assigned assistant work in a right-side task directory.
2. **Members / create assistant** — an assistant creation surface where the user defines identity, purpose, model, reasoning effort, access scope, workspace, callable assistants, skills, and MCP servers.
3. **Sessions / agent workspace** — a workspace-oriented execution surface with workspace and session navigation on the left, a primary session canvas in the center, and an assistant guidance/context panel on the right.

Coding Agents MUST treat the screenshots and this document as the visual and structural baseline. Do not replace the design with a generic admin dashboard, generic chatbot, or unrelated SaaS template.

### 0.1 Normative language

- **MUST**: required for V1 implementation.
- **SHOULD**: expected unless a documented product constraint prevents it.
- **MAY**: optional enhancement.
- **MUST NOT**: prohibited unless the user explicitly changes the design direction.

### 0.2 Source-of-truth order

When implementing this design:

1. Explicit requirements in the current user request.
2. This `DESIGN.md`.
3. The three reference screenshots.
4. Existing reusable project components, only when they do not conflict with the above.

If a screenshot does not reveal a behavior or data rule, do not invent a complex behavior. Implement a conservative, conventional interaction and keep it consistent with this document.

---

# 1. Design Philosophy

## 1.1 Product character

The interface is an enterprise multi-agent workbench. It should feel like a calm, lightweight desktop productivity application rather than a dense enterprise management console.

The product combines:

- Human-to-agent conversation.
- Assistant/AI employee creation and management.
- Workspace and session management.
- Task delegation and progress visibility.
- Artifact and file-oriented work.
- Human review and follow-up.

The interface should make it obvious where the user is, which assistant or session is active, what work is happening, and where the result can be found.

## 1.2 Visual direction

The screenshots establish a restrained, desktop-first visual language:

- White and very light neutral gray are the dominant surfaces.
- Blue is the primary interaction and selection accent.
- Text is dark charcoal rather than pure black.
- Borders are thin and low contrast.
- Shadows are subtle and used sparingly.
- Cards have rounded corners but do not look inflated.
- Icons are simple outline icons, generally monochrome.
- Content density is moderate, with generous whitespace.
- The interface uses clear panel boundaries and stable alignment.
- Colorful accents are reserved for meaningful workflow categories, not decoration.

## 1.3 Design principles

1. **Conversation is a first-class workflow**: the user should be able to start work by expressing intent in natural language.
2. **Work is visible**: tasks, files, automation, sessions, and outcomes should have clear destinations.
3. **Agent identity is understandable**: every assistant should expose its name, purpose, model configuration, and availability.
4. **Context stays close to the work**: use a right-side panel for assistant guidance, task details, or related information where appropriate.
5. **Navigation stays stable**: the global icon rail and module sidebar should not change shape from page to page.
6. **Quiet visual hierarchy**: use spacing, typography, borders, and alignment before adding color or shadows.
7. **Real states only**: running, completed, failed, waiting, and approval states must reflect actual application data/events.

## 1.4 Do not

- MUST NOT introduce large gradient backgrounds, glassmorphism, neon effects, or heavy drop shadows.
- MUST NOT use a dark theme as the default.
- MUST NOT turn every content block into a colorful card.
- MUST NOT use oversized headings or oversized empty-state illustrations.
- MUST NOT change the three-column/panel-based product identity into a full-width single chat page everywhere.
- MUST NOT use emoji as the primary icon system.
- MUST NOT invent additional top-level navigation modules without product approval.
- MUST NOT use multiple unrelated accent colors for the same semantic state.
- MUST NOT make the UI look like a generic analytics dashboard.

---

# 2. Application Shell

## 2.1 Overall desktop structure

The reference application uses a persistent narrow global navigation rail, a module-specific secondary sidebar, and a main content area. Some workflows split the main area into a center workspace and a right context panel.

Recommended desktop shell:

```text
┌────────────┬─────────────────────┬──────────────────────────────┬──────────────────────┐
│ Global Nav │ Module Sidebar      │ Main Workspace               │ Context / Detail     │
│ 64 px      │ 340–370 px*         │ flexible                      │ 320–450 px*          │
│            │                     │                               │                      │
│            │ Search / Filters    │ Page Header                   │ Panel Header         │
│            │ Lists / Navigation  │ Conversation / Form / Canvas  │ Context / Tasks      │
│            │                     │ Composer / Footer              │ Details / Actions    │
└────────────┴─────────────────────┴──────────────────────────────┴──────────────────────┘
```

`*` The screenshots are not a pixel-perfect measurement specification. The dimensions below are starting values and SHOULD be tuned to the actual viewport while preserving the visible proportions.

### 2.1.1 Global navigation rail

- Width: `64px`.
- Background: `#F5F5F6` or the shared neutral sidebar surface.
- Contains vertically stacked module icons.
- Icons are centered horizontally.
- Active module uses a pale blue rounded background and blue icon.
- Inactive icons use medium gray.
- A small separator may divide navigation groups.
- User/account avatar sits near the bottom.
- The rail remains fixed while module content changes.

### 2.1.2 Module sidebar

- Default width: `340px` to `370px` for the message/member/session reference layouts.
- Background: very light gray, close to `#F7F7F8`.
- Right boundary uses a subtle 1px border.
- Header includes module title, local status where applicable, and primary actions.
- Search input appears near the top and spans almost the full content width.
- Filters or category tabs sit below search when relevant.
- Lists use compact rows with consistent alignment.
- Selected row uses a pale blue surface; do not use a strong saturated fill.
- Sidebar list content scrolls independently from the main workspace.

### 2.1.3 Main workspace

- White surface.
- Flexible width.
- Main content should have a readable maximum width where appropriate.
- Use a subtle vertical border to separate it from a context panel.
- Main content scrolling is independent from sidebars.
- Keep the main task action or composer close to the bottom when the workflow is conversational.

### 2.1.4 Right context panel

- White surface.
- Default width: `320px` to `450px`, depending on content.
- Separated by a subtle vertical border.
- Header includes title/context name and panel actions (filter, close, expand, or back where relevant).
- Panel can be hidden or opened without resetting the main workspace state.
- Use for task directory, assistant profile, task details, suggestions, files, and execution context.
- Do not force a right panel onto pages where it adds no useful context.

## 2.2 Layout variants

The application MUST support these reusable shell variants.

| Variant | Structure | Primary use |
|---|---|---|
| `standard` | Global rail + module sidebar + main workspace | Messages, members, tasks, files |
| `workspace` | Global rail + workspace/session sidebar + main canvas + assistant panel | Agent session workspace |
| `form` | Global rail + module sidebar + wide form surface | Create/edit assistant |
| `focused` | Global rail + main workspace | Focused detail or full-screen work |

### 2.2.1 Standard layout

```text
Global Navigation | Module Sidebar | Main Workspace | Optional Context Panel
```

### 2.2.2 Workspace layout

```text
Global Navigation | Workspace / Session Sidebar | Session Canvas | Assistant Panel
```

### 2.2.3 Form layout

The create-assistant screen uses a broad white content surface with a centered form column. The module sidebar remains visible. The form itself should not be stretched edge-to-edge on large monitors.

## 2.3 Window and panel behavior

- The global navigation rail remains visible on desktop.
- The module sidebar SHOULD support collapse.
- The right context panel MUST support close and reopen.
- Panel width changes MUST NOT cause content overlap.
- Main content should resize smoothly without excessive animation.
- On narrower desktop widths, collapse the module sidebar before compressing the main workspace to an unusable width.
- Preserve selected conversation/session and unsaved form state when opening or closing a context panel.

---

# 3. Information Architecture and Navigation

## 3.1 Navigation model

The screenshots show a stable vertical global rail with module destinations. The exact business module names may evolve, but the visual and behavioral pattern must remain consistent.

The visible module icon pattern includes destinations corresponding to:

- Workbench / desktop.
- Messages.
- Agent or session workspace.
- Tasks.
- Files/documents.
- Workspaces or projects.
- Members / people.
- Activity or history.

Do not infer hidden business capabilities solely from an icon. Use the approved route map from the application requirements.

## 3.2 Navigation behavior

- Clicking a global navigation item switches the module and updates its selected state.
- The selected global item uses the same pale-blue active treatment everywhere.
- The module sidebar title reflects the active module.
- The sidebar's search and list content are module-specific.
- The active conversation, assistant, workspace, or session is indicated with a pale blue row.
- Hover feedback is subtle and must not look like a selected state.
- The user/account control remains anchored near the bottom of the rail.

## 3.3 Breadcrumb and workspace title

In the session workspace, the top bar displays the current workspace and session title, for example:

```text
Default-Workspace / 新建会话
```

Use compact breadcrumb styling. The workspace name is muted; the current session name is more prominent. A small add action may appear beside the session title.

---

# 4. Design Tokens

All pages MUST use centralized tokens. The following values are the V1 starting palette inferred from the screenshots and should be implemented as CSS variables. If an existing token system exists, map these semantic names to it rather than creating a second system.

## 4.1 Color tokens

```css
:root {
  /* Base surfaces */
  --color-bg-app: #F5F5F6;
  --color-bg-sidebar: #F7F7F8;
  --color-bg-surface: #FFFFFF;
  --color-bg-subtle: #F3F4F6;
  --color-bg-hover: #F1F2F4;
  --color-bg-selected: #E7EEFC;
  --color-bg-input: #F0F0F1;

  /* Brand / interaction */
  --color-primary: #3567B7;
  --color-primary-hover: #2D5CA8;
  --color-primary-soft: #E5EDFC;
  --color-primary-border: #C9D8F4;

  /* Text */
  --color-text-primary: #242629;
  --color-text-secondary: #666B73;
  --color-text-tertiary: #8A9099;
  --color-text-disabled: #B6BBC2;
  --color-text-inverse: #FFFFFF;

  /* Borders */
  --color-border: #E3E5E8;
  --color-border-strong: #D5D8DD;
  --color-border-focus: #8EACE2;

  /* Semantic status */
  --color-success: #2F9A69;
  --color-success-soft: #E8F5EE;
  --color-warning: #D18A35;
  --color-warning-soft: #FFF4E5;
  --color-danger: #D95757;
  --color-danger-soft: #FCECEC;
  --color-info: #4B79C7;
  --color-info-soft: #EAF0FC;

  /* Category accents: use sparingly */
  --color-category-orange: #E77B2D;
  --color-category-purple: #8662D8;
  --color-category-red: #E65B67;
  --color-category-green: #4A9B83;
}
```

### 4.1.1 Color usage rules

- Blue: primary action, active navigation, selected row, links, focus.
- Green: success, connected/available state, completed work.
- Orange: waiting, scheduled automation, caution.
- Red: failure, destructive action, blocked state.
- Purple: automation or a distinct workflow category when needed.
- Category colors MUST NOT replace semantic status colors.
- Most surfaces remain white or neutral gray.

## 4.2 Typography

Use the platform's system sans-serif stack. For Chinese content, prefer the operating system's native Chinese UI font.

```css
:root {
  --font-family-sans:
    Inter,
    -apple-system,
    BlinkMacSystemFont,
    "Segoe UI",
    "PingFang SC",
    "Microsoft YaHei",
    sans-serif;

  --font-size-xs: 12px;
  --font-size-sm: 13px;
  --font-size-md: 14px;
  --font-size-lg: 16px;
  --font-size-xl: 20px;
  --font-size-2xl: 24px;
  --font-size-display: 28px;

  --line-height-tight: 1.25;
  --line-height-normal: 1.5;
  --line-height-relaxed: 1.65;

  --font-weight-regular: 400;
  --font-weight-medium: 500;
  --font-weight-semibold: 600;
  --font-weight-bold: 700;
}
```

Typography rules:

- Default body text: `14px`.
- Secondary descriptions: `13px` to `14px`.
- Sidebar section title: `20px` to `24px`, semibold.
- Page title: `24px` to `28px`, semibold.
- Card title: `14px` to `15px`, semibold.
- Avoid using bold for every label.
- Use muted text for descriptions and metadata.
- Keep line lengths readable; long descriptions should wrap naturally.

## 4.3 Spacing

Use a 4px-based spacing scale.

```css
:root {
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-10: 40px;
  --space-12: 48px;
}
```

Rules:

- Compact list rows: 8–12px vertical internal spacing.
- Standard cards: 16px internal padding.
- Large form sections: 18–24px internal padding.
- Page content horizontal padding: 24–40px depending on viewport.
- Use consistent gaps between related controls.
- Do not add arbitrary margins to visually compensate for incorrect parent layout.

## 4.4 Radius, border, and shadow

```css
:root {
  --radius-xs: 4px;
  --radius-sm: 7px;
  --radius-md: 10px;
  --radius-lg: 14px;
  --radius-xl: 18px;
  --radius-pill: 999px;

  --border-width: 1px;
  --shadow-panel: 0 1px 3px rgba(20, 25, 35, 0.04);
  --shadow-popover: 0 8px 24px rgba(20, 25, 35, 0.10);
  --shadow-dialog: 0 16px 48px rgba(20, 25, 35, 0.16);
}
```

- Prefer borders over shadows.
- Cards use `10px–14px` radius.
- Search and composer controls use rounded/pill-like geometry as shown in the references.
- Dialogs and popovers may use stronger shadows.
- Avoid heavy shadows around every panel.

## 4.5 Iconography

- Use one consistent outline icon family, preferably Lucide.
- Standard navigation icon: approximately `22px–24px`.
- Inline icon: approximately `14px–18px`.
- Icon-only buttons MUST have accessible labels/tooltips.
- Default icon color is secondary text gray.
- Active icon color is primary blue.
- Do not mix filled, outlined, emoji, and custom icon styles arbitrarily.

---

# 5. Shared Component System

## 5.1 Component principles

- Build shared components before implementing all pages.
- Components MUST use design tokens.
- Components MUST expose clear variants and states.
- Components MUST NOT hardcode page-specific business logic.
- Page components compose shared components; they should not recreate their own visual primitives.
- Keep business state and presentation state separate.

## 5.2 Buttons

### Variants

| Variant | Appearance | Use |
|---|---|---|
| Primary | Blue fill, white text | Main submit/create/connect action |
| Secondary | White/light surface, border | Secondary action |
| Ghost | Transparent, muted icon/text | Toolbar and low-emphasis action |
| Danger | Red text or red-tinted surface | Destructive action |
| Link | Blue text | Inline navigation |

### States

- Default.
- Hover.
- Active/pressed.
- Focus-visible.
- Disabled.
- Loading.

Rules:

- Standard button height: `34px–38px`.
- Compact icon button: `30px–34px`.
- Primary actions should be visually obvious but not oversized.
- Do not use a primary blue button for every action in a group.

## 5.3 Search input

Reference appearance:

- Light gray fill.
- Rounded rectangle.
- Search icon aligned left.
- Placeholder in muted gray.
- No heavy border in resting state.
- Clear focus border/ring when active.

Recommended height: `40px–44px`.

Search MUST support a clear action when a query exists. Search fields in sidebars should span the available width.

## 5.4 Tabs and filters

- Text tabs are preferred for compact category filters.
- Active tab uses blue text and/or a pale blue pill.
- Inactive tabs use secondary text.
- Tab underline is optional; do not combine pill and underline without a reason.
- Switching tabs should preserve unrelated page state where practical.

## 5.5 List rows

Reference list rows are compact and easy to scan.

Structure:

```text
[Avatar/Icon] [Title + optional badge]
              [One-line description]
```

Rules:

- Row height is content-driven, generally `56px–72px`.
- Selected row uses pale blue background.
- Hover uses a lighter neutral background.
- Title is `14px`, medium/semibold.
- Description is `12px–13px`, secondary.
- Long descriptions truncate with ellipsis.
- Keep avatar/icon, text, and trailing actions aligned.

## 5.6 Cards

Cards are white with a thin neutral border and moderate radius.

- Border: 1px neutral.
- Radius: 12px approximately.
- Padding: 16px.
- Title: 14px–15px semibold.
- Description: 13px–14px secondary.
- Optional leading icon may use a small category color block.
- Avoid unnecessary card headers, shadows, or decorative backgrounds.

## 5.7 Avatars and assistant identity

- Assistant avatar is a compact visual identity, generally `36px–44px`.
- Small list avatar: `32px–36px`.
- Large creation avatar: `52px–60px`.
- Use a consistent avatar shape (circle or softly rounded square according to the chosen asset system).
- Assistant name is primary; role/description is secondary.
- A small status dot may indicate local/online/available state.
- Do not invent a different avatar style for each page.

## 5.8 Badges and status labels

- Use compact pills.
- Keep label text short.
- Use semantic status colors only for actual status.
- Use a neutral or pale blue treatment for capability labels such as “Ask me”.
- Avoid excessive badges in a single row.

## 5.9 Dialogs, popovers, and menus

- Menus open adjacent to the triggering control.
- Dialogs are reserved for focused decisions or destructive confirmation.
- Use consistent border, radius, typography, and shadow.
- Escape closes transient overlays unless a blocking workflow requires explicit resolution.
- Clicking outside may close non-destructive menus/popovers.
- Do not discard unsaved form changes silently.

---

# 6. Page Specification A — Messages / Coordinator Conversation

This page is based on the first reference screenshot.

## 6.1 Purpose

A user-facing conversation with a coordinating assistant. The user expresses a request, the coordinator assigns work to appropriate assistants, and the user can see the resulting assistant work in a task directory.

## 6.2 Layout

Use `standard` layout with three visible regions:

```text
┌──────────┬──────────────────────┬──────────────────────────────┬─────────────────────┐
│ Global   │ Messages Sidebar     │ Coordinator Conversation     │ Assistant Tasks     │
│ Nav      │                      │                              │ Directory           │
│          │ Title: 消息           │ Header: Mira Bot              │ Header: 全部助手事项  │
│          │ Local status         │ Intro / suggestions           │ Search              │
│          │ Search messages      │ Workflow cards                │ Empty / task list    │
│          │ Filter tabs          │ Quick links                   │                     │
│          │ Conversation list   │ Composer                      │                     │
└──────────┴──────────────────────┴──────────────────────────────┴─────────────────────┘
```

## 6.3 Left messages sidebar

Order:

1. Module title: `消息`.
2. Local/connection status line.
3. Add conversation action.
4. Sidebar collapse action.
5. Search messages field.
6. Filter tabs: `全部`, `私信`, `频道`, `话题`.
7. Conversation list.

Conversation row:

- Assistant avatar.
- Assistant/conversation name.
- Optional capability badge (e.g. `Ask me`).
- One-line role or latest-message description.
- Selected conversation uses pale blue background.
- Trailing content may truncate.

## 6.4 Center conversation header

- Assistant avatar and name.
- Optional capability badge.
- One-line assistant role/description.
- Toolbar actions: search, participant/member, more menu.
- Header height approximately `78px–88px`.
- Header has a bottom border.

## 6.5 Conversation welcome area

The first-use state uses:

- A prominent headline: “你说一件事，我来安排”.
- A short explanation that the coordinator assigns work to suitable assistants and reports back.
- A small section label such as “试试这样交给我”.
- Three example workflow cards.

### Example workflow cards

The reference includes these workflow patterns:

1. **看懂这个项目** — inspect the workspace/project and write an explanatory document.
2. **每天一份进展** — create a daily scheduled progress summary.
3. **两个智能体比一比** — ask two agents/models to produce parallel versions for comparison.

Each card contains:

- Small colored icon tile.
- Title.
- One-line or two-line explanation.
- A small destination/action hint at the bottom.

The category accent colors may be orange, purple, and red/pink respectively, but should remain subtle.

## 6.6 Capability links

Below the workflow cards, show compact text/icon links grouped under short labels.

The reference includes:

- Work outputs: `事项`, `文件`, `自动化`, `会话`.
- Additional capabilities: `连上 GitHub`, `手机上也能用`, `认识助手`, `开始使用`.

These should be real navigation/actions when the corresponding feature exists. Do not render inert links.

## 6.7 Composer

The composer is anchored near the bottom of the center conversation area.

Structure:

```text
┌─────────────────────────────────────────────────────┐
│ 说「每天 9 点...」，Mira Bot 会按时去做               │
│                                                     │
│ [emoji] [image] [+]                       [send ↑]  │
└─────────────────────────────────────────────────────┘
```

Rules:

- White surface.
- Thin neutral border.
- Rounded corners (`16px–20px`).
- Placeholder or contextual hint at top.
- Attachment/emoji/add controls at bottom-left.
- Send action at bottom-right.
- Send button is disabled when there is no valid message or attachment.
- Composer stays visible while the message history scrolls.
- Support multiline input.
- Enter sends only if consistent with product keyboard settings; Shift+Enter inserts newline.
- Attachments must show upload/progress/error states.

## 6.8 Right assistant task directory

Header:

- Small directory label.
- Title: `全部助手事项`.
- Filter action.
- Close panel action.

Content:

- Search assistant tasks.
- Empty state when there are no delegated tasks:
  - “还没有交给助手的活”
  - Explain that assigned tasks and their conversations will appear here.
- When populated, show task rows/cards with:
  - Task title.
  - Assigned assistant.
  - Current status.
  - Last update.
  - Optional latest output preview.

The right panel MUST not appear visually broken when empty. Use concise text and generous whitespace, not a large illustration.

## 6.9 Message page states

- No conversation selected: show a conversation selection/creation empty state.
- New conversation: show coordinator introduction and example workflows.
- Sending: show sending state and disable duplicate submission.
- Streaming: show assistant response progressively.
- Delegated: show assignment/assistant task reference.
- Completed: show result and artifact references.
- Failed: show concise error and retry/continue action.
- Task directory empty: show the reference empty state.
- Task directory populated: show searchable task list.

---

# 7. Page Specification B — Members / Create Assistant

This page is based on the second reference screenshot.

## 7.1 Purpose

Create an AI assistant/employee by configuring its identity, responsibilities, model, reasoning effort, quota source, access scope, workspace, callable assistants, skills, and MCP servers.

## 7.2 Layout

Use `form` layout:

```text
┌──────────┬──────────────────────┬────────────────────────────────────────────────────┐
│ Global   │ Members Sidebar      │ Main Form Surface                                  │
│ Nav      │                      │                                                    │
│          │ 成员                  │ 新建助手                                           │
│          │ Search assistants    │ Introductory helper text                           │
│          │ Current activity     │                                                    │
│          │ Assistant market     │ Identity card                                      │
│          │ New assistant        │ Model / reasoning / quota + access / workspace    │
│          │ Invite colleague     │ Callable assistants / skills / MCP servers        │
│          │ Assistant list       │ Footer actions                                     │
└──────────┴──────────────────────┴────────────────────────────────────────────────────┘
```

The main form should be centered with a maximum width around `840px–900px`, while leaving comfortable whitespace on both sides on large screens.

## 7.3 Members sidebar

Order:

1. Module title: `成员`.
2. Local status.
3. Search assistants and members.
4. `现在` — current activity / who is doing what.
5. `助手市场` — available assistant templates/market.
6. `新建助手` — selected item.
7. `邀请同事`.
8. Assistant group/list.

Selected item uses pale blue background. Sidebar list rows use small circular or softly rounded icon containers.

## 7.4 Main form header

- Title: `新建助手`.
- One-line helper text explaining that a short instruction is enough to start and the assistant can be refined later.
- Header aligns with the form's left edge.
- Keep the heading compact and clear.

## 7.5 Identity card

The first large bordered card contains:

### Identity row

- Assistant avatar/image.
- Small camera/edit affordance on avatar.
- Name input.
- Name is required.
- Avatar selection is optional.

### Responsibility section

- Label: `它帮你做什么`.
- Large textarea.
- Placeholder gives a concrete example, such as writing a research report.
- This is the assistant's core purpose/instruction.
- Textarea should support multiple lines and expand to a reasonable maximum height.

The identity card uses a thin border, white background, and approximately `14px` radius. The name row is separated from the description area by a horizontal border.

## 7.6 Configuration groups

The screenshot uses two side-by-side bordered configuration groups.

### Left configuration group

Rows:

1. Model selector.
2. Reasoning effort selector.
3. Quota source selector.

### Right configuration group

Rows:

1. Access scope / “给谁用”.
2. Workspace selector.

Rules:

- Each row has a left label and right-aligned current value/control.
- Rows are separated by thin horizontal borders.
- Selectors show a chevron.
- Values are visually stronger than labels.
- On narrow widths, stack the two groups vertically.
- Model and reasoning values must come from actual application configuration; do not hardcode a model that is not available.

## 7.7 Capability configuration card

A full-width bordered group contains:

1. **可以调用** — which other assistants this assistant can invoke; default can be “不调用别的助手”.
2. **技能** — skills selection; show automatic matching mode and an `添加` action.
3. **MCP 服务器** — MCP server access; display selected scope such as all available servers.

Each row:

- Left-aligned label.
- Current selection or summary.
- Optional action on the right.
- Thin horizontal separator.
- Consistent row height and vertical alignment.

## 7.8 Footer actions

- Top border separates footer from the form.
- Optional assistant market/template shortcut on the left.
- `取消` as secondary action.
- `创建` as primary blue action on the right.
- Create button remains disabled until required fields are valid.
- On submit, show loading state and prevent duplicate creation.
- On success, navigate to the new assistant detail or show a success confirmation according to product routing.
- On failure, preserve form values and show a clear error.

## 7.9 Form validation

Required:

- Assistant name.
- Assistant responsibility/instruction (unless product explicitly allows empty instructions).

Validation behavior:

- Inline error appears adjacent to the field.
- Invalid fields receive a subtle danger border.
- Do not rely only on a toast for required-field errors.
- Preserve user input after validation errors.
- Warn before leaving if meaningful unsaved changes would be lost.

## 7.10 Create assistant page states

- Initial blank form.
- Avatar selected/uploading.
- Model selector open.
- Skills selector open.
- MCP server selector open.
- Validation error.
- Creating/loading.
- Created/success.
- Creation failed.

---

# 8. Page Specification C — Sessions / Agent Workspace

This page is based on the third reference screenshot.

## 8.1 Purpose

A workspace-oriented agent execution surface. Users choose a workspace and session, work in the central session canvas, and consult an assistant guidance panel on the right.

This screen is not the same as the coordinator Messages page. It is a focused session workspace.

## 8.2 Layout

Use `workspace` layout:

```text
┌──────────┬──────────────────────┬──────────────────────────────┬──────────────────────┐
│ Global   │ Workspace Sidebar    │ Session Canvas               │ Assistant Panel      │
│ Nav      │                      │                              │                      │
│          │ 会话                  │ Workspace / Session Header   │ Assistant Header     │
│          │ Search sessions      │                              │ Assistant intro      │
│          │ Workspace list       │ Empty / conversation output  │ Work result types    │
│          │ Session list         │                              │ Suggested actions    │
│          │                      │ Composer                      │ Assistant composer   │
└──────────┴──────────────────────┴──────────────────────────────┴──────────────────────┘
```

## 8.3 Workspace/session sidebar

Header:

- Title: `会话`.
- Local status.
- New session action.
- Collapse sidebar action.
- Search sessions input.

Workspace section:

- Section label: `工作空间`, clickable to collapse or expand the workspace list; the chevron points down when expanded and right when collapsed, and the workspace count appears beside it while collapsed. The add-workspace `+` uses a 12px icon (2px shorter than the 14px title text) and stays separate from the toggle.
- Add workspace action.
- Workspace row with folder icon, workspace name, add-task action (`+`, neutral gray hover fill), and more menu (`⋮`) whose popup contains `修改工作空间` with a pencil icon.
- Each workspace row toggles its own nested task list. Clicking the active workspace expands or collapses its list; clicking another workspace selects it and expands its list, while other workspaces keep their current expanded or collapsed state.
- Task rows show a single-line truncated title plus a status dot (running, delivered, failed, or cancelled); hovering the dot reveals the status label. Relative time is not shown.
- A `最近` section below the workspace list aggregates tasks across all workspaces ordered by last update, without workspace names. It shows ten tasks at a time with `更多` and `收起` controls; the same selected task is highlighted in both the recent list and its workspace list. Its title toggles the recent list independently, defaults to expanded on each launch, and keeps its state in memory only.
- Empty state text such as `暂无任务` when there are no tasks.

Rules:

- Workspace and session hierarchy must be visually clear.
- Session rows should be indented slightly under their workspace.
- Avoid excessive indentation that wastes sidebar width.
- Active workspace/session must be visibly selected.
- The workspace row's trailing actions appear on hover or remain subtly visible where needed.
- Search should filter sessions and/or workspaces according to the search scope.

## 8.4 Session canvas header

- Breadcrumb: workspace name / session name.
- Add/new-session action near the title.
- More menu.
- Close/remove tab action if the product supports tabbed sessions.
- Compact height, approximately `44px–48px`.
- Bottom border.
- Keep header controls aligned to the right.

## 8.5 Session empty state

When a new session has no messages:

- Center a compact product mark/logo in the canvas.
- Main prompt: `输入提示词开始新会话，也可粘贴或拖入图片与文件`.
- Secondary line explains that the session runs in the selected workspace and can use the project folder.
- Two compact action controls:
  - `打开 TUI` with a dropdown.
  - `打开终端` with a dropdown.
- Keep the empty state centered in the available canvas, not the entire application.
- Do not add a large illustration or marketing banner.

## 8.6 Main session composer

The composer is anchored near the bottom of the center canvas.

Structure:

```text
┌──────────────────────────────────────────────────────┐
│ 输入消息...                                           │
│                                                      │
│ [+] [Codex] [Model selector] [Reasoning selector] [↑] │
└──────────────────────────────────────────────────────┘
[Workspace selector]
```

Rules:

- White surface with thin neutral border.
- Rounded corners approximately `16px–20px`.
- Multiline message input.
- Bottom toolbar includes:
  - Add/attachment.
  - Agent/runtime selector (e.g. Codex).
  - Model selector.
  - Reasoning effort selector.
  - Send button.
- Current workspace selector may sit directly below the composer.
- Send button is disabled when input is empty and there is no attachment.
- Composer controls should fit in one line at normal desktop widths; overflow may use a compact menu on narrower widths.
- Do not create a separate large action bar below the composer.

## 8.7 Assistant guidance panel

The right panel is a persistent assistant-side guide for the active session.

Header:

- Back/close or collapse action.
- Assistant avatar and name (`Mira Bot` in the reference).
- Expand/open detail action.

Content order:

1. Assistant introduction and role.
2. “做完的东西在哪” explanation.
3. Result destination cards:
   - `事项` — tasks, progress, and results.
   - `文件` — reports, tables, and images.
   - `自动化` — scheduled recurring work.
4. Additional capability links, such as Git/GitHub connection.
5. “你现在想做什么？” prompt.
6. Short explanation of how to use suggested prompts.
7. Suggested prompt chips.
8. Assistant-specific composer at the bottom.

### 8.7.1 Result destination cards

- Two-column grid where space permits.
- Cards use neutral light-gray surface, thin border, and rounded corners.
- Icon and title on the first row.
- Description below.
- Each card navigates to the corresponding result area.
- On narrow panel widths, use one column.

### 8.7.2 Suggested prompt chips

- White or very light neutral fill.
- Thin border.
- Pill radius.
- Natural wrapping across lines.
- Text is concise and actionable.
- Clicking a chip populates or submits the assistant composer according to the product interaction rule.
- Do not make chips look like primary buttons.

### 8.7.3 Assistant composer

- Separate from the center session composer.
- Placeholder identifies the recipient assistant, e.g. `发消息到 Mira Bot`.
- Attachment/emoji/add controls at bottom-left.
- Send action at bottom-right.
- Preserve the panel's scroll position where possible when sending.

## 8.8 Session states

- No workspace selected.
- Workspace selected, no session.
- New empty session.
- Session loading.
- Agent running/streaming.
- Tool activity.
- Waiting for user approval.
- Completed.
- Failed.
- Session interrupted/recoverable.
- Assistant panel hidden/open.

The central session state and right assistant panel state must remain independent. Closing the assistant panel MUST NOT clear the current session.

---

# 9. Interaction Specifications

## 9.1 Hover, selected, and active states

These states must be visually distinct:

- **Hover**: subtle neutral background.
- **Selected**: pale blue background and/or blue accent.
- **Active/pressed**: slightly stronger neutral/blue treatment.
- **Focus-visible**: clear accessible focus ring.
- **Disabled**: muted text/icon and no pointer affordance.

Do not use the selected style as the hover style.

## 9.2 Panel interactions

- Close context panel: hide panel, preserve content state.
- Reopen context panel: restore the panel for the active object.
- Collapse module sidebar: preserve selected module item.
- Resize panels only if the product implements resizing; otherwise use fixed responsive breakpoints.
- Panel transitions should be short and subtle.

## 9.3 Menus and dropdowns

- Triggered from a visible control.
- Menu aligns to the trigger and stays within viewport.
- Menu item hover uses a neutral surface.
- Destructive menu items use danger text.
- Escape closes the menu.
- Selecting an item closes the menu unless the interaction requires multiple selection.

## 9.4 Forms

- Labels remain visible; do not rely on placeholder-only labels.
- Required fields are identified consistently.
- Validation occurs on blur and/or submit according to form complexity.
- Submit button shows progress.
- Preserve values on server error.
- Warn before losing unsaved changes.

## 9.5 Conversation behavior

- Messages are ordered chronologically.
- New messages appear without jumping the user away from content they are reading, unless they are already at the bottom.
- Streaming output should be visually distinguishable but not use distracting animation.
- Tool execution should be represented as a compact activity/event item.
- Delegation should identify the target assistant and task.
- Completed work should link to its task/artifact destination.
- Failed work should expose a retry or recovery path where supported.

## 9.6 Keyboard behavior

At minimum:

- `Enter`: send when the composer is configured for Enter-to-send.
- `Shift + Enter`: newline.
- `Esc`: close non-blocking popovers/dialogs.
- `Tab` / `Shift + Tab`: predictable focus traversal.
- `Ctrl/Cmd + K`: may open global search if supported.
- All icon-only controls must be keyboard accessible.

---

# 10. Agent and Task Visual Semantics

## 10.1 Agent identity

Every assistant representation SHOULD consistently show:

- Avatar.
- Name.
- Short role/description.
- Optional capability label.
- Availability/status when relevant.

## 10.2 Task status

Use consistent semantic labels and colors:

| Status | Meaning | Visual treatment |
|---|---|---|
| Draft | Not started | Neutral gray |
| Queued | Waiting to start | Neutral/blue-gray |
| Running | In progress | Blue |
| Waiting Approval | Human action required | Orange |
| Completed | Finished successfully | Green |
| Failed | Execution failed | Red |
| Cancelled | Stopped/cancelled | Neutral gray |
| Paused | Temporarily paused | Neutral/orange-gray |

Status must be sourced from actual task/agent execution state. Do not simulate progress with arbitrary percentages or timers.

## 10.3 Execution activity

A tool or agent activity item should show only useful information:

- Actor (assistant/tool/human).
- Action summary.
- Current status.
- Timestamp when useful.
- Expandable details for technical output.

Avoid dumping raw logs into the primary conversation stream. Raw details may be available in an expandable inspection area.

## 10.4 Approval and recovery

Approval UI SHOULD make the decision clear:

- What action is requested.
- Which assistant requested it.
- Why approval is required.
- Relevant scope/impact.
- Approve and reject actions.
- Optional details/related policy.

Recovery UI SHOULD show:

- What failed.
- Whether retry is available.
- Whether the task can resume.
- Whether user input is needed.

---

# 11. Responsive Behavior

The reference screens are desktop application layouts. Desktop is the primary target.

Recommended breakpoints:

```css
:root {
  --breakpoint-wide: 1440px;
  --breakpoint-desktop: 1200px;
  --breakpoint-compact: 960px;
  --breakpoint-narrow: 760px;
}
```

Behavior:

| Viewport | Behavior |
|---|---|
| `>= 1440px` | Full shell and all relevant panels |
| `1200–1439px` | Full shell; reduce side panel widths slightly |
| `960–1199px` | Allow module sidebar collapse; right panel may become overlay |
| `760–959px` | Prefer two visible regions; context panel becomes drawer |
| `< 760px` | Use a simplified single-primary-panel navigation pattern |

The exact breakpoint values may be adjusted to the app's actual minimum supported window size. The essential rule is that the main composer and core controls must remain usable.

---

# 12. Accessibility and Usability

- Text and controls must meet reasonable contrast requirements.
- Do not communicate status by color alone; include text or an accessible label.
- Icon-only buttons require `aria-label` and tooltip where appropriate.
- All interactive elements must have visible keyboard focus.
- Inputs must have programmatic labels.
- Dialogs must manage focus and return focus to the trigger on close.
- Use semantic buttons and links, not clickable `div` elements.
- Respect reduced-motion preferences.
- Avoid tiny hit targets; icon controls SHOULD have at least a `32px` interaction area.

---

# 13. Frontend Implementation Rules

This section describes implementation constraints, not a mandate to use a particular library. Follow the repository's approved stack and existing conventions unless they conflict with this design contract.

## 13.1 Component boundaries

Recommended structure:

```text
src/
├── app/
│   ├── router/
│   └── providers/
├── layouts/
│   ├── AppShell/
│   ├── StandardLayout/
│   ├── WorkspaceLayout/
│   └── FormLayout/
├── components/
│   ├── ui/
│   ├── navigation/
│   ├── panels/
│   ├── conversation/
│   ├── assistant/
│   ├── task/
│   └── artifact/
├── features/
│   ├── messages/
│   ├── members/
│   ├── sessions/
│   └── workspaces/
├── styles/
│   ├── tokens.css
│   ├── theme.css
│   └── globals.css
└── lib/
```

## 13.2 Implementation requirements

- Use shared layout components for the global rail, module sidebar, main workspace, and context panel.
- Use centralized CSS variables/design tokens.
- Reuse shared Button, Input, SearchInput, Tabs, Badge, Avatar, Card, Dialog, Popover, and EmptyState components.
- Keep page-specific composition inside feature/page modules.
- Avoid duplicating the same component with slightly different styling.
- Do not introduce a second icon library.
- Do not add a new UI component library without approval.
- Avoid arbitrary inline styles; use tokens and component variants.
- Use actual backend/application data for assistant, task, workspace, model, and status values.
- Keep loading, empty, error, disabled, and success states explicit.
- Ensure every visible action has a defined outcome.
- Avoid placeholder buttons that do nothing.
- Avoid fake data in production paths. Seed/demo data must be clearly isolated.

## 13.3 CSS rules

- Token values live in one central location.
- Component styles use semantic tokens, not repeated hex values.
- Layout dimensions should be controlled by shell/layout variables.
- Avoid global element selectors that unexpectedly affect feature components.
- Avoid `!important` except for documented third-party overrides.
- Do not use absolute positioning for primary page layout.
- Use CSS Grid/Flexbox for panel and form layout.
- Ensure scroll containers are explicit; avoid nested uncontrolled scrolling.

## 13.4 State rules

Keep separate:

- Server/business state: agents, tasks, sessions, messages, files, approvals.
- UI state: selected row, open panel, active tab, menu visibility, composer draft.
- Form state: field values, validation, dirty/submitting state.

The frontend MUST NOT infer that an agent or task is running/completed based only on local animation or elapsed time.

---

# 14. Design Quality and Acceptance Checklist

Coding Agents MUST perform this review after implementing a page or shared component.

## 14.1 Visual consistency

- [ ] White/light-gray surfaces dominate.
- [ ] Blue is used as the primary interaction accent.
- [ ] Borders are subtle and consistent.
- [ ] Shadows are restrained.
- [ ] Typography hierarchy matches this document.
- [ ] Spacing follows the shared scale.
- [ ] Radius values are consistent.
- [ ] Icons use one outline icon family.
- [ ] Selected, hover, and focus states are distinct.
- [ ] The page resembles the reference product rather than a generic dashboard.

## 14.2 Layout

- [ ] Global navigation rail is consistent.
- [ ] Module sidebar uses the shared pattern.
- [ ] Main workspace has correct hierarchy.
- [ ] Context panel is used only where useful.
- [ ] Panel boundaries and scrolling behave correctly.
- [ ] Composer remains accessible in conversation/session pages.
- [ ] Form content has a readable maximum width.

## 14.3 Functionality

- [ ] Every visible button has a real action.
- [ ] Search and filters work or are explicitly marked as not yet implemented.
- [ ] Dropdowns and menus open and close correctly.
- [ ] Form validation works.
- [ ] Loading/empty/error/success states exist.
- [ ] Panel close/reopen preserves state.
- [ ] Keyboard interactions work.
- [ ] No fake execution status is shown.

## 14.4 Code quality

- [ ] Existing shared components were checked before creating new ones.
- [ ] Design tokens are reused.
- [ ] No unnecessary duplicate styles exist.
- [ ] No page-specific copy of the application shell exists.
- [ ] Components have clear responsibilities.
- [ ] Type checks, lint, tests, and build pass according to repository scripts.

---

# 15. Coding Agent Workflow

When asked to implement or modify UI:

1. Read this `DESIGN.md` before coding.
2. Inspect the existing application shell and shared component library.
3. Identify which layout variant applies: `standard`, `workspace`, `form`, or `focused`.
4. Reuse existing components and tokens.
5. Implement the page structure before fine visual styling.
6. Implement all relevant interaction and state variants.
7. Compare the result with the three reference screens.
8. Run available checks (typecheck, lint, tests, build).
9. Report any design rule that could not be followed and explain why.
10. If a requirement conflicts with this file, do not silently change the global design; call out the conflict.

## 15.1 Definition of done

A UI task is not complete merely because the page renders.

It is complete when:

- The page structure follows the approved layout.
- The visual system follows the tokens and component rules.
- All visible controls have meaningful behavior.
- Relevant states are implemented.
- Responsive behavior is usable.
- No unrelated global design changes were introduced.
- Project checks pass, or known failures are reported.

---

# 16. Reference-Screen Mapping

Use this mapping when interpreting the three screenshots.

| Reference screen | Design patterns established | Reusable implementation |
|---|---|---|
| 1. 消息 / Mira Bot | Global rail, message sidebar, category tabs, coordinator chat, workflow suggestion cards, bottom composer, right task directory | `AppShell`, `ModuleSidebar`, `ConversationHeader`, `WorkflowSuggestionCard`, `ConversationComposer`, `TaskDirectoryPanel` |
| 2. 成员 / 新建助手 | Members sidebar, create-assistant form, identity card, two-column configuration groups, capability configuration rows, footer actions | `MembersSidebar`, `AssistantIdentityCard`, `ConfigRow`, `ConfigGroup`, `CapabilityConfigCard`, `FormFooter` |
| 3. 会话 / Session Workspace | Workspace/session sidebar, breadcrumb header, empty session canvas, runtime/model composer, assistant guidance panel, result destination cards, prompt chips | `WorkspaceSidebar`, `SessionHeader`, `SessionEmptyState`, `SessionComposer`, `AssistantGuidancePanel`, `ResultDestinationCard`, `PromptChip` |

---

# 17. Out of Scope / Do Not Infer from Screenshots

The screenshots establish visual patterns and visible page structure, but do not fully define every backend capability or detailed workflow.

Do not infer or fabricate:

- Exact backend API contracts.
- Exact authorization model.
- Exact model catalog or provider availability.
- Exact MCP server inventory.
- Exact task execution lifecycle beyond the visible UI states.
- Exact real-time event protocol.
- Exact responsive mobile design.
- Exact pixel measurements from screenshots.
- Hidden pages or menu destinations not visible in the references.

Use the product requirements, architecture documents, and actual application contracts for these details.

---

# 18. Final Design Contract

The V1 interface MUST preserve these defining characteristics:

1. A stable vertical global navigation rail.
2. A module-specific secondary sidebar with search and compact list rows.
3. A white central work surface with clear hierarchy.
4. Optional right-side context panels for tasks, assistant guidance, and details.
5. A restrained white/light-gray palette with blue selection and action accents.
6. Thin borders, moderate corner radii, subtle shadows, and consistent outline icons.
7. Conversation and session composers anchored close to the bottom of their work areas.
8. Assistant creation through a structured, readable configuration form.
9. Clear distinction between coordinator conversation, assistant management, and focused agent sessions.
10. Real application state behind every displayed task, assistant, and execution status.

**When in doubt, prefer the simpler, quieter, more consistent implementation that matches the three reference screens.**
