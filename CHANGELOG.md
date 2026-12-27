# Changelog

本仓库自 `0.1.0` 起使用**独立版本号**，与上游 `dsh-session-search-bar` 的版本线不互通。
分叉基线是上游的 `1.0.0`。

## 0.2.3 — 2026-12-27

- 修正运行时保护的检测精度（0.2.1 的误报）：`syncOfficialConflict` 原来只看 `[class*="searchTree"]` 是否存在——但官方搜索服务 `session-search-sqlite` 被禁用并重启后，宿主 UI 仍会渲染一个**空的** `searchTree` 容器，导致每次搜索都误报「官方会话全文搜索仍在运行」的警告条。现在只有结果树**有子元素或非空文本**时才判定官方搜索仍在运行；空壳不算。
- 发现冲突时记录一次 `lane-official-tree` 诊断（`~/.dsh/ss-debug.log`：匹配元素的 className、子元素数、前 80 字文本），便于确认匹配到的是真实官方结果。

## 0.2.2 — 2026-12-27

- 元数据修正（无代码改动）：npm registry 的 `description` 字段最多展示约 255 字符，0.2.1 把「DSH 0.4+ 先禁用 session-search-sqlite」的提示追加在描述末尾，被截断后在 npm 卡片/搜索里看不到。0.2.2 把中英文提示移到 description 最前面（`【DSH 0.4+ 必读】…` + `DSH 0.4+ users: disable the built-in session search first.`），保证在 255 字符内可见。README(tarball 示例版本号) 同步为 0.2.2。

## 0.2.1 — 2026-12-27

- **运行时保护（不依赖用户读 README）**：① 挂载期间给 `<html>` 加 `dsh-lane-active`，临时隐藏官方会话全文搜索的结果树（`[class*="searchTree"]` / `searchTail` / `searchMore`，`display:none !important`）；② 原有 600ms 轮询里顺便做一次只读 `document.querySelector('[class*="searchTree"]')` 检测（不新增全局 observer），若发现官方搜索仍在运行，面板顶部显示中英文醒目警告条（「仍检测到官方会话全文搜索：请在 DSH 插件管理中禁用内置条目 session-search-sqlite（entryId include:session-search-sqlite）并重启 DSH；官方结果已临时隐藏」，并 `console.warn` 一次）；③ 按 README 禁用官方搜索并重启后，官方结果树不再渲染，警告条自动消失。运行时保护只是兜底，官方搜索服务本身（及模型侧 `session_search` 等工具）仍需按 README 禁用。
- 文档：**README 顶部新增中英双语「⚠️ DSH 0.4+ 用户请先看这里」警告块**（原先只在安装章节后）；「DSH 0.4+ 必做」章节补充运行时保护说明；`package.json` 的 `description` 加入「DSH 0.4+ 先禁用 session-search-sqlite / include:session-search-sqlite」提示（npm 卡片/搜索可见）。

## 0.2.0 — 2026-12-27

**DSH 0.4.0-rc.1 适配。** 在 DSH 0.4 上使用本插件前，请先禁用官方会话全文搜索
（内置插件 `@deepseek-ai/dsh-session-search-sqlite`，entryId `include:session-search-sqlite`），
然后重启 DSH。原因与副作用见 README「⚠️ DSH 0.4+ 必做：禁用官方会话全文搜索」。
0.3.x 用户不受影响。

### 兼容
- `engines.dsh` 由 `^0.3.0-0` 放宽为 `>=0.3.0-0 <0.5.0-0`；0.4.0-rc.1 实测通过。
- 0.4 的 `dsh-client-ui-workspace` 仍保留 `searchSlot` / `searchSlotExpanded` / `data-sidebar-workspace-header`；
  隔离内存 `session-query-sqlite` 仍接受 `path: ':memory:'`、`openAt: 'first-search'` 与原有检索 API。

