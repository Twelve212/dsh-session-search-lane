/**
 * dsh-session-search-lane —— 浏览器（Client）半（v3：左栏内联搜索）。
 *
 * 结构（自上而下）：
 *   1. 主题 token / 字体 ramp：颜色只用 `--dsw-alias-*`，字号只用 `--dsw-font-*`
 *      组合 token（页内以 `--ss-f-*` 二次封装）。
 *   2. i18n：注册中英两份字典到 `locale`，组件里统一取 `props.t || fallbackT`。
 *   3. 样式：一份 `data-plugin-css` 去重的 `<style>`，全部类名 `ss-` 前缀。
 *   4. 模块级 store：`useSyncExternalStore` 订阅。面板挂在 `shell.overlay`，
 *      有「会话 / 聊天记录」两个搜索维度；查询词、结果、浮层开关、展开缓存
 *      都放模块级，切换会话不丢。
 *   5. 数据流：`POST /dsh-session-search/api`
 *        - `search`：一次索引调用快速返回（title/turn 可能为 null），200ms 防抖；
 *          标题从 `props.useSessions` 快照就地补齐，并合并标题命中。
 *        - `expand`：点「更多匹配」时才按需拉某会话的多命中与 turn（带缓存）。
 *        - `locate`：点击首屏结果时按需把 seq 解析成 turn（2s 超时则只打开）。
 *   6. 跳转定位：openSession 后轮询
 *      `[data-conversation-session="<id>"] [data-chat-turn="<turn>"]`；
 *      长时间找不到时用 `sessions.using(loadThrough(seq))` 兜底拉起更早历史
 *      （v1 能力，仅在定位明显迟滞时触发一次），找到后滚动 + 2.4s 描边；
 *      9s 仍找不到就 toast，不阻断。
 *   7. 槽位：`shell.overlay` 上挂两处——搜索面板（id `session-search-lane`）与
 *      toast（id `session-search-toast`）。左栏模式不再注册
 *      `conversation.header.leading`；只有 `LANE_MODE = false` 才回退到那条路。
 *
 * header 整条是窗口拖拽区（data-window-drag），所以栏容器必须 no-drag，
 * 否则输入/点击会拖动窗口。这个文件是普通浏览器 JS：无 JSX / 无 TS / 无 import，
 * 只 `require('react')`。
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-search-lane',
  factory(require) {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var React = require('react')
    var h = React.createElement
    // 浮层锚点必须在绘制前量好，避免首帧闪到 (0,0)；宿主 React 一般有 useLayoutEffect。
    var useLayoutEffect = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect

    var PLUGIN_ID = 'dsh-session-search-lane'
    var NS = 'session-search'
    var API_PATH = '/dsh-session-search/api'
    /**
     * 左栏模式：搜索 UI 挂成 frame 级 fixed 覆盖层，贴在左栏、盖住会话列表，
     * 由左栏原生搜索槽位唤起。false 则退回旧行为（会话头部常驻搜索框 + 下拉浮层）。
     * 注意：这条路径**不使用任何 DOM 观察器**——显隐由 .is-open 类驱动，React 自己管渲染。
     */
    var LANE_MODE = true
    /** 左栏宽度兜底值；实际宽度在唤起时从原生搜索槽位的祖先链上量出来。 */
    var LANE_FALLBACK_W = 300
    /**
     * 「会话 / 聊天记录」两个搜索维度：
     * - session：只搜会话标题，用来「找到那个会话」
     * - message：搜消息正文（原有行为），用来「找到那句话」
     */
    var MODE_TABS = ['session', 'message']
    var CSS_KEY = 'dsh-session-search-lane/client.css'
    var HISTORY_KEY = 'dsh.session-search.history'
    /** 历史存多少条：存得多，收起时只露前几条，下拉再展开全部。 */
    var HISTORY_STORE = 30
    /** 收起状态露出几条。 */
    var HISTORY_VISIBLE = 6
