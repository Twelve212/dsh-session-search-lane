# Changelog

本仓库自 `0.1.0` 起使用**独立版本号**，与上游 `dsh-session-search-bar` 的版本线不互通。
分叉基线是上游的 `1.0.0`。

## 0.2.8 — 2026-12-28

- **更新商店 / README 展示截图**：`docs/screenshots/empty.png`、`docs/screenshots/result.png` 换成 0.2.7 新界面的两张图（空态历史 + 「聊天记录」搜索结果）；`screenshots.json` 与 README 引用路径不变。
- **README 环境要求更正**：由「DSH 0.3.x 或 0.4.x」改为「DSH 0.4.x（`>=0.4.0-0 <0.5.0-0`）」，与 `engines.dsh` 一致。
- 无代码改动：`client.js` / `index.js` 与 0.2.7 完全相同（仅文档 / 展示图 / 版本号变化）。

## 0.2.7 — 2026-12-28

- **默认档位改为「聊天记录」**：`state.mode` 初始值改为 `message`（原来 `session`）——每次重启 / 重新打开后默认搜正文（会话标题档仍可手动切换）。
- **搜索框右侧加文字「搜索」按钮**：按主流搜索栏布局，左侧放大镜恢复宿主默认行为（装饰/聚焦，不再拦截点击、不再改 title）；在 `.search` 内右侧 padding 区绝对定位注入 `.ss-search-btn`（文字「搜索」/「Search」，视觉上在圆角框外、× 的右侧，仿 B 站布局）；`.search` 自身边框透明、用 `::before` 画右侧留 46px 的圆角框（不改宿主 `.search` 的 `width:100%`/flex，否则 `.searchSlot` 会塌缩）；展开时 `padding-right:52px`（× 左移）。点击 = 提交当前查询（重置 `page=1, hitsLimit=20, activeIndex=-1`；空查询只聚焦输入框）。查重在 `slot.querySelector('.ss-search-btn')` 做（避免每次渲染重复插按钮）。展开时才显示；旧插件遗留的 `dsh-search-tabs` 页签条在 lane 下隐藏（有查询时会露出两条竖线）。去掉「按 Enter 搜索」提示条（`.ss-pending-hint`）——Enter 提交搜索的行为保留。
- **未提交时显示空态**：只输入、还没点「搜索」或按 Enter 时（`query !== committedQuery` 且不在 loading）面板显示空态（最近搜索），不再显示结果态骨架/上轮结果；提交（loading / 已出结果 / 出错）后才进入结果态（`hasQuery` 判定改为基于 `committedQuery` + `status === 'loading'`）。
- **加载提示统一为一条进度条**：搜索中 / 翻页加载 / 跳转定位共用同一条 `.ss-lane-progress`（2px 滑动条，绝对定位在面板最上沿——搜索栏与面板之间那道缝的下缘，仿浏览器加载条，不占布局）。去掉「搜索中…」文字行与「正在跳转到命中位置…」浮层；失败提示保留。`laneJumpRestore` 恢复时保留 `jumping`。
- **修复筛选在关闭后仍生效**：完全关闭搜索栏（宿主收起 / 点外部 / Esc）后，排序、消息时间与类型筛选（相关度 / 不限 / 全部）一并复位为默认，下次打开不再沿用上次的筛选；清空查询（×）不重置筛选。
- **修复重启后历史与页签不一致**：`state.history` 初值原写死 `loadHistory('session')`，默认档位改成「聊天记录」后导致重启首屏页签是「聊天记录」、下面列出的却是会话搜索的历史词（切一次页签才纠正）。初值改为 `loadHistory('message')`。
- **跳转后的选中态**：点击结果跳转后该结果行保持选中样式（`state.selectedRowKey`、`.ss-row.is-selected` 左侧主题色竖条 + 浅色底）；新搜索 / 清空 / 切词时清除选中；`laneJumpRestore` 快照带上选中行，恢复后仍高亮。
- **移除键盘选择**：去掉 ↑/↓ 选择结果、Enter 打开高亮结果的功能（`onInputKeyDown` 与 `onLaneNativeKeydown` 的 ArrowUp/ArrowDown 分支、行内 Enter/Space 打开一并删除）；**Enter 仍只用于提交搜索**。`moveActive` 与 `activeIndex` 滚动 effect 删除。
- **跳转定位修复（插话/多步轮次，第 150 轮）**：根因有三层：①非最后一步的折叠步骤节点高度不是 0 而是折叠条自身高度（实测 27px），`locate` 原来把 `height > 0` 当作已展开；②真正的展开开关是 `[data-disclosure-header]` 内的 `[data-disclosure-row]`（`role=button`、`aria-expanded`），且要先把节点滚进视口、再派发带 `pointerId/isPrimary/buttons` 的 `pointerdown → mousedown → pointerup → mouseup` + `click()` 才会展开（展开后给 2s 轮询宽限期）；③宿主的聊天区（ChatViewport / ScrollFollow）在 `followingTail` 时会把「非读者发起」的滚动立刻 `followTail()` 拉回底部——`scrollIntoView` 必被拉回。现在改用**受控滚动** `scrollNodeToView`：先向 `[data-conversation-scroll]` 派发 `wheel` 意图事件（触发宿主 `onIntent`），再直接设 `scrollTop` 把目标放到视口上 1/3，`inViewport` 轮询重试最多 40 次（`LOCATE_TIMEOUT_MS=20000`）。另外命中步骤展开后自己仍可能不含查询词（第 150 轮命中 `assistant-step150:39` 是折叠的思考步骤），新增 `findTurnTextRange` 在本轮所有可见节点里找真正含查询词的节点，滚到那里并高亮（`inFlow:true`）。
- **页签（会话 / 聊天记录）垂直居中**：`.ss-mode` 改为 `display:inline-flex; align-items:center; justify-content:center; height:28px; padding:0 1px; line-height:1`（原来上 6 / 下 8 的 padding 让文字偏上）。
- **环境要求更正**：`package.json` 的 `engines.dsh` 从 `>=0.3.0-0 <0.5.0-0` 改为 `>=0.4.0-0 <0.5.0-0`（运行时保护依赖 DSH 0.4 的 `sessions.searchStream` 与左栏搜索框 DOM；插件市场按 `engines.dsh` 显示「DSH 要求」）。
- 新增 i18n：`search.button`（搜索 / Search）。
- 说明：0.2.6 是最后一个按旧 engines 发布的版本；0.2.7 发布后，插件市场显示的环境要求才会更新为 DSH 0.4+。发布前清理了 0.2.7 开发期的临时诊断（`lane-click-diag`、`lane-slot-dom`、`expand-diag`、`exact-hit`、`no-seq-match`）。