### 修复（0.4 相关）
- **官方结果叠在面板下方**：0.4 原生搜索框在输入查询词时会渲染官方结果树（`.searchTree` 等）。现在有查询词时把面板高度撑到窗口底（`height = maxHeight`）整块盖住；空态保持自适应高度。
- **空态点按钮退出搜索**：0.4 宿主在 `document` 捕获阶段监听 click（展开且空查询时点搜索框外即收起），而本面板挂在 overlay 里不算 searchRoot 内部。现在在 `window` 捕获阶段对 `.ss-root` 内的点击临时让 `searchRoot.contains(target)` 返回 true（随后恢复原方法）；× / Esc 仍可正常关闭。
- **跨会话跳转后结果消失**：0.4 切会话会重建 `searchSlot`，且每 600ms 的「当前会话 id」轮询会把 lane 自己的跳转当成用户切换会话而清空 state。现在：跳转前保存状态快照与 guard；轮询在跳转窗口内只更新 `sessionScope` 不清空；observer 发现槽位重建后改绑新槽位；宿主若收起搜索框则由 lane 主动重新展开、用快照恢复并把查询词写回输入框（程序写回不触发一轮新的搜索）。
- **跳转后点 × 要等很久才关闭**：点击宿主 × / 搜索框本身（窗格内但在 `.ss-root` 外）或按 Esc 时立即取消跳转保护，observer 随即清空并关闭。
- **聊天记录档末尾混入会话名称命中**：标题命中（`titleMatches`）改为只在「会话」档合并显示；「聊天记录」档只显示消息正文命中。
- **点结果后反复「确认搜索」/ 回到第一页 / 分页加载页数被重置**：程序写回输入框触发的 `input` 事件曾被 lane 自己的 `onInput` 当作用户输入（`updateQuery` 重置页码）；现在写回带 `nativeQueryWriteDepth` 标记并在 `onInput` 中忽略，值一致时不写回。
- **找不到「收到执行请求」这类通知消息**：`dsh-restart-plus` 的 resume 续接消息 `source.kind = plugin:dsh-restart-plus`（UI 显示为「收到执行请求…」）此前未纳入定位用的 `messages`（只收 `kind === 'user'`）；现在收录 `plugin:` 来源的 `user/message`。
- **跳转目标页加载**：`kickLoadThrough` 优先用 0.4 `dsh-client-ui-chat` 同款入口 `sessions.binding(id).session.loadThrough(seq)`；旧 `sessions.using(..., { source: 'controllerOperation' })` 保留为 fallback。

### 内部
- 增加并随后停用了临时诊断日志（`laneDiag`，写 `~/.dsh/ss-debug.log` 的 `lane-*` 记录）；`laneDiagCount` 初始设为 160 使 `laneDiag()` 直接返回。

## 0.1.12 — 2026-12-27

- 禁用临时 `lane-*` 诊断日志（`laneDiagCount` 初始设为 160，`laneDiag()` 直接返回；调用点暂保留，以后清理时可一并移除）。功能无变化。
- 验收记录（0.1.11，CUA 实测）：会话档搜「代号」→ 点「代号活力」→ 主区切换到「代号活力」；左栏 lane 面板保持「会话」档、搜索框「代号」、结果卡片「代号活力」（标题命中，正文未命中），3.5 秒与 7.5 秒后仍保留，未变空态、未露出官方结果。

## 0.1.11 — 2026-12-27

- **真正根因**：`checkCurrentSession` 轮询（打开面板时每 600ms 读 localStorage 的当前会话 id）在会话 id 与 `state.sessionScope` 不同时，直接 `setState` 清空 query/committedQuery/items/open（0.3 时代的设计：手动切会话搜索状态独立）。0.4 下 lane 自己点结果跳转也会改变当前会话 id → 0.6s 内整个 state 被清空（不走 `clearLaneClosedState`，也不经 onInput，所以 0.1.5–0.1.10 的 guard / 快照 / input 抑制全都没用上）。CUA 复现 + `lane-*` 日志（jump 后 8s obs 时 q 已为空、无 clear 日志）确认。
- 修复：轮询检测到会话变化时，若处于 lane 自己的跳转窗口（`laneJumpRestorePending` / `laneJumpGuard` 未过期 / `laneJumpRestore !== null`）→ **只更新 `sessionScope: current`，保留查询/结果/面板**；`restoreJumpedSearch()` 也把 `sessionScope` 设为 `readCurrentSessionId()` 的最新值，避免恢复后下一轮轮询又判定为切会话。用户手动点别的会话（非 lane 跳转）仍沿用原行为：清空并关闭。
- 之前 0.1.10 的 input 抑制、快照恢复继续保留（处理宿主收起搜索框/派发 input 的情况）。

## 0.1.10 — 2026-12-27

- 跳转恢复窗口（8s）内 `onInput` 忽略 `isTrusted === false` 的程序派发 input：0.4 切会话时宿主会把输入框同步/清空并（可能）派发 input 事件，lane 的 `updateQuery` 会因此把 query/committedQuery/items 清空（面板退到空态，输入框里还留着写回的查询词）。真实键盘输入（isTrusted=true）不受影响；恢复时（`restoreJumpedSearch`）把窗口再延长 3s。
- 加临时诊断日志（kind 前缀 `lane-` 写入 `~/.dsh/ss-debug.log`）：jump / obs / restore / input / input-ignored / clear，用于确认 0.4 切会话时的确切事件顺序（上限 160 条，问题解决后移除）。

## 0.1.9 — 2026-12-27