/** 结果每页条数（分页器口径）。 */
var PAGE_SIZE = 10
    var TITLE_MATCH_LIMIT = 10
    var DEBOUNCE_MS = 200
    var TOAST_MS = 3200
    var LOCATE_TIMEOUT_MS = 20000
    var LOCATE_POLL_MS = 150
    var LOCATE_API_TIMEOUT_MS = 2000
    var HIGHLIGHT_MS = 2400
    var HIGHLIGHT_LIMIT = 20

    // ── i18n ────────────────────────────────────────────────────────────────
    var DICT_ZH = {
      'mode.session': '会话',
      'mode.message': '聊天记录',
      'bar.placeholder': '搜索历史会话…',
      'bar.aria': '搜索历史会话',
      'bar.clear': '清除搜索',
      'bar.back': '返回',
      'drop.count': '找到 {n} 个会话 · {t} ms',
      'drop.searching': '搜索中…',
      'drop.empty': '没有找到包含“{q}”的会话',
      'drop.emptyHint': '试试更短的关键词，或打开「包含工具输出」。',
      'drop.retry': '重试',
      'drop.error': '搜索失败',
      'drop.history': '最近搜索',
      'drop.historyDelete': '批量删除',
      'drop.historyDeleteDone': '完成',
      'drop.historyCollapse': '收起',
      'drop.historyExpand': '展开',
      'drop.historyRemove': '删除这条',
      'drop.hint': '例如：插件、报错、文件路径…',
      'drop.includeTools': '包含工具输出',
      'drop.includeToolsHint': '默认只搜索消息正文；勾选后包含工具输出、附件名等内容',
      'kind.label': '消息类型',
      'kind.all': '全部',
      'kind.user': '用户',
      'kind.assistant': '助手',
      'kind.reasoning': '思考',
      'kind.tool': '工具',
      'kind.steering': '系统注入',
      'kind.hint': '在用户消息和助手正文里筛选',
      'pager.label': '结果分页',
      'pager.prev': '上一页',
      'pager.next': '下一页',
      'pager.end': '已到底',
      'pager.more': '加载更多',
      'scope.all': '全部会话',
      'scope.label': '会话范围',
      'filter.open': '筛选',
      'filter.sort': '排序',
      'filter.time': '消息时间',
      'filter.scope': '范围',
      'sort.relevance': '相关度',
      'sort.newest': '最新',
      'sort.oldest': '最早',
      'time.all': '不限',
      'time.day': '今天',
      'time.week': '近一周',
      'time.halfYear': '近半年',
      'time.to': '至',
      'drop.allWorkspaces': '全部工作区',
      'drop.workspace': '工作区筛选',
      'drop.truncated': '结果较多，仅显示前一部分会话。',
      'row.untitled': '未命名会话',
      'row.unknownWorkspace': '未知工作区',
      'row.turn': '第 {n} 轮',
      'row.source.body': '正文',
      'row.source.title': '标题',
      'row.source.tool': '工具',
      'row.matches': '{n} 处匹配',
      'row.matchesMore': '更多匹配',
      'row.hitsAria': '其他匹配',
      'row.titleOnly': '标题命中，正文未命中。',
      'time.justNow': '刚刚',
      'time.minutesAgo': '{n} 分钟前',
      'time.hoursAgo': '{n} 小时前',
      'time.daysAgo': '{n} 天前',
      'toast.openFailed': '无法打开会话',
      'toast.locateTimeout': '已打开会话，但未能自动定位到第 {n} 轮',
      'search.button': '搜索',
    }
    var DICT_EN = {
      'bar.placeholder': 'Search past sessions…',
      'bar.aria': 'Search past sessions',
      'bar.clear': 'Clear search',
      'bar.back': 'Back',
      'drop.count': '{n} sessions · {t} ms',
      'drop.searching': 'Searching…',
      'drop.empty': 'No sessions contain “{q}”',
      'drop.emptyHint': 'Try a shorter keyword, or turn on “Include tool output”.',
      'drop.retry': 'Retry',
      'drop.error': 'Search failed',
      'drop.history': 'Recent searches',
      'drop.historyDelete': 'Clear…',
      'drop.historyDeleteDone': 'Done',
      'drop.historyCollapse': 'Collapse',
      'drop.historyExpand': 'Expand',
      'drop.historyRemove': 'Remove',
      'drop.hint': 'e.g. plugin, error, file path…',
      'drop.includeTools': 'Include tool output',
      'drop.includeToolsHint': 'Body only by default; also search tool output and attachment names when checked',
      'kind.label': 'Message kind',
      'kind.all': 'All',
      'mode.session': 'Sessions',
      'mode.message': 'Chat log',
      'kind.user': 'User',
      'kind.assistant': 'Assistant',
      'kind.reasoning': 'Reasoning',
      'kind.tool': 'Tool',
      'kind.steering': 'Injected',
      'kind.hint': 'Filter among user messages and assistant replies',
      'pager.label': 'Result pages',
      'pager.prev': 'Previous page',
      'pager.next': 'Next page',
      'pager.end': 'End reached',
      'pager.more': 'Load more',
      'scope.all': 'All sessions',
      'scope.label': 'Session scope',
      'filter.open': 'Filter',
      'filter.sort': 'Sort',
      'filter.time': 'Message time',
      'filter.scope': 'Scope',
      'sort.relevance': 'Relevance',
      'sort.newest': 'Newest',
      'sort.oldest': 'Oldest',
      'time.all': 'Any time',
      'time.day': 'Today',
      'time.week': 'Past week',
      'time.halfYear': 'Past 6 months',
      'time.to': 'to',
      'drop.allWorkspaces': 'All workspaces',
      'drop.workspace': 'Workspace filter',
      'drop.truncated': 'Results are truncated; narrow the range for a more precise search.',
      'row.untitled': 'Untitled session',
      'row.unknownWorkspace': 'Unknown workspace',
      'row.turn': 'Turn {n}',
      'row.source.body': 'Message',
      'row.source.title': 'Title',
      'row.source.tool': 'Tool',
      'row.matches': '{n} matches',
      'row.matchesMore': 'More matches',
      'row.hitsAria': 'Other matches',
      'row.titleOnly': 'Matched in the title; the body does not contain it.',
      'time.justNow': 'just now',
      'time.minutesAgo': '{n} min ago',
      'time.hoursAgo': '{n} hr ago',
      'time.daysAgo': '{n} days ago',
      'toast.openFailed': 'Could not open the session',
      'toast.locateTimeout': 'Opened the session, but could not locate turn {n} automatically',
      'search.button': 'Search',
    }

    /** 把 `{name}` 占位符替换成参数；宿主 locale 的 t 也用同一套语法。 */
    function formatText(text, params) {
      if (!params || typeof text !== 'string') return text
      return text.replace(/\{(\w+)\}/g, function (whole, key) {
        var value = params[key]
        return value === undefined || value === null ? whole : String(value)
      })
    }
    /** 语言服务到达前的兜底：中文 → 英文 → key。 */
    function fallbackT(key, params) {
      var text = DICT_ZH[key]
      if (text === undefined) text = DICT_EN[key]
      if (text === undefined) text = key
      return formatText(text, params)
    }
    /** apply 里替换成 locale.bind(NS)；这里先指向中文兜底。 */
    var translate = fallbackT

    // ── 样式（一次注入，data-plugin-css 去重） ──────────────────────────────
    var CSS = `
      /* 常驻搜索栏。header 是 data-window-drag 拖拽区，容器必须 no-drag。 */
      .ss-bar{
        --ss-f-xxs: var(--dsw-font-xxs-12, 12px/18px var(--dsw-font-family, system-ui));
        --ss-f-xs: var(--dsw-font-xs-13, 13px/20px var(--dsw-font-family, system-ui));
        --ss-f-xs-strong: var(--dsw-font-xs-strong-13, 600 13px/20px var(--dsw-font-family, system-ui));
        display:flex;align-items:center;gap:6px;min-width:0;
        /* 和标题栏那排按钮同处一行，宽度要收敛，否则会把它挤爆。 */
        width:clamp(300px,36vw,520px);
        -webkit-app-region:no-drag;
      }
      /* 回退：绝对定位会让整块搜索栏消失——display:contents 之后
         containing block 不再是 header，right:112px 相对更外层算出屏幕外。
         恢复成 leading 槽位内的正常流式布局（左侧可用）。 */
      .ss-root{display:flex;align-items:center;gap:8px;min-width:0;flex:none;
        -webkit-app-region:no-drag}
      /* ── 左栏模式 ──────────────────────────────────────────────────────────
         复用宿主左栏的搜索框：本插件只渲染「结果区」。定位由 inline style 给出
         （top = 搜索栏底部、left/width = 左栏、maxHeight = 到窗口底）。
         display 只由 .is-open 控制，不靠脚本改样式，和 React 重渲染不冲突。 */
      .ss-root.is-lane{
        position:fixed;
        display:none;flex-direction:column;align-items:stretch;gap:0;
        z-index:2147482400;
        background:var(--dsw-alias-bg-layer-1,#fff);
        border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08));
        border-radius:12px;
        box-shadow:var(--dsw-elevation-panel,0 12px 32px rgba(0,0,0,.18));
        box-sizing:border-box;overflow:hidden}
      .ss-root.is-lane.is-open{display:flex}
      .ss-root.is-lane .ss-bar{width:100%;flex:1;min-height:0;display:flex;
        flex-direction:column;align-items:stretch;gap:0;padding:0;box-sizing:border-box}
      /* 输入框复用原生那个：这里不能再渲染自己的输入行，否则两个框叠在同一条线上。 */
      .ss-root.is-lane .ss-field{display:none}
      .ss-root.is-lane .ss-drop{position:static;flex:1;min-height:0;width:auto;
        max-height:none;border:none;border-radius:0;box-shadow:none;background:transparent}
      .ss-root.is-lane .ss-back{display:none}
      /* 「会话 / 聊天记录」页签：空态和结果态都常驻，告诉用户「在搜什么」。 */
      .ss-modes{flex:none;display:flex;align-items:center;justify-content:center;gap:18px;
        padding:8px 12px 0;
        border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.06))}
      .ss-mode{position:relative;display:inline-flex;align-items:center;justify-content:center;
        height:28px;padding:0 1px;border:none;background:transparent;
        color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:1;
        cursor:pointer;white-space:nowrap}
      .ss-mode:hover{color:var(--dsw-alias-label-primary)}
      .ss-mode.is-on{color:var(--dsw-alias-label-primary);font-weight:600}
      .ss-mode.is-on::after{content:'';position:absolute;left:0;right:0;bottom:-1px;
        height:2px;border-radius:1px;
        background:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary))}
      .ss-mode:focus-visible{outline:none}
      /* 「加载更多」现在是图标按钮，位置窄，文字会截断。 */
      .ss-load-more{display:inline-flex;align-items:center;justify-content:center;padding:0 6px}
      .ss-back{flex:none;display:inline-flex;align-items:center;justify-content:center;
        width:30px;height:30px;border:none;border-radius:8px;background:transparent;
        color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:0}
      .ss-back:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .ss-back:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      .ss-filter-rows{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
      .ss-field{box-sizing:border-box;display:flex;align-items:center;gap:6px;
        width:100%;height:30px;padding:0 8px;
        border:1px solid var(--dsw-alias-border-l3);border-radius:8px;
        background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1));
        transition:border-color .12s ease,box-shadow .12s ease}
      .ss-field:focus-within{border-color:var(--dsw-alias-state-business-primary);
        box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent)}
      .ss-bar-icon{flex:none;display:inline-flex;color:var(--dsw-alias-label-tertiary)}
      .ss-bar-input{flex:1;min-width:0;height:28px;padding:0;border:none;outline:none;
        background:transparent;color:var(--dsw-alias-label-primary);font:var(--ss-f-xs)}
      .ss-bar-input::placeholder{color:var(--dsw-alias-label-tertiary)}
      .ss-bar-clear{flex:none;display:inline-flex;align-items:center;justify-content:center;
        width:24px;height:24px;padding:0;border:none;border-radius:6px;
        background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;
        transition:background-color .12s ease,color .12s ease}
      .ss-bar-clear:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .ss-bar-clear:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}

      /* 结果浮层：fixed 锚定在输入框下方；同样 no-drag。 */
      .ss-drop{position:fixed;z-index:2147482500;box-sizing:border-box;
        display:flex;flex-direction:column;
        border:1px solid var(--dsw-alias-border-l2);border-radius:12px;
        background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,#222));
        box-shadow:var(--dsw-elevation-panel,0 12px 32px rgba(0,0,0,.24));
        overflow:hidden;color:var(--dsw-alias-label-primary);
        -webkit-app-region:no-drag}
      .ss-drop-top{flex:none;display:flex;align-items:center;gap:10px;min-width:0;
        padding:6px 10px;border-bottom:.5px solid var(--dsw-alias-border-l1);
        color:var(--dsw-alias-label-secondary);font:var(--ss-f-xxs)}
      .ss-drop-status{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ss-drop-tools{flex:none;display:inline-flex;align-items:center;gap:8px}
      /* 左右各留 10px：页签贴边会让人误以为浮层里还有一栏被裁掉了。 */
      .ss-kinds{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;
        padding:0 10px;position:relative;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.06))}
      .ss-kind-tabs{display:flex;align-items:center;gap:20px;min-width:0}
      .ss-filter-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;
        width:26px;height:26px;border:none;border-radius:6px;background:transparent;
        color:var(--dsw-alias-label-tertiary);cursor:pointer;padding:0}
      .ss-filter-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .ss-filter-btn.is-active{color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary))}
      .ss-filter-panel{flex:none;display:flex;flex-direction:column;gap:14px;padding:12px 2px 14px;
        border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.06))}
      .ss-filter-group{display:flex;flex-direction:column;gap:8px}
      .ss-filter-label{font-size:12px;color:var(--dsw-alias-label-tertiary)}
      .ss-filter-chips{display:flex;flex-wrap:wrap;gap:8px}
      .ss-filter-chip{height:26px;padding:0 12px;border-radius:6px;border:1px solid transparent;
        background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04));
        color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-tertiary));
        font:inherit;font-size:12px;cursor:pointer}
      .ss-filter-chip:hover{color:var(--dsw-alias-label-primary)}
      .ss-filter-chip.is-on{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary));
        color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary));background:transparent}
      .ss-filter-dates{display:flex;align-items:center;gap:8px;margin-top:2px}
      .ss-date{height:26px;padding:0 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);
        background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
      .ss-filter-dash{font-size:12px;color:var(--dsw-alias-label-tertiary)}
      .ss-kind{flex:none;position:relative;padding:7px 1px 9px;border:none;background:transparent;
        color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:1;cursor:pointer}
      .ss-kind:hover{color:var(--dsw-alias-label-primary)}
      .ss-kind.is-on{color:var(--dsw-alias-label-primary);font-weight:600}
      .ss-kind.is-on::after{content:'';position:absolute;left:0;right:0;bottom:-1px;height:2px;
        border-radius:2px;background:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary))}
      .ss-kind:focus-visible{outline:none}
      .ss-kind:focus-visible::after{content:'';position:absolute;left:0;right:0;bottom:-1px;height:2px;
        background:var(--dsw-alias-label-tertiary)}
      .ss-tool{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;
        color:var(--dsw-alias-label-secondary);font:var(--ss-f-xxs)}
      .ss-tool-toggle{cursor:pointer;user-select:none;-webkit-user-select:none;
        display:inline-flex;align-items:center;gap:6px;min-height:26px;
        padding:2px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;
        background:var(--dsw-alias-bg-layer-2,transparent);
        transition:background-color .12s ease,border-color .12s ease}
      .ss-tool-toggle:hover{background:var(--dsw-alias-interactive-bg-hover);
        border-color:var(--dsw-alias-border-l3)}
      .ss-tool-toggle:active{background:var(--dsw-alias-interactive-bg-hover-solid,var(--dsw-alias-interactive-bg-hover))}
      .ss-check{width:15px;height:15px;margin:0;flex:none;cursor:pointer;
        accent-color:var(--dsw-alias-state-business-primary)}
      .ss-check:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:2px}
      .ss-switch{position:relative;box-sizing:border-box;flex:none;width:26px;height:15px;
        padding:2px;border:none;border-radius:999px;background:var(--dsw-alias-border-l3);
        display:inline-flex;align-items:center;cursor:pointer;transition:background-color .12s ease}
      .ss-switch>span{display:block;width:11px;height:11px;border-radius:50%;background:#fff;
        transition:transform .12s ease}
      .ss-switch[aria-checked=true]{background:var(--dsw-alias-state-business-primary)}
      .ss-switch[aria-checked=true]>span{transform:translateX(11px)}
      .ss-switch:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      .ss-select{box-sizing:border-box;max-width:160px;height:24px;padding:0 6px;
        border:1px solid var(--dsw-alias-border-l2);border-radius:6px;
        background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-secondary);
        font:var(--ss-f-xxs);cursor:pointer}
      .ss-select:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      .ss-progress{flex:none;height:2px;overflow:hidden;
        background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent)}
      .ss-progress:after{content:"";display:block;height:2px;width:40%;border-radius:2px;
        background:var(--dsw-alias-state-business-primary);
        animation:ss-slide 1s ease-in-out infinite}
      @keyframes ss-slide{0%{transform:translateX(-100%)}100%{transform:translateX(320%)}}
      .ss-drop-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;padding:4px 10px 8px}
      .ss-drop-scroll.is-page-loading{opacity:.45;transition:opacity .12s ease}

      /* 紧凑结果行 */
      .ss-results{display:flex;flex-direction:column;min-width:0}
      .ss-result{min-width:0}
      .ss-row{position:relative;display:flex;align-items:flex-start;gap:10px;
        min-width:0;padding:7px 8px;border-radius:8px;cursor:pointer;outline:none}
      .ss-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .ss-row[data-active=true]{background:var(--dsw-alias-interactive-bg-hover)}
      .ss-row[data-active=true]:before{content:"";position:absolute;left:0;top:6px;bottom:6px;
        width:2px;border-radius:2px;background:var(--dsw-alias-state-business-primary)}
      .ss-row.is-selected{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4f8cff) 12%,transparent)}
      .ss-row.is-selected:before{content:"";position:absolute;left:0;top:6px;bottom:6px;
        width:2px;border-radius:2px;background:var(--dsw-alias-state-business-primary)}
      .ss-row-main{flex:1;min-width:0}
      .ss-row-head{display:flex;align-items:baseline;gap:10px;min-width:0}
      .ss-row-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;
        white-space:nowrap;color:var(--dsw-alias-label-primary);font:var(--ss-f-xs-strong)}
      .ss-row-time{flex:none;color:var(--dsw-alias-label-tertiary);font:var(--ss-f-xxs)}
      .ss-row-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;
        margin-top:2px;min-width:0;color:var(--dsw-alias-label-tertiary);font:var(--ss-f-xxs)}
      .ss-row-workspace{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ss-row-kind{flex:none;padding:0 5px;border-radius:4px;line-height:16px;font-size:11px;
        background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));
        color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-tertiary))}
      /* 四类消息配色对齐 DSH 轨迹视图：用户=蓝、助手=紫、工具=橙、系统注入=灰。
         （轨迹里那个绿色是命中词高亮 .ss-mark，不是类型标签。） */
      .ss-row-kind-user{background:rgba(59,130,246,.14);color:#2563eb}
      .ss-row-kind-assistant{background:rgba(168,85,247,.14);color:#7c3aed}
      .ss-row-kind-reasoning{background:rgba(148,163,184,.18);color:#475569}
      .ss-row-kind-tool{background:rgba(245,158,11,.16);color:#b45309}
      .ss-row-kind-steering{background:rgba(100,116,139,.14);color:#64748b}
      .ss-row-spacer{flex:1}
      /* 分页条：固定在浮层底部，和滚动区分离。 */
      .ss-pager{flex:none;display:flex;align-items:center;justify-content:center;gap:6px;
        padding:8px 6px;border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.06))}
      .ss-page-btn{min-width:30px;height:28px;padding:0 8px;border:none;border-radius:6px;
        background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04));
        color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-tertiary));
        font:inherit;font-size:13px;cursor:pointer;transition:background .12s,color .12s}
      .ss-page-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
      .ss-page-btn.is-on{background:var(--dsw-alias-state-business-primary,#5b6ee1);color:#fff}
      .ss-page-btn:disabled{opacity:.4;cursor:default}
      .ss-pager-end{font-size:12px;color:var(--dsw-alias-label-tertiary)}
      .ss-meta-sep{opacity:.45}
      .ss-meta-sep{opacity:.7}
      .ss-badge{flex:none;height:17px;line-height:15px;padding:0 5px;box-sizing:border-box;
        border:1px solid var(--dsw-alias-border-l2);border-radius:5px;
        color:var(--dsw-alias-label-secondary);font:var(--ss-f-xxs)}
      .ss-badge-title{color:var(--dsw-alias-state-business-tertiary,var(--dsw-alias-state-business-primary))}
      .ss-badge-tool{border-color:var(--dsw-alias-border-l3)}
      .ss-row-snippet{margin-top:3px;display:-webkit-box;-webkit-line-clamp:2;
        -webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;white-space:pre-wrap;
        color:var(--dsw-alias-label-secondary);font:var(--ss-f-xxs)}
      .ss-row-snippet.ss-muted{color:var(--dsw-alias-label-tertiary)}
      /* 跳转后只给命中词上底色（CSS Custom Highlight API），不框整块、不抢选区。 */
      ::highlight(ss-jump){background-color:#fde68a;color:#111}
      .ss-mark{background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 20%, transparent);
        color:inherit;border-radius:3px;padding:0 1px}
      .ss-row-more{flex:none;align-self:center;display:inline-flex;align-items:center;gap:2px;
        height:24px;padding:0 6px;border:none;border-radius:6px;background:transparent;
        color:var(--dsw-alias-state-business-primary);cursor:pointer;white-space:nowrap;
        font:var(--ss-f-xxs)}
      .ss-row-more:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .ss-row-more:disabled{opacity:.55;cursor:default}
      .ss-row-more:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      .ss-spinner{width:10px;height:10px;border-radius:50%;
        border:1.5px solid var(--dsw-alias-border-l3);
        border-top-color:var(--dsw-alias-state-business-primary);
        animation:ss-spin .8s linear infinite}
      @keyframes ss-spin{to{transform:rotate(360deg)}}
      .ss-hits{margin:0 6px 4px 16px;padding:2px 0 2px 8px;
        border-left:2px solid var(--dsw-alias-border-l2);
        display:flex;flex-direction:column;min-width:0}
      .ss-hit{box-sizing:border-box;display:flex;align-items:flex-start;gap:8px;
        width:100%;min-width:0;padding:5px 6px;border:none;border-radius:6px;
        background:transparent;text-align:left;cursor:pointer;
        color:var(--dsw-alias-label-secondary);font:var(--ss-f-xxs)}
      .ss-hit:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .ss-hit:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      .ss-hit-turn{flex:none;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
      .ss-hit-snippet{flex:1;min-width:0;overflow:hidden;display:-webkit-box;
        -webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
      .ss-hit-more{padding:4px 6px 2px;color:var(--dsw-alias-label-tertiary);font:var(--ss-f-xxs)}

      /* 空 / 错误 / 历史态 */
      .ss-state{padding:16px 12px;text-align:center;color:var(--dsw-alias-label-secondary);
        font:var(--ss-f-xs)}
      .ss-state-hint{margin-top:4px;color:var(--dsw-alias-label-tertiary);
        font:var(--ss-f-xxs);overflow-wrap:anywhere}
      .ss-retry{margin-top:8px;height:24px;padding:0 10px;
        border:1px solid var(--dsw-alias-border-l2);border-radius:6px;
        background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;
        font:var(--ss-f-xxs)}
      .ss-retry:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .ss-retry:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      /* ── 空态：最近搜索 / 搜索发现（两块各带一行工具栏，仿 B 站搜索面板） ── */
      .ss-idle{display:flex;flex-direction:column;gap:12px;padding:14px 12px 12px;
        text-align:left;color:var(--dsw-alias-label-secondary);font:var(--ss-f-xxs)}
      .ss-sec{display:flex;flex-direction:column;gap:8px;min-width:0}
      .ss-sec-head{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px}
      .ss-sec-title{color:var(--dsw-alias-label-primary);font:var(--ss-f-xs);font-weight:600;
        overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ss-sec-tools{flex:none;display:inline-flex;align-items:center;gap:2px}
      .ss-sec-btn{display:inline-flex;align-items:center;justify-content:center;
        width:24px;height:24px;padding:0;border:none;border-radius:6px;background:transparent;
        color:var(--dsw-alias-label-tertiary);cursor:pointer}
      .ss-sec-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .ss-sec-btn.is-on{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
      /* 展开后箭头翻过来朝上：↓ = 还能展开，↑ = 点它收起。 */
      .ss-sec-btn.is-up svg{transform:rotate(180deg)}
      .ss-sec-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      .ss-chips{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start;min-width:0}
      .ss-chip{position:relative;display:inline-flex;align-items:center;box-sizing:border-box;max-width:100%;height:28px;padding:0 12px;
        border:none;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04));
        color:var(--dsw-alias-label-secondary);cursor:pointer;font:var(--ss-f-xxs);
        overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ss-chip:hover{color:var(--dsw-alias-label-primary)}
      .ss-chip:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      .ss-chip.is-deleting{padding-right:28px}
      .ss-chip-x{position:absolute;top:50%;right:5px;transform:translateY(-50%);
        display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;
        border-radius:50%;background:var(--dsw-alias-label-tertiary);color:var(--dsw-alias-bg-layer-1,#fff);
        cursor:pointer}
      .ss-chip-x:hover{background:var(--dsw-alias-label-secondary)}
      .ss-idle-hint{color:var(--dsw-alias-label-tertiary);font:var(--ss-f-xxs);
        overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ss-truncated{padding:6px 8px 2px;color:var(--dsw-alias-label-tertiary);
        font:var(--ss-f-xxs);text-align:center}

      /* 全局 toast（shell.overlay，点击穿透） */
      .ss-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);
        z-index:2147483000;pointer-events:none;max-width:min(560px,calc(100vw - 32px));
        box-sizing:border-box;padding:8px 14px;border-radius:8px;
        background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,#222));
        box-shadow:var(--dsw-elevation-panel,0 8px 28px rgba(0,0,0,.22));
        color:var(--dsw-alias-label-primary);
        font:var(--dsw-font-xs-13,13px/20px var(--dsw-font-family, system-ui))}

      @media (prefers-reduced-motion:reduce){
        .ss-field,.ss-bar-clear,.ss-switch,.ss-switch>span,.ss-row,.ss-row-more,.ss-hit,.ss-chip{transition:none}
        .ss-spinner,.ss-progress:after{animation:none}
      }
      /* 运行时保护（0.2.1）：官方会话全文搜索仍在运行时，临时隐藏它的结果树（.searchTree 等），
         避免与 lane 的结果面板叠在一起；面板顶部同时给出醒目提示，告知去禁用内置条目。 */
      html.dsh-lane-active [class*="searchTree"],
      html.dsh-lane-active [class*="searchTail"],
      html.dsh-lane-active [class*="searchMore"] { display: none !important; }
      /* 0.2.7：框外搜索按钮（仿 B 站）。宿主 .search 是 width:100% 的圆角框（边框/圆角在 .search 上），
         而 .searchSlot 的宽度（28px→展开）正是靠 .search 的 width:100% 撑开的，不能改它的 width/flex。
         做法：保持 .search 原样，把它的边框变透明，用 ::before 画一个「右侧留 46px」的圆角框；
         在 .search 右侧 padding 区绝对定位放「搜索」按钮（框外、× 的右边），input/× 留在框内。 */
      html.dsh-lane-active [class*="searchSlotExpanded"] > [class*="search"]{position:relative;border-color:transparent!important;padding-right:52px!important}
      /* 旧的 dsh-search-tabs 页签条在有查询时会显示成两条竖线（被挤成 0 宽的 tab 按钮边框）；
         lane 自己渲染了「会话 / 聊天记录」页签，这个旧条直接隐藏。 */
      html.dsh-lane-active .dsh-search-tabs{display:none!important}
      html.dsh-lane-active [class*="searchSlotExpanded"] > [class*="search"]::before{content:"";position:absolute;left:0;top:0;bottom:0;right:46px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);pointer-events:none;box-sizing:border-box}
      .ss-search-btn{position:absolute;right:0;top:50%;transform:translateY(-50%);z-index:2;height:24px;margin:0;padding:0 4px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-state-business-primary,#4f8cff);font:inherit;font-size:12px;font-weight:600;line-height:24px;cursor:pointer;white-space:nowrap}
      .ss-search-btn:hover{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4f8cff) 12%,transparent)}
      .ss-search-btn:active{opacity:.75}
      .ss-search-btn:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-alias-border-l3)}
      [class*="searchSlot"]:not([class*="searchSlotExpanded"]) .ss-search-btn{display:none}
      /* 0.2.7：加载进度条统一——搜索中 / 翻页加载 / 跳转定位共用同一条，固定贴在面板最上沿
         （搜索栏与面板之间那道缝的下缘，仿浏览器地址栏下的进度条），绝对定位不占布局。 */
      .ss-root.is-lane > .ss-lane-progress{position:absolute;left:0;right:0;top:0;z-index:6;height:2px;margin:0;padding:0;border-radius:0;pointer-events:none}
      .ss-official-warn{flex:none;margin:6px 10px 0;padding:7px 9px;border-radius:8px;
        background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.5);
        color:var(--dsw-alias-label-primary);font:var(--ss-f-xxs);line-height:1.45}
      .ss-official-warn b{font-weight:600}
    `

    /**
     * 注入样式：以 `data-plugin-css` 去重，重复 apply / 热重载不会叠第二份。
     * 返回本次新建的 <style>；已存在时返回 null（调用方据此决定是否在卸载时移除）。
     */
    function ensureCss() {
      if (typeof document === 'undefined' || !document.head) return null
      var selector = 'style[data-plugin-css=' + JSON.stringify(CSS_KEY) + ']'
      if (document.querySelector(selector)) return null
      var tag = document.createElement('style')
      tag.dataset.plugin = PLUGIN_ID
      tag.dataset.pluginCss = CSS_KEY
      tag.textContent = CSS
      document.head.appendChild(tag)
      return tag
    }

    // ── 小工具 ──────────────────────────────────────────────────────────────
    function numberOrNull(value) {
      return typeof value === 'number' && isFinite(value) ? value : null
    }
    function basenameOf(path) {
      if (typeof path !== 'string') return ''
      var trimmed = path.replace(/[\\/]+$/, '')
      var index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
      return index >= 0 ? trimmed.slice(index + 1) : trimmed
    }
    function escapeRegExp(text) {
      return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
    function sleep(ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms) })
    }
    function passThrough(snapshot) { return snapshot }
    /**
     * 槽位 standard props 里的 hook 在旧宿主/测试桩里可能不存在。用空 hook 兜底，
     * 保证 SearchBar 每次渲染调用的 hook 数量恒定（不要写 `cond ? props.useX() : null`）。
     */
    function useNoSessions() { return null }
    function useNoWorkspaces() { return null }
    function isAbortError(error) {
      if (!error) return false
      return error.name === 'AbortError' || error.code === 20 || error.code === 'ABORT_ERR'
    }
    function errorMessageOf(error) {
      if (error && typeof error.message === 'string' && error.message) return error.message
      return String(error || '')
    }

    /**
     * 把搜索片段转成「纯文本」再展示。
     *
     * 索引里的 snippet 直接来自消息原文：assistant 的 Markdown（**、`、#、|、链接）、
     * 工具输出里被 JSON 字符串化后残留的 `\n` `\"` 等，都会原样出现。用户需要看到
     * 干净的文字才能判断关键词是否命中，所以这里统一清洗：
     *   1) 还原 `\n` `\t` `\"` 等字面转义为真实字符/空白；
     *   2) 去掉代码围栏、行内反引号、表格分隔行、链接/图片语法、HTML 标签；
     *   3) 去掉行首标题/引用/列表标记与表格竖线；
     *   4) 去掉 `**` `__` `~~` 与成对的 `*强调*`、行内转义反斜杠；
     *   5) 去掉控制字符/零宽字符，把连续空白压成一个空格。
     *
     * 只做展示清洗，不改变搜索结果与高亮匹配的目标（高亮在清洗后的文本上做）。
     */
    function plainText(value) {
      var text = String(value === undefined || value === null ? '' : value)
      if (!text) return ''

      // 1) 字面转义 → 真实字符。先处理 \r\n，再处理其余单字符转义。
      text = text
        .replace(/\\r\\n/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\n')
        .replace(/\\t/g, ' ')
        .replace(/\\"/g, '"')
        .replace(/\\'/g, "'")
        .replace(/\\\\/g, '\\')

      // 2) 代码围栏整体丢弃（```…``` / ~~~…~~~），行内代码保留内容去掉反引号。
      text = text.replace(/```[\s\S]*?```/g, ' ')
      text = text.replace(/~~~[\s\S]*?~~~/g, ' ')
      text = text.replace(/`([^`\n]*)`/g, '$1')
      text = text.replace(/`+/g, '')

      // 3) 链接/图片语法只留可见文本（URL 里允许一层括号），HTML 标签丢弃；
      //    被片段截断的 [文本 也去掉方括号。
      text = text.replace(/!\[([^\]]*)\]\((?:[^()\s]|\([^()]*\))*\)/g, '$1')
      text = text.replace(/\[([^\]]+)\]\((?:[^()\s]|\([^()]*\))*\)/g, '$1')
      text = text.replace(/\[([^\[\]\n]{1,160})\](?!\()/g, '$1')
      text = text.replace(/<[^>\n]{0,200}>/g, ' ')
      text = text.replace(/[[\]]/g, ' ')

      // 4) 行首结构标记（此时真实换行还在，逐行处理才准确）。
      text = text.replace(/(^|\n)[ \t]{0,3}#{1,6}[ \t]+/g, '$1')
      text = text.replace(/(^|\n)[ \t]{0,3}>[ \t]?/g, '$1')
      text = text.replace(/(^|\n)[ \t]{0,3}(?:[-*+]|\d{1,3}[.)])[ \t]+/g, '$1')
      // 表格分隔行（| --- | :---: |）整行丢弃。
      text = text.replace(/(^|\n)[ \t]*\|?[ \t:|-]{4,}\|?[ \t]*(?=\n|$)/g, '$1')
      // 标题下划线 / 水平线整行丢弃。
      text = text.replace(/(^|\n)[ \t]*(?:={3,}|-{3,}|\*{3,}|_{3,})[ \t]*(?=\n|$)/g, '$1')
      // 片段从行中间开始时，行内标题标记（"... ## 1. xxx"）也去掉。
      text = text.replace(/(^|[\s(（，。；：！？、])(?:#{1,6}|>)[ \t]+/g, '$1')
      // 表格竖线与强调/删除线标记；JSON 花括号也属于噪声。
      text = text.replace(/\|/g, ' ')
      text = text.replace(/[{}]/g, ' ')
      text = text.replace(/\*\*|__|~~/g, '')
      // ASCII 双引号在 Markdown/JSON 原文里几乎都是语法噪声，换成空格避免粘词。
      text = text.replace(/"/g, ' ')
      // 成对的 *强调*：只去掉紧贴文字的单个 *。
      text = text.replace(/(^|[\s(（[【])\*([^\s*][^*\n]*?)\*(?=[\s)）\]】.,，。、；;:：!?！？]|$)/g, '$1$2')
      // 行内转义反斜杠（\* \_ \[ 等）。
      text = text.replace(/\\([\\`*_{}\[\]()#+\-.!>|~])/g, '$1')

      // 5) 控制字符、零宽字符、连续空白；收尾去掉残留的引号/竖线/星号等孤立符号。
      text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u200c\u200d\u2060\ufeff]/g, '')
      // 中文标点前不放空格（清洗过程中常留下 "加 。" 这种间隙）。
      text = text.replace(/[ \t]+([，。、；：！？）】」》”’])/g, '$1')
      // 去掉清洗后残留的 JSON 标点噪声："query : 插件"、"a , b"、"… - 列表项"、"3. 项"。
      text = text.replace(/[ \t]+:[ \t]*/g, ' ')
      text = text.replace(/[ \t]+,/g, ',')
      text = text.replace(/…[ \t]*[-*+][ \t]+/g, '… ')
      text = text.replace(/([。；：！？\s])\d{1,3}[.)][ \t]+/g, '$1')
      text = text.replace(/^[\s'"`|*_~#>\-]+/, '')
      text = text.replace(/[\s'"`|*_~#>\-]+$/, '')
      text = text.replace(/\s+/g, ' ').trim()
      return text
    }

    /**
     * 对 query 做不区分大小写的字面切分，最多 HIGHLIGHT_LIMIT 处，返回 React 子节点。
     * 多词查询（空白分隔，如「上下文 工程」）时按每个词分别高亮：服务端摘要按「所有词
     * 出现」选段，若客户端仍拿整串（含空格）去匹配，片段里通常一次也高亮不到。单 token
     * 保持原来的整串字面高亮，行为不变。
     */
    function highlightText(text, query) {
      var source = String(text === undefined || text === null ? '' : text)
      var needle = String(query === undefined || query === null ? '' : query).trim()
      if (!needle || !source) return source
      var parts = needle.split(/\s+/).filter(Boolean)
      var ranges = []
      if (parts.length <= 1) {
        var re
        try {
          re = new RegExp(escapeRegExp(needle), 'gi')
        } catch (e) {
          return source
        }
        var m1
        while (ranges.length < HIGHLIGHT_LIMIT && (m1 = re.exec(source)) !== null) {
          if (m1[0] === '') { re.lastIndex += 1; continue }
          ranges.push([m1.index, m1.index + m1[0].length])
        }
      } else {
        for (var p = 0; p < parts.length && ranges.length < HIGHLIGHT_LIMIT; p += 1) {
          var re2
          try {
            re2 = new RegExp(escapeRegExp(parts[p]), 'gi')
          } catch (e) {
            continue
          }
          var m2
          var guard = 0
          while (ranges.length < HIGHLIGHT_LIMIT && (m2 = re2.exec(source)) !== null) {
            if (m2[0] === '') { re2.lastIndex += 1; continue }
            ranges.push([m2.index, m2.index + m2[0].length])
            guard += 1
            if (guard > 200) break
          }
        }
      }
      if (!ranges.length) return source
      // 排序并合并重叠/相邻区间（避免嵌套 <mark> 或交叉区间）
      ranges.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1] })
      var merged = []
      for (var i = 0; i < ranges.length; i += 1) {
        var prev = merged[merged.length - 1]
        if (prev && ranges[i][0] <= prev[1]) {
          if (ranges[i][1] > prev[1]) prev[1] = ranges[i][1]
        } else {
          merged.push([ranges[i][0], ranges[i][1]])
        }
      }
      var nodes = []
      var last = 0
      for (var k = 0; k < merged.length; k += 1) {
        var from = merged[k][0]
        var to = merged[k][1]
        if (from > last) nodes.push(source.slice(last, from))
        nodes.push(h('mark', { key: 'mark' + k, className: 'ss-mark' }, source.slice(from, to)))
        last = to
      }
      if (last < source.length) nodes.push(source.slice(last))
      return nodes
    }

    /** 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前 / 日期。 */
    /**
     * 绝对时间显示：今天 → HH:mm；今年 → M月D日 HH:mm；更早 → YYYY年M月D日。
     * 同一轮多条命中时间本就接近，相对时间（「52 分钟前」）会让它们看起来一模一样。
     */
    function formatHitTime(ms) {
      var value = typeof ms === 'number' ? ms : Number(ms)
      if (!Number.isFinite(value) || value <= 0) return ''
      try {
        var date = new Date(value)
        var now = new Date()
        var hh = String(date.getHours()).padStart(2, '0')
        var mm = String(date.getMinutes()).padStart(2, '0')
        var sameDay = date.getFullYear() === now.getFullYear() &&
          date.getMonth() === now.getMonth() &&
          date.getDate() === now.getDate()
        if (sameDay) return hh + ':' + mm
        var monthDay = (date.getMonth() + 1) + '月' + date.getDate() + '日'
        if (date.getFullYear() === now.getFullYear()) return monthDay + ' ' + hh + ':' + mm
        return date.getFullYear() + '年' + monthDay
      } catch (e) {
        return ''
      }
    }

    function relativeTime(ms, t) {      var value = numberOrNull(ms)
      if (value === null || value <= 0) return ''
      var diff = Date.now() - value
      if (diff < 0) diff = 0
      var minutes = Math.floor(diff / 60000)
      if (minutes < 1) return t('time.justNow')
      if (minutes < 60) return t('time.minutesAgo', { n: minutes })
      var hours = Math.floor(minutes / 60)
      if (hours < 24) return t('time.hoursAgo', { n: hours })
      var days = Math.floor(hours / 24)
      if (days < 7) return t('time.daysAgo', { n: days })
      try {
        return new Date(value).toLocaleDateString()
      } catch (e) {
        return ''
      }
    }

    // ── 搜索历史（localStorage，失败静默） ──────────────────────────────────
    /** 历史按搜索维度分开存：「找会话」和「找原话」不是同一类词。 */
    function historyKey(mode) {
      return HISTORY_KEY + '.' + (mode === 'message' ? 'message' : 'session')
    }
    function loadHistory(mode) {
      try {
        if (typeof localStorage === 'undefined') return []
        var raw = localStorage.getItem(historyKey(mode === undefined ? state.mode : mode))
        if (!raw) return []
        var parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        var out = []
        for (var i = 0; i < parsed.length && out.length < HISTORY_STORE; i++) {
          var entry = parsed[i]
          if (typeof entry === 'string' && entry.trim()) out.push(entry.trim())
        }
        return out
      } catch (e) {
        return []
      }
    }
    function persistHistory(list) {
      try {
        if (typeof localStorage === 'undefined') return
        localStorage.setItem(historyKey(state.mode), JSON.stringify(list))
      } catch (e) {
        /* 隐私模式 / 配额满：历史只是锦上添花，静默失败 */
      }
    }


    /** 删单条历史词；删空了就顺手退出删除模式。 */
    function removeHistoryEntry(query) {
      var previous = state.history || []
      var next = []
      for (var i = 0; i < previous.length; i++) {
        if (previous[i] !== query) next.push(previous[i])
      }
      setState({
        history: next,
        historyDeleting: next.length > 0 ? state.historyDeleting : false,
      })
      persistHistory(next)
    }


    // ── 模块级 store ────────────────────────────────────────────────────────
    var EMPTY_ITEMS = []
    var EMPTY_MAP = {}
    var state = {
      query: '',
      committedQuery: '',
      status: 'idle', // idle | loading | done | error
      error: null,
      items: EMPTY_ITEMS,
      truncated: false,
      tookMs: 0,
      activeIndex: -1,
      // 0.2.7：跳转过的结果行（rowKey）保持选中样式，直到重新搜索/清空。
      selectedRowKey: null,
      open: false,
      jumping: false,
      // 运行时保护：检测到官方会话全文搜索结果树（说明内置 session-search-sqlite 仍启用）。
      officialSearchActive: false,
      expanded: EMPTY_MAP,
      expanding: EMPTY_MAP,
      cachedHits: EMPTY_MAP,
      page: 1,
      hitsLimit: 20,
      // 0.2.7：历史词与默认档位对齐——默认档是「聊天记录」，首屏历史就必须取 message 的，
      // 否则重启后页签显示「聊天记录」、下面列出的却是会话搜索的历史词（切一次页签才被纠正）。
      history: loadHistory('message'),
      // ── 空态（刚点开、还没搜）的两个开关，只影响空态渲染，关闭浮层时重置 ──
      // 删除模式：每个历史词右侧冒出一个 ×，点它删单个；再点垃圾桶退出。
      historyDeleting: false,
      // 展开更多：收起时只露 HISTORY_VISIBLE 条，点箭头展开全部。
      historyExpanded: false,
      includeTools: false,
      cwd: '',
      // 消息类型筛选：空数组 = 不限（四类全选）。非空时服务端会读正文精分
      // user / steering —— FTS 层这两类同为 user/message，分不开。
      kinds: [],
      // 会话范围：null = 全部会话；字符串 = 只看这一个会话。
      sessionScope: null,
      // 筛选项页签是单选的（全部 / 用户 / 助手 / 工具 / 系统注入），
      // 筛选面板负责时间与排序。
      filterOpen: false,
      // 结果分页：每页 10 条，底部页码条切换。比滚动加载更好判断「到头了没有」。
      page: 1,
      pageLoading: false,
      // 筛选默认值只初始化一次：范围=当前会话、工作区=该会话的 cwd。
      scopeInitialized: false,
      sort: 'relevance',
      // 时间档位：「有印象说明是近几天的事」——预设档位覆盖八成场景，
      // 日历只用于「我记得就是那一天」这种精确回忆。
      timePreset: 'all',
      since: null,
      until: null,
      // 搜索维度：'session' 只搜会话标题，'message' 搜消息正文。
      // 0.2.7：默认改为「聊天记录」——主要使用场景是搜正文，重启/首次打开都直接落在这里。
      mode: 'message',
      // 每次唤起自增，用来强制重算面板位置（切换会话后左栏会重排）。
      positionTick: 0,
    }
    var listeners = []
    // 上面 state 里补一个字段：搜索维度。
    var debounceTimer = null
    var inflight = null
    var searchToken = 0

    function getStoreSnapshot() { return state }
    function subscribeStore(listener) {
      listeners.push(listener)
      return function () {
        var index = listeners.indexOf(listener)
        if (index >= 0) listeners.splice(index, 1)
      }
    }
    function publishStore() {
      var snapshot = listeners.slice()
      for (var i = 0; i < snapshot.length; i++) {
        try { snapshot[i]() } catch (e) { /* 单个订阅者出错不影响其它 */ }
      }
    }
    /** 整体替换 state（保持引用变化，useSyncExternalStore 才能感知）。 */
    function setState(patch) {
      state = Object.assign({}, state, patch)
      publishStore()
    }

    /** 订阅整个 store；宿主 React 很新，但保留 useState 兜底。 */
    function useStore() {
      if (typeof React.useSyncExternalStore === 'function') {
        return React.useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot)
      }
      var pair = React.useState(getStoreSnapshot())
      React.useEffect(function () {
        return subscribeStore(function () { pair[1](getStoreSnapshot()) })
      }, [])
      return pair[0]
    }

    function pushHistory(query) {
      var value = String(query === undefined || query === null ? '' : query).trim()
      if (!value) return
      var previous = state.history || []
      var next = [value]
      for (var i = 0; i < previous.length && next.length < HISTORY_STORE; i++) {
        if (previous[i] !== value) next.push(previous[i])
      }
      setState({ history: next })
      persistHistory(next)
    }

    // ── 请求 ────────────────────────────────────────────────────────────────
    /** POST 一次接口；非 ok / 网络错误都转成 Error，交给调用方落状态。 */
    function callApi(body, signal) {
      return fetch(API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: signal,
      }).then(function (response) {
        return response.json().catch(function () { return null }).then(function (json) {
          return { response: response, json: json }
        })
      }).then(function (result) {
        var json = result.json
        if (!json || typeof json !== 'object') {
          throw new Error('HTTP ' + result.response.status)
        }
        if (json.ok !== true) {
          var error = json.error && typeof json.error === 'object' ? json.error : {}
          throw new Error(error.message || ('HTTP ' + result.response.status))
        }
        return json.data
      })
    }

    function normalizeHit(raw) {
      if (!raw || typeof raw !== 'object') return null
      return {
        seq: numberOrNull(raw.seq),
        turn: numberOrNull(raw.turn),
        eventType: typeof raw.eventType === 'string' ? raw.eventType : null,
        time: numberOrNull(raw.time),
        snippet: typeof raw.snippet === 'string' ? raw.snippet : '',
      }
    }

    function normalizeHits(raw) {
      var out = []
      if (!Array.isArray(raw)) return out
      for (var i = 0; i < raw.length; i++) {
        var hit = normalizeHit(raw[i])
        if (hit) out.push(hit)
      }
      return out
    }

    /** v2 search 的 item：title/turn 可能为 null，hits 只有一条 bestMatch。 */
    function normalizeItem(raw) {
      if (!raw || typeof raw !== 'object' || typeof raw.sessionId !== 'string' || !raw.sessionId) return null
      var hits = normalizeHits(raw.hits)
      if (!hits.length && typeof raw.snippet === 'string' && raw.snippet) {
        hits.push({
          seq: numberOrNull(raw.seq),
          turn: numberOrNull(raw.turn),
          eventType: typeof raw.eventType === 'string' ? raw.eventType : null,
          time: null,
          snippet: raw.snippet,
        })
      }
      var updatedAt = numberOrNull(raw.updatedAt)
      if (updatedAt === null) updatedAt = numberOrNull(raw.createdAt)
      return {
        sessionId: raw.sessionId,
        title: typeof raw.title === 'string' && raw.title ? raw.title : null,
        cwd: typeof raw.cwd === 'string' ? raw.cwd : null,
        createdAt: numberOrNull(raw.createdAt),
        updatedAt: updatedAt,
        turn: numberOrNull(raw.turn),
        seq: numberOrNull(raw.seq),
        eventType: typeof raw.eventType === 'string' ? raw.eventType : null,
        snippet: typeof raw.snippet === 'string' ? raw.snippet : '',
        matchCount: typeof raw.matchCount === 'number' ? raw.matchCount : hits.length,
        hasMoreHits: raw.hasMoreHits === true,
        hits: hits,
        source: 'body',
      }
    }

    /** 取消进行中的请求 + 防抖（不改变 status，调用方决定落点）。 */
    function cancelSearch() {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      searchToken += 1
      if (inflight) {
        try { inflight.abort() } catch (e) { /* 已经结束 */ }
        inflight = null
      }
    }

    /** 防抖排程；delay=0 表示立即（工具行/工作区变更）。 */
    function scheduleSearch(delay) {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      debounceTimer = setTimeout(function () {
        debounceTimer = null
        runSearch(state.query)
      }, typeof delay === 'number' ? delay : DEBOUNCE_MS)
    }

    /**
     * 快速首屏搜索：只打一次 `search`（Host 侧只做一次索引调用）。
     * loading 期间保留旧结果，避免整块骨架闪烁。
     */
    function runSearch(rawQuery) {
      var query = String(rawQuery === undefined || rawQuery === null ? '' : rawQuery).trim()
      if (!query) {
        cancelSearch()
        setState({
          committedQuery: '',
          status: 'idle',
          error: null,
          items: EMPTY_ITEMS,
          truncated: false,
          tookMs: 0,
          activeIndex: -1,
          selectedRowKey: null,
          expanded: EMPTY_MAP,
          expanding: EMPTY_MAP,
          cachedHits: EMPTY_MAP,
          page: 1,
          hitsLimit: 20,
        })
        return
      }

      if (inflight) {
        try { inflight.abort() } catch (e) { /* 已经结束 */ }
        inflight = null
      }
      var controller = typeof AbortController === 'function' ? new AbortController() : null
      inflight = controller
      var token = ++searchToken

      // 保留旧 items，仅更新“搜索中”状态；清掉与新 query 绑定的展开缓存。
      setState({
        status: 'loading',
        error: null,
        committedQuery: query,
        activeIndex: -1,
        selectedRowKey: null,
        expanded: EMPTY_MAP,
        expanding: EMPTY_MAP,
        cachedHits: EMPTY_MAP,
        open: true,
      })

      var body = { action: 'search', query: query, limit: 200, hitsLimit: state.hitsLimit || 20 }
      // 维度跟着页签走：会话标题只在本地过滤，正文才需要 FTS + 校验。
      body.mode = state.mode || 'session'
      // 工具类是否纳入：选「全部」或「工具」页签时都要带上，expand 接口按这个
      // 开关决定候选事件类型，不传会导致工具类结果展开时找不到上下文。
      if (state.kinds.length === 0 || state.kinds.indexOf('tool') >= 0) body.includeTools = true
      if (state.cwd) body.cwd = state.cwd
      if (state.kinds.length) body.kinds = state.kinds
      if (state.sessionScope) body.sessionId = state.sessionScope
      // 筛选（排序 / 消息时间）只对「聊天记录」档生效：会话档不发送这三个字段，
      // 会话档标题搜索保持原来的「最近活跃在前」、不做时间过滤。
      if (state.mode === 'message') {
        if (state.sort !== 'relevance') body.sort = state.sort
        if (state.since !== null) body.since = state.since
        if (state.until !== null) body.until = state.until
      }

      callApi(body, controller ? controller.signal : undefined).then(function (data) {
        if (token !== searchToken) return
        inflight = null
        var items = []
        if (data && Array.isArray(data.items)) {
          for (var i = 0; i < data.items.length; i++) {
            var item = normalizeItem(data.items[i])
            if (item) items.push(item)
          }
        }
        setState({
          status: 'done',
          error: null,
          items: items,
          truncated: Boolean(data && data.truncated),
        hasMoreHits: Boolean(data && data.hasMoreHits),
          tookMs: data && typeof data.tookMs === 'number' ? data.tookMs : 0,
          activeIndex: -1,
        })
        pushHistory(query)
      }).catch(function (error) {
        if (token !== searchToken) return
        if (isAbortError(error)) return
        inflight = null
        setState({
          status: 'error',
          error: errorMessageOf(error),
          activeIndex: -1,
        })
      })
    }

    // ── 输入 / 工具行动作 ───────────────────────────────────────────────────
    function resetToIdle(patch) {
      cancelSearch()
      setState(Object.assign({
        committedQuery: '',
        status: 'idle',
        error: null,
        items: EMPTY_ITEMS,
        truncated: false,
        tookMs: 0,
        activeIndex: -1,
        selectedRowKey: null,
        expanded: EMPTY_MAP,
        expanding: EMPTY_MAP,
        cachedHits: EMPTY_MAP,
        page: 1,
        hitsLimit: 20,
        historyDeleting: false,
      }, patch || {}))
    }

    /** 0.2.7：筛选归默认——搜索栏完全关闭后，下次打开不再沿用上次的排序 / 时间 / 类型筛选。 */
    function defaultFilters() {
      return {
        sort: 'relevance',
        timePreset: 'all',
        since: null,
        until: null,
        kinds: [],
        filterOpen: false,
      }
    }

    function openDropdown() {
      if (!state.open) setState({ open: true })
    }
    function closeDropdown() {
      if (!state.open) return
      // 空态的开关属于「这一次打开」，关掉就复位：下次点开是干净的收起态，
      // 不会一进来就是一排 ×。筛选同样属于「这一次搜索」，关掉即归默认。
      setState(Object.assign({
        open: false,
        historyDeleting: false,
        historyExpanded: false,
      }, defaultFilters()))
    }

    function updateQuery(value) {
      var text = String(value === undefined || value === null ? '' : value)
      if (!text.trim()) {
        resetToIdle({ query: text, open: true })
        return
      }
      // 0.2.6（方案 C）：输入只更新查询词，不自动搜索——两档都要按 Enter 才提交搜索。
      // （按 Enter 提交时再由 onInputKeyDown 把 page 重置为 1 并 scheduleSearch(0)。）
      setState({ query: text, open: true, filterOpen: false })
    }

    /**
     * 清空查询。清除按钮保留浮层（展示历史）；Escape 清空时保持关闭，
     * 这样第三次 Escape 才能继续 blur。
     */
    function clearQuery(keepOpen) {
      resetToIdle({ query: '', open: keepOpen !== false })
    }

    function setIncludeTools(next) {
      var value = Boolean(next)
      if (state.includeTools === value) return
      setState({ includeTools: value, open: true })
      if (state.query.trim()) scheduleSearch(0)
    }

    function setCwd(next) {
      var value = String(next === undefined || next === null ? '' : next)
      if (state.cwd === value) return
      setState({ cwd: value, open: true })
      if (state.query.trim()) scheduleSearch(0)
    }

    // 单选项页签：全部 / 用户 / 助手。
    // 不再有「思考」——思考内容不索引也不展示，只在正文和用户消息里搜。
    var ALL_KINDS = ['user', 'assistant']
    var KIND_TABS = ['all'].concat(ALL_KINDS)

    /** 切换「搜会话标题」还是「搜消息正文」；有查询时立刻重搜。 */
    function selectMode(mode) {
      if (MODE_TABS.indexOf(mode) < 0 || state.mode === mode) return
      setState({
        mode: mode,
        open: true,
        page: 1,
        items: EMPTY_ITEMS,
        truncated: false,
        // 两个维度各有一套历史词，切换时一起换掉。
        history: loadHistory(mode),
      })
      syncNativePlaceholder()
      if (state.query.trim()) runSearch(state.query)
    }

    /**
     * 页签切换时改写宿主原生输入框的 placeholder。
     *
     * 宿主的输入框是受控组件，但它的 `placeholder` prop 在重渲染之间不会变，
     * React 就不会回写这个 DOM 属性——所以外部改一次能稳住。
     * 不改的话，两个页签点来点去在视觉上几乎没区别。
     */
    var MODE_PLACEHOLDER = {
      zh: { session: '搜索会话名称', message: '搜索聊天记录' },
      en: { session: 'Search session names', message: 'Search chat logs' },
    }
    function syncNativePlaceholder() {
      if (typeof document === 'undefined') return
      var input = document.querySelector('[class*="searchSlot"] input')
      if (!input) return
      var lang = (document.documentElement && document.documentElement.lang) || ''
      var set = /^en/i.test(lang) ? MODE_PLACEHOLDER.en : MODE_PLACEHOLDER.zh
      var next = set[state.mode === 'message' ? 'message' : 'session']
      if (input.placeholder !== next) input.placeholder = next
    }

    /**
     * 把查询词写进宿主的原生输入框。
     *
     * 那是一个受控组件：直接 `input.value = x` 会被 React 的 state 覆盖回去。
     * 正确做法是拿到原生 value setter 写值，再派发一个冒泡的 input 事件，
     * 让 React 的 onChange 收到并更新宿主 state——输入框里才会真的显示这个词。
     */
    // 程序写回输入框时派发的 input 事件只给宿主 React 用（更新受控值）；
    // lane 自己的 onInput 必须忽略它——否则 bindSlot 改绑/写回的每一次都会被当作用户输入，
    // 触发 updateQuery → page=1、hitsLimit=20、重新搜索（表现为反复「确认搜索」、回到第一页、分页被重置）。
    var nativeQueryWriteDepth = 0
    // 跳转恢复窗口：宿主切会话时可能自己 dispatch 非受信任的 input（把查询清空），
    // 这段时间内忽略非受信任 input，只有真实键盘输入（isTrusted）才驱动 lane 的 updateQuery。
    var laneRestoreInputGuardUntil = 0
    var laneDiagCount = 160 // 诊断已收尾（2026-12-27）：临时 lane-* 日志停用；保留 laneDiag 调用点避免大改，后续清理时可一并移除
    function laneDiag(kind, extra) {
      if (laneDiagCount >= 160) return
      laneDiagCount += 1
      try {
        var payload = Object.assign({ action: 'debug', kind: 'lane-' + kind }, extra || {})
        Promise.resolve(callApi(payload)).catch(function () { /* ignore */ })
      } catch (e) { /* ignore */ }
    }
    function writeNativeQuery(value) {
      if (typeof document === 'undefined') return
      var input = document.querySelector('[class*="searchSlot"] input')
      if (!input) return
      var descriptor = window.HTMLInputElement
        ? Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')
        : null
      if (descriptor && typeof descriptor.set === 'function') descriptor.set.call(input, value)
      else input.value = value
      nativeQueryWriteDepth += 1
      try {
        input.dispatchEvent(new Event('input', { bubbles: true }))
      } finally {
        nativeQueryWriteDepth -= 1
      }
    }

    function selectKind(kind) {
      var next = kind === 'all' ? [] : [kind]
      if (next.length === state.kinds.length && next.every(function (item, index) { return item === state.kinds[index] })) return
      setState({ kinds: next, open: true })
      if (state.query.trim()) scheduleSearch(0)
    }

    function isKindOn(kind) {
      if (kind === 'all') return state.kinds.length === 0
      return state.kinds.length === 1 && state.kinds[0] === kind
    }

    function selectAllKinds() {
      selectKind('all')
    }

    function setSort(next) {
      var value = next === 'newest' || next === 'oldest' ? next : 'relevance'
      if (state.sort === value) return
      setState({ sort: value, open: true })
      if (state.query.trim()) scheduleSearch(0)
    }

    function setTimeRange(nextSince, nextUntil) {
      if (state.since === nextSince && state.until === nextUntil) return
      setState({ since: nextSince, until: nextUntil, open: true })
      if (state.query.trim()) scheduleSearch(0)
    }

    // 时间档位：离散选项，不用滑动条。用户的原话是「有印象说明是近几天发生的事」，
    // 所以默认给「近一天 / 近一周 / 近半年」，精确到某天再用日历。
    var DAY_MS = 24 * 60 * 60 * 1000
    var TIME_PRESETS = [
      { id: 'all', labelKey: 'time.all', days: null },
      { id: 'day', labelKey: 'time.day', days: 1 },
      { id: 'week', labelKey: 'time.week', days: 7 },
      { id: 'halfYear', labelKey: 'time.halfYear', days: 180 },
    ]
    var SORT_OPTIONS = [
      { id: 'relevance', labelKey: 'sort.relevance' },
      { id: 'newest', labelKey: 'sort.newest' },
      { id: 'oldest', labelKey: 'sort.oldest' },
    ]

    function setTimePreset(presetId) {
      var preset = null
      for (var i = 0; i < TIME_PRESETS.length; i++) {
        if (TIME_PRESETS[i].id === presetId) { preset = TIME_PRESETS[i]; break }
      }
      if (preset === null) return
      // 「今天 / 近一周 / 近半年」= 以今天为终点的自然日窗口（本地时区）：
      // 起点取「今天 00:00 往前推 (days-1) 天」，终点取「今天 23:59:59.999」。
      // 不再用 Date.now()-days*24h 的滚动窗口：那样「今天」其实是最近 24 小时，
      // 且 until 恒为 null（「至」后面的日期框永远空着）。
      var todayStart = dayBoundary(epochToDayText(Date.now()), false)
      var todayEnd = dayBoundary(epochToDayText(Date.now()), true)
      var since = null
      var until = null
      if (preset.days !== null) {
        since = todayStart !== null ? todayStart - (preset.days - 1) * DAY_MS : Date.now() - preset.days * DAY_MS
        until = todayEnd !== null ? todayEnd : Date.now()
      }
      // 同一预设再点一次也按当前日期重算（跨过午夜后「今天」才会变）
      setState({ timePreset: presetId, since: since, until: until, open: true })
      if (state.query.trim()) scheduleSearch(0)
    }

    // 日期字符串（YYYY-MM-DD）→ 当天本地 00:00 / 23:59:59.999 的时间戳。
    // 用本地时区而不是 UTC：用户说的「12月1日」就是他感知的那一天。
    function dayBoundary(text, endOfDay) {
      if (typeof text !== 'string') return null
      var parts = text.split('-')
      if (parts.length !== 3) return null
      var year = Number(parts[0])
      var month = Number(parts[1])
      var day = Number(parts[2])
      if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
      var stamp = endOfDay
        ? new Date(year, month - 1, day, 23, 59, 59, 999).getTime()
        : new Date(year, month - 1, day, 0, 0, 0, 0).getTime()
      return Number.isFinite(stamp) ? stamp : null
    }

    function epochToDayText(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return ''
      var date = new Date(value)
      var month = String(date.getMonth() + 1).padStart(2, '0')
      var day = String(date.getDate()).padStart(2, '0')
      return date.getFullYear() + '-' + month + '-' + day
    }

    function setCustomDate(edge, text) {
      var stamp = dayBoundary(text, edge === 'until')
      var since = edge === 'since' ? stamp : state.since
      var until = edge === 'until' ? stamp : state.until
      // 起止填成同一天，等价于「就搜这一天」；起晚于止时以起点为准，避免空结果陷阱。
      if (since !== null && until !== null && since > until) {
        if (edge === 'since') until = since + DAY_MS - 1
        else since = until - DAY_MS + 1
      }
      setState({ timePreset: 'custom', since: since, until: until, open: true })
      if (state.query.trim()) scheduleSearch(0)
    }

    function setSessionScope(next) {
      var value = typeof next === 'string' && next !== '' ? next : null
      if (state.sessionScope === value) return
      setState({ sessionScope: value, open: true })
      if (state.query.trim()) scheduleSearch(0)
    }

    /** 切换结果页。数据都在内存里，这里只做切片 + 一次很短的加载态反馈。 */
    function goPage(next, total) {
      var totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
      var target = Math.max(1, Math.min(next, totalPages))
      if (target === state.page) return
      setState({ page: target, pageLoading: true })
      setTimeout(function () {
        if (state.page === target) setState({ pageLoading: false })
      }, 80)
      try {
        var scroller = document.querySelector('.ss-drop-scroll')
        if (scroller) scroller.scrollTop = 0
      } catch (e) {
        /* 忽略 */
      }
    }

    function toggleExpanded(sessionId) {
      if (!sessionId) return
      var next = Object.assign({}, state.expanded)
      if (next[sessionId]) delete next[sessionId]
      else next[sessionId] = true
      setState({ expanded: next })
    }

    function searchFromHistory(query) {
      var value = String(query === undefined || query === null ? '' : query)
      if (!value.trim()) return
      // 和输入框改词保持一致：新一次搜索要把筛选面板收起来，否则上一步
      // 展开的面板会跟着粘到这一次结果上。
      setState({ query: value, open: true, filterOpen: false, page: 1, hitsLimit: 20 })
      // 点了历史词，输入框里也要跟着显示——否则用户看不出「现在搜的是什么」。
      writeNativeQuery(value)
      runSearch(value)
    }

    function retrySearch() {
      runSearch(state.committedQuery || state.query)
    }

    /**
     * 按需展开某会话的多命中：首次调 `expand` 后写入 cachedHits 并自动展开；
     * 同一 query 再次点击只切换展开/收起，不再请求。
     * 并发安全：按 sessionId 的 expanding 标记去重，响应只校验「搜索是否已换代」，
     * 不共享全局 token（否则展开 A 后立刻展开 B 会把 A 的响应丢掉并卡住 spinner）。
     */
    function expandSession(item) {
      if (!item || !item.sessionId) return
      var sessionId = item.sessionId
      var query = state.committedQuery
      if (!query) return
      var cached = state.cachedHits[sessionId]
      if (cached && cached.query === query) {
        toggleExpanded(sessionId)
        return
      }
      if (state.expanding[sessionId]) return
      var searchAtStart = searchToken
      var expanding = Object.assign({}, state.expanding)
      expanding[sessionId] = true
      setState({ expanding: expanding })

      var body = { action: 'expand', sessionId: sessionId, query: query }
      if (typeof item.seq === 'number' && isFinite(item.seq) && item.seq >= 0) body.seq = item.seq
      // 工具类是否纳入：选「全部」或「工具」页签时都要带上，expand 接口按这个
      // 开关决定候选事件类型，不传会导致工具类结果展开时找不到上下文。
      if (state.kinds.length === 0 || state.kinds.indexOf('tool') >= 0) body.includeTools = true

      callApi(body).then(function (data) {
        if (searchAtStart !== searchToken) return // 新搜索已重置 expanding
        var hits = normalizeHits(data && data.hits)
        var nextCached = Object.assign({}, state.cachedHits)
        nextCached[sessionId] = {
          query: query,
          title: data && typeof data.title === 'string' ? data.title : null,
          updatedAt: data ? numberOrNull(data.updatedAt) : null,
          hits: hits,
          matchCount: data && typeof data.matchCount === 'number' ? data.matchCount : hits.length,
          hasMoreHits: Boolean(data && data.hasMoreHits),
        }
        var nextExpanding = Object.assign({}, state.expanding)
        delete nextExpanding[sessionId]
        var nextExpanded = Object.assign({}, state.expanded)
        nextExpanded[sessionId] = true
        setState({
          cachedHits: nextCached,
          expanding: nextExpanding,
          expanded: nextExpanded,
        })
      }).catch(function (error) {
        if (searchAtStart !== searchToken) return
        var nextExpanding = Object.assign({}, state.expanding)
        delete nextExpanding[sessionId]
        setState({ expanding: nextExpanding })
        if (isAbortError(error)) return
        toast(errorMessageOf(error))
      })
    }

    // ── toast store（shell.overlay） ────────────────────────────────────────
    var toastItem = null
    var toastListeners = []
    var toastTimer = null
    var toastSeq = 0

    function getToastSnapshot() { return toastItem }
    function subscribeToast(listener) {
      toastListeners.push(listener)
      return function () {
        var index = toastListeners.indexOf(listener)
        if (index >= 0) toastListeners.splice(index, 1)
      }
    }
    function publishToast() {
      var snapshot = toastListeners.slice()
      for (var i = 0; i < snapshot.length; i++) {
        try { snapshot[i]() } catch (e) { /* 忽略 */ }
      }
    }
    /** 显示一条 3.2s 的 toast；新 toast 覆盖旧内容并重置计时器。 */
    function toast(text) {
      var value = String(text === undefined || text === null ? '' : text)
      if (!value) return
      toastItem = { id: ++toastSeq, text: value }
      publishToast()
      if (toastTimer !== null) clearTimeout(toastTimer)
      toastTimer = setTimeout(function () {
        toastTimer = null
        toastItem = null
        publishToast()
      }, TOAST_MS)
    }
    function clearToast() {
      if (toastTimer !== null) {
        clearTimeout(toastTimer)
        toastTimer = null
      }
      if (toastItem) {
        toastItem = null
        publishToast()
      }
    }
    function useToast() {
      if (typeof React.useSyncExternalStore === 'function') {
        return React.useSyncExternalStore(subscribeToast, getToastSnapshot, getToastSnapshot)
      }
      var pair = React.useState(getToastSnapshot())
      React.useEffect(function () {
        return subscribeToast(function () { pair[1](getToastSnapshot()) })
      }, [])
      return pair[0]
    }

    // ── 跳转与定位 ──────────────────────────────────────────────────────────
    var appCtx = null
    var jumpToken = 0
    // LANE_MODE 下 0.4 切会话会重建左栏 DOM（换新的 [class*="searchSlot"] 元素）。
    // effect 里把 bindSlot 挂到这里；跳转后多次尝试改绑新槽位并保留当前查询/结果。
    var rebindLaneSlot = null
    // 跳转后 guard 期结束时的复查：新槽位最终仍未展开才清空（避免切会话过渡期被误判为收起）。
    var recheckLaneClosedAfterJump = null
    var laneJumpGuardUntil = 0
    // 跳转前保存的 lane 快照：若宿主在切会话时把搜索框收起/清空，guard 结束后用它恢复面板（并主动重新展开）。
    var laneJumpRestore = null
    var laneJumpRestorePending = false
    function scheduleLaneRebind() {
      var delays = [0, 80, 200, 450, 900, 1600, 2600, 3800, 5200, 6500]
      for (var i = 0; i < delays.length; i += 1) {
        ;(function (delay) {
          setTimeout(function () {
            if (typeof rebindLaneSlot === 'function') {
              try { rebindLaneSlot() } catch (e) { /* 下个时间点再试 */ }
            }
            if (delay >= 5200 && typeof recheckLaneClosedAfterJump === 'function') {
              try { recheckLaneClosedAfterJump() } catch (e) { /* ignore */ }
            }
          }, delay)
        })(delays[i])
      }
    }

    /**
     * 点击结果：先关浮层、打开会话。turn 已知（展开命中）直接定位；
     * turn 未知（首屏卡片）先 POST locate 解析，2s 超时则只打开不定位。
     */
    function openHit(item, hit) {
      if (!item || !item.sessionId) return
      // 0.2.7：点中的那条结果保持「被选中」样式（写在 laneJumpRestore 快照之前，快照会带上它）。
      setState({ selectedRowKey: item.rowKey || item.sessionId })
      var uiWorkspace = appCtx && typeof appCtx.get === 'function' ? appCtx.get('uiWorkspace') : undefined
      // 左栏模式下面板就是左栏的一部分，跳转后继续留着，只用 × 关闭。
      if (!LANE_MODE) closeDropdown()
      if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') {
        toast(translate('toast.openFailed'))
        return
      }
      var sessionId = item.sessionId
      var seq = hit ? hit.seq : item.seq
      var turn = hit ? hit.turn : item.turn
      // 用清洗后的片段作为「在目标轮次里找到具体消息行」的线索：
      // 只滚到 turn 容器的话，超长 turn（几十条消息）会停在中间而不是命中处。
      var hint = plainText(hit ? hit.snippet : item.snippet)
      var query = state.committedQuery || state.query || ''
      try {
        uiWorkspace.openSession(sessionId)
      } catch (e) {
        toast(translate('toast.openFailed'))
        return
      }
      var token = ++jumpToken
      if (LANE_MODE) {
        // 切会话后宿主会重建左栏：面板要跟着新槽位继续开，不能因旧槽位消失/抖动被关掉，
        // 否则下方的官方搜索结果会露出来。
        laneJumpGuardUntil = Date.now() + 4500
        laneJumpRestore = Object.assign({}, state)
        laneJumpRestorePending = true
        laneRestoreInputGuardUntil = Date.now() + 8000
        laneDiag('jump', { seq: seq === null || seq === undefined ? -1 : seq, q: state.query, committed: !!state.committedQuery, items: (state.items || []).length, page: state.page })
        scheduleLaneRebind()
      }
      if (seq === null || seq === undefined) return // 标题匹配：只打开
      // 0.2.7：跳转等待提示——openSession + resolveTurn + locate 轮询期间（最多约 9s）界面
      // 没有任何反馈，用户分不清「正在跳」还是「跳不动」。期间在面板顶部显示「正在跳转…」，
      // 等 locate 结束（定位成功 / 超时 / 被新的跳转取代）后清掉。
      setState({ jumping: true })
      // 统一走一次 locate：不只用它拿 turn，也拿 peerIndex（该轮里第几条消息）。
      // DOM 只有 data-chat-turn，没有消息级锚点，靠这个序号才能在轮内区分。
      resolveTurn(sessionId, seq).then(function (resolved) {
        if (token !== jumpToken) return
        if (resolved === null || resolved === undefined) return // 超时/失败：只打开
        return locate(sessionId, seq, resolved.turn, token, hint, query, resolved.peerIndex, resolved.msgKind, resolved.msgStep)
      }).catch(function () { /* 只打开 */ }).then(function () {
        if (token === jumpToken) setState({ jumping: false })
      })
    }

    /** `action:'locate'`：把命中 seq 解析成 turn；失败或超时返回 null。 */
    async function resolveTurn(sessionId, seq) {
      var controller = typeof AbortController === 'function' ? new AbortController() : null
      var timer = setTimeout(function () {
        if (controller) {
          try { controller.abort() } catch (e) { /* 已结束 */ }
        }
      }, LOCATE_API_TIMEOUT_MS)
      try {
        var data = await callApi(
          { action: 'locate', sessionId: sessionId, seq: seq },
          controller ? controller.signal : undefined,
        )
        if (!data || typeof data.turn !== 'number') return null
        // peerIndex：该条消息在同一轮里是第几条（0 起）。
        // msgKind / msgStep：用于拼出 DSH 的节点 key（助手是 `assistant-step<turn>:<step>`）。
        return {
          turn: data.turn,
          peerIndex: typeof data.peerIndex === 'number' && data.peerIndex >= 0 ? data.peerIndex : null,
          msgKind: typeof data.msgKind === 'string' ? data.msgKind : null,
          msgStep: typeof data.msgStep === 'number' && data.msgStep >= 0 ? data.msgStep : null,
        }
      } catch (e) {
        return null
      } finally {
        clearTimeout(timer)
      }
    }

    /** 轮询目标轮次；超过 9s 放弃并 toast，不阻断打开会话。 */
    async function locate(sessionId, seq, turn, token, hint, query, peerIndex, msgKind, msgStep) {
      var deadline = Date.now() + LOCATE_TIMEOUT_MS
      var attempts = 0
      var kicked = false
      var expandTried = false
      var expandAt = 0
      var scrollRetries = 0
      // 先主动把宿主加载到 seq 所在页，再开始轮询。
      // 之前要等到第 4 次轮询（约 1 秒后）才 kick，如果目标消息不在首屏，
      // 前面的轮询都在同一个「没加载」的 DOM 上跑，行集合一直是同一批，
      // 表现就是「跳转位置固定」。
      if (seq !== null && seq !== undefined) {
        kicked = true
        kickLoadThrough(sessionId, seq)
      }
      while (Date.now() < deadline && token === jumpToken) {
        // 首选：按 seq 直接命中聊天节点（data-chat-node-key 里含 seq 时成立）。
        // 这是唯一能精确区分「同一轮内多条消息」的办法——peerIndex 是事件级的，
        // 而 DSH 会把同轮多条助手消息合并进一个气泡，两者数量对不上。
        var exactRow = flowRowBySeq(sessionId, turn, seq, msgKind, msgStep)
        if (exactRow) {
          var exactRect = exactRow.getBoundingClientRect()
          if (exactRect.height === 0) {
            // 折叠态：一轮里非最后一步默认收起，节点存在但没有尺寸，
            // 滚它等于没滚。点一下折叠头把它展开，然后重新轮询。
            // 只点一次——重复点会把它又收起来。
            if (!expandTried) {
              expandTried = true
              expandCollapsedStep(exactRow)
            }
            attempts += 1
            await sleep(LOCATE_POLL_MS)
            continue
          }
          var revealed = revealInFlow(exactRow, hint, query)
          var targetNode = exactRow
          // 折叠的步骤节点（非最后一步）高度不是 0，而是折叠条自身的高度（实测 27px）：
          // 里面只有折叠头、没有正文，revealInFlow 找不到查询词 → 之前直接 revealRow 就返回，
          // 用户看到的是一条 27px 的折叠条（插话/多步轮次即触发，例如第 150 轮）。
          // 找不到词且尚未展开过 → 点开折叠头，等一帧重新轮询，展开后再按词定位。
          if (!revealed) {
            if (!expandTried) {
              expandTried = true
              expandAt = Date.now()
              // 先把节点滚进视口——真实用户也是看到折叠条才点它；屏外坐标派发的事件可能不被组件接受。
              scrollNodeToView(exactRow, sessionId)
              await sleep(160)
              expandCollapsedStep(exactRow)
              attempts += 1
              await sleep(LOCATE_POLL_MS)
              continue
            }
            // 展开是异步的（React 重渲染 + 折叠高度动画）：给它最多 2s 的宽限期，期间继续轮询，
            // 直到高度变大/找到词；超时仍不行才退回 revealRow。
            if (Date.now() - expandAt < 2000) {
              attempts += 1
              await sleep(LOCATE_POLL_MS)
              continue
            }
          }
          // 0.2.7：命中的步骤是折叠的思考步骤时，展开后它自己仍不含命中词——词在**同轮其它
          // 步骤/最终回答**里（第 150 轮就是这种）。在本轮可见节点里找含词的位置，滚到那里并高亮。
          if (!revealed) {
            var turnHit = findTurnTextRange(sessionId, turn, hint, query)
            if (turnHit) {
              revealTextRange(turnHit.range, turnHit.node)
              revealed = true
              targetNode = turnHit.node
            }
          }
          // 0.2.7：禁用会被宿主拉回的 scrollIntoView 作为主路径，改用受控滚动：
          // 先派发 wheel 意图让宿主退出「跟尾」，再直接设 chat 滚动容器的 scrollTop。
          if (!inViewport(targetNode)) scrollNodeToView(targetNode, sessionId)
          // 滚动后检查是否真进了视口——没进就等一帧重新取节点（flowRowBySeq）再滚一次，最多 40 次。
          if (!inViewport(targetNode)) {
            if (scrollRetries < 40) {
              scrollRetries += 1
              attempts += 1
              await sleep(180)
              continue
            }
          } else if (!revealed) {
            flashElement(exactRow)
          }
          return
        }
        var rows = turnRows(sessionId, turn)
        if (rows.length > 0) {
          // 先尝试滚到「真正包含命中文字」的文本节点并选中它；
          // 找不到再退回最小的匹配行 / 轮次容器。
          if (!revealMatch(rows, hint, query, peerIndex, sessionId)) scrollNodeToView(rows[0], sessionId)
          return
        }
        attempts += 1
        // 目标轮不在已渲染范围内时，周期性请求宿主加载到该 seq 所在页。
        // 只 kick 一次往往不够：虚拟滚动会分页加载，一次请求未必把目标页拉进来。
        if (seq !== null && seq !== undefined && attempts % 3 === 0) {
          kickLoadThrough(sessionId, seq)
        }
        await sleep(LOCATE_POLL_MS)
      }
      if (token !== jumpToken) return
      toast(translate('toast.locateTimeout', { n: turn }))
    }

    /** 尽力让宿主加载到 seq 所在页；失败静默，不影响轮询。 */
    function kickLoadThrough(sessionId, seq) {
      try {
        var sessions = appCtx && typeof appCtx.get === 'function' ? appCtx.get('sessions') : undefined
        if (!sessions) return
        // DSH 0.4：chat 包直接取 ctx.sessions.binding(sessionId).session.loadThrough(seq)。
        // 旧入口 sessions.using(..., { source: 'controllerOperation' }) 在 0.4 里可能被拒，
        // 静默失败 → 目标轮次若不在已渲染范围就永远等不到（9s 后 toast「定位超时」）。
        if (typeof sessions.binding === 'function') {
          var binding = sessions.binding(sessionId)
          var live = binding && binding.session
          if (live && typeof live.loadThrough === 'function') {
            Promise.resolve(live.loadThrough(seq)).catch(function () { /* 定位是增强项 */ })
            return
          }
        }
        if (typeof sessions.using !== 'function') return
        Promise.resolve(sessions.using(sessionId, { source: 'controllerOperation' }, function (ref) {
          return ref.binding.session.loadThrough(seq)
        })).catch(function () { /* 定位是增强项 */ })
      } catch (e) {
        /* 服务拒绝/不存在：继续轮询 */
      }
    }

    /** 当前会话的对话区容器；找不到返回 null（避免跨会话误命中）。 */
    function findSessionScope(sessionId) {
      if (typeof document === 'undefined') return null
      var scopes = document.querySelectorAll('[data-conversation-session]')
      for (var i = 0; i < scopes.length; i++) {
        var candidate = scopes[i]
        if (candidate && candidate.getAttribute('data-conversation-session') === sessionId) return candidate
      }
      return null
    }

    /**
     * 找到目标轮次下所有「可见」的 chat 行。
     *
     * 同一个 turn 号会出现在多个行上：轮次容器、分组头、以及每条消息/步骤行。
     * 所以返回数组而不是单行，由调用方按片段挑最具体的一条。
     */
    function turnRows(sessionId, turn) {
      var scope = findSessionScope(sessionId)
      if (!scope) return []
      var candidates = scope.querySelectorAll('[data-chat-turn]')
      var out = []
      for (var i = 0; i < candidates.length; i++) {
        var node = candidates[i]
        if (typeof HTMLElement !== 'undefined' && !(node instanceof HTMLElement)) continue
        if (Number(node.getAttribute('data-chat-turn')) !== turn) continue
        if (node.closest('[hidden]')) continue
        if (node.getClientRects().length === 0) continue
        out.push(node)
      }
      return out
    }

    /**
     * 该轮里的「消息行」。
     *
     * DSH 的聊天流把每条消息渲染成带 `data-chat-flow-kind` 的行
     * （user / steering / assistant-step / tool-call / context / turn-tail），
     * 这才是消息级锚点——`data-chat-turn` 只是轮次容器，同轮的所有消息都在它下面。
     * 借鉴 dsh-outline 的 dom-anchor：它正是用这个属性把大纲项定位到具体气泡。
     *
     * 返回顺序 = DOM 顺序 = 消息顺序，可直接按 peerIndex 取第几条。
     */
    function flowRowsInTurn(sessionId, turn) {
      var scope = findSessionScope(sessionId)
      if (!scope) return []
      // 用 data-chat-node-key 而不是 kind 白名单：DSH 渲染每个聊天节点时都会写
      // data-chat-node-key={node.key}，范围最全（不含白名单可能漏掉的 kind）。
      var selector = '[data-chat-node-key]'
      var collected = []
      var tagged = scope.querySelectorAll('[data-chat-turn="' + turn + '"]')
      for (var i = 0; i < tagged.length; i += 1) {
        var node = tagged[i]
        if (typeof HTMLElement !== 'undefined' && !(node instanceof HTMLElement)) continue
        if (node.closest('[hidden]')) continue
        if (node.getClientRects().length === 0) continue
        // data-chat-turn 很可能就落在节点自身，querySelectorAll 查不到自己。
        if (typeof node.matches === 'function' && node.matches(selector)) {
          if (collected.indexOf(node) < 0) collected.push(node)
          continue
        }
        var inner = node.querySelectorAll(selector)
        for (var j = 0; j < inner.length; j += 1) {
          if (inner[j].closest('[hidden]')) continue
          if (inner[j].getClientRects().length === 0) continue
          if (collected.indexOf(inner[j]) < 0) collected.push(inner[j])
        }
      }
      return collected
    }

    /**
     * 按事件 seq 找对应的聊天节点。
     *
     * DSH 的节点带 `data-chat-node-key`，值来自宿主内部的 node.key。如果 key 里
     * 含 seq（形如 `28300` / `msg:28300` / `28300:2`），就能直接精确命中某一条消息，
     * 彻底绕开「事件数与气泡数不一致」的问题。匹配用数字边界，避免 2829 命中 28293。
     */
    function flowRowBySeq(sessionId, turn, seq, msgKind, msgStep) {
      var scope = findSessionScope(sessionId)
      if (!scope) return null

      // 助手消息：DSH 的节点 key 是 `14:assistant-step<turn>:<step>`（实测格式，
      // 前缀 `14:` 是 kind 字符串长度）。拿到 turn + step 就能直接精确命中，
      // 这是唯一能把「同一轮内多条助手消息」区分开的锚点。
      if (msgKind === 'assistant' && typeof msgStep === 'number' && msgStep >= 0) {
        // step 的起始值未确证（事件里的 step 可能是 0 起，DOM 里实测是 1 起），
        // 两个都试一遍。
        var stepCandidates = [msgStep, msgStep + 1]
        for (var sc = 0; sc < stepCandidates.length; sc += 1) {
          var exactKey = '14:assistant-step' + turn + ':' + stepCandidates[sc]
          var sameKeyNodes = scope.querySelectorAll('[data-chat-node-key="' + exactKey + '"]')
          var collapsed = null
          // 同一个 key 可能出现多次（折叠态 + 展开态）。必须挑有实际尺寸的那个：
          // 一轮里非最后一步默认是折叠的，rectHeight 为 0，滚它等于没滚。
          for (var mi = 0; mi < sameKeyNodes.length; mi += 1) {
            var nodeRect = sameKeyNodes[mi].getBoundingClientRect()
            if (nodeRect.height > 0 && nodeRect.width > 0) return sameKeyNodes[mi]
            if (collapsed === null) collapsed = sameKeyNodes[mi]
          }
          // 全都被折叠时返回它本身，交给上层尝试展开/兜底。
          if (collapsed !== null) return collapsed
        }
      }

      // 用户消息：key 是 `13:input-message<uuid>`，uuid 只有前端知道，无法从 seq 构造。
      // 但每轮只有一条用户消息，取该轮第一个 user 行即可。
      if (msgKind === 'user') {
        var rows = flowRowsInTurn(sessionId, turn)
        for (var i = 0; i < rows.length; i += 1) {
          var kind = rows[i].getAttribute('data-chat-flow-kind')
          if (kind === 'user' || kind === 'steering') return rows[i]
        }
      }
      return null
    }

    /** 归一化用于文字比对：小写、折叠空白。 */
    function normalizeForMatch(text) {
      return String(text === undefined || text === null ? '' : text)
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim()
    }

    /**
     * 从清洗后的片段里取几段「足够长、可辨认」的文字，用于在 DOM 里找到命中的消息行。
     * 优先取 query 前后各 24 字符的窗口；其次取片段首/中段。
     */
    function hintFragments(hint, query) {
      var text = String(hint === undefined || hint === null ? '' : hint)
        .replace(/^[…\s]+/, '')
        .replace(/[…\s]+$/, '')
      var fragments = []
      var needle = String(query === undefined || query === null ? '' : query).trim().toLowerCase()
      if (needle) {
        var at = text.toLowerCase().indexOf(needle)
        if (at >= 0) {
          // 围绕 query 开几个相互重叠的窗口：片段与原文之间常夹着 Markdown/换行，
          // 多个窗口能提高在宿主渲染文本里命中的概率。
          var offsets = [-28, -14, 0, 14]
          for (var w = 0; w < offsets.length; w += 1) {
            var left = Math.max(0, at + offsets[w])
            var right = Math.min(text.length, at + offsets[w] + 28 + needle.length)
            if (right - left >= 10) fragments.push(text.slice(left, right))
          }
        }
      }
      if (text.length >= 12) {
        fragments.push(text.slice(0, 36))
        var mid = Math.floor((text.length - 36) / 2)
        if (mid > 0) fragments.push(text.slice(mid, mid + 36))
      }
      var seen = {}
      var out = []
      for (var i = 0; i < fragments.length; i++) {
        var value = normalizeForMatch(fragments[i])
        // 至少要有 6 个非空白字符，避免用标点/短词误命中别的行。
        if (value.replace(/\s+/g, '').length < 6) continue
        if (seen[value]) continue
        seen[value] = true
        out.push(value)
      }
      return out
    }

    /**
     * 在同一个 turn 的多行里，挑选「文字包含命中片段且自身最短」的那一行。
     * 自身越短说明越具体（消息行 vs 包含它的轮次容器/分组头）。
     */
    function matchRowByHint(rows, hint, query) {
      var fragments = hintFragments(hint, query)
      if (!fragments.length) return null
      var best = null
      var bestLength = Infinity
      for (var i = 0; i < rows.length; i++) {
        var node = rows[i]
        var text = normalizeForMatch(node.textContent)
        if (!text || text.length >= bestLength) continue
        for (var f = 0; f < fragments.length; f++) {
          if (text.indexOf(fragments[f]) < 0) continue
          best = node
          bestLength = text.length
          break
        }
      }
      return best
    }

    /** 给任意元素加 2.4s 的描边高亮，之后还原原样式，不改 DOM 结构。 */
    function flashElement(node) {
      if (!node || !node.style) return
      var previous = {
        outline: node.style.outline,
        outlineOffset: node.style.outlineOffset,
        borderRadius: node.style.borderRadius,
        transition: node.style.transition,
        backgroundColor: node.style.backgroundColor,
      }
      node.style.transition = 'outline-color .2s ease, background-color .2s ease'
      node.style.outline = '2px solid var(--dsw-alias-state-business-primary)'
      node.style.outlineOffset = '4px'
      node.style.borderRadius = '10px'
      node.style.backgroundColor = 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent)'
      setTimeout(function () {
        node.style.outline = previous.outline
        node.style.outlineOffset = previous.outlineOffset
        node.style.borderRadius = previous.borderRadius
        node.style.transition = previous.transition
        node.style.backgroundColor = previous.backgroundColor
      }, HIGHLIGHT_MS)
    }

    /** 兜底：滚到某一行并描边。 */
    function revealRow(node) {
      try {
        node.scrollIntoView({ block: 'center', behavior: 'auto' })
      } catch (e) {
        if (typeof node.scrollIntoView === 'function') node.scrollIntoView()
      }
      flashElement(node)
    }

    /** 0.2.7：当前会话聊天区的滚动容器（[data-conversation-scroll]）。 */
    function chatScroller(sessionId) {
      try {
        var scope = findSessionScope(sessionId)
        var sc = scope && typeof scope.closest === 'function' ? scope.closest('[data-conversation-scroll]') : null
        if (!sc && typeof document !== 'undefined') sc = document.querySelector('[data-conversation-scroll]')
        return sc || null
      } catch (e) {
        return null
      }
    }

    /** 节点当前是否在视口内（上下各留 40px 余量）。 */
    function inViewport(node) {
      try {
        if (!node || typeof node.getBoundingClientRect !== 'function') return false
        var vh = window.innerHeight || 0
        var rect = node.getBoundingClientRect()
        return rect.height > 0 && rect.top < vh - 40 && rect.bottom > 40
      } catch (e) {
        return false
      }
    }

    /**
     * 0.2.7：把聊天区受控滚到目标节点。
     * 宿主的聊天区（ChatViewport / ScrollFollow）对「非读者发起」的滚动有跟尾拉回：
     * 只要 followingTail 为真，scroll 回调里非 movedByReader 的滚动会立刻 followTail() 回到底部，
     * 所以之前 scrollIntoView 滚下去又被拉回（rectTop 始终约 -16000、scrollTop 停在最大处）。
     * 这里：①先向滚动容器派发 wheel 意图事件，让宿主走 onIntent → interruptFollow / readerInteracted；
     * ②再直接设 scrollTop，把目标节点放到视口上部约 1/3 处；
     * 是否到位由调用方轮询 inViewport 确认，不到位会带着新一轮节点重试。
     */
    function scrollNodeToView(node, sessionId) {
      try {
        if (!node || typeof node.getBoundingClientRect !== 'function') return false
        var sc = chatScroller(sessionId)
        if (!sc) { revealRow(node); return false }
        try {
          sc.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -1, deltaMode: 0 }))
        } catch (e1) { /* 无 WheelEvent：忽略 */ }
        var vh = window.innerHeight || 0
        var rect = node.getBoundingClientRect()
        var targetTop = Math.max(24, Math.min(vh * 0.3, vh - rect.height - 48))
        var delta = rect.top - targetTop
        if (isFinite(delta) && Math.abs(delta) > 1) {
          var next = Math.round(sc.scrollTop + delta)
          sc.scrollTop = Math.max(0, Math.min(next, sc.scrollHeight - sc.clientHeight))
        }
        return true
      } catch (e) {
        return false
      }
    }

    /**
     * 把片段拆成「宽松」正则：片段里的空格原意是任意空白，但宿主渲染 Markdown 之后
     * 空白可能变宽、变窄、甚至消失（加粗/行内代码会被拆成多个 text node）。
     * 所以词与词之间允许 0–6 个任意字符，而不是必须命中空白。
     */
    function fragmentRegExp(fragment) {
      var parts = String(fragment === undefined || fragment === null ? '' : fragment).split(/\s+/).filter(Boolean)
      if (!parts.length) return null
      var pattern = parts.map(function (part) {
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      }).join('[\\s\\S]{0,6}')
      try {
        return new RegExp(pattern, 'i')
      } catch (e) {
        return null
      }
    }

    /**
     * 在某个行内寻找包含片段的文本，返回一个 DOM Range。
     *
     * 关键：**先把整块文本拼接起来再匹配，然后映射回具体节点**。
     * 逐节点匹配有两个致命问题：
     *   1. 片段跨 Markdown 节点（加粗/行内代码被拆成多个 text node）时，
     *      单个节点里根本没有完整片段，永远匹配失败 → 回退到行容器顶部；
     *   2. 同一轮里如果多条消息都含查询词，逐节点匹配总是返回 DOM 顺序第一个，
     *      于是「同轮内所有跳转都固定到同一条」。
     * 拼接后做一次匹配，匹配位置就是唯一的，再按偏移量映射回节点。
     */
    function findTextRange(root, fragments, needle) {
      if (!root || typeof document === 'undefined') return null

      var nodes = []
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null)
      var node = walker.nextNode()
      while (node) {
        var parent = node.parentElement
        if (node.nodeValue && node.nodeValue.length > 0 && parent && !parent.closest('script, style, [hidden]')) {
          nodes.push(node)
        }
        node = walker.nextNode()
      }
      if (nodes.length === 0) return null

      // 无分隔符拼接：跨节点片段才能连续匹配。同时记录每个节点在拼接串里的区间。
      var full = ''
      var spans = []
      for (var n = 0; n < nodes.length; n += 1) {
        var value = nodes[n].nodeValue
        spans.push({ start: full.length, end: full.length + value.length, node: nodes[n] })
        full += value
      }

      var locate = function (index) {
        for (var s = 0; s < spans.length; s += 1) {
          if (index >= spans[s].start && index < spans[s].end) {
            return { node: spans[s].node, offset: index - spans[s].start }
          }
        }
        return null
      }

      for (var i = 0; i < fragments.length; i += 1) {
        var re = fragmentRegExp(fragments[i])
        if (!re) continue
        var match = re.exec(full)
        if (!match) continue
        // 片段只用来「定位到哪一段」，真正要高亮的是查询词本身。
        // 在片段区间内收缩到 needle，避免把前后 30 多字一起标出来。
        var from = match.index
        var to = match.index + match[0].length
        if (needle && needle.length >= 2) {
          var needleRe = fragmentRegExp(needle)
          if (needleRe) {
            var inner = needleRe.exec(full.slice(from, to))
            if (inner) {
              from += inner.index
              to = from + inner[0].length
            }
          }
        }
        var anchor = locate(from)
        if (!anchor) continue
        var length = Math.min(to - from, anchor.node.nodeValue.length - anchor.offset)
        if (length <= 0) continue
        try {
          var range = document.createRange()
          range.setStart(anchor.node, anchor.offset)
          range.setEnd(anchor.node, anchor.offset + length)
          return range
        } catch (e) {
          /* 该节点不可选：尝试下一个片段 */
        }
      }
      return null
    }

    /**
     * 按「第几次出现」定位查询词。
     *
     * 同一轮在 DOM 里只有一个 [data-chat-turn] 容器（正文和用户消息都挂在里面），
     * 轮内消息没有独立锚点。服务端给出了「这条消息是该轮第几条」（peerIndex），
     * 这里就在整轮文本里找查询词的第 peerIndex 次出现，从而区分同轮的不同消息。
     */
    function findOccurrenceByIndex(root, needle, occurrence) {
      if (!root || typeof document === 'undefined') return null
      if (typeof occurrence !== 'number' || occurrence < 0) return null
      var matcher = fragmentRegExp(needle)
      if (!matcher) return null

      var nodes = []
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null)
      var node = walker.nextNode()
      while (node) {
        var parent = node.parentElement
        if (node.nodeValue && node.nodeValue.length > 0 && parent && !parent.closest('script, style, [hidden]')) {
          nodes.push(node)
        }
        node = walker.nextNode()
      }
      if (nodes.length === 0) return null

      var full = ''
      var spans = []
      for (var n = 0; n < nodes.length; n += 1) {
        var value = nodes[n].nodeValue
        spans.push({ start: full.length, end: full.length + value.length, node: nodes[n] })
        full += value
      }

      var probe = new RegExp(matcher.source, 'gi')
      var seen = 0
      var match
      while ((match = probe.exec(full)) !== null) {
        if (match[0] === '') { probe.lastIndex += 1; continue }
        if (seen !== occurrence) { seen += 1; continue }
        for (var s = 0; s < spans.length; s += 1) {
          if (match.index >= spans[s].start && match.index < spans[s].end) {
            var offset = match.index - spans[s].start
            var length = Math.min(match[0].length, spans[s].node.nodeValue.length - offset)
            if (length <= 0) return null
            try {
              var range = document.createRange()
              range.setStart(spans[s].node, offset)
              range.setEnd(spans[s].node, offset + length)
              return range
            } catch (e) {
              return null
            }
          }
        }
        return null
      }
      return null
    }

    /** 精确滚到 Range 所在位置（在对话滚动容器内居中），并用系统选中高亮命中文字。 */
    function revealTextRange(range, fallbackNode) {
      var container = range.startContainer && range.startContainer.parentElement
      var target = container || fallbackNode
      // 优先 scrollIntoView，**不要手改 scrollTop**：
      // DSH 的会话用的是锚定滚动（overflowAnchor: none + 自己的滚动管理器 +
      // measureClosing 重算），直接改 scrollTop 会被它按锚点纠正回去，
      // 表现就是「同轮次里连续跳转，每次都停在同一条」。
      var done = false
      try {
        if (target && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ block: 'center', behavior: 'auto' })
          done = true
        }
      } catch (e) {
        done = false
      }
      if (!done) {
        // 兜底：直接改滚动容器（非锚定场景才有效）
        try {
          var scroller = (container && container.closest('[data-conversation-scroll]')) ||
            document.querySelector('[data-conversation-scroll]')
          var rect = range.getBoundingClientRect()
          var scrollable = scroller && scroller.scrollHeight > scroller.clientHeight + 1
          if (scrollable && rect && (rect.height > 0 || rect.width > 0)) {
            var box = scroller.getBoundingClientRect()
            var delta = (rect.top + rect.height / 2) - (box.top + box.height / 2)
            if (isFinite(delta)) scroller.scrollTop += delta
          }
        } catch (e) {
          /* 测量失败：忽略 */
        }
      }
      // 不再给整个目标元素描边：用户要的是「只高亮搜索词」，
      // 框住整轮/整段反而看不出到底命中在哪一行。
      applyJumpHighlight(range)
    }

    /**
     * 用 CSS Custom Highlight API 只给命中的文字上底色。
     * 它不碰用户选区（不抢复制）、不框整块，视觉上和结果列表里的 <mark> 一致。
     * 不支持时退回临时选区——那会带系统蓝，但至少高亮范围仍然只是命中词。
     */
    function applyJumpHighlight(range) {
      try {
        if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function') {
          var highlight = new Highlight(range)
          CSS.highlights.set('ss-jump', highlight)
          setTimeout(function () {
            try {
              if (CSS.highlights.get('ss-jump') === highlight) CSS.highlights['delete']('ss-jump')
            } catch (e) {
              /* 忽略 */
            }
          }, HIGHLIGHT_MS)
          return
        }
      } catch (e) {
        /* 不支持则走选区 */
      }
      selectRangeTemporarily(range)
    }

    /** 选中命中的文字，让用户一眼看到；2.4s 后若用户没再改动选区就取消选中。 */
    function selectRangeTemporarily(range) {
      if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return
      try {
        var selection = window.getSelection()
        if (!selection) return
        selection.removeAllRanges()
        selection.addRange(range)
        var startContainer = range.startContainer
        var startOffset = range.startOffset
        var endContainer = range.endContainer
        var endOffset = range.endOffset
        setTimeout(function () {
          try {
            var current = window.getSelection()
            if (!current || current.rangeCount === 0) return
            var active = current.getRangeAt(0)
            // 用户中途点了别处/新建了选区：不要抢回来。
            if (active.startContainer !== startContainer || active.startOffset !== startOffset ||
              active.endContainer !== endContainer || active.endOffset !== endOffset) return
            current.removeAllRanges()
          } catch (e) {
            /* 忽略 */
          }
        }, HIGHLIGHT_MS)
      } catch (e) {
        /* 选区失败不影响滚动 */
      }
    }

    /**
     * 在目标 turn 的若干行里精确定位：优先在文本节点里找到片段并选中/滚动；
     * 找不到再退化为「包含片段且自身最短的行」。返回是否已处理。
     */
    /**
     * 展开一个折叠的步骤节点。
     *
     * DSH 的「轮次过程」默认折叠除最后一步之外的所有 step，折叠态的节点
     * `getBoundingClientRect().height === 0`。这里找到它所在的折叠头并点一下。
     */
    function expandCollapsedStep(node) {
      try {
        // 优先找 exactRow 自己的折叠头（scope 里可能有多个 header，取第一个会点错）。
        var header = node.querySelector('[data-disclosure-header]') || (node.closest ? node.closest('[data-disclosure-header]') : null)
        if (header === null) {
          var scope = node.closest('[data-chat-group-key]') || node.parentElement
          if (scope !== null) header = scope.querySelector('[data-disclosure-header]')
        }
        if (header === null) return
        // 0.2.7：可点击的是 header 内带 role=button 的 [data-disclosure-row]（aria-expanded=false）。
        // 实测 .click() 也不生效，说明展开挂在 pointer/mouse 按下事件上——按真实点击序列派发。
        var row = header.querySelector('[data-disclosure-row], [data-expandable], [role="button"], button')
        if (row === null) row = header
        if (row.getAttribute && row.getAttribute('aria-expanded') === 'true') return
        var rect = row.getBoundingClientRect()
        var cx = rect.left + rect.width / 2
        var cy = rect.top + rect.height / 2
        var opts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true }
        var optsUp = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }
        try { row.dispatchEvent(new PointerEvent('pointerdown', opts)) } catch (e2) { /* ignore */ }
        try { row.dispatchEvent(new MouseEvent('mousedown', opts)) } catch (e3) { /* ignore */ }
        try { row.dispatchEvent(new PointerEvent('pointerup', optsUp)) } catch (e4) { /* ignore */ }
        try { row.dispatchEvent(new MouseEvent('mouseup', optsUp)) } catch (e5) { /* ignore */ }
        try { row.click() } catch (e6) { /* ignore */ }
      } catch (e) {
        /* 展开失败：继续轮询，交给兜底 */
      }
    }

    /** 在指定的一条消息行里定位查询词并高亮；返回是否命中。 */
    function revealInFlow(flow, hint, query) {
      var fragments = hintFragments(hint, query)
      var needle = String(query === undefined || query === null ? '' : query).trim()
      var search = fragments.slice()
      if (needle.length >= 2) search.push(needle)
      if (!search.length) return false
      var range = findTextRange(flow, search, needle)
      if (!range) return false
      revealTextRange(range, flow)
      return true
    }

    function revealMatch(rows, hint, query, peerIndex, sessionId) {
      var needle = String(query === undefined || query === null ? '' : query).trim()
      // peerIndex 方案已停用：它假设「查询词在该轮的出现次数 ≈ 消息条数」，
      // 但实际常有「该轮 3 条消息只有 2 条含查询词」，序号直接错位，
      // 找不到第 k 次就退回旧路径——结果比第七轮更糟（第七轮已经能区分同轮）。
      // 保留参数以便后续换更可靠的锚点，但不再参与定位。
      void peerIndex

      var fragments = hintFragments(hint, query)
      var search = fragments.slice()
      if (needle.length >= 2) search.push(needle)
      if (!search.length) return false
      // 长行优先：一个 turn 下同时存在「轮次容器 / 分组头 / 每条消息行」，
      // 容器和分组头的文本短、且每轮都在同一个位置——按短行优先会永远命中它们，
      // 表现就是「第一次跳转之后位置固定」。消息行文本长，优先在长行里找。
      var ordered = rows.slice().sort(function (left, right) {
        return (right.textContent || '').length - (left.textContent || '').length
      })
      for (var i = 0; i < ordered.length; i++) {
        var range = findTextRange(ordered[i], search, needle)
        if (range) {
          revealTextRange(range, ordered[i])
          return true
        }
      }
      var row = matchRowByHint(rows, hint, query)
      if (row) {
        scrollNodeToView(row, sessionId)
        return true
      }
      return false
    }

    /**
     * 0.2.7：在本轮所有可见节点里找「真正包含命中文字」的文本范围。
     * 用在命中的步骤（折叠的思考块）展开后仍不含查询词的情况下——词在同轮其它步骤或最终回答里
     * （第 150 轮：命中节点 14:assistant-step150:39 展开 171px 也没有「三条需求」）。
     * 返回 { range, node } 或 null。
     */
    function findTurnTextRange(sessionId, turn, hint, query) {
      var needle = String(query === undefined || query === null ? '' : query).trim()
      var fragments = hintFragments(hint, query)
      var search = fragments.slice()
      if (needle.length >= 2) search.push(needle)
      if (!search.length) return null
      var scope = findSessionScope(sessionId)
      if (!scope) return null
      var rows = turnRows(sessionId, turn).slice()
      var extra = []
      try {
        extra = scope.querySelectorAll('[data-chat-node-key*="step' + turn + ':"]')
      } catch (e) { extra = [] }
      for (var i = 0; i < extra.length; i += 1) {
        var node = extra[i]
        if (node.getClientRects().length === 0) continue
        if (rows.indexOf(node) < 0) rows.push(node)
      }
      // 长行优先：容器行短且位置固定，先命中它们会停在同一处；消息行文本长、更具体。
      rows.sort(function (left, right) {
        return (right.textContent || '').length - (left.textContent || '').length
      })
      for (var j = 0; j < rows.length; j += 1) {
        if (rows[j].getClientRects().length === 0) continue
        var range = findTextRange(rows[j], search, needle)
        if (range) return { range: range, node: rows[j] }
      }
      return null
    }

    /** 来源徽标：工具事件 / 标题匹配 / 正文。 */
    function sourceOf(item) {
      if (item && item.source === 'title') return 'title'
      var type = item && item.eventType
      if (!type && item && item.hits && item.hits.length) type = item.hits[0].eventType
      return typeof type === 'string' && type.indexOf('tool/') === 0 ? 'tool' : 'body'
    }

    // ── 图标（16×16 描边，颜色继承 currentColor） ───────────────────────────
    function SearchIcon(props) {
      props = props || {}
      var size = typeof props.size === 'number' && props.size > 0 ? props.size : 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('circle', { cx: 7, cy: 7, r: 4.4 }),
        h('path', { d: 'M10.3 10.3 13.8 13.8' }))
    }

    // 返回箭头：清空搜索词并收起浮层，回到「什么都没搜」的状态。
    function BackIcon(props) {
      props = props || {}
      var size = typeof props.size === 'number' && props.size > 0 ? props.size : 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, h('path', { d: 'M10 3.5 5.5 8l4.5 4.5' }))
    }

    // 漏斗图标：筛选入口。和页签同一排、靠右，符合「先搜索、再收窄」的操作顺序。
    function FilterIcon(props) {
      props = props || {}
      var size = typeof props.size === 'number' && props.size > 0 ? props.size : 15
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, h('path', { d: 'M2.2 3.1h11.6l-4.4 5.2v4.1l-2.8 1.4V8.3L2.2 3.1z' }))
    }

    function ClearIcon(props) {
      props = props || {}
      var size = typeof props.size === 'number' && props.size > 0 ? props.size : 14
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, h('path', { d: 'M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5' }))
    }

    function ChevronIcon(props) {
      props = props || {}
      var size = typeof props.size === 'number' && props.size > 0 ? props.size : 12
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, h('path', { d: props.open ? 'M4 6.5 8 10.5 12 6.5' : 'M6.5 4 10.5 8 6.5 12' }))
    }

    /** 空态工具栏图标：垃圾桶 / 换一批 / 眼睛 / 闭眼。统一 16 网格线性风格。 */
    function iconBase(size, paths) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, paths)
    }

    function iconSize(props) {
      props = props || {}
      return typeof props.size === 'number' && props.size > 0 ? props.size : 14
    }

    function TrashIcon(props) {
      return iconBase(iconSize(props), [
        h('path', { key: 'a', d: 'M2.8 4.6h10.4' }),
        h('path', { key: 'b', d: 'M6.2 4.6V3.2h3.6v1.4' }),
        h('path', { key: 'c', d: 'M4.2 4.6l.6 8.2h6.4l.6-8.2' }),
      ])
    }

    /** 一条紧凑结果行（无 hook，纯展示 + 回调）。 */
    function ResultRow(props) {
      props = props || {}
      var item = props.item || {}
      var t = props.t || fallbackT
      var cached = props.cached || null
      var expanded = Boolean(props.expanded)
      var expanding = Boolean(props.expanding)
      var source = item.source || sourceOf(item)
      var hits = cached && Array.isArray(cached.hits) && cached.hits.length
        ? cached.hits
        : (Array.isArray(item.hits) ? item.hits : [])
      var knownTurn = item.turn
      if ((knownTurn === null || knownTurn === undefined) && hits.length
        && hits[0].turn !== null && hits[0].turn !== undefined) {
        knownTurn = hits[0].turn
      }
      // 命中的多行来源：优先用服务端随结果一起来的 item.hits（默认就能展开前 3 条），
      // 没有再看「更多匹配」展开后的 cached。之前只认 cached，导致 item.hits 白带了。
      var extraHits = cached && hits.length > 1
        ? hits.slice(1)
        : (Array.isArray(item.hits) && item.hits.length > 1 ? item.hits.slice(1) : [])
      // 结果已经摊平成「一条命中一行」，不需要再按会话展开更多——
      // 更多命中由服务端直接给出（每会话最多 5 条），滚动加载留给后续版本。
      var canExpand = false
        && !(cached && hits.length <= 1 && !cached.hasMoreHits)
      var moreLabel = cached
        ? t('row.matches', { n: cached.matchCount || hits.length })
        : t('row.matchesMore')
      var title = item.title || (cached && cached.title) || t('row.untitled')
      // 用绝对时间而不是「52 分钟前」：同一轮里的多条命中时间本来就接近，
      // 相对时间会让它们看起来完全一样，反而分不出先后。
      var time = formatHitTime(
        (cached && cached.updatedAt) || item.updatedAt || item.createdAt,
      )
      var workspace = props.workspaceLabel || t('row.unknownWorkspace')

      var meta = []
      // 消息类型标签：页签选「全部」时，结果里混着用户/助手/工具/系统注入四类，
      // 不标出来就分不清这条到底是谁说的。服务端给了 item.kind，没有就从事件类型推。
      var rowKind = typeof item.kind === 'string' ? item.kind : null
      if (rowKind === null && typeof item.eventType === 'string') {
        rowKind = item.eventType === 'user/message' ? 'user'
          : item.eventType === 'assistant/message' ? 'assistant'
            : (item.eventType === 'tool/call' || item.eventType === 'tool/result') ? 'tool'
              : item.eventType === 'compaction/summary' ? 'steering'
                : null
      }
      if (rowKind !== null) {
        meta.push(h('span', { key: 'kind', className: 'ss-row-kind ss-row-kind-' + rowKind }, t('kind.' + rowKind)))
        meta.push(h('span', { key: 'ksep', className: 'ss-meta-sep', 'aria-hidden': 'true' }, '·'))
      }
      meta.push(h('span', {
        key: 'workspace',
        className: 'ss-row-workspace',
        title: item.cwd || '',
      }, workspace))
      if (knownTurn !== null && knownTurn !== undefined) {
        meta.push(h('span', { key: 'sep1', className: 'ss-meta-sep', 'aria-hidden': 'true' }, '·'))
        meta.push(h('span', { key: 'turn' }, t('row.turn', { n: knownTurn })))
      }
      meta.push(h('span', { key: 'sep2', className: 'ss-meta-sep', 'aria-hidden': 'true' }, '·'))
      // 「正文」是默认来源（消息正文命中），每个分区的行都带着它，纯噪音；
      // 只有「标题命中」和「工具命中」才值得标出来。
      if (source !== 'body') meta.push(h('span', { key: 'badge', className: 'ss-badge ss-badge-' + source }, t('row.source.' + source)))

      var snippet = typeof item.snippet === 'string' && item.snippet
        ? h('div', { key: 'snippet', className: 'ss-row-snippet' },
          highlightText(plainText(item.snippet), props.query))
        : (source === 'title'
          ? h('div', { key: 'snippet', className: 'ss-row-snippet ss-muted' }, t('row.titleOnly'))
          : null)

      // 服务端现在会把同一会话内的多条命中塞进 item.hits。以前这里只认 cached
      // （点「更多匹配」后才有的展开结果），所以用户默认只看到一条，误以为
      // 「结果非常少」。现在默认就把前 3 条铺出来，展开再看全部。
      var extraHits = cached && hits.length > 1
        ? hits.slice(1)
        : (Array.isArray(item.hits) && item.hits.length > 1 ? item.hits.slice(1) : [])
      var visibleHits = expanded ? extraHits : extraHits.slice(0, 3)
      var hitList = visibleHits.length
        ? h('div', { key: 'hits', className: 'ss-hits', role: 'group', 'aria-label': t('row.hitsAria') },
          visibleHits.map(function (hit, index) {
            return h('button', {
              key: 'hit' + index,
              type: 'button',
              className: 'ss-hit',
              onClick: function (event) {
                event.stopPropagation()
                props.onOpenHit(item, hit)
              },
            },
              hit.turn !== null && hit.turn !== undefined
                ? h('span', { key: 'turn', className: 'ss-hit-turn' }, t('row.turn', { n: hit.turn }))
                : null,
              h('span', { key: 'snippet', className: 'ss-hit-snippet' },
                highlightText(plainText(hit.snippet || ''), props.query)))
          }),
          cached && cached.hasMoreHits
            ? h('div', { key: 'more', className: 'ss-hit-more' }, t('row.matchesMore'))
            : null)
        : null

      return h('div', {
        key: props.rowKey,
        className: 'ss-result',
      },
        h('div', {
          className: 'ss-row' + (props.selected ? ' is-selected' : ''),
          role: 'option',
          'aria-selected': (props.selected || props.active) ? 'true' : 'false',
          'data-active': props.active ? 'true' : 'false',
          'data-selected': props.selected ? 'true' : 'false',
          'data-ss-index': props.index,
          onClick: function () { props.onOpen(item) },
        },
          h('div', { key: 'main', className: 'ss-row-main' },
            h('div', { key: 'head', className: 'ss-row-head' },
              // 筛选项已经锁死在本会话，单条命中不再显示会话标题；
              // 用一个撑满的 spacer 把时间顶到右边，保持行内对齐。
              item.hideTitle
                ? h('div', { key: 'spacer', className: 'ss-row-spacer' })
                : h('div', { key: 'title', className: 'ss-row-title', title: title }, title),
              time ? h('span', { key: 'time', className: 'ss-row-time' }, time) : null),
            h('div', { key: 'meta', className: 'ss-row-meta' }, meta),
            snippet),
          canExpand
            ? h('button', {
              key: 'more',
              type: 'button',
              className: 'ss-row-more',
              disabled: expanding || Boolean(props.busy),
              'aria-expanded': expanded ? 'true' : 'false',
              'aria-label': moreLabel,
              title: moreLabel,
              onClick: function (event) {
                event.stopPropagation()
                props.onExpand(item)
              },
            },
              expanding
                ? h('span', { key: 'spin', className: 'ss-spinner', 'aria-hidden': 'true' })
                : h(ChevronIcon, { key: 'chev', size: 12, open: expanded }),
              h('span', { key: 'label' }, moreLabel))
            : null),
        hitList)
    }

    /** shell.overlay 里的全局 toast。 */
    function ShellToast() {
      var item = useToast()
      if (!item) return null
      return h('div', {
        key: item.id,
        className: 'ss-toast',
        role: 'status',
        'aria-live': 'polite',
      }, item.text)
    }

    // ── 常驻搜索栏 ──────────────────────────────────────────────────────────
    /**
     * `conversation.header.leading` 里的单行搜索栏 + fixed 结果浮层。
     * 不自动抢焦点；输入 200ms 防抖；浮层开关/结果都在模块级 store。
     */
    function SearchBar(props) {
      props = props || {}
      var t = props.t || fallbackT
      var st = useStore()
      var useSessionsHook = typeof props.useSessions === 'function' ? props.useSessions : useNoSessions
      var useWorkspacesHook = typeof props.useWorkspaces === 'function' ? props.useWorkspaces : useNoWorkspaces
      var sessionsSnap = useSessionsHook(passThrough)
      var workspacesSnap = useWorkspacesHook(passThrough)
      var wrapRef = React.useRef(null)
      var inputRef = React.useRef(null)
      var positionPair = React.useState(null)
      var position = positionPair[0]
      var setPosition = positionPair[1]

      // 筛选默认值：范围=当前会话，工作区=该会话的 cwd。
      // `conversation.header.leading` 槽位拿到的 props 是空对象（renderSlot 传 {}），
      // 没有 sessionId，所以用 sessions 快照里最近活跃的用户会话作为「当前会话」。
      // 只初始化一次：用户之后手动改成「全部会话」不会被覆盖。
      // 当前会话 id：DSH 的 UiWorkspaceService 把选择持久化到
      //   createSnapshotStore({}, { persist: { name: 'dsh.sessions.current' } })
      // 但持久化包层（state / version 包装）因版本而异，所以不猜结构：
      // 在若干候选 key 里做深度遍历，找第一个形如 session-xxx 的字符串。
      function findSessionIdDeep(value, depth) {
        if (depth > 5 || value === null || value === undefined) return null
        if (typeof value === 'string') return value.indexOf('session-') === 0 ? value : null
        if (Array.isArray(value)) {
          for (var i = 0; i < value.length; i += 1) {
            var foundInArray = findSessionIdDeep(value[i], depth + 1)
            if (foundInArray !== null) return foundInArray
          }
          return null
        }
        if (typeof value === 'object') {
          var keys = Object.keys(value)
          for (var k = 0; k < keys.length; k += 1) {
            var foundInObject = findSessionIdDeep(value[keys[k]], depth + 1)
            if (foundInObject !== null) return foundInObject
          }
        }
        return null
      }

      function readCurrentSessionId() {
        try {
          if (typeof localStorage === 'undefined') return null
          var candidates = ['dsh.sessions.current', 'dsh.sessions.selection', 'dsh.workspace.selection']
          for (var index = 0; index < candidates.length; index += 1) {
            var raw = localStorage.getItem(candidates[index])
            if (!raw) continue
            var parsed
            try { parsed = JSON.parse(raw) } catch (parseError) { continue }
            var found = findSessionIdDeep(parsed, 0)
            if (found !== null) return found
          }
          return null
        } catch (error) {
          return null
        }
      }

      React.useEffect(function () {
        if (st.scopeInitialized) return
        var ids = sessionsSnap && Array.isArray(sessionsSnap.ids) ? sessionsSnap.ids : null
        var persisted = readCurrentSessionId()
        if (persisted !== null) {
          setState({ sessionScope: persisted, cwd: '', scopeInitialized: true })
          return
        }
        if (ids === null || ids.length === 0) return
        var byId = sessionsSnap.byId || {}
        var targetId = null
        for (var index = 0; index < ids.length; index += 1) {
          var candidateId = ids[index]
          var candidate = byId[candidateId]
          if (typeof candidateId !== 'string' || !candidateId) continue
          if (candidate && (candidate.origin === 'subagent' || candidate.isSubagent === true)) continue
          targetId = candidateId
          break
        }
        if (targetId === null) targetId = ids[0]
        // 搜索范围锁定在会话本身，不再叠加工作区过滤。
        setState({ sessionScope: targetId, cwd: '', scopeInitialized: true })
      }, [sessionsSnap, st.scopeInitialized])

      // 切换会话时，搜索状态要跟着独立。
      // 这个插件挂在 root scope 的槽位上，切换会话**不会**重建组件，
      // 所以 sessionScope 一旦锁定就永不更新——切到别的会话后仍然去搜旧会话。
      // 这里轮询 DSH 持久化的当前会话（localStorage 变化不会触发 React 重渲染，
      // 只能主动查），一旦变化就清空搜索状态并重新锁定。
      React.useEffect(function () {
        if (typeof window === 'undefined' || typeof setInterval !== 'function') return
        function checkCurrentSession() {
          var current = readCurrentSessionId()
          if (current === null) return
          if (state.sessionScope === current) return
          if (laneJumpRestorePending || laneJumpGuardUntil > Date.now() || laneJumpRestore !== null) {
            // 这次会话变化是 lane 自己跳转造成的：只更新「当前会话」标记，保留查询/结果/面板。
            // 否则这个 600ms 轮询会在跳转后 0.6s 内把搜索结果清空（0.4 复现到的根因）。
            setState({ sessionScope: current, scopeInitialized: true })
            return
          }
          setState({
            sessionScope: current,
            scopeInitialized: true,
            query: '',
            committedQuery: '',
            items: EMPTY_ITEMS,
            status: 'idle',
            error: null,
            page: 1,
            filterOpen: false,
            open: false,
            activeIndex: -1,
            expanded: EMPTY_MAP,
            cachedHits: EMPTY_MAP,
          })
        }
        // 打开搜索栏时立刻核对一次（关闭期间切了会话也能补上），
        // 只在面板打开时轮询——关闭状态不需要持续开销。
        checkCurrentSession()
        if (!st.open) return
        var timer = setInterval(checkCurrentSession, 600)
        return function () { clearInterval(timer) }
      }, [st.open])

      // 工作区 path → 显示名；没有 hook / 空列表时为空。
      var workspaceIndex = React.useMemo(function () {
        var byPath = {}
        var options = []
        var items = workspacesSnap && Array.isArray(workspacesSnap.items) ? workspacesSnap.items : EMPTY_ITEMS
        for (var i = 0; i < items.length; i++) {
          var entry = items[i]
          if (!entry || typeof entry !== 'object') continue
          var path = typeof entry.path === 'string' ? entry.path : ''
          if (!path) continue
          var title = typeof entry.title === 'string' && entry.title ? entry.title : basenameOf(path)
          byPath[path] = title
          options.push({
            key: typeof entry.workspaceId === 'string' ? entry.workspaceId : 'ws' + i,
            path: path,
            title: title,
          })
        }
        return { byPath: byPath, options: options }
      }, [workspacesSnap])

      // 会话范围下拉的选项：取会话快照里的前若干个（快照已按最近活跃排序）。
      // 会话可能几百个，下拉只放有限几个——真正精确的定位交给「只看当前会话」。
      var scopeOptions = React.useMemo(function () {
        var byId = sessionsSnap && sessionsSnap.byId ? sessionsSnap.byId : null
        var ids = sessionsSnap && Array.isArray(sessionsSnap.ids)
          ? sessionsSnap.ids
          : (byId ? Object.keys(byId) : [])
        // 归档会话 id 集合。真相在 host 的 workspace 存储里：
        //   ~/.dsh/storages/workspace.json → global.archivedSessionIds（id 数组）
        // 它不在每个会话的摘要上，所以 summary.archived 永远是 undefined。
        // client 侧由 useWorkspaces / useSessions 投影过来，字段名按几个可能的位置兜底。
        var archivedIds = null
        for (var sourceIndex = 0; sourceIndex < 2; sourceIndex += 1) {
          var source = sourceIndex === 0 ? workspacesSnap : sessionsSnap
          if (!source) continue
          var list = Array.isArray(source.archivedSessionIds)
            ? source.archivedSessionIds
            : (source.global && Array.isArray(source.global.archivedSessionIds) ? source.global.archivedSessionIds : null)
          if (list !== null) { archivedIds = new Set(list); break }
        }
        var options = []
        for (var i = 0; i < ids.length && options.length < 80; i++) {
          var id = ids[i]
          if (typeof id !== 'string' || !id) continue
          var summary = byId ? byId[id] : null
          // 会话快照里混着大量子智能体会话（标题多是 "Mnemom idle checkpoint review"
          // 这类内部任务），它们不是用户能主动想起来要找的「某个会话」，全部排除。
          if (summary && (
            summary.origin === 'subagent'
            || summary.isSubagent === true
            || (typeof summary.parentSessionId === 'string' && summary.parentSessionId !== '')
            || (typeof summary.parentId === 'string' && summary.parentId !== '')
          )) continue
          // 已归档的会话不再出现在下拉里——归档的语义就是「我不需要再翻它」。
          // 归档状态是 WorkspaceFeed.archived（一个 id 数组），不一定挂在 summary 上，
          // 所以两种载体都查。
          if (archivedIds !== null && archivedIds.has(id)) continue
          if (summary && (summary.archived === true
            || (summary.archivedAt !== undefined && summary.archivedAt !== null))) continue
          var title = summary && typeof summary.title === 'string' && summary.title.trim()
            ? summary.title.trim()
            : (summary && typeof summary.displayTitle === 'string' && summary.displayTitle.trim()
              ? summary.displayTitle.trim()
              : id)
          options.push({ id: id, title: title })
        }
        return options
      }, [sessionsSnap])

      // 用会话快照给 search 结果补标题（v2 的 search 不读标题）。
      var rows = React.useMemo(function () {
        var out = []
        var byId = sessionsSnap && sessionsSnap.byId ? sessionsSnap.byId : null
        for (var i = 0; i < st.items.length; i++) {
          var item = st.items[i]
          var summary = byId ? byId[item.sessionId] : null
          var title = item.title || (summary && (summary.title || summary.displayTitle)) || null
          var cwd = item.cwd || (summary && summary.cwd) || null
          out.push(Object.assign({}, item, { title: title, cwd: cwd }))
        }
        return out
      }, [st.items, sessionsSnap])

      // 标题匹配合并：正文之外、标题包含关键词的会话，最多 10 个。
      var titleMatches = React.useMemo(function () {
        // 标题命中只在「会话」档合并显示；「聊天记录」档只显示消息正文命中，不混入会话名称命中。
        if (st.mode !== 'session') return EMPTY_ITEMS
        if (st.status !== 'done' || !st.committedQuery || !sessionsSnap) return EMPTY_ITEMS
        var byId = sessionsSnap.byId
        if (!byId || typeof byId !== 'object') return EMPTY_ITEMS
        var bodyIds = {}
        for (var b = 0; b < st.items.length; b++) {
          if (st.items[b] && st.items[b].sessionId) bodyIds[st.items[b].sessionId] = true
        }
        var needle = st.committedQuery.toLowerCase()
        var ids = Array.isArray(sessionsSnap.ids) ? sessionsSnap.ids : Object.keys(byId)
        var out = []
        for (var i = 0; i < ids.length && out.length < TITLE_MATCH_LIMIT; i++) {
          var id = ids[i]
          if (!id || bodyIds[id]) continue
          var summary = byId[id]
          if (!summary || summary.blank) continue
          if (summary.origin === 'subagent' || summary.parentId) continue
          var title = ''
          if (typeof summary.title === 'string') title = summary.title.trim()
          if (!title && typeof summary.displayTitle === 'string') title = summary.displayTitle.trim()
          if (!title || title.toLowerCase().indexOf(needle) < 0) continue
          out.push({
            sessionId: id,
            title: title,
            cwd: typeof summary.cwd === 'string' ? summary.cwd : null,
            createdAt: null,
            updatedAt: numberOrNull(summary.updatedAt),
            turn: null,
            seq: null,
            eventType: null,
            snippet: '',
            matchCount: 0,
            hasMoreHits: false,
            hits: [],
            source: 'title',
          })
        }
        return out
      }, [st.mode, st.status, st.committedQuery, st.items, sessionsSnap])

      // 排序/时间筛选只作用于「聊天记录」档（host 返回的 rows 已按 sort 排好）；
      // 会话档的本地标题匹配保持原来的追加顺序，不受筛选状态影响。
      var displayed = React.useMemo(function () {
        if (!titleMatches.length) return rows
        return rows.concat(titleMatches)
      }, [rows, titleMatches])

      // 把会话级结果摊平成「一条命中一行」。
      // 之前是「一个会话一行、下面缩进再列 3 条」，同一个会话内多条命中挤在一起，
      // 反而看不出哪句是哪句。摊平后每条命中都是完整的行（类型标签 + 时间 + 片段），
      // 和用户给的样式一致。没有 hits 的结果（标题命中）保持单行。
      var flatRows = React.useMemo(function () {
        var out = []
        for (var index = 0; index < displayed.length; index += 1) {
          var row = displayed[index]
          var rowHits = Array.isArray(row.hits) ? row.hits : null
          if (rowHits === null || rowHits.length === 0) {
            out.push(Object.assign({}, row, { rowKey: row.sessionId, isHit: false }))
            continue
          }
          for (var hitIndex = 0; hitIndex < rowHits.length; hitIndex += 1) {
            var hit = rowHits[hitIndex]
            out.push(Object.assign({}, row, hit, {
              rowKey: row.sessionId + '#' + String(hit.seq),
              isHit: true,
              // 关键：hit 只带 time，没有 updatedAt。不显式覆盖的话，
              // Object.assign 会保留 row.updatedAt（会话更新时间），
              // 于是同一会话里的每一行都显示同一个时间。
              updatedAt: hit.time ?? row.updatedAt,
              // 单条命中不再需要会话标题：筛选项已锁定在本会话。
              hideTitle: true,
              // 关键：把 hits 清掉。否则这一行自己又会被当成「会话行」，
              // 在下面再缩进渲染一遍三条命中——就是用户看到的重复。
              hits: null,
            }))
          }
        }
        return out
      }, [displayed])

      // 卸载（切换会话/离开面板）时收起浮层；搜索结果仍留在模块级 store。
      React.useEffect(function () {
        return function () { closeDropdown() }
      }, [])

      // 浮层定位：旧模式锚在输入框下方；左栏模式锚在宿主左栏的搜索栏下方。
      useLayoutEffect(function () {
        if (!st.open) return
        function measure() {
          if (typeof window === 'undefined' || typeof document === 'undefined') return
          var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0
          if (LANE_MODE) {
            // 宽度要的是「整条左栏」，不是「搜索栏那一行」：后者带左右 8px 内边距，
            // 直接用它会让面板左右各缩进一圈（实测 sectionHeader 是 l=8/w=268，
            // 而左栏根是 l=0/w=280）。从头部往上找最宽的祖先，但排除窗口级容器。
            var header = document.querySelector('[data-sidebar-workspace-header]')
            if (!header) {
              setPosition({ top: 48, left: 0, width: LANE_FALLBACK_W, maxHeight: Math.max(160, vh - 62) })
              return
            }
            var headerRect = header.getBoundingClientRect()
            var laneRect = headerRect
            var laneLimit = Math.max(320, (window.innerWidth || 0) * 0.5)
            var probe = header
            for (var depth = 0; depth < 7 && probe.parentElement; depth += 1) {
              probe = probe.parentElement
              var candidate = probe.getBoundingClientRect()
              if (candidate.width > laneRect.width + 2 && candidate.width < laneLimit) {
                laneRect = candidate
              }
            }
            var laneTop = Math.round(headerRect.bottom) + 6
            setPosition({
              top: laneTop,
              left: Math.round(laneRect.left),
              width: Math.round(laneRect.width),
              maxHeight: Math.max(160, Math.round(vh - laneTop - 10)),
            })
            return
          }
          var node = wrapRef.current
          if (!node) return
          var rect = node.getBoundingClientRect()
          var vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0
          if (!vw || !vh) {
            // 极端环境（无布局信息）：给一个可见的兜底位置，避免浮层永远不出现。
            setPosition({ top: 0, left: 0, width: 320, maxHeight: 320 })
            return
          }
          var width = Math.min(Math.max(rect.width || 0, 480), Math.max(240, vw - 16))
          var left = Math.min(Math.max(rect.left || 0, 8), Math.max(8, vw - width - 8))
          var maxHeight = Math.min(vh * 0.6, 520)
          var below = vh - (rect.bottom || 0) - 6 - 8
          var top
          if (below < 200 && (rect.top || 0) > below) {
            maxHeight = Math.min(maxHeight, Math.max(120, (rect.top || 0) - 14))
            top = Math.max(8, (rect.top || 0) - 6 - maxHeight)
          } else {
            maxHeight = Math.min(maxHeight, Math.max(120, below))
            top = (rect.bottom || 0) + 6
          }
          setPosition({ top: top, left: left, width: width, maxHeight: maxHeight })
        }
        measure()
        if (typeof window === 'undefined') return
        window.addEventListener('resize', measure)
        // 左栏模式的位置只由布局决定，不随页面滚动变化。挂捕获阶段的 scroll
        // 会让「面板内部滚动」也触发重算（面板跟着跑），而且事件继续下传，
        // 把下面的会话列表一起滚了。
        if (!LANE_MODE) window.addEventListener('scroll', measure, true)
        return function () {
          window.removeEventListener('resize', measure)
          if (!LANE_MODE) window.removeEventListener('scroll', measure, true)
        }
      }, [st.open, st.positionTick])

      // 点击浮层外部关闭（wrapper 包含浮层，dropdown 是它的子节点）。
      React.useEffect(function () {
        if (!st.open || typeof document === 'undefined') return
        function onPointerDown(event) {
          // 注意：这个监听是 capture 阶段，先于按钮自己的 mousedown 执行。
          // 「←」返回按钮在 .ss-root 里、但在 wrapRef（.ss-bar）之外，早期版本
          // 只判断 wrapRef.contains 就把它当成「点了外部」，于是先关闭浮层、
          // 卸载按钮，onMouseDown 根本没机会跑 —— 表现就是「点返回不清空」。
          // 整块 .ss-root 内部一律不算外部点击。
          var target = event.target
          if (target && typeof target.closest === 'function' && target.closest('.ss-root')) return
          // 左栏模式：面板就是左栏的一部分，点别处一律不关——只认 ×（宿主收起搜索框）。
          if (LANE_MODE) return
          // 宿主的原生搜索框在面板外面，但它是本面板的输入源，点它不算「点外部」。
          if (target && typeof target.closest === 'function' && target.closest('[class*="searchSlot"]')) return
          var wrapper = wrapRef.current
          if (wrapper && target && wrapper.contains(target)) return
          // 点到窗口空白处（外部）关闭搜索栏时，同时把输入框的文字清掉：
          // 「关掉」在用户语义里就是「这次搜索结束了」，留着残词下次点开还要再删一次。
          if (state.query !== '' || state.committedQuery !== '') {
            // 0.2.7：关闭即结束这次搜索——查询与筛选一起归默认。
            resetToIdle(Object.assign({ query: '', open: false }, defaultFilters()))
            return
          }
          closeDropdown()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return function () { document.removeEventListener('pointerdown', onPointerDown, true) }
      }, [st.open])

      function workspaceLabel(cwd) {
        if (!cwd) return t('row.unknownWorkspace')
        var known = workspaceIndex.byPath[cwd]
        if (known) return known
        var base = basenameOf(cwd)
        return base || t('row.unknownWorkspace')
      }

      function onFocus() {
        if (!state.open) setState({ open: true })
      }

      function onInputKeyDown(event) {
        // 中文输入法选词的 Enter 不应触发跳转。
        if (event.isComposing || event.keyCode === 229) return
        var key = event.key
        if (key === 'Enter') {
          // 0.2.7：Enter 只保留「提交搜索」；↑/↓ 选择与 Enter 打开高亮结果已移除（结果改用鼠标点击）。
          event.preventDefault()
          var typed = state.query.trim()
          var committed = (state.committedQuery || '').trim()
          if (typed && (typed !== committed || state.status === 'idle' || state.status === 'error')) {
            setState({ page: 1, hitsLimit: 20, activeIndex: -1, selectedRowKey: null })
            scheduleSearch(0)
          }
          return
        }
        if (key === 'Escape') {
          event.preventDefault()
          if (state.open) closeDropdown()
          else if (state.query) clearQuery(false)
          else if (inputRef.current && typeof inputRef.current.blur === 'function') inputRef.current.blur()
          return
        }
        if (key === 'Tab') {
          // Tab 正常离焦，同时收起浮层。
          if (state.open) closeDropdown()
        }
      }

      // 0.2.6 修复（lane 模式）：LANE_MODE 下 lane 自己的 .ss-field 输入框是隐藏的（display:none），
      // 真正接收打字的是宿主原生搜索框（.searchSlot 内的 INPUT）。在 document capture 阶段接管
      // 原生输入框的 Enter（仅保留「提交搜索」语义；↑/↓ 选择与 Enter 打开结果在 0.2.7 已移除，
      // 结果只用鼠标点击）；Esc 仍交给宿主原生逻辑（收起搜索框 → slotObserver 关闭面板）。
      // 0.2.7：主流搜索栏布局——左侧放大镜回到宿主的装饰行为（不绑定任何自定义点击），
      // 在搜索框右侧（input 之后、× 之前）注入一个文字「搜索」按钮，点击即提交当前查询。
      // 不写依赖数组：每次渲染都重新注册，确保闭包里的 state 是最新的。
      React.useEffect(function () {
        if (!LANE_MODE || typeof document === 'undefined') return
        function onLaneNativeKeydown(event) {
          if (event.isComposing || event.keyCode === 229) return
          var target = event.target
          if (!target || typeof target.closest !== 'function') return
          if (!target.closest('[class*="searchSlot"]')) return
          var tag = target.tagName
          if (tag !== 'INPUT' && tag !== 'TEXTAREA') return
          if (event.key !== 'Enter') return
          event.preventDefault()
          event.stopPropagation()
          onInputKeyDown(event)
        }
        // 点「搜索」按钮：提交当前查询（重置分页，清掉上次的选中行）并保持输入框焦点；空查询只聚焦。
        function submitFromButton(button) {
          var typed = state.query.trim()
          if (typed) {
            setState({ page: 1, hitsLimit: 20, activeIndex: -1, selectedRowKey: null })
            scheduleSearch(0)
          }
          var slot = button.closest('[class*="searchSlot"]')
          var input = slot ? slot.querySelector('input') : null
          if (input && typeof input.focus === 'function') { try { input.focus() } catch (e) { /* ignore */ } }
        }
        function onLaneNativeClick(event) {
          var target = event.target
          if (!target || typeof target.closest !== 'function') return
          var button = target.closest('.ss-search-btn')
          if (!button) return
          event.preventDefault()
          event.stopPropagation()
          submitFromButton(button)
        }
        // 在宿主搜索框内、input 之后（× 之前）插入「搜索」按钮；宿主重渲染可能移除它，每次渲染确保在。
        try {
          var slot = document.querySelector('[class*="searchSlot"]')
          var searchBox = slot ? slot.querySelector('[class*="search"]') : null
          if (searchBox) {
            var searchBtn = slot.querySelector('.ss-search-btn')
            if (!searchBtn) {
              searchBtn = document.createElement('button')
              searchBtn.type = 'button'
              searchBtn.className = 'ss-search-btn'
              // 按钮自身的 click 兜底：document capture 若没抓到，这里仍能提交（capture 会先 stopPropagation，不会重复）。
              searchBtn.addEventListener('click', function (event) {
                event.preventDefault()
                event.stopPropagation()
                submitFromButton(searchBtn)
              })
            }
            // 0.2.7：按钮作为 .search 的最后一个子元素，靠 absolute 定位在圆角框外右侧（padding 区），
            // 不参与 flex 布局（.search 的 width:100% 保持原样，.searchSlot 宽度由它撑开）。
            if (searchBtn.parentNode !== searchBox) searchBox.appendChild(searchBtn)
            var label = t('search.button')
            if (searchBtn.textContent !== label) searchBtn.textContent = label
            searchBtn.setAttribute('aria-label', label)
          }
        } catch (e) { /* 无搜索框时忽略 */ }
        document.addEventListener('keydown', onLaneNativeKeydown, true)
        document.addEventListener('click', onLaneNativeClick, true)
        return function () {
          document.removeEventListener('keydown', onLaneNativeKeydown, true)
          document.removeEventListener('click', onLaneNativeClick, true)
        }
      })

      /**
       * 只在点击结果行时阻止默认（保持输入框焦点以便继续键盘操作）。
       * 工具栏里的原生 checkbox / select 必须让浏览器自己处理，否则勾选可能不生效。
       */
      function onDropMouseDown(event) {
        var target = event.target
        if (!target || typeof target.closest !== 'function') return
        if (target.closest('[data-ss-index]')) event.preventDefault()
      }

      /**
       * 面板挂在 shell.overlay 上，DOM 上不在宿主的 searchRoot 里。宿主监听 document 的
       * click 判断「点外部」：**空查询时**它会收起左栏搜索框——正好是「空态点历史词」
       * 那一刻，于是输入框消失、面板还留在原地。这里把面板内的点击截在原地。
       * 只 stopPropagation，不 preventDefault，按钮自己的逻辑照常执行。
       */
      function onDropClick(event) {
        if (!LANE_MODE) return
        if (typeof event.stopPropagation === 'function') event.stopPropagation()
      }

      // 滚轮到面板里就归面板：不传下去，否则下面的会话列表会跟着一起滚。
      function onDropWheel(event) {
        if (!LANE_MODE) return
        if (typeof event.stopPropagation === 'function') event.stopPropagation()
      }

      var statusText = ''
      // 搜完不再显示「找到 N 个会话 · XXXX ms」——信息量低且占一行。
      // 0.2.7：加载中只显示顶部进度条，不再有「搜索中…」文字行；这里只留失败的提示。
      if (st.status === 'error') statusText = t('drop.error')
      // 统一的加载态：搜索 / 翻页 / 跳转定位，任一进行中就亮起那条进度条。
      var laneBusy = st.status === 'loading' || Boolean(st.jumping) || Boolean(st.pageLoading)

      // 工作区下拉：始终有「全部工作区」；当前 cwd 不在列表时补一个选项。
      var cwdKnown = false
      for (var w = 0; w < workspaceIndex.options.length; w++) {
        if (workspaceIndex.options[w].path === st.cwd) { cwdKnown = true; break }
      }
      var selectChildren = [h('option', { key: 'all', value: '' }, t('drop.allWorkspaces'))]
      if (st.cwd && !cwdKnown) {
        selectChildren.push(h('option', { key: 'current', value: st.cwd }, basenameOf(st.cwd) || st.cwd))
      }
      for (var o = 0; o < workspaceIndex.options.length; o++) {
        var option = workspaceIndex.options[o]
        selectChildren.push(h('option', { key: option.key, value: option.path }, option.title))
      }

      // 漏斗高亮的判据：只要有任何非默认的收窄条件就点亮，让人一眼看出「结果被筛过」。
      var filterActive = st.sort !== 'relevance'
        || st.since !== null
        || st.until !== null
        || st.sessionScope !== null

      var scopeChildren = [h('option', { key: 'all-scope', value: '' }, t('scope.all'))]

      if (st.sessionScope) {
        var scopeKnown = false
        for (var s = 0; s < scopeOptions.length; s++) {
          if (scopeOptions[s].id === st.sessionScope) { scopeKnown = true; break }
        }
        if (!scopeKnown) {
          scopeChildren.push(h('option', { key: 'current-scope', value: st.sessionScope }, st.sessionScope))
        }
      }
      for (var q = 0; q < scopeOptions.length; q++) {
        var scopeOption = scopeOptions[q]
        scopeChildren.push(h('option', { key: scopeOption.id, value: scopeOption.id }, scopeOption.title))
      }

      // 收起时只露前几条；点箭头展开全部（历史存 30 条，展开才有意义）。
      var historyHasMore = st.history.length > HISTORY_VISIBLE
      var visibleHistory = st.historyExpanded
        ? st.history
        : st.history.slice(0, HISTORY_VISIBLE)

      var historyBlock = st.history.length
        ? h('div', { key: 'hist', className: 'ss-sec' },
          h('div', { key: 'head', className: 'ss-sec-head' },
            h('span', { key: 'title', className: 'ss-sec-title' }, t('drop.history')),
            h('span', { key: 'tools', className: 'ss-sec-tools' },
              h('button', {
                key: 'del',
                type: 'button',
                className: 'ss-sec-btn' + (st.historyDeleting ? ' is-on' : ''),
                title: st.historyDeleting ? t('drop.historyDeleteDone') : t('drop.historyDelete'),
                'aria-label': st.historyDeleting ? t('drop.historyDeleteDone') : t('drop.historyDelete'),
                'aria-pressed': st.historyDeleting ? 'true' : 'false',
                onClick: function () { setState({ historyDeleting: !state.historyDeleting }) },
              }, h(TrashIcon, { size: 14 })),
              // 下拉 = 展开更多历史。条数不超过一屏就不出现，免得点了个没反应的按钮。
              historyHasMore
                ? h('button', {
                  key: 'more',
                  type: 'button',
                  className: 'ss-sec-btn' + (st.historyExpanded ? ' is-up' : ''),
                  title: st.historyExpanded ? t('drop.historyCollapse') : t('drop.historyExpand'),
                  'aria-label': st.historyExpanded ? t('drop.historyCollapse') : t('drop.historyExpand'),
                  'aria-expanded': st.historyExpanded ? 'true' : 'false',
                  onClick: function () { setState({ historyExpanded: !state.historyExpanded }) },
                }, h(ChevronIcon, { size: 13, open: true }))
                : null)),
          h('div', { key: 'chips', className: 'ss-chips' }, visibleHistory.map(function (query, index) {
            return h('div', {
              key: 'h' + index,
              className: 'ss-chip' + (st.historyDeleting ? ' is-deleting' : ''),
              title: query,
              role: 'button',
              tabIndex: 0,
              onClick: function () { searchFromHistory(query) },
              onKeyDown: function (event) {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  searchFromHistory(query)
                }
              },
            }, query,
              st.historyDeleting
                ? h('span', {
                  key: 'x',
                  className: 'ss-chip-x',
                  role: 'button',
                  tabIndex: 0,
                  title: t('drop.historyRemove'),
                  'aria-label': t('drop.historyRemove'),
                  onClick: function (event) {
                    event.stopPropagation()
                    event.preventDefault()
                    removeHistoryEntry(query)
                  },
                  onKeyDown: function (event) {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.stopPropagation()
                      event.preventDefault()
                      removeHistoryEntry(query)
                    }
                  },
                }, '\u00d7')
                : null)
          })))
        : null

      var idleBlock = h('div', { key: 'idle', className: 'ss-idle' },
        historyBlock,
        h('div', { key: 'hint', className: 'ss-idle-hint' }, t('drop.hint')))

      var errorBlock = h('div', { key: 'error', className: 'ss-state' },
        h('div', null, t('drop.error')),
        st.error ? h('div', { className: 'ss-state-hint' }, st.error) : null,
        h('button', {
          type: 'button',
          className: 'ss-retry',
          onClick: retrySearch,
        }, t('drop.retry')))

      var emptyBlock = h('div', { key: 'empty', className: 'ss-state' },
        h('div', null, t('drop.empty', { q: st.committedQuery })),
        h('div', { className: 'ss-state-hint' }, t('drop.emptyHint')))

      var resultsBlock = h('div', {
        key: 'results',
        className: 'ss-results',
        role: 'listbox',
        'aria-label': t('bar.aria'),
      },
        flatRows.slice((st.page - 1) * PAGE_SIZE, st.page * PAGE_SIZE).map(function (item, index) {
          return h(ResultRow, {
            key: item.rowKey,
            rowKey: item.rowKey,
            item: item,
            index: index,
            active: index === st.activeIndex,
            selected: st.selectedRowKey === item.rowKey,
            busy: st.status === 'loading',
            cached: null,
            expanded: false,
            expanding: false,
            query: st.committedQuery,
            t: t,
            workspaceLabel: workspaceLabel(item.cwd),
            onOpen: function (target) { openHit(target, null) },
            onOpenHit: function (target, hit) { openHit(target, hit) },
            onExpand: expandSession,
          })
        }),
        st.truncated
          ? h('div', { key: 'truncated', className: 'ss-truncated' }, t('drop.truncated'))
          : null)

      // 页签与筛选只属于「已经搜了」的状态。空态（刚点开搜索栏）不该出现——
      // 没有结果可筛的时候，一排页签只会让人以为已经搜过了。
      var typedQuery = st.query.trim()
      var committedQuery = (st.committedQuery || '').trim()
      // 0.2.7：只输入、还没提交（没点「搜索」/按 Enter）时仍显示空态（最近搜索），不出结果态面板；
      // 提交后（loading / 已出结果 / 出错）才进入结果态。
      var hasQuery = st.status === 'loading' || (typedQuery !== '' && typedQuery === committedQuery)
      var content
      if (!hasQuery) content = idleBlock
      else if (st.status === 'error') content = errorBlock
      else if (st.status === 'done' && !displayed.length) content = emptyBlock
      else content = displayed.length ? resultsBlock : null

      var dropdown = st.open && position
        ? h('div', {
          className: 'ss-drop',
          role: 'dialog',
          onClick: onDropClick,
          onWheel: onDropWheel,
          'aria-label': t('bar.aria'),
          style: LANE_MODE ? { WebkitAppRegion: 'no-drag' } : {
            top: position.top,
            left: position.left,
            width: position.width,
            maxHeight: position.maxHeight,
            WebkitAppRegion: 'no-drag',
          },
          onMouseDown: onDropMouseDown,
        },
          // 「会话 / 聊天记录」：常驻，空态也显示——它表达的是「这次搜什么」，
          // 而不是「结果的筛选项」，所以不能跟着 hasQuery 一起消失。
          h('div', { key: 'modes', className: 'ss-modes', role: 'tablist' },
            MODE_TABS.map(function (mode) {
              var modeOn = st.mode === mode
              return h('button', {
                type: 'button',
                key: mode,
                role: 'tab',
                className: 'ss-mode' + (modeOn ? ' is-on' : ''),
                'aria-selected': modeOn,
                onClick: function () { selectMode(mode) },
              }, t('mode.' + mode))
            })),
          hasQuery && st.mode === 'message' ? h('div', { key: 'kinds', className: 'ss-kinds' },
            h('div', { className: 'ss-kind-tabs', role: 'tablist' },
              KIND_TABS.map(function (kind) {
                var on = isKindOn(kind)
                return h('button', {
                  type: 'button',
                  key: kind,
                  role: 'tab',
                  className: 'ss-kind' + (on ? ' is-on' : ''),
                  'aria-selected': on,
                  title: t('kind.hint'),
                  onClick: function () { selectKind(kind) },
                }, t('kind.' + kind))
              })),
            h('button', {
              type: 'button',
              key: 'filter',
              className: 'ss-filter-btn' + (filterActive ? ' is-active' : ''),
              'aria-label': t('filter.open'),
              title: t('filter.open'),
              'aria-expanded': Boolean(st.filterOpen),
              onClick: function () { setState({ filterOpen: !st.filterOpen }) },
            }, h(FilterIcon, { size: 15 }))) : null,
          hasQuery && st.mode === 'message' && st.filterOpen ? h('div', { key: 'filter-panel', className: 'ss-filter-panel' },
            h('div', { className: 'ss-filter-group' },
              h('div', { className: 'ss-filter-label' }, t('filter.sort')),
              h('div', { className: 'ss-filter-chips' },
                SORT_OPTIONS.map(function (option) {
                  var on = st.sort === option.id
                  return h('button', {
                    type: 'button',
                    key: option.id,
                    className: 'ss-filter-chip' + (on ? ' is-on' : ''),
                    'aria-pressed': on,
                    onClick: function () { setSort(option.id) },
                  }, t(option.labelKey))
                }))),
            h('div', { className: 'ss-filter-group' },
              h('div', { className: 'ss-filter-label' }, t('filter.time')),
              h('div', { className: 'ss-filter-chips' },
                TIME_PRESETS.map(function (preset) {
                  var on = st.timePreset === preset.id
                  return h('button', {
                    type: 'button',
                    key: preset.id,
                    className: 'ss-filter-chip' + (on ? ' is-on' : ''),
                    'aria-pressed': on,
                    onClick: function () { setTimePreset(preset.id) },
                  }, t(preset.labelKey))
                })),
              h('div', { className: 'ss-filter-dates' },
                h('input', {
                  type: 'date',
                  className: 'ss-date',
                  value: epochToDayText(st.since),
                  onChange: function (event) { setCustomDate('since', event.target.value) },
                }),
                h('span', { className: 'ss-filter-dash' }, t('time.to')),
                h('input', {
                  type: 'date',
                  className: 'ss-date',
                  value: epochToDayText(st.until),
                  onChange: function (event) { setCustomDate('until', event.target.value) },
                })))) : null,
          statusText !== ''
            ? h('div', { key: 'top', className: 'ss-drop-top' },
              h('span', { className: 'ss-drop-status', role: 'status', 'aria-live': 'polite' }, statusText))
            : null,
          !LANE_MODE && st.status === 'loading'
            ? h('div', { key: 'progress', className: 'ss-progress', 'aria-hidden': 'true' })
            : null,
          h('div', {
            key: 'scroll',
            className: 'ss-drop-scroll' + (st.pageLoading ? ' is-page-loading' : ''),
          }, content),
          // 分页条：比无限滚动更容易判断「还有没有 / 到头了没有」。
          flatRows.length > PAGE_SIZE || st.page > 1
            ? h('div', { key: 'pager', className: 'ss-pager', role: 'navigation', 'aria-label': t('pager.label') },
              h('button', {
                type: 'button',
                key: 'prev',
                className: 'ss-page-btn',
                disabled: st.page <= 1,
                'aria-label': t('pager.prev'),
                onClick: function () { goPage(st.page - 1, flatRows.length) },
              }, '‹'),
              (function () {
                var totalPages = Math.max(1, Math.ceil(flatRows.length / PAGE_SIZE))
                var start = Math.max(1, Math.min(st.page - 2, totalPages - 4))
                var end = Math.min(totalPages, start + 4)
                var buttons = []
                for (var p = start; p <= end; p += 1) {
                  buttons.push(h('button', {
                    type: 'button',
                    key: 'p' + p,
                    className: 'ss-page-btn' + (p === st.page ? ' is-on' : ''),
                    'aria-current': p === st.page ? 'page' : undefined,
                    onClick: (function (target) {
                      return function () { goPage(target, flatRows.length) }
                    })(p),
                  }, String(p)))
                }
                return buttons
              })(),
              h('button', {
                type: 'button',
                key: 'next',
                className: 'ss-page-btn',
                disabled: st.page >= Math.max(1, Math.ceil(flatRows.length / PAGE_SIZE)),
                'aria-label': t('pager.next'),
                onClick: function () { goPage(st.page + 1, flatRows.length) },
              }, '›'),
              // 加载更多：把每个会话的命中上限放大 20 条再来一次。
              // 正文文档有 60 秒缓存，重复搜索不会重新读日志。
              st.hasMoreHits
                ? h('button', {
                  type: 'button',
                  key: 'more',
                  className: 'ss-page-btn ss-load-more',
                  title: t('pager.more'),
                  'aria-label': t('pager.more'),
                  onClick: function () {
                    setState({ hitsLimit: (state.hitsLimit || 20) + 20 })
                    runSearch(state.committedQuery || state.query)
                  },
                }, h('svg', {
                  width: 12,
                  height: 12,
                  viewBox: '0 0 16 16',
                  fill: 'none',
                  'aria-hidden': 'true',
                }, h('path', {
                  d: 'M13.2 8A5.2 5.2 0 1 1 8 2.8c1.6 0 3 .7 3.9 1.8M13.2 2v3.2h-3.2',
                  stroke: 'currentColor',
                  'stroke-width': 1.6,
                  'stroke-linecap': 'round',
                  'stroke-linejoin': 'round',
                })))
                : null)
            : null,
        )
        : null

      return h('div', {
        className: 'ss-root' + (LANE_MODE ? ' is-lane' : '') + (st.open ? ' is-open' : ''),
        style: LANE_MODE && position ? {
          top: position.top + 'px',
          left: position.left + 'px',
          width: position.width + 'px',
          maxHeight: position.maxHeight + 'px',
          // DSH 0.4 的原生搜索框自带全文搜索结果列表（.searchTree 等）铺在左栏里；
          // 只要有查询词就把本面板撑到窗口底，整块盖住原生结果，避免两套结果混在一起。
          // 空态（无查询词）保持自适应高度，和 0.3 一样露出下面的会话列表。
          height: hasQuery ? position.maxHeight + 'px' : undefined,
          WebkitAppRegion: 'no-drag',
        } : { WebkitAppRegion: 'no-drag' },
      },
        st.open
          ? h('button', {
            key: 'back',
            type: 'button',
            className: 'ss-back',
            'aria-label': t('bar.back'),
            title: t('bar.back'),
            // 必须用 mousedown + preventDefault：onClick 之前 input 会先 blur，
            // blur 把浮层关掉后这个按钮已被卸载，click 永远不会触发。
            onMouseDown: function (event) {
              event.preventDefault()
              event.stopPropagation()
              clearQuery(false)
            },
          }, h(BackIcon, { size: 16 }))
          : null,
        // 0.2.7：搜索中 / 翻页加载 / 跳转定位统一只用顶部一条进度条。它必须是 .ss-root 的
        // **直接子元素**，靠 absolute 定位（固定在面板最上沿、不参与 flex 布局）——之前误放在
        // .ss-drop 内，选择器不匹配，成了文档流里的 2px 块，一亮就把下方窗口往下顶 2px。
        LANE_MODE && st.open && laneBusy
          ? h('div', { key: 'lane-progress', className: 'ss-progress ss-lane-progress', role: 'progressbar', 'aria-label': t('drop.searching') })
          : null,
        h('div', {
          className: 'ss-bar',
          ref: wrapRef,
        },
          h('div', { key: 'field', className: 'ss-field' },
          h('span', { className: 'ss-bar-icon' }, h(SearchIcon, { size: 14 })),
          h('input', {
            ref: inputRef,
            className: 'ss-bar-input',
            type: 'text',
            value: st.query,
            placeholder: t('bar.placeholder'),
            'aria-label': t('bar.aria'),
            autoComplete: 'off',
            spellCheck: false,
            onFocus: onFocus,
            onChange: function (event) { updateQuery(event.target.value) },
            onKeyDown: onInputKeyDown,
          }),
          st.query
            ? h('button', {
              key: 'clear',
              type: 'button',
              className: 'ss-bar-clear',
              'aria-label': t('bar.clear'),
              title: t('bar.clear'),
              onMouseDown: function (event) { event.preventDefault() },
              onClick: clearQuery,
            }, h(ClearIcon, { size: 14 }))
            : null),
          dropdown))
    }

    // ── 插件定义 ────────────────────────────────────────────────────────────
    exports.name = PLUGIN_ID
    // 声明 locale 为必需依赖：保证字典与 `props.t` 在首个搜索栏渲染前就绪。
    exports.inject = ['slots', 'locale']

    exports.apply = function (ctx) {
      appCtx = ctx
      var slots = typeof ctx.get === 'function' ? ctx.get('slots') : undefined
      if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') return

      // ── 运行时保护：让官方侧边栏搜索不再进行（0.2.4）──────────────────────
      // 实测（2026-12-27，0.4.0-rc.1）：即使禁用 session-search-sqlite 并重启，官方搜索 UI
      // 仍通过客户端 sessions.searchStream() 拿到结果并渲染 GAkraW_searchTree（「重启插件deepseek」）。
      // 这里在运行时把该入口替换为只产出空终止帧的 async generator：官方 UI 拿不到任何结果，
      // 也不会再向 host 发搜索请求。lane 自己的检索走 host RPC，不经过这个方法。
      // 服务可能稍后才就绪（400ms×最多 60 次重试）；卸载时恢复原方法。
      ctx.effect(function () {
        if (!LANE_MODE) return
        var restored = null
        var tries = 0
        var timer = setInterval(function () {
          if (restored) { clearInterval(timer); return }
          tries += 1
          var svc = appCtx && typeof appCtx.get === 'function' ? appCtx.get('sessions') : undefined
          var blocked = function () {
            return (async function* () {
              // 官方 UI：for await (const frame of frames) … else 分支是终止帧。
              // available:true + 空 items + complete:true → 状态 ready、0 条结果、不重试。
              yield { type: 'done', available: true, complete: true, hasMore: false }
            })()
          }
          if (svc && typeof svc.searchStream === 'function') {
            var assigned = false
            try {
              if (!svc.__laneSearchStreamOrig) { svc.__laneSearchStreamOrig = svc.searchStream; svc.searchStream = blocked }
              assigned = true
            } catch (e) { assigned = false }
            var same = false
            try { same = svc.searchStream === blocked } catch (e) { same = false }
            if (!same) {
              // 实例属性不可写（Cordis 服务代理等）→ 退而修改原型上的方法。
              try {
                var p = Object.getPrototypeOf(svc)
                if (p && typeof p.searchStream === 'function' && p.searchStream !== blocked) {
                  if (!p.__laneSearchStreamOrig) p.__laneSearchStreamOrig = p.searchStream
                  p.searchStream = blocked
                }
              } catch (e2) { /* ignore */ }
              try { same = svc.searchStream === blocked } catch (e) { same = false }
            }
            if (assigned || same) {
              restored = function () {
                try { if (svc.__laneSearchStreamOrig) { svc.searchStream = svc.__laneSearchStreamOrig; delete svc.__laneSearchStreamOrig } } catch (e) { /* ignore */ }
                try { var pp = Object.getPrototypeOf(svc); if (pp && pp.__laneSearchStreamOrig) { pp.searchStream = pp.__laneSearchStreamOrig; delete pp.__laneSearchStreamOrig } } catch (e) { /* ignore */ }
              }
              clearInterval(timer)
            }
          }
          if (!restored && tries >= 60) clearInterval(timer)
        }, 400)
        return function () {
          clearInterval(timer)
          if (restored) restored()
        }
      }, 'session-search: block built-in search')

      var locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
      if (locale !== undefined && typeof locale.register === 'function') {
        ctx.effect(function () {
          return locale.register(NS, { zh: DICT_ZH, en: DICT_EN })
        }, 'session-search: dictionaries')
        if (typeof locale.bind === 'function') {
          try {
            translate = locale.bind(NS)
          } catch (e) {
            translate = fallbackT
          }
        }
      }
      var localized = function (options) {
        if (locale !== undefined) options.locale = NS
        return options
      }

      // 样式注入（去重；只在本次新建时于卸载阶段移除，避免误删别的实例）。
      ctx.effect(function () {
        var tag = ensureCss()
        return function () {
          if (tag && tag.parentNode) tag.parentNode.removeChild(tag)
        }
      }, 'session-search: styles')

      // ── 左栏模式：接管宿主原生搜索框的输入 ──────────────────────────────────
      // 只挂两个 document 级监听（click / input），都从被点元素上溯判断自己管不管：
      // 不观察 DOM、不轮询、不改别人的节点，因此不可能自触发
      // （2026-12-13 renderer 崩溃的根因正是 MutationObserver 自触发）。
      ctx.effect(function () {
        if (!LANE_MODE || typeof document === 'undefined') return

        // 点原生搜索按钮：宿主自己会展开它的输入框——我们**不拦**，这正是「复用」的含义，
        // 这里只负责把自己那块结果区打开。
        function onClick(event) {
          var target = event.target
          if (!target || typeof target.closest !== 'function') return

          // 宿主的 × 是写死的「清空 + 收起搜索框」。在有结果的时候只想要前者：
          // 在捕获阶段截下来，自己清空并回到空态，宿主那个 onClick 就不会执行。
          var clear = target.closest('[class*="clearButton"]')
          if (clear && target.closest('[class*="searchSlot"]')) {
            var hasQuery = (state.query || '').trim() !== ''
              || (state.committedQuery || '').trim() !== ''
            if (hasQuery) {
              event.preventDefault()
              event.stopPropagation()
              setState({
                query: '',
                committedQuery: '',
                items: EMPTY_ITEMS,
                status: 'idle',
                error: null,
                page: 1,
                hitsLimit: 20,
                filterOpen: false,
              })
              writeNativeQuery('')
              return
            }
          }

          if (!target.closest('[class*="searchSlot"]')) return
          // 切换会话后左栏会重建 DOM，旧槽位已经不在了：重绑观察器并强制重算位置，
          // 否则面板会停在上一会话的坐标上——表现为「第一次点开什么都不出现」。
          bindSlot()
          setState({ open: true, positionTick: (state.positionTick || 0) + 1 })
          syncNativePlaceholder()
        }

        // 原生输入框在打字：把值同步过来，由本插件做跨会话的语料级搜索。
        function onInput(event) {
          if (nativeQueryWriteDepth > 0) return
          if (Date.now() < laneRestoreInputGuardUntil && event.isTrusted === false) {
            laneDiag('input-ignored', { v: String((event.target && event.target.value) || '').slice(0, 30) })
            return
          }
          laneDiag('input', { v: String((event.target && event.target.value) || '').slice(0, 30), trusted: event.isTrusted })
          var target = event.target
          if (!target || typeof target.closest !== 'function') return
          if (!target.closest('[class*="searchSlot"]')) return
          var tag = target.tagName
          if (tag !== 'INPUT' && tag !== 'TEXTAREA') return
          updateQuery(target.value)
        }

        // 跟随宿主左栏搜索框的展开状态：它收起（点 ×、Esc、空查询时点外部）就关掉面板。
        // 只观察那一个元素的一个属性，而且我们从不改它——不存在自触发。
        var slotObserver = null
        var slotTimer = null
        function clearLaneClosedState() {
          laneDiag('clear', { q: state.query, committed: !!state.committedQuery, items: (state.items || []).length })
          // 真正收起/关闭：同时作废跳转恢复上下文。
          laneJumpRestorePending = false
          laneJumpGuardUntil = 0
          laneJumpRestore = null
          laneRestoreInputGuardUntil = 0
          // 宿主清空并收起了输入框：把我们的查询一起复位，否则下次打开还是旧结果。
          // 0.2.7：筛选也一并归默认（相关度 / 不限时间 / 全部类型）——完全关闭搜索栏后再打开，
          // 不能还沿用上一次的「今天 + 最早」等筛选。
          setState(Object.assign({
            open: false,
            query: '',
            committedQuery: '',
            items: EMPTY_ITEMS,
            status: 'idle',
            error: null,
            page: 1,
            historyDeleting: false,
            historyExpanded: false,
          }, defaultFilters()))
        }
        function bindSlot() {
          var slot = document.querySelector('[class*="searchSlot"]')
          if (!slot) return false
          // 允许重复调用：切换会话后槽位元素会换一个，旧观察器必须断开。
          if (slotObserver !== null) {
            slotObserver.disconnect()
            slotObserver = null
          }
          slotObserver = new MutationObserver(function () {
            laneDiag('obs', { exp: /searchSlotExpanded/.test(slot.className), guard: Date.now() < laneJumpGuardUntil, q: state.query, committed: !!state.committedQuery, items: (state.items || []).length, open: state.open })
            if (/searchSlotExpanded/.test(slot.className)) {
              // 宿主把搜索框展开了（点按钮 / 快捷键 / 切回来）：面板跟着开。
              // 由状态驱动而不是靠这一次 click，切换会话后也不会漏掉。
              setState({ open: true, positionTick: (state.positionTick || 0) + 1 })
              syncNativePlaceholder()
              return
            }
            // 0.4：切会话（包括 lane 自己点结果跳转）会重建左栏，槽位元素换新。
            // 旧槽位失去 expanded 不代表用户收起了搜索：若 DOM 里已有新槽位，改绑它并保留状态。
            var fresh = document.querySelector('[class*="searchSlot"]')
            if (fresh && fresh !== slot) {
              bindSlot()
              return
            }
            if (Date.now() < laneJumpGuardUntil) {
              // 刚发起的跳转的过渡期：宿主切会话会重建/短暂收起搜索框——不要清空查询与结果。
              // 300ms 后尝试立即恢复（重新展开宿主搜索框 + 写回查询）；guard 到期后还有兜底。
              setTimeout(function () {
                if (typeof recheckLaneClosedAfterJump === 'function') {
                  try { recheckLaneClosedAfterJump() } catch (e) { /* ignore */ }
                }
              }, 300)
              return
            }
            clearLaneClosedState()
          })
          slotObserver.observe(slot, { attributes: true, attributeFilter: ['class'] })
          // 绑定时就已经是展开态（切换会话后转回来）：立刻补一次打开。
          if (/searchSlotExpanded/.test(slot.className)) {
            setState({ open: true, positionTick: (state.positionTick || 0) + 1 })
            syncNativePlaceholder()
            if (state.query) {
              // 新槽位的输入框可能是空的：只在值确实不一致时写回；
              // writeNativeQuery 派发的 input 已被 onInput 忽略，不会再触发一次搜索/回到第一页。
              setTimeout(function () {
                try {
                  var now = document.querySelector('[class*="searchSlot"] input')
                  if (now && now.value !== state.query) writeNativeQuery(state.query)
                } catch (e) { /* ignore */ }
              }, 40)
            }
          }
          return true
        }
        rebindLaneSlot = bindSlot
        // 跳转后恢复 lane 面板：宿主切会话可能把搜索框收起或清空查询/结果。
        // 由 observer 收起分支（300ms 后）/rebind 定时器尾段调用；laneJumpRestorePending 防重入。
        function restoreJumpedSearch() {
          if (!laneJumpRestorePending) return
          var snap = laneJumpRestore
          laneJumpRestorePending = false
          laneJumpRestore = null
          if (!snap) return
          laneRestoreInputGuardUntil = Math.max(laneRestoreInputGuardUntil, Date.now() + 3000)
          var cur = document.querySelector('[class*="searchSlot"]')
          laneDiag('restore', { snapQ: snap && snap.query, stateQ: state.query, committed: !!state.committedQuery, items: (state.items || []).length, exp: !!(cur && /searchSlotExpanded/.test(cur.className)) })
          if (!cur) { clearLaneClosedState(); return }
          // 0.4 切会话后宿主可能把搜索框收起：lane 主动重新展开它（模拟点搜索框，宿主 onClick → changeSearchExpanded(true)）。
          if (!/searchSlotExpanded/.test(cur.className)) {
            var trigger = cur.querySelector('[class*="search"]')
            if (trigger && typeof trigger.click === 'function') { try { trigger.click() } catch (e) { /* ignore */ } }
          }
          // 跳转已改变当前会话：sessionScope 必须同步为新会话，否则 600ms 轮询会再次判定「切了会话」并清空。
          var liveSession = null
          try { liveSession = readCurrentSessionId() } catch (e) { liveSession = null }
          // 如果宿主清空了查询/结果，用跳转前的快照恢复；否则只重新 open。
          if (!state.query && snap.query) {
            setState(Object.assign({}, snap, { sessionScope: liveSession || state.sessionScope, open: true, positionTick: (state.positionTick || 0) + 1, jumping: state.jumping }))
          } else {
            setState({ sessionScope: liveSession || state.sessionScope, open: true, positionTick: (state.positionTick || 0) + 1, jumping: state.jumping })
          }
          try { syncNativePlaceholder() } catch (e) { /* ignore */ }
          laneJumpGuardUntil = 0
          setTimeout(function () {
            try { if (snap.query && state.query) writeNativeQuery(state.query) } catch (e) { /* ignore */ }
            // 展开没成功（宿主不给开）就退回关闭，避免留下没有输入框的空面板。
            setTimeout(function () {
              var now = document.querySelector('[class*="searchSlot"]')
              if (!now || !/searchSlotExpanded/.test(now.className)) clearLaneClosedState()
            }, 500)
          }, 160)
        }
        recheckLaneClosedAfterJump = function () {
          if (laneJumpRestorePending) { restoreJumpedSearch(); return }
          if (Date.now() < laneJumpGuardUntil) return
          var now = document.querySelector('[class*="searchSlot"]')
          if (!now || !/searchSlotExpanded/.test(now.className)) clearLaneClosedState()
        }
        if (!bindSlot()) {
          // 首帧可能还没渲染出左栏：低频重试，10 秒后放弃（不做全局观察）。
          var tries = 0
          slotTimer = setInterval(function () {
            tries += 1
            if (bindSlot() || tries >= 20) {
              if (slotTimer !== null) clearInterval(slotTimer)
              slotTimer = null
            }
          }, 500)
        }

        // DSH 0.4：宿主在 document 捕获阶段监听 click——展开态且查询词为空时，
        // 点在搜索框 searchRoot 之外的任何位置都会收起搜索框。本面板挂在 shell.overlay，
        // 不在 searchRoot 里 → 空态点面板内任何按钮（页签、最近搜索、筛选…）都会被
        // 宿主当成「点外部」收起输入框，面板随之退出。
        // 在 window 捕获阶段（一定早于 document 捕获）临时让 searchRoot.contains(target)
        // 对面板 `.ss-root` 内的目标返回 true，宿主就不会当作外部点击；随后恢复原方法。
        function onWindowClickCapture(event) {
          if (!LANE_MODE) return
          var t = event.target
          if (!t || typeof t.closest !== 'function') return
          if (!t.closest('.ss-root')) {
            // 用户点了 lane 面板之外、但属于宿主搜索槽位的东西（×、搜索框本身等）：
            // 取消跳转保护，让真实收起立即生效，不用等 guard 到期。
            if (t.closest('[class*="searchSlot"]')) { laneJumpGuardUntil = 0; laneJumpRestore = null }
            return
          }
          var slot = document.querySelector('[class*="searchSlot"]')
          if (!slot) return
          var root = slot.querySelector('[class*="search"]')
          if (!root || typeof root.contains !== 'function') return
          if (root.contains.__dshLanePatched) return
          var orig = root.contains
          var patched = function (node) {
            if (node && typeof node.closest === 'function' && node.closest('.ss-root')) return true
            return orig.call(this, node)
          }
          patched.__dshLanePatched = true
          root.contains = patched
          setTimeout(function () {
            if (root.contains === patched) delete root.contains
          }, 0)
        }

        function onWindowKeyCapture(event) {
          // Esc 收起宿主搜索框时同样取消跳转保护，避免延迟关闭。
          if (event.key === 'Escape') { laneJumpGuardUntil = 0; laneJumpRestore = null }
        }

        if (LANE_MODE && typeof document !== 'undefined' && document.documentElement) {
          document.documentElement.classList.add('dsh-lane-active')
        }
        document.addEventListener('click', onClick, true)
        document.addEventListener('input', onInput, true)
        window.addEventListener('click', onWindowClickCapture, true)
        window.addEventListener('keydown', onWindowKeyCapture, true)
        return function () {
          document.removeEventListener('click', onClick, true)
          document.removeEventListener('input', onInput, true)
          window.removeEventListener('click', onWindowClickCapture, true)
          window.removeEventListener('keydown', onWindowKeyCapture, true)
          if (LANE_MODE && typeof document !== 'undefined' && document.documentElement) {
            document.documentElement.classList.remove('dsh-lane-active')
            setState({ officialSearchActive: false })
          }
          if (slotTimer !== null) clearInterval(slotTimer)
          if (slotObserver !== null) slotObserver.disconnect()
          rebindLaneSlot = null
          recheckLaneClosedAfterJump = null
        }
      }, 'session-search: lane input')

      // 插件卸载时停掉 toast 计时器与定位轮询。
      ctx.effect(function () {
        return function () {
          jumpToken += 1
          cancelSearch()
          clearToast()
        }
      }, 'session-search: runtime timers')

      // 注册位置：
      // - 左栏模式 → shell.overlay（frame 级），自己 fixed 定位贴左栏。
      //   不塞进 conversation.header.leading：那里在会话头部，父级若带 transform/overflow
      //   会把 fixed 劫持成 absolute，位置就飘了。
      // - 旧模式 → conversation.header.leading（会话头部那一排）。
      // 教训：不要往 conversation.session.header（single 槽）注入第二个贡献者，
      // 那会破坏 __ModuleLoader__ 的注册状态，导致整个桌面端起不来（2026-12-11 事故）。
      if (LANE_MODE) {
        slots.inject('shell.overlay', function () {
          return slots.register(localized({
            name: 'shell.overlay',
            id: 'session-search-lane',
            order: 59,
          }), SearchBar)
        })
      } else {
        slots.inject('conversation.header.leading', function () {
          return slots.register(localized({
            name: 'conversation.header.leading',
          }), SearchBar)
        })
      }

      // 全局 toast：frame 级 overlay，点击穿透。
      slots.inject('shell.overlay', function () {
        return slots.register(localized({
          name: 'shell.overlay',
          id: 'session-search-toast',
          order: 60,
        }), ShellToast)
      })
    }

    return module.exports
  },
})