## 0.2.6 — 2026-12-27（本地验证中，未发布）

- 交互改动（方案 C，用户要求）：**两档（会话 / 聊天记录）都改为按 Enter 才提交搜索**。`updateQuery` 不再调用 `scheduleSearch(DEBOUNCE_MS)`（原版 0.1.1 起是输入即搜、200ms 防抖）；输入只更新 `state.query`，不清结果/不改分页；空输入仍回到最近搜索空态。
- Enter 语义（`onInputKeyDown`）分两种：①当前输入词尚未提交（`query.trim() !== committedQuery`，或状态 idle/error）→ Enter 提交搜索：重置 `page=1, hitsLimit=20, activeIndex=-1` 并 `scheduleSearch(0)`；②该词已搜索过（如结果已出）→ Enter 仍打开当前高亮结果（↑↓ 选择，默认第 1 条）。输入法组合中的 Enter 仍被忽略。
- 新增 `.ss-pending-hint` 提示条：「按 Enter 搜索 · Press Enter to search」——输入了但尚未提交时显示在面板顶部；提交后消失。会话档的标题匹配仍使用 `committedQuery`，未提交的新词不会即时过滤会话标题。
- 说明：切到「聊天记录」/「会话」、点击历史词、切换筛选/工作区/工具开关等操作仍保持原有立即重搜行为（仅输入不再自动搜）。
- 修复（lane 模式 Enter/↑/↓ 无效）：lane 模式下 lane 自己的 `.ss-field` 输入框是隐藏的（`display:none`），真正接收打字的是宿主原生搜索框（`.searchSlot` 内的 INPUT）——它不会触发 lane 的 React `onKeyDown`，导致 Enter 提交搜索、↑↓ 选择结果在 lane 模式下全部失效。现在在 document capture 阶段监听原生输入框的 `keydown`，识别到 `[class*="searchSlot"]` 内的 INPUT/TEXTAREA 时接管 `Enter` / `ArrowUp` / `ArrowDown`（`preventDefault` + `stopPropagation`），复用 `onInputKeyDown` 的提交与选择逻辑；`Esc` 仍交给宿主原生逻辑（收起搜索框 → slotObserver 关闭面板）。
- 摘要改进（参考官方 dsh-session-search-sqlite 的 buildExcerpt 思路）：`buildSnippet` 对多词查询（空白分隔）改为聚焦「最佳片段」——优先最长的「按查询词序、词间最多 3 个非词字符」连续词序段，否则取覆盖全部查询词的最短窗口；片段前最多留 8 字（结果行 line-clamp:2，前置太长会把关键词挤出可见区——实测发现官方 1/4 前缀不适配 2 行摘要；24 字在较长消息上仍可能只露出前缀，压到 8 后关键词稳定落在两行内）、总长约 160 码点（省略号计入），不再因早先的零散命中把完整短语挤出片段。单 token 查询保持原来的前 36 / 后 90 字窗口不变。
- 摘要修正：文本总长不足 160 字时不再为了「凑满上限」把片段起点往前挪（`start = end - 160`）——那会把焦点推出 2 行可见区。实测复现：第 135 轮消息 n=238、focusStart=138，旧逻辑 start 被挪到 78（焦点偏移 60），关键词看不到；现在 `end` 只收到文本末尾、`start` 保持 `focusStart - 8`，焦点稳在可见区内。
- 排序修复：**「最早」现在真正旧消息在前、新消息在后**（仅聊天记录档）。同一会话内的多条命中（`hits`）原来固定按新→旧收集，现在按 `sort` 排序（oldest 升序 / newest 降序），并在展开后按首条命中时间重排 `items`。**筛选（排序 / 消息时间）只对「聊天记录」档生效**：会话档不发 `sort/since/until`，标题搜索保持原来的「最近活跃在前」、不做排序/时间筛选（会话档也没有筛选栏）。
- 时间筛选（聊天记录档）：三个快捷档改为**以今天为终点的自然日窗口**（本地时区）：今天 = 今天 00:00:00.000 至今天 23:59:59.999；近一周 = 含今天的 7 个自然日；近半年 = 含今天的 180 个自然日。`until` 不再恒为 null（「至」后面的日期框会显示今天）；同档再次点击按当前日期重算；「至」前 = 起始（旧）、后 = 结束（新）。
- 高亮：多词查询时客户端 `highlightText` 按每个词分别高亮（区间排序合并，重叠/相邻不嵌套），单 token 行为不变；此前多词查询用整串（含空格）做字面匹配，摘要里通常一次也高亮不到。

