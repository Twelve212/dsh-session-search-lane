# 会话搜索 · 左栏内联版（dsh-session-search-lane）

**DeepSeek Harness 插件**：把会话搜索做进左栏。点侧边栏那个原生的放大镜，搜索结果直接铺在
会话列表的位置上，搜完点一条就跳过去——不占对话页头部，也不弹独立面板。

An in-sidebar session search for **DeepSeek Harness**. Hit the native magnifier in the sidebar,
results render over the session list, and switching between *session titles* and *message bodies*
is one tab away.

> 本插件基于 [chopperH0824/dsh-session-search-bar](https://github.com/chopperH0824/dsh-session-search-bar)
> （MIT）改造。正文检索、片段清洗、命中定位、索引与缓存等主体能力来自原作者；
> 本仓库改动的是「界面放在哪」和「搜什么维度」。详见[与上游的区别](#与上游的区别)。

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

要求：**DSH 0.3.x**（`^0.3.0-0`）、Node.js ≥ 20。无第三方运行时依赖、无构建步骤。

```bash
# 从 GitHub
dsh plugin --profile desktop add github:Twelve212/dsh-session-search-lane

# 本地 tarball
npm pack
dsh plugin --profile desktop add /absolute/path/to/dsh-session-search-lane-0.1.0.tgz
```

装完**完全退出并重新打开** DeepSeek Harness。插件会以 bundle patch 的形式挂进来，
自带一个隔离的内存 `session-query-sqlite` 索引，不动你 profile 里原有的索引配置。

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
  展开就开面板、收起就关。比「猜点击事件」可靠，切换会话重建 DOM 也不会漏。
- **不监听页面 `scroll`**：位置只由布局决定，挂捕获阶段的 scroll 会让面板跟着滚、
  还会把滚动事件传给下面的会话列表。
- **点击拦截在捕获阶段完成**：宿主 × 与「点外部收起」都是它自己的逻辑，
  在 `document` 捕获阶段判断并 `stopPropagation`，不改宿主代码。宿主升级最多让拦截失效，
  退回原生行为，不会崩。
- **写宿主的受控输入框**必须走原生 setter + 派发 `input` 事件，
  直接赋 `value` 会被 React 的 state 覆盖回去。

## 已知限制

- 左栏定位依赖 DSH 0.3.x 的 `data-sidebar-workspace-header` 属性；0.2.x 上会退化成固定宽度。
- 「会话」档走本地标题匹配，会话数量很大时首次搜索依赖 `readTitleSnapshots` 的批量读取，
  冷启动可能有一两秒延迟（之后有缓存）。
- 面板宽度按左栏根容器计算，如果将来 DSH 改成可折叠/悬浮侧栏，需要重新校准。

## 许可

MIT。主体代码版权归 chopperH0824，左栏改造部分版权归 Twelve212。
