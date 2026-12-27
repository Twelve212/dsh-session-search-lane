# 会话搜索 · 左栏内联版（dsh-session-search-lane）

**DeepSeek Harness 插件**：把会话搜索做进左栏。点侧边栏那个原生的放大镜，搜索结果直接铺在
会话列表的位置上，搜完点一条就跳过去——不占对话页头部，也不弹独立面板。

An in-sidebar session search for **DeepSeek Harness**. Hit the native magnifier in the sidebar,
results render over the session list, and switching between *session titles* and *message bodies*
is one tab away.

> 本插件基于 [chopperH0824/dsh-session-search-bar](https://github.com/chopperH0824/dsh-session-search-bar)
> （MIT）改造。正文检索、片段清洗、命中定位、索引与缓存等主体能力来自原作者；
> 本仓库改动的是「界面放在哪」和「搜什么维度」。详见[与上游的区别](#与上游的区别)。

> ### ⚠️ DSH 0.4+ 用户请先看这里
> **使用本插件前，请禁用 DSH 0.4 内置的官方会话全文搜索**：把内置条目 `session-search-sqlite`（entryId `include:session-search-sqlite`）设为禁用并重启 DSH。否则官方搜索结果会与本插件共用左栏搜索框而相互干扰。
> **0.2.1 起有运行时保护（0.2.3 修正空容器误报）**：检测到官方搜索仍在运行时，本插件会临时隐藏官方结果树并在面板顶部给出醒目提示；但彻底消除冲突仍需按下文「DSH 0.4+ 必做」禁用该条目（副作用：官方侧边栏全文搜索与模型侧 `session_search` 等 5 个工具不可用，详见该节）。
>
> **English:** DSH 0.4 ships a built-in session full-text search. Before using this plugin, disable the built-in entry `session-search-sqlite` (entryId `include:session-search-sqlite`) and restart DSH. Starting with 0.2.1, a runtime guard temporarily hides the built-in result tree and shows a warning banner while the built-in search is still enabled — but you still need to disable it as described below.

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
dsh plugin --profile desktop add /absolute/path/to/dsh-session-search-lane-0.2.3.tgz
```

装完**完全退出并重新打开** DeepSeek Harness。插件会以 bundle patch 的形式挂进来，
自带一个隔离的内存 `session-query-sqlite` 索引，不动你 profile 里原有的索引配置。

### ⚠️ DSH 0.4+ 必做：禁用官方会话全文搜索

DSH 0.4 的侧边栏自带官方「会话全文搜索」（内置插件 `@deepseek-ai/dsh-session-search-sqlite`，
条目 id `session-search-sqlite` / entryId `include:session-search-sqlite`）。它和本插件共用左栏的搜索框：
一旦输入查询词，宿主自己也会渲染官方的搜索结果树，与本插件的结果面板叠在一起（官方结果会从面板下方露出，
跳转时两套搜索的状态也会互相干扰）。

**请在使用本插件前禁用官方会话全文搜索：**

1. 在 DSH 的插件管理 / profile 配置里，把内置条目 **`session-search-sqlite`**（entryId `include:session-search-sqlite`）设为**禁用**；
2. **完全退出并重新启动** DSH；
3. 确认该条目不再处于 active 状态。

副作用（禁用前请知悉）：

- 官方侧边栏的全文搜索（标题 / 正文 / 思考 / 工具调用内容）不再执行、不再返回结果；
- 模型侧的会话搜索工具（官方 `@deepseek-ai/dsh-experimental-session-search` 提供的 `session_search` 等 5 个只读工具）也随之不可用。

本插件**不依赖**官方搜索服务：正文检索用的是自己隔离的内存 `session-query-sqlite` 索引，
被禁用的只是官方的 `session-search-sqlite`。如需恢复官方搜索，重新启用该内置条目并重启，
同时建议禁用本插件——两套搜索不要同时开。

**运行时保护（0.2.1+）**：如果你忘了禁用官方搜索，不必担心——本插件挂载期间会临时隐藏官方会话全文搜索的结果树（`[class*="searchTree"]` / `searchTail` / `searchMore`），并在检测到官方结果树**有内容**（有子元素或非空文本；0.2.3 起：官方搜索被禁用时宿主仍可能渲染一个空的 `searchTree` 容器，空壳不再误报）时于面板顶部显示醒目提示条（中英文：请禁用 `session-search-sqlite` / `include:session-search-sqlite` 并重启 DSH），同时在 DevTools 控制台给出一次 `console.warn`。这一检测只做只读 DOM 查询（跟随原有 600ms 轮询），不新增全局 observer。按上面步骤禁用官方搜索并重启后，提示条会自动消失——运行时保护只是兜底，**建议仍然禁用官方搜索**，否则模型侧的 `session_search` 等工具仍在跑。

## 使用

**搜会话**：点左栏的放大镜 → 页签停在「会话」→ 输入会话名的一部分 → 只出标题命中的会话。

**搜原话**：切到「聊天记录」→ 输入关键词 → 出正文命中的会话与片段，关键词高亮。

**跳转**：点任意一条结果，打开该会话并滚动到命中的那段文字（超长轮次也能精确到位置）。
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
- DSH 0.4+ 必须禁用官方会话全文搜索（`session-search-sqlite`），否则官方结果会与本插件面板叠在一起；见上文「DSH 0.4+ 必做」。
- 「聊天记录」档只显示消息正文命中（不再在末尾合并会话标题命中——按标题找会话请用「会话」档）。
- 「会话」档走本地标题匹配，会话数量很大时首次搜索依赖 `readTitleSnapshots` 的批量读取，
  冷启动可能有一两秒延迟（之后有缓存）。
- 面板宽度按左栏根容器计算，如果将来 DSH 改成可折叠/悬浮侧栏，需要重新校准。

## 许可

MIT。主体代码版权归 chopperH0824，左栏改造部分版权归 Twelve212。
