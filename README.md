# 会话搜索 · 左栏内联版（dsh-session-search-lane）

**DeepSeek Harness 插件**：把会话搜索做进左栏。点侧边栏那个原生的放大镜，搜索结果直接铺在
会话列表的位置上，搜完点一条就跳过去——不占对话页头部，也不弹独立面板。

An in-sidebar session search for **DeepSeek Harness**. Hit the native magnifier in the sidebar,
results render over the session list, and switching between *session titles* and *message bodies*
is one tab away.

> 本插件基于 [chopperH0824/dsh-session-search-bar](https://github.com/chopperH0824/dsh-session-search-bar)
> （MIT）改造。正文检索、片段清洗、命中定位、索引与缓存等主体能力来自原作者；
> 本仓库改动的是「界面放在哪」和「搜什么维度」。详见[与上游的区别](#与上游的区别)。

> ### ℹ️ DSH 0.4+ 说明（0.2.4 起自动处理）
> DSH 0.4 自带官方「会话全文搜索」（`session-search-sqlite` / 侧边栏 `sessions.searchStream`）。实测 0.4.0-rc.1：**即使禁用 `session-search-sqlite` 并重启，官方侧边栏搜索仍会通过客户端 `sessions.searchStream` 返回结果**。
> **0.2.4 起本插件在运行时自动拦截该入口**：官方侧边栏搜索只拿到空结果、不再返回任何内容，官方结果树也由 CSS 临时隐藏——**不需要手动禁用官方插件**。仍建议在插件管理中禁用 `session-search-sqlite`（减少它的后台索引与内存开销；副作用是模型侧 `session_search` 等 5 个工具随之不可用），但这不是使用本插件的前提。
>
> **English:** DSH 0.4 ships a built-in session full-text search. On 0.4.0-rc.1 — disabling `session-search-sqlite` does NOT stop the sidebar search; it still returns results via the client `sessions.searchStream`. Since 0.2.4 this plugin intercepts that entry at runtime (empty result stream) and hides the built-in result tree — no manual disable required. Disabling `session-search-sqlite` is still recommended to save its background indexing cost.

<p align="center">
  <img src="docs/screenshots/empty.png" width="300" alt="空态：会话 / 聊天记录 两档页签">
  <img src="docs/screenshots/result.png" width="300" alt="结果态：命中片段、角色筛选与分页器">
</p>

左：点开后的空态，两档页签各有一份历史词。右：搜「工具」的结果，命中片段高亮，
底部是分页器，右下角刷新图标用来加载更多命中。


## 为什么做这个

上游是「对话页头部常驻搜索框 + 下拉浮层」。用久了会碰到两个问题：

1. **搜会话和搜原话是两件事**。想找「那个聊过 X 的会话」时，正文命中会把一堆无关会话混进来。
2. **头部那条搜索框占了对话区最宝贵的一行**，而左栏本来就有搜索入口——两个入口做同一件事。

所以这里改成：左栏原生按钮唤起、结果原地替换会话列表、空态给「会话 / 聊天记录」两档页签。

## 与上游的区别

| | 上游 `dsh-session-search-bar` | 本插件 `dsh-session-search-lane` |
|---|---|---|
| 入口 | 对话页头部常驻输入框 | 左栏原生放大镜按钮 |
| 结果位置 | 输入框下方浮层 | 铺在会话列表位置，宽度对齐整条左栏 |
| 搜索维度 | 只有消息正文 | 「会话」（只搜标题）/「聊天记录」（正文）两档页签 |
| 历史词 | 一份 | 两档各一份，切页签时占位提示跟着变 |
| 关闭 | 点外部 / Esc / 叉 | 只认叉：结果态点叉回空态（保留搜索框），空态点叉才收起 |
| 跳转后 | 浮层收起 | 面板保留，结果留在原地 |

其余能力（片段纯文本清洗、点击定位到命中的那段文字、多命中展开、工作区筛选、
隔离的内存索引、缓存与预热）与上游一致。

## 安装

要求：**DSH 0.3.x 或 0.4.x**（`>=0.3.0-0 <0.5.0-0`，0.4.0-rc.1 已实测）、Node.js ≥ 20。无第三方运行时依赖、无构建步骤。

```bash
# 从 npm
dsh plugin --profile desktop add dsh-session-search-lane@latest

# 从 GitHub
dsh plugin --profile desktop add github:Twelve212/dsh-session-search-lane

# 本地 tarball
npm pack
dsh plugin --profile desktop add /absolute/path/to/dsh-session-search-lane-0.2.7.tgz
```

装完**完全退出并重新打开** DeepSeek Harness。插件会以 bundle patch 的形式挂进来，
自带一个隔离的内存 `session-query-sqlite` 索引，不动你 profile 里原有的索引配置。

### DSH 0.4+ 说明：官方搜索与运行时保护（0.2.4+）

DSH 0.4 的侧边栏自带官方「会话全文搜索」（内置插件 `@deepseek-ai/dsh-session-search-sqlite`，客户端 UI 通过 `sessions.searchStream()` 取结果）。

**实测结论（2026-12-27，0.4.0-rc.1）**：把 `session-search-sqlite` 禁用并重启后，`plugin_manager` 显示 `enabled=false`、`fiberPhase=null`（服务确实没加载），但官方搜索 UI 依然通过客户端 `sessions.searchStream()` 拿到结果并渲染出 `GAkraW_searchTree`（内容为会话标题「重启插件 · deepseek」）。也就是说——**禁用该插件并不能停止官方的侧边栏搜索**，这也是 0.2.1–0.2.3 的「DOM 警告条」方案会误报/常驻的原因。

**0.2.4 的运行时保护做法**：

1. lane 在客户端 apply 时（`ctx.effect`，400ms 间隔、最多 60 次重试直到 `sessions` 服务就绪），把 `sessions.searchStream` 替换为只产出一个空终止帧的 async generator（`{ type: "done", available: true, complete: true, hasMore: false }`）。官方侧边栏搜索因此拿不到任何结果、也不再向 host 发起搜索请求；lane 自己的检索走 host RPC，不受影响。插件卸载时恢复原方法。
2. 继续用 CSS 把官方结果树（`[class*="searchTree"]` / `searchTail` / `searchMore`）隐藏，作为兜底。
3. 0.2.4 起不再弹警告条（0.2.1–0.2.3 的 DOM 警告条方案已移除）；0.2.6 起临时的只读诊断/调试日志（`lane-official-tree`、`lane-block-diag`、`lane-key-diag`、`lane-snippet`）也已全部清理。

**还需要手动禁用 `session-search-sqlite` 吗？** 不需要——运行时已经拦截并隐藏官方搜索。仍建议禁用它是为了省掉它的后台索引/缓存开销（副作用：模型侧 `session_search` 等 5 个只读工具不可用）。如果将来想恢复官方侧边栏搜索，请禁用本插件并重启 DSH。

## 使用

**搜原话**（默认档）：点左栏的放大镜 → 默认停在「聊天记录」→ 输入关键词 → 按 **Enter** 或点击搜索框外右侧（× 右边）的**「搜索」按钮** → 出正文命中的会话与片段，关键词高亮。

**搜会话**：切到「会话」→ 输入会话名的一部分 → 按 **Enter** 或点**「搜索」按钮** → 只出标题命中的会话。

> 0.2.6 起两档都是「按 Enter 才搜索」：输入过程中不会自动发起搜索，只输入未提交时面板保持空态（最近搜索）；未提交的新词不会改变已有结果；提交后才会进入结果态。0.2.7 起搜索栏右侧有一个文字「搜索」按钮（点击 = 提交当前查询），左侧放大镜只作装饰（宿主默认行为）。不再支持 ↑/↓ 选择结果与 Enter 打开高亮结果——结果只用鼠标点击；Enter 只用于提交搜索。输入法正在组合文字时的 Enter 不会触发。
>
> 多词查询：用空格分隔多个词（如 `上下文 工程`），按顺序相邻的短语语义匹配（词间允许空白/标点）；正文摘要会聚焦最紧凑的命中片段（关键词紧跟 8 字以内的前缀），每个词分别高亮。
>
> 筛选（排序：相关度 / 最新 / 最早；消息时间：今天 / 近一周 / 近半年 / 自定义「至」）只对「聊天记录」档生效；「会话」档（标题搜索）保持最近活跃在前、不受筛选影响。聊天记录档的「最早」= 旧消息在前、「最新」= 新消息在前。

**跳转**：点任意一条结果，打开该会话并滚动到命中的那段文字（超长轮次也能精确到位置）。搜索、翻页、跳转定位共用**同一条加载进度条**——2px 细线，贴在搜索栏与面板之间那道缝的下缘（仿浏览器地址栏下的加载条），不占布局、不显示文字浮层；定位完成或超时后自动消失。跳转后的结果行保持选中样式（左侧主题色竖条 + 浅色底）。
跳转后面板不收起，方便连着看几条。

**关闭**：

- 有结果时点 × → 清空查询，回到空态，搜索框还在（可以继续搜）。
- 空态时点 × → 收起整个搜索框。
- 点面板以外的区域**不会**关闭它，避免误触丢结果。

## 实现要点

给同行看的，也是这个改动里最容易踩的地方。

- **面板挂在 `shell.overlay`**（frame 级浮层，在所有列之上），由插件自己 `position: fixed`
  定位。不往左栏 DOM 里插节点——那是 React 的地盘，手动增删会被下一次渲染冲掉。
- **宽度从宿主的 `data-sidebar-workspace-header` 上溯**取左栏根容器，而不是量搜索栏那一行：
  后者带左右内边距（实测 `left:8 / width:268`，左栏根是 `left:0 / width:280`），
  直接用它面板会缩一圈。
- **显隐由宿主搜索框的 class 驱动**：观察 `searchSlot` 是否带 `searchSlotExpanded`，
  展开就开面板、收起就关。DSH 0.4 切会话会重建 `searchSlot` 元素，因此还要在 DOM 里发现新槽位后改绑并保留查询/结果；光靠旧槽位的收起事件会把「跳转」误判成「用户关闭」。
- **DSH 0.4 的补充**：①宿主在 `document` 捕获阶段判断「点外部收起」且空查询时才收起——在 `window` 捕获阶段对面板内的点击临时让 `searchRoot.contains(target)` 为真即可避免误收起；②宿主会在切会话时把搜索框收起/清空——lane 在跳转前保存状态快照，guard 结束后主动重新展开并写回查询；③每 600ms 读 localStorage 当前会话 id 的轮询在 lane 自己点结果跳转时会误判为「用户切了会话」而清空 state——跳转窗口内只更新 scope 不清空。
- **不监听页面 `scroll`**：位置只由布局决定，挂捕获阶段的 scroll 会让面板跟着滚、
  还会把滚动事件传给下面的会话列表。
- **点击拦截在捕获阶段完成**：宿主 × 与「点外部收起」都是它自己的逻辑，
  在 `document` 捕获阶段判断并 `stopPropagation`，不改宿主代码。宿主升级最多让拦截失效，
  退回原生行为，不会崩。
- **写宿主的受控输入框**必须走原生 setter + 派发 `input` 事件，
  直接赋 `value` 会被 React 的 state 覆盖回去。

## 已知限制

- 左栏定位依赖宿主 `data-sidebar-workspace-header` 与 `searchSlot` / `searchSlotExpanded` 类名（DSH 0.3.x 与 0.4.0-rc.1 上均存在）；未来大版本改动左栏结构时需重新校准。更早的 0.2.x 上会退化成固定宽度。
- DSH 0.4+：运行时自动拦截官方侧边栏搜索（`sessions.searchStream` → 空结果）并隐藏官方结果树，不需要手动禁用官方插件；详见上文「DSH 0.4+ 说明」。
- 「聊天记录」档只显示消息正文命中（不再在末尾合并会话标题命中——按标题找会话请用「会话」档）。
- 「会话」档走本地标题匹配，会话数量很大时首次搜索依赖 `readTitleSnapshots` 的批量读取，
  冷启动可能有一两秒延迟（之后有缓存）。
- 面板宽度按左栏根容器计算，如果将来 DSH 改成可折叠/悬浮侧栏，需要重新校准。

## 许可

MIT。主体代码版权归 chopperH0824，左栏改造部分版权归 Twelve212。