- 跨会话/消息跳转后的恢复改为「快照 + 主动重新展开」：0.4 切会话后宿主可能把搜索框收起或清空查询/结果，仅靠 guard 不清空留不住。`openHit` 在跳转前保存 `laneJumpRestore` 状态快照并置 `laneJumpRestorePending`；observer 发现收起 300ms 后（或 rebind 定时器尾段）调用 `restoreJumpedSearch()`：若槽位非 `searchSlotExpanded` 则模拟点击搜索框重新展开宿主搜索框；若 lane 的 `state.query` 已被清空则用快照恢复（query/committedQuery/items/page/mode/...）；随后 `syncNativePlaceholder()` 并在 160ms 后 `writeNativeQuery` 写回（0.1.6 的抑制保证不会触发重新搜索）；500ms 后仍未展开则退回关闭。恢复成功即把 `laneJumpGuardUntil` 归零。
- 修复「跳转后点 × 要等一会才关闭」：window 捕获 click 若落在 `searchSlot` 内但不在 `.ss-root` 内（宿主 ×、搜索框本身），或按 Esc，立即 `laneJumpGuardUntil=0; laneJumpRestorePending=false; laneJumpRestore=null`，observer 随即正常清空关闭；guard 时长 4500ms，`clearLaneClosedState()` 也会作废恢复上下文。
- 聊天记录档不再混入会话名称命中：`titleMatches` 只在 `st.mode === 'session'` 时计算（useMemo 依赖加 `st.mode`）。消息档只显示消息正文命中（全部/用户/助手筛选与分页不变）。

## 0.1.8 — 2026-12-27

- 修复跨会话跳转后查询/结果仍被清空（面板变成空态）：切会话过渡期新 searchSlot 会短暂非 `searchSlotExpanded`，0.1.5 加的 450ms 兜底检查仍提前调用了 `clearLaneClosedState()`。现在 guard 期（5s）内 observer 的非展开分支直接 return 不清空；`scheduleLaneRebind` 定时器延长为 0/80/200/450/900/1600/2600/3800/5200/6500ms，并在 5.2s/6.5s 用 `recheckLaneClosedAfterJump` 复查——guard 结束后槽位仍未展开才清空关闭。
- 实测记录（0.1.7-rc 即 0.1.6 修复）：聊天记录档第 2 页点结果 → 命中高亮定位成功；左栏仍停在第 2 页、搜索框仍是原词、列表未重置、无重复「确认搜索」。空态点「聊天记录」页签不再退出搜索。官方搜索 `include:session-search-sqlite` 已禁用。
- 已确认 `dsh-restart-plus` resume 消息（source.kind = `plugin:dsh-restart-plus`，UI 显示「收到执行请求」）在 0.1.7 后可定位。

## 0.1.7 — 2026-12-27

- host 端 `loadTurnEntry` 的 `messages` 收录范围：`user/message` 除 `source.kind === 'user'` 外也收 `plugin:*` 来源。dsh-restart-plus 的 resume 续接消息 `source.kind = plugin:dsh-restart-plus`，UI 显示为「收到执行请求…」通知；它被搜索索引收录却不在 `messages` 里 → `locate` 返回 `msgKind=null`、`peerSeqs` 缺项 → 点结果无法定位到该消息。现在它被算作该轮的用户侧消息（`kind:'user'`）。
- 配合 profile 变更：禁用官方全文搜索服务 `include:session-search-sqlite`（用户决定只用 lane；lane 用的是独立的 `include:session-query-sqlite`，不受影响）。禁用后官方侧边栏搜索不再执行/不再返回结果，模型侧 session_search 系列工具也随之不可用。

## 0.1.6 — 2026-12-27

- 修复 0.1.5 引入的回归：点击结果/切会话改绑新槽位后 `bindSlot` 写回查询词时调用 `writeNativeQuery`，它派发的 `input` 事件被 lane 自己的 document `onInput` 捕获 → `updateQuery` → `page:1 / hitsLimit:20` + 重新搜索（表现为反复出现「按 Enter 确认搜索」后的效果、回到第一页、分页加载的页数被重置）。现在 `writeNativeQuery` 用 `nativeQueryWriteDepth` 标记程序写入，`onInput` 在标记期间直接返回；bindSlot 写回前还比对 `input.value !== state.query`，一致就不写。

## 0.1.5 — 2026-12-27

- 修复 0.4 下「会话档点结果跳到另一会话后 lane 面板消失、露出官方搜索结果」：0.4 切会话会重建左栏，旧的 `[class*="searchSlot"]` 元素被换掉，MutationObserver 把旧槽位失去 `searchSlotExpanded` 误判为用户收起，于是清空并关闭。现在 observer 在非 expanded 时先看 DOM 里有没有新槽位（`fresh !== slot`）→ `bindSlot()` 改绑新槽位并保留查询/结果；lane 自己跳转时设 5s 过渡保护（`laneJumpGuardUntil`）并在 0/80/200/450/900/1600/2600/3800ms 重试改绑（`scheduleLaneRebind`）；绑定时若新槽位已展开则重新 `open` 并把当前查询写回新输入框；只有槽位真的收起且无新槽位时才 `clearLaneClosedState()`。
- 修复 0.4 下跳转目标页加载：`kickLoadThrough` 优先用 0.4 chat 包同款入口 `sessions.binding(sessionId).session.loadThrough(seq)`（旧 `sessions.using(sessionId, { source: 'controllerOperation' }, ref => ref.binding.session.loadThrough(seq))` 在 0.4 静默失败）→ 目标轮次不在已渲染范围时能拉起，避免等 9s 后 toast「定位超时」。旧入口保留为 fallback。