## 0.2.5 — 2026-12-27（本地验证中，未发布）

- 0.2.4 的 `sessions.searchStream` 拦截未生效：CUA 验证（22:29:56）仍有 `lane-official-tree` 记录 `GAkraW_searchTree kids=1 text=进行中重启插件deepseek`，说明官方 UI 仍拿到结果。
- 本版诊断：`lane-block-diag` 记录提到 `~/.dsh/ss-debug.log`（`appCtx.get('sessions')` 是否有 `searchStream`、keys、`ownSS`/`protoSS`、`assigned`/`same`/`installed`）；实例属性赋值失败时退回修改原型方法，并记录成功/失败。
- 仍为本地版本，验证通过前不发布。

## 0.2.4 — 2026-12-27

- **运行时保护重做：真正让官方侧边栏搜索不再进行。** 实测发现：`session-search-sqlite` 禁用并重启后，0.4 官方搜索 UI 依然通过客户端 `sessions.searchStream()` 拿到结果（`GAkraW_searchTree` 内容「重启插件deepseek」）。因此 0.2.1–0.2.3 的「基于 DOM 的警告条」前提有误——禁用不会让官方搜索停下，警告要么常驻、要么误报。
- 0.2.4：lane 在客户端 apply 时（`ctx.effect`，每 400ms 重试、最多 60 次直到 `sessions` 服务就绪）把 `sessions.searchStream` 替换为只产出空终止帧的 async generator（`{ type: "done", available: true, complete: true, hasMore: false }`）：官方侧边栏 UI 拿不到任何结果、也不再向 host 发搜索请求；卸载时恢复原方法。lane 自己的检索走 host RPC，不受影响。
- 移除 0.2.1–0.2.3 的 DOM 警告条（`ss-official-warn` 渲染与 `officialSearchActive` 提示状态）；保留 CSS `html.dsh-lane-active [class*="searchTree"]…` 隐藏兜底；`syncOfficialConflict` 改为只读诊断（有内容的官方树每 30 秒最多记一次 `lane-official-tree` 到 `~/.dsh/ss-debug.log`，确认拦截是否失效）。
- README / description 改正之前的错误要求：**无需手动禁用 `session-search-sqlite`**（禁用并不能停官方侧边栏搜索）；仍建议禁用（省后台索引开销；模型侧 session_search 工具随之关闭）。「DSH 0.4+ 说明」章节按新机制重写。
- 说明：0.2.1–0.2.3 已发布到 npm；0.2.4 先在本地验证，验证通过前不再发布。通过后以 0.2.4 为 latest，并考虑 deprecate 0.2.1–0.2.3。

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