## 0.1.4 — 2026-12-27

- 修复 0.4 下「空态点面板内任何按钮就退出搜索」：0.4 宿主在 `document` 捕获阶段监听 `click`，当搜索框展开且查询词为空时，点在 `searchRoot`（`.search` 元素）之外的任何位置都会 `changeSearchExpanded(false)` 收起搜索框；本面板挂在 `shell.overlay` 不在 `searchRoot` 内，于是空态点页签、最近搜索、筛选等都被当作「点外部」。现在在 `window` 捕获阶段（必然早于 `document` 捕获）对 `.ss-root` 内的点击临时让 `searchRoot.contains(target)` 返回 `true`，宿主判定为内部点击不收起；微任务后恢复原方法。空态点按钮不再退出，×/Esc 仍按宿主逻辑关闭。

## 0.1.3 — 2026-12-27

- 修复 0.4 下两套搜索结果叠加：0.4 的原生搜索框输入查询词后会在左栏渲染官方全文搜索结果列表（`.searchTree` / `searchTail` / `searchMore`），本插件「会话」档结果较少或为空时，官方结果会从面板下方露出来，看起来两档混在一起。现在有查询词时把本面板高度撑到窗口底（`height = maxHeight`），整块盖住原生结果；空态仍保持自适应高度。

## 0.1.2 — 2026-12-27

- 兼容 DSH `0.4.0-rc.1`：`engines.dsh` 放宽为 `>=0.3.0-0 <0.5.0-0`。
- 0.4 的 workspace 客户端仍保留 `searchSlot` / `searchSlotExpanded` / `data-sidebar-workspace-header` 标记，沿用原有注入点。
- 依赖的隔离内存 `session-query-sqlite`（0.4.0-rc.1）仍接受 `path: ':memory:'` + `openAt: first-search` 配置；正文检索继续走它的 `searchSessions/searchEvents` API（0.4 中仍保留）。

## 0.1.1 — 2026-12-13

- README 加入空态与结果态截图；`docs/` 一并打进发布包，npm 页面不再显示破图。
- 无功能改动。

## 0.1.0 — 2026-12-13

首个版本：在 `dsh-session-search-bar@1.0.0` 基础上改为**左栏内联**。

### 相对上游 1.0.0 的变化

- **位置**：不再占用对话页头部。搜索框由左栏的原生搜索按钮唤起，结果区以 frame 级浮层
  铺在**会话列表的位置**上，左右边界对齐整条左栏（实测左栏根为 `left:0 / width:280`，
  而不是带内边距的搜索栏那一行）。
- **搜索维度**：新增「会话 / 聊天记录」两档页签。
  - 会话：只匹配**会话标题**，走「可见会话列表 + 批量标题快照 + 本地包含匹配」，不进 FTS。
  - 聊天记录：沿用上游的消息正文检索。
- **两档各有一份历史词**（localStorage 分开存）；切换页签时输入框占位提示跟着变
  （「搜索会话名称」/「搜索聊天记录」）。
- **交互**：
  - 结果态点 × → 只清空查询并回到空态，**搜索框保留**。
  - 空态点 × → 收起整个搜索框。
  - 点面板外部**不关闭**，避免误触把结果弄丢。
  - 点结果跳转后面板**不消失**，结果留在原地。
- **分页器**：「加载更多」改为刷新图标（原文字在窄栏里会被截断），去掉「已到底」占位。
- **会话档不显示**角色页签（全部/用户/助手）与筛选面板——那是正文维度才有的筛选项。
- **面板显隐由宿主搜索框的展开状态驱动**（观察 `searchSlot` 的 class），
  而不是靠点击事件猜测，切换会话后也不会漏掉第一次唤起。

### 保留自上游

正文检索、片段纯文本清洗、点击定位到命中的那段文字、同会话多命中展开、
工作区筛选、隔离的内存 `session-query-sqlite` 索引、15s 结果缓存 / 60s 展开与 turn 缓存、
索引预热。

### 兼容性

- DSH `^0.3.0-0`：左栏定位依赖宿主的 `data-sidebar-workspace-header` 属性。
  0.2.x 上没有这个属性，会退化成固定宽度的兜底值。
- Node.js ≥ 20。
- 无第三方运行时依赖、无构建步骤。
