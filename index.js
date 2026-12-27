/**
 * Host 半 v2：会话全文搜索的「快速首屏 + 按需展开」HTTP API。
 *
 * v1 的瓶颈（已实测定位）：`searchSessions` / `searchEvents` 每次调用都会触发
 * 一次串行 reconcile。v1 对每个入选会话各调一次 `searchEvents`，再加上逐会话
 * `readSession`（算 turn）与 `readTitleSnapshots`（读日志折叠标题），13 个会话
 * 就是十几次 reconcile + 十几次全量日志读取，单次搜索 3~4s。
 *
 * v2 的取舍：把「首屏」做到只剩一次索引调用，其余全部按需。
 *
 *   - `search`   ：listSessions（有 15s 可见性缓存）→ searchSessions 一次
 *                  （最多沿 nextCursor 再翻 1 页）→ 直接返回。**不调**
 *                  `searchEvents` / `readTitleSnapshots` / `readSession`，
 *                  所以 title=null、turn=null、hits 只有 best 一条。
 *   - `expand`   ：用户点「N 处匹配」时才调 `searchEvents(limit 6)` 补多命中，
 *                  并用 turn 缓存回填每条命中的 turn。
 *   - `locate`   ：用户点结果时才把 seq 换算成 turn（turn 缓存 / readSession
 *                  二分），供客户端滚动定位。
 *   - 预热       ：插件激活 2.5s 后后台触发一次最便宜的 `searchSessions`，把
 *                  `openAt:'first-search'` 的索引构建 / 首次 reconcile 前移，
 *                  让用户真正第一次搜索时不用再等 4~6s。
 *
 * 通用约定沿用 SPEC.md §2：HTTP 200 + `{ ok, ... }`、64 KiB body 上限、
 * 非 POST 回 405、`res.on('close')` abort、错误码 bad-request / unavailable /
 * search-failed（v2 新增 not-found）。单文件 ESM，零第三方依赖。
 *
 * @module dsh-session-search-lane
 */

/** 路由路径；必须与 client.js 里的 fetch 地址一致。 */
const API_PATH = '/dsh-session-search/api'

/** 请求体硬上限：64 KiB。 */
const MAX_BODY_BYTES = 64 * 1024

/** 关键词长度上限（按 Unicode 码点计）。 */
const MAX_QUERY_CHARS = 200

/** sessionId 长度上限（uuid 远小于此，纯防御）。 */
const MAX_SESSION_ID_CHARS = 200

/** 首屏返回的会话条数：默认 20，允许 1..30。 */
const DEFAULT_SESSION_LIMIT = 20
// 结果太少的抱怨来自这里：原来上限只有 30 个会话，用户的会话量远大于此。
// 单次 200 个会话（每会话一条最佳命中）在前端是可渲染的量级。
const MAX_SESSION_LIMIT = 200

/** 每个会话默认 / 最多收集的命中条数（前端「加载更多」逐步放大）。 */
const DEFAULT_HITS_PER_SESSION = 20
const MAX_HITS_PER_SESSION = 200

/**
 * 首屏主搜索的单页大小与最多翻页数。
 *
 * v2 的核心约束：一次 search 最多 2 次 `searchSessions` 调用（首页 + 至多
 * 沿 nextCursor 再翻 1 页）。每次调用都是一次 reconcile，翻得越多越慢。
 */
const SESSION_PAGE_LIMIT = 60
const MAX_SESSION_PAGES = 2

/** expand 时单个会话最多补取的事件命中数。 */
const EXPAND_HITS_LIMIT = 6

/**
 * 默认（正文）模式下多收的候选会话数。
 *
 * FTS 的 assistant/message 文档包含 tool-call 参数、附件名等非正文内容，
 * 所以默认模式要读会话日志把「只命中工具/附件」的会话过滤掉；多收几个候选
 * 才能在过滤后仍然凑满 limit。
 */
const EXTRA_CANDIDATES = 6

/** 正文校验（readSession）的并发上限与分批大小。 */
const BODY_VERIFY_CONCURRENCY = 12
const BODY_VERIFY_BATCH = 20

/** 首屏结果缓存：15 秒 / 32 项（吃「改一个字又退回来」的重复查询）。 */
const SEARCH_CACHE_TTL_MS = 15_000
const SEARCH_CACHE_MAX_ENTRIES = 32

/** listSessions 可见性缓存：15 秒。 */
const VISIBILITY_CACHE_TTL_MS = 15_000
const VISIBILITY_CACHE_MAX_ENTRIES = 8
const VISIBILITY_CACHE_KEY = 'corpus'

/** expand 结果缓存：60 秒 / 64 项。 */
const EXPAND_CACHE_TTL_MS = 60_000
const EXPAND_CACHE_MAX_ENTRIES = 64

/** turn 映射缓存：60 秒 / 64 项（readSession 是全量日志读取，必须缓存）。 */
const TURN_MAP_TTL_MS = 60_000
const TURN_MAP_MAX_ENTRIES = 64

/** 后台预热：延迟与查询（只需触发索引构建，结果直接丢弃）。 */
const WARMUP_DELAY_MS = 2_500
const WARMUP_QUERY = 'a'

/** 意外错误的日志节流窗口：同一类问题不要每个请求都刷屏。 */
const WARN_THROTTLE_MS = 60_000

// ── 模块级缓存 ─────────────────────────────────────────────────────────────
//
// SPEC-v2 要求这些缓存是「模块级」的：它们跨请求存活，即使面板反复挂载/卸载
// 也保持热度；插件模块被整体重载时自然清空。

/** 首屏结果缓存：key = query\0includeTools\0cwd\0limit。 */
const searchCache = new Map()

/** 可见性缓存：key 目前只有 'corpus'（保留 Map 形态是为了将来按 scope 分区）。 */
const visibilityCache = new Map()

/** expand 结果缓存：key = sessionId\0query\0includeTools。 */
const expandCache = new Map()

/** turn 映射缓存：sessionId → { ranges, updatedAt }。 */
const turnCache = new Map()

/** 上一次意外错误日志的时间戳（日志节流用）。 */
let lastWarnAt = 0

/**
 * 读缓存（带 TTL + LRU 触摸）。
 * @returns 缓存值；未命中 / 过期返回 undefined。
 */
function cacheRead(cache, key, ttlMs) {
  const entry = cache.get(key)
  if (entry === undefined) return undefined
  if (Date.now() - entry.at >= ttlMs) {
    cache.delete(key)
    return undefined
  }
  // 命中后移到 Map 尾部，维持 LRU 顺序。
  cache.delete(key)
  cache.set(key, entry)
  return entry.value
}

/** 写缓存（覆盖旧值 + 超出上限时淘汰最旧条目）。 */
function cacheWrite(cache, key, value, maxEntries) {
  cache.delete(key)
  cache.set(key, { at: Date.now(), value })
  while (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
}

/** 有并发上限的 map（保持输入顺序）；mapper 自己处理业务失败。 */
async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length)
  let next = 0
  const workerCount = Math.max(1, Math.min(concurrency, items.length))
  const workers = []
  for (let worker = 0; worker < workerCount; worker += 1) {
    workers.push((async () => {
      for (;;) {
        const index = next
        next += 1
        if (index >= items.length) return
        results[index] = await mapper(items[index], index)
      }
    })())
  }
  await Promise.all(workers)
  return results
}

// ── 基础工具 ────────────────────────────────────────────────────────────────

/**
 * 业务错误：`code` 直接进入响应体的 `error.code`。
 * 用它区分「可预期的客户端/环境错误」和「代码缺陷」，最外层 catch 只需
 * `instanceof` 判断即可。
 */
class ApiError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ApiError'
    this.code = code
  }
}

/** 统一错误响应体。 */
function fail(code, message) {
  return { ok: false, error: { code, message } }
}

/** 把任意异常转成可读文本（不泄漏堆栈）。 */
function errorMessage(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/** sessionQuery 抛出的错误都带闭合的 `code`（见 SessionQueryError）。 */
function isSessionQueryCode(error, code) {
  return error !== null && typeof error === 'object' && error.code === code
}

/**
 * 写 JSON 响应：业务响应一律 HTTP 200；连接已关闭时静默丢弃。
 */
function sendJson(res, status, payload) {
  if (res === null || typeof res !== 'object') return
  if (res.writableEnded === true || res.destroyed === true) return
  try {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify(payload))
  } catch {
    // 客户端断开后无需任何补偿。
  }
}

/**
 * 读取并解析 JSON 请求体（上限 64 KiB）。
 *
 * 超限时只拒绝、不 destroy（保证错误 JSON 还能写回），并 resume() 抽干剩余
 * 字节，避免 keep-alive 连接因未消费请求体卡住。`signal` 来自 `res` 的 close。
 */
function readJsonBody(req, signal) {
  return new Promise((resolve, reject) => {
    if (req === null || typeof req !== 'object' || typeof req.on !== 'function') {
      reject(new ApiError('bad-request', '请求对象不可读'))
      return
    }

    const chunks = []
    let received = 0
    let settled = false

    const onData = (chunk) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      received += buffer.length
      if (received > MAX_BODY_BYTES) {
        settle(reject, new ApiError('bad-request', `请求体超过 ${MAX_BODY_BYTES / 1024} KiB 上限`))
        if (typeof req.resume === 'function') req.resume()
        return
      }
      chunks.push(buffer)
    }
    const onEnd = () => {
      if (settled) return
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        settle(resolve, {})
        return
      }
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        settle(reject, new ApiError('bad-request', '请求体不是合法 JSON'))
        return
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        settle(reject, new ApiError('bad-request', '请求体必须是 JSON 对象'))
        return
      }
      settle(resolve, parsed)
    }
    const onError = () => settle(reject, new ApiError('bad-request', '读取请求体失败'))
    const onAborted = () => settle(reject, new ApiError('aborted', '请求已取消'))

    function settle(fn, value) {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }

    function cleanup() {
      if (typeof req.removeListener === 'function') {
        req.removeListener('data', onData)
        req.removeListener('end', onEnd)
        req.removeListener('error', onError)
        req.removeListener('aborted', onAborted)
      }
      if (signal !== undefined && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAborted)
      }
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
    if (signal !== undefined && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAborted, { once: true })
      if (signal.aborted === true) onAborted()
    }
  })
}

// ── 参数校验 ────────────────────────────────────────────────────────────────

/** 校验关键词：trim 后 1..200 码点，禁止 NUL。 */
function normalizeQuery(rawQuery) {
  if (typeof rawQuery !== 'string') throw new ApiError('bad-request', 'query 必须是字符串')
  if (rawQuery.includes('\u0000')) throw new ApiError('bad-request', 'query 不能包含 NUL 字符')
  const query = rawQuery.trim()
  if (query.length === 0) throw new ApiError('bad-request', 'query 不能为空')
  if ([...query].length > MAX_QUERY_CHARS) {
    throw new ApiError('bad-request', `query 不能超过 ${MAX_QUERY_CHARS} 个字符`)
  }
  return query
}

/** 校验会话数上限（1..30，默认 20）。 */
function normalizeLimit(rawLimit) {
  if (rawLimit === undefined || rawLimit === null) return DEFAULT_SESSION_LIMIT
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_SESSION_LIMIT) {
    throw new ApiError('bad-request', `limit 必须是 1..${MAX_SESSION_LIMIT} 的整数`)
  }
  return rawLimit
}

/** 校验 includeTools（可选布尔）。 */
function normalizeIncludeTools(rawIncludeTools) {
  if (rawIncludeTools === undefined || rawIncludeTools === null) return false
  if (typeof rawIncludeTools !== 'boolean') {
    throw new ApiError('bad-request', 'includeTools 必须是布尔值')
  }
  return rawIncludeTools
}

/** 校验 cwd（可选路径字符串；空串按「全部工作区」处理）。 */
function normalizeCwd(rawCwd) {
  if (rawCwd === undefined || rawCwd === null) return undefined
  if (typeof rawCwd !== 'string') throw new ApiError('bad-request', 'cwd 必须是字符串')
  const cwd = rawCwd.trim()
  if (cwd.includes('\u0000')) throw new ApiError('bad-request', 'cwd 不能包含 NUL 字符')
  return cwd === '' ? undefined : cwd
}

/**
 * 归一化「搜索范围限定到某个会话」。非法输入一律当「不限」而不是报错——
 * 这是一个可选收窄条件，选项坏掉不该让整次搜索失败。
 */
function normalizeSessionScope(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.includes('\u0000')) return null
  if ([...trimmed].length > MAX_SESSION_ID_CHARS) return null
  return trimmed
}

/** 校验 sessionId（非空、≤200 码点、不含 NUL）。 */
function normalizeSessionId(rawSessionId) {
  if (typeof rawSessionId !== 'string') throw new ApiError('bad-request', 'sessionId 必须是字符串')
  if (rawSessionId.includes('\u0000')) throw new ApiError('bad-request', 'sessionId 不能包含 NUL 字符')
  const sessionId = rawSessionId.trim()
  if (sessionId === '') throw new ApiError('bad-request', 'sessionId 不能为空')
  if ([...sessionId].length > MAX_SESSION_ID_CHARS) {
    throw new ApiError('bad-request', `sessionId 不能超过 ${MAX_SESSION_ID_CHARS} 个字符`)
  }
  return sessionId
}

/** 归一化 search 请求。 */
function normalizeSearchRequest(body) {
  return {
    query: normalizeQuery(body.query),
    limit: normalizeLimit(body.limit),
    includeTools: normalizeIncludeTools(body.includeTools),
    cwd: normalizeCwd(body.cwd),
    kinds: normalizeKinds(body.kinds),
    sessionId: normalizeSessionScope(body.sessionId),
    // 搜索维度：'message'（默认，向后兼容）搜正文；'session' 只搜会话标题。
    mode: body.mode === 'session' ? 'session' : 'message',
    sort: normalizeSort(body.sort),
    since: normalizeTimestamp(body.since),
    until: normalizeTimestamp(body.until),
    hitsLimit: Number.isInteger(body.hitsLimit) && body.hitsLimit > 0
      ? Math.min(body.hitsLimit, MAX_HITS_PER_SESSION)
      : DEFAULT_HITS_PER_SESSION,
  }
}

/**
 * 时间范围过滤。用户的原话是「我想回忆之前你或者我说过的某句话，有印象说明是
 * 近几天发生的事」——所以时间是**离散档位 + 可选精确到天**，不是自由滑动范围。
 * 这里收 epoch 毫秒，`since` 含界、`until` 含界（用户选同一天应当能搜到当天全部）。
 */
function normalizeTimestamp(raw) {
  if (raw === undefined || raw === null) return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0) return null
  return Math.trunc(value)
}

/** 归一化排序：`relevance`（相关度，默认）/ `newest`（最新优先）/ `oldest`（最早优先）。 */
function normalizeSort(raw) {
  if (raw === 'newest' || raw === 'oldest') return raw
  return 'relevance'
}

/** 归一化消息类型筛选：user / assistant / tool / steering；未提供或空 → null（不限）。 */
function normalizeKinds(value) {
  if (!Array.isArray(value)) return null
  const out = []
  for (const kind of value) {
    if (kind === 'user' || kind === 'assistant' || kind === 'tool' || kind === 'steering') {
      if (!out.includes(kind)) out.push(kind)
    }
  }
  return out.length === 0 ? null : out
}

/**
 * 从事件类型粗略推断消息分类（不做正文读取，给 FTS 结果打标签用）。
 * `user/message` 无法再细分 user / steering——要精确必须读正文，
 * 所以这里只保证 assistant / tool / steering(compaction) 三类准确。
 */
function kindOfEventType(type) {
  if (type === 'user/message') return 'user'
  if (type === 'assistant/message') return 'assistant'
  if (type === 'tool/call' || type === 'tool/result') return 'tool'
  if (type === 'compaction/summary') return 'steering'
  return null
}

/** 归一化 expand 请求（`seq` 是客户端首屏命中的事件位置，用于兜底锚点）。 */
function normalizeExpandRequest(body) {
  let seq = null
  if (body.seq !== undefined && body.seq !== null) {
    if (!Number.isInteger(body.seq) || body.seq < 0) {
      throw new ApiError('bad-request', 'seq 必须是非负整数或 null')
    }
    seq = body.seq
  }
  return {
    sessionId: normalizeSessionId(body.sessionId),
    query: normalizeQuery(body.query),
    includeTools: normalizeIncludeTools(body.includeTools),
    seq,
  }
}

/**
 * 搜索结果只取「当前可见表面」的事件，并可选纳入工具调用/结果。
 * `surface: current` 保证不会把已被替换/压缩掉的影子事件算作命中。
 */
function buildEventFilters(includeTools) {
  void includeTools
  // 只搜「用户消息」和「助手消息」：思考块就在 assistant/message 的 content 里，
  // 不需要 tool/* 与 compaction 事件——那两类命中点进去跳转异常，且没有回忆价值。
  const types = ['user/message', 'assistant/message']
  return [
    { kind: 'type', values: types },
    { kind: 'surface', values: ['current'] },
  ]
}

// ── 服务与错误包装 ──────────────────────────────────────────────────────────

/** 取 sessionQuery 服务；缺失时返回 null（cordis 的 get 可能抛错，一并兜住）。 */
function getSessionQuery(ctx) {
  try {
    return ctx.get('sessionQuery') ?? null
  } catch {
    return null
  }
}

/** 是否是可用的全文搜索实现（防止只挂载了基类、没有 FTS 后端）。 */
function hasSearchApi(provider) {
  return provider !== null
    && typeof provider === 'object'
    && typeof provider.listSessions === 'function'
    && typeof provider.searchSessions === 'function'
    && typeof provider.searchEvents === 'function'
}

/** 取 provider，缺失时抛出 SPEC 约定的 unavailable。 */
function requireProvider(ctx) {
  const provider = getSessionQuery(ctx)
  if (provider === null || !hasSearchApi(provider)) {
    throw new ApiError(
      'unavailable',
      '当前配置未挂载会话全文索引（@deepseek-ai/dsh-session-query）',
    )
  }
  return provider
}

/** 把搜索链路上的任意异常包装成稳定的错误码。 */
function wrapSearchFailure(error, signal) {
  if (error instanceof ApiError) return error
  if (signal.aborted === true) return new ApiError('aborted', '请求已取消')
  return new ApiError('search-failed', errorMessage(error))
}

/** 简单延迟（重试退避用）。 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 会话日志观察偶发不稳定（live 会话正在被写入）时重试整个 FTS 操作。
 * 索引后端只内部重试一次；这里再补几次，避免用户在一次正在生成的会话里
 * 搜索时偶尔报错。
 */
async function withPersistenceRetry(operation) {
  let lastError
  for (let attempt = 0; attempt < PERSISTENCE_RETRY_ATTEMPTS; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      lastError = error
      // SESSION_QUERY_STALE_CURSOR：翻页期间索引语料变了（有新消息写入），
      // 游标失效。整个 collectSessions 重来一次通常就成功——不重试的话
      // 用户会看到「cursor is stale」这种他无法处理的技术错误。
      const retryable = isSessionQueryCode(error, 'SESSION_QUERY_PERSISTENCE_FAILED') ||
        isSessionQueryCode(error, 'SESSION_QUERY_STALE_CURSOR')
      if (!retryable || attempt === PERSISTENCE_RETRY_ATTEMPTS - 1) {
        throw error
      }
      await delay(PERSISTENCE_RETRY_DELAY_MS * (attempt + 1))
    }
  }
  throw lastError
}

/**
 * 意外错误日志节流：60 秒内最多一条。
 * 预期内的 ApiError（bad-request / not-found / search-failed 等）不记录，
 * 避免客户端重试把日志刷屏。
 */
function warnThrottled(ctx, error) {
  const now = Date.now()
  if (now - lastWarnAt < WARN_THROTTLE_MS) return
  lastWarnAt = now
  try {
    const logger = ctx.logger
    if (logger !== null && logger !== undefined && typeof logger.warn === 'function') {
      logger.warn(error instanceof Error ? error : new Error(String(error)))
    }
  } catch {
    // 日志失败无所谓。
  }
}

// ── 可见性 ──────────────────────────────────────────────────────────────────

/**
 * 从 `listSessions()` 的语料里筛出可见会话。
 *
 * 与侧栏语义一致：没有 cwd 的会话（匿名/内部会话）不展示；origin 为 subagent
 * 的子代理会话不展示。搜索索引返回的 header 是精简列、不含 origin，所以
 * 可见性必须以语料列表为准（它也是输出字段和 cwd 过滤的权威来源）。
 */
function collectVisibleSessions(records) {
  const visibleIds = new Set()
  const headers = new Map()
  const liveIds = new Set()
  if (!Array.isArray(records)) return { visibleIds, headers, liveIds }
  for (const record of records) {
    const header = record !== null && typeof record === 'object' ? record.header : null
    if (header === null || typeof header !== 'object') continue
    if (typeof header.id !== 'string' || header.id === '') continue
    if (header.cwd === null || header.cwd === undefined) continue
    if (header.origin === 'subagent') continue
    visibleIds.add(header.id)
    headers.set(header.id, header)
    if (record.live === true) liveIds.add(header.id)
  }
  return { visibleIds, headers, liveIds }
}

/**
 * 带 15 秒缓存的可见性读取。
 *
 * `search` / `expand` / `locate` 共用同一份缓存（同一个语料，key 固定为
 * 'corpus'），所以一次 search 之后紧跟的 expand/locate 不会再列一次语料。
 * 缓存只在 listSessions 成功返回后写入（abort / 失败不写）。
 */
async function getVisibleSessions(provider, signal) {
  const cached = cacheRead(visibilityCache, VISIBILITY_CACHE_KEY, VISIBILITY_CACHE_TTL_MS)
  if (cached !== undefined) return cached

  let records
  try {
    records = await provider.listSessions(signal)
  } catch (error) {
    throw wrapSearchFailure(error, signal)
  }
  if (signal.aborted === true) throw new ApiError('aborted', '请求已取消')

  const visible = collectVisibleSessions(records)
  cacheWrite(visibilityCache, VISIBILITY_CACHE_KEY, visible, VISIBILITY_CACHE_MAX_ENTRIES)
  return visible
}

// ── 首屏搜索（只碰一次索引） ────────────────────────────────────────────────

/**
 * 首屏主搜索翻页。
 *
 * 沿 `nextCursor` 最多翻 `MAX_SESSION_PAGES - 1` 次（v2 总共 ≤2 次调用）；
 * 按会话去重并保持索引顺序；收集到 `sessionLimit + 1` 个会话就停（多出的
 * 那个只用于判 `truncated`）。`SESSION_QUERY_STALE_CURSOR`（索引在翻页期间
 * 变化）时清空游标和已收集结果、从头再来一次。
 */
async function paginateSessionHits(provider, options) {
  const {
    query, eventFilters, sessionLimit, cwd, visibleIds, headers, pageLimit, signal,
  } = options

  const collected = []
  const seen = new Set()
  let cursor
  let pages = 0
  let restarted = false
  let truncated = false

  while (pages < MAX_SESSION_PAGES) {
    pages += 1
    if (signal.aborted === true) throw new ApiError('aborted', '请求已取消')

    let page
    try {
      page = await provider.searchSessions({
        query,
        eventFilters,
        limit: pageLimit,
        // 首页不传 cursor（传 undefined 会被后端当成非法游标）。
        ...(cursor === undefined ? {} : { cursor }),
      }, { signal })
    } catch (error) {
      if (isSessionQueryCode(error, 'SESSION_QUERY_STALE_CURSOR') && !restarted) {
        // 索引在翻页期间发生变化：游标作废，清空后完整重来一次。
        restarted = true
        cursor = undefined
        collected.length = 0
        seen.clear()
        pages = 0
        continue
      }
      throw error
    }

    const items = Array.isArray(page?.items) ? page.items : []
    let reachedLimit = false

    for (const hit of items) {
      const hitHeader = hit !== null && typeof hit === 'object' ? hit.header : null
      const sessionId = hitHeader !== null && typeof hitHeader === 'object' ? hitHeader.id : null
      // 1) 只保留可见会话；2) bestMatch 必须属于该会话，避免索引串线。
      if (typeof sessionId !== 'string' || !visibleIds.has(sessionId)) continue
      if (hit.bestMatch === null || typeof hit.bestMatch !== 'object') continue
      if (hit.bestMatch.sessionId !== sessionId) continue

      // header 以语料列表为准（索引 header 缺 origin 等字段）。
      const header = headers.get(sessionId) ?? hitHeader
      if (cwd !== undefined && header.cwd !== cwd) continue
      if (seen.has(sessionId)) continue

      seen.add(sessionId)
      collected.push({ header, bestMatch: hit.bestMatch })
      if (collected.length > sessionLimit) {
        reachedLimit = true
        break
      }
    }

    if (reachedLimit) {
      truncated = true
      break
    }

    cursor = typeof page?.nextCursor === 'string' && page.nextCursor !== '' ? page.nextCursor : undefined
    if (cursor === undefined) break
  }

  // 判据只认「真的被 limit 截掉」：collected 比 sessionLimit 多，说明还有会话没过完。
  // 不能用 `cursor !== undefined` 判断——cursor 只表示索引里还有更多候选，
  // 而索引几乎总有下一页（即使该词在其余会话里从未出现过），
  // 那样会让「只命中 2 个会话」的搜索也一直挂着「结果较多」的提示。
  truncated = collected.length > sessionLimit

  return {
    items: collected.slice(0, sessionLimit),
    truncated,
  }
}

/**
 * 主搜索入口：单页 limit 固定 60；若后端配置的 maxLimit 更小会抛
 * `SESSION_QUERY_INVALID_LIMIT`，此时减半并从第一页重试一次（游标指纹包含
 * limit，不能续翻页）。这是 v1 保留下来的错误降级路径，属异常分支。
 */
async function collectSessions(provider, options) {
  let pageLimit = SESSION_PAGE_LIMIT
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await paginateSessionHits(provider, { ...options, pageLimit })
    } catch (error) {
      lastError = error
      if (isSessionQueryCode(error, 'SESSION_QUERY_INVALID_LIMIT') && pageLimit > 1) {
        pageLimit = Math.max(1, Math.floor(pageLimit / 2))
        continue
      }
      throw error
    }
  }
  throw lastError ?? new ApiError('search-failed', '会话搜索失败')
}

/** 把索引/事件命中归一化成响应里的 hit 形状；turn 由 expand/locate 回填。 */
function toHit(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    seq: Number.isInteger(source.seq) ? source.seq : null,
    turn: null,
    eventType: typeof source.type === 'string' ? source.type : null,
    time: Number.isFinite(source.time) ? source.time : null,
    snippet: typeof source.snippet === 'string' ? source.snippet : '',
  }
}

/** 转义正则元字符（query 一律按字面匹配）。 */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * query 是否按「字面短语」出现在文本里（空白宽松、大小写不敏感）。
 * 与 FTS 的短语语义对齐：单 token 查询等价于子串匹配。
 */
function literalMatches(text, query) {
  if (typeof text !== 'string' || text === '') return false
  const parts = String(query).trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return false
  try {
    const pattern = parts.map(escapeRegExp).join('[\\s\\u00a0]+')
    return new RegExp(pattern, 'i').test(text)
  } catch {
    return false
  }
}

/**
 * 一条事件的「正文」文本。
 *
 * 默认模式（includeTools=false）只把 user/assistant 消息里的 text 内容块算正文：
 * 模型的 tool-call 参数、工具结果、reasoning、附件文件名（file/image 块）都不算。
 * 这些内容仍会进入 FTS 的 assistant/message 文档（assistant 消息里含 tool-call
 * 块），所以搜索后必须用会话日志再校验一次，否则默认会搜到工具输出/附件名。
 */
/** 工具调用参数/错误摘要的正文上限，避免单条索引行膨胀。 */
const TOOL_TEXT_MAX = 2000

function clampIndexText(text) {
  if (text.length <= TOOL_TEXT_MAX) return text
  return text.slice(0, TOOL_TEXT_MAX) + '…'
}

/** 从 content blocks 里取出指定类型的文本块，按换行拼接。 */
function textOfBlocks(content, blockType) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type !== blockType) continue
    if (typeof block.text === 'string') { parts.push(block.text); continue }
    // reasoning 块的正文可能落在 thinking / content 字段上
    if (typeof block.thinking === 'string') { parts.push(block.thinking); continue }
    if (typeof block.content === 'string') { parts.push(block.content) }
  }
  return parts.join('\n')
}

/**
 * 一条事件 → 可索引条目数组（0..n 条）。
 *
 * 只保留用户真正会去回忆的三类：
 *
 * | 事件               | 块类型       | kind        | 说明                     |
 * |--------------------|--------------|-------------|--------------------------|
 * | `user/message`     | text         | `user`      | 用户说的话               |
 * | `assistant/message`| text         | `assistant` | 助手正文                 |
 * | `assistant/message`| reasoning    | `reasoning` | 助手思考                 |
 *
 * 不再索引 `tool/call` / `tool/result`（点进去跳转异常）和 `compaction/summary`
 * （系统注入，跳转同样异常）——这三类命中对用户没有回忆价值。
 */
function bodyEntriesOfEvent(event) {
  if (event === null || typeof event !== 'object') return []
  const data = event.data ?? {}

  if (event.type === 'user/message') {
    // 关键：`user/message` 不只是用户说的话。实测同一会话里 source.kind 分布是
    //   user 250 / dsh-mnemon 185 / time-context 175 / runtime-context 62 /
    //   tool-jobs 48 / dsh-knowledge 21 / skill-catalog 16 / agent-instructions 15 ...
    // 只有 source.kind === 'user' 才是十二本人打的字，其余全是注入。
    if (data.source?.kind !== 'user') return []
    // 用户消息的正文在 data.content（不是 data.message.content）。
    const text = textOfBlocks(data.content, 'text')
    return text.trim() === '' ? [] : [{ kind: 'user', text }]
  }

  if (event.type === 'assistant/message') {
    // 只索引助手正文，不索引 reasoning（思考）。
    // 理由：十二说「看回复时留下印象的是正文，思考只是过程，而且输出太快看不全」，
    // 检索需求里几乎不会去找思考内容；不索引思考也少一种跳转定位失败的情况。
    const body = textOfBlocks(data.message?.content, 'text')
    return body.trim() === '' ? [] : [{ kind: 'assistant', text: body }]
  }

  return []
}


/**
 * 一条事件 → 可索引条目 `{ kind, text }`；返回 null 表示不进索引。
 *
 * 分类规则与 harness 会话渲染层对齐（同一套语义，移植自 dsh-session-explorer 的
 * 折叠层，只保留我们需要的部分）：
 *
 * | 事件                  | kind        | 正文                                             |
 * |-----------------------|-------------|--------------------------------------------------|
 * | `user/message`        | `user` / `steering` | `data.content` 的 text 块；`source.kind !== 'user'` 归入 steering |
 * | `assistant/message`   | `assistant` | `data.message.content` 的 text 块                 |
 * | `tool/call`           | `tool`      | 工具名 + 参数（截断，低权重）                      |
 * | `tool/result`         | `tool`      | 仅错误时取 name/code 摘要                         |
 * | `compaction/summary`  | `steering`  | 摘要正文（被折叠的区间仍可检索）                   |
 *
 * ⚠️ `user/message` 的正文在 `data.content`，**不是** `data.message.content` ——
 * 老版本这里取错路径，导致用户消息永远无法被正文校验命中（只有 assistant 能搜到）。
 */
function bodyEntryOfEventDeprecated(event) {
  // 已被 bodyEntriesOfEvent 取代：旧版只认 text 块、且把工具与压缩摘要也收进来，
  // 那三类命中点进去跳转异常。保留此空壳仅为避免遗漏引用。
  void event
  return null
}


/**
 * 片段是否像「工具调用参数」而不是正文。
 *
 * 默认（只搜正文）模式下用它快速过滤：FTS 的 assistant/message 文档把
 * tool-call 的 name+arguments 也算进去了，而 arguments 是 JSON —— 片段里
 * 几乎必然出现 { " / \" / \n / "\s*: 等 JSON 痕迹，或“工具名 + {”前缀。
 * 这样不需要读会话日志就能把工具输出挡在默认结果之外（保持搜索速度）。
 */
function looksLikeToolText(snippet) {
  const text = String(snippet === undefined || snippet === null ? '' : snippet)
  if (text === '') return false
  if (/\{\s*"|"\s*:|\\n|\\t|\\"|\\u[0-9a-fA-F]{4}/.test(text)) return true
  if (/(?:^|[^A-Za-z0-9_])(?:bash|read|write|edit|grep|glob|python3?|officecli|create_goal|session_search|session_event_read|session_event_search|skill|terminal_open|terminal_send|terminal_read)\s*[\{\[]/.test(text)) return true
  return false
}

/**
 * 构造 query 的字面匹配正则：按「字母/数字/CJK 连续段」切 token，token 之间
 * 允许任意非字母数字分隔（空格、换行、标点、Markdown 标记），大小写不敏感。
 * 这比 FTS 的 tokenizer 宽松一点，但只用于「验证 FTS 已命中的候选是否在正文里」，
 * 不会凭空把没命中的会话拉进来。
 */
function queryMatcher(query) {
  const tokens = String(query).match(/[\p{L}\p{N}]+/gu)
  if (tokens === null || tokens.length === 0) return null
  try {
    return new RegExp(tokens.map(escapeRegExp).join('[^\\p{L}\\p{N}]+'), 'iu')
  } catch {
    return null
  }
}

/** 摘要片段的码点窗口上限（多词片段；单 token 仍沿用更短的前 36 / 后 90）。 */
const SNIPPET_MAX_UNITS = 160
/** 多词片段在焦点前最多保留的字符数——结果行只有 2 行（line-clamp:2），前置太长会把
 *  关键词挤出可见区（实测 24 在较长消息上仍可能只剩前缀可见）。官方 buildExcerpt 的
 *  1/4 前缀是为多行摘要设计的，这里压到 8：只留一点点语境，保证关键词落在两行内。 */
const SNIPPET_PREFIX_UNITS = 8

/** 把 query 拆成「字母/数字/CJK 连续段」token（与 queryMatcher 的切分一致）。 */
function queryTokens(query) {
  const tokens = String(query).match(/[\p{L}\p{N}]+/gu)
  return tokens === null ? [] : tokens
}

/** 一个 token 在文本里的全部（不重叠）出现位置，大小写不敏感，最多 64 个。 */
function tokenOccurrences(text, token) {
  const found = []
  if (token === '' || text === '') return found
  try {
    const re = new RegExp(escapeRegExp(token), 'giu')
    let m
    while ((m = re.exec(text)) !== null) {
      if (m[0] === '') { re.lastIndex += 1; continue }
      found.push(m.index)
      if (found.length >= 64) break
    }
  } catch (e) {
    // 极端正则构造失败时放弃该 token 的位置收集（调用方会退回首个命中窗口）
  }
  return found
}

/** 从 `end` 起、最多跨 3 个非字母数字字符，找下一个查询词 `next` 的起点；找不到返回 -1。 */
function phraseNext(text, end, next) {
  const lowerNext = next.toLowerCase()
  for (let gap = 0; gap <= 3; gap += 1) {
    if (gap > 0) {
      const prev = text[end + gap - 1]
      if (prev === undefined || /[\p{L}\p{N}_]/u.test(prev)) return -1
    }
    const at = end + gap
    if (text.slice(at, at + next.length).toLowerCase() === lowerNext) return at
  }
  return -1
}

/**
 * 在正文文本里围绕命中词生成纯文本片段。
 *
 * 单 token：沿用前 36 字 / 后 90 字（关键词必须落在结果行首行附近，不能被 CSS 截掉）。
 * 多 token：学官方 buildExcerpt 的思路聚焦「最佳片段」——优先最长「按查询词序、词间最多
 * 3 个非词字符」的连续段，否则取覆盖全部查询词的最短窗口；窗口前最多留 1/4，避免
 * 早先的零散出现把完整短语挤出片段。
 */
function buildSnippet(text, query) {
  const matcher = queryMatcher(query)
  if (matcher === null) return ''
  const tokens = queryTokens(query)
  const firstWindow = () => {
    const start = Math.max(0, first.index - 36)
    const end = Math.min(text.length, first.index + first[0].length + 90)
    const body = text.slice(start, end).replace(/\s+/g, ' ').trim()
    return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
  }
  // 用带 g 的副本定位所有出现（matcher 本身不带 g，test 不会改 lastIndex）。
  let first
  try {
    first = new RegExp(matcher.source, matcher.flags.includes('g') ? matcher.flags : matcher.flags + 'g').exec(text)
  } catch (e) {
    first = matcher.exec(text)
  }
  if (first === null) return ''
  if (tokens.length <= 1) return firstWindow()

  const occurrences = tokens.map((token) => tokenOccurrences(text, token))
  if (occurrences.some((list) => list.length === 0)) return firstWindow()

  // ① 最长连续词序段（相邻查询词按顺序出现、间隔 ≤ 3 个非词字符）
  let bestRun = null
  for (let i = 0; i + 1 < tokens.length; i += 1) {
    for (const start of occurrences[i]) {
      let end = start + tokens[i].length
      let count = 1
      for (let j = i + 1; j < tokens.length; j += 1) {
        const at = phraseNext(text, end, tokens[j])
        if (at < 0) break
        end = at + tokens[j].length
        count += 1
      }
      if (count >= 2 && (bestRun === null || (end - start) > (bestRun.end - bestRun.start))) {
        bestRun = { start, end }
      }
    }
  }

  let focusStart = first.index
  let focusEnd = first.index + first[0].length
  if (bestRun !== null) {
    focusStart = bestRun.start
    focusEnd = bestRun.end
  } else {
    // ② 最短覆盖窗口：滑动窗口，每个查询词至少出现一次
    const all = []
    occurrences.forEach((list, term) => {
      for (const at of list) all.push({ at, term, len: tokens[term].length })
    })
    all.sort((a, b) => a.at - b.at)
    const inWindow = new Array(tokens.length).fill(0)
    let covered = 0
    let left = 0
    let best = { span: Infinity, start: focusStart, end: focusEnd }
    for (const entry of all) {
      if (inWindow[entry.term] === 0) covered += 1
      inWindow[entry.term] += 1
      while (covered === tokens.length) {
        const firstEntry = all[left]
        const end = Math.max(entry.at + entry.len, firstEntry.at + firstEntry.len)
        if (end - firstEntry.at < best.span) {
          best = { span: end - firstEntry.at, start: firstEntry.at, end }
        }
        inWindow[firstEntry.term] -= 1
        if (inWindow[firstEntry.term] === 0) covered -= 1
        left += 1
      }
    }
    focusStart = best.start
    focusEnd = best.end
  }

  // ③ 围绕焦点选窗口：前面最多留 SNIPPET_PREFIX_UNITS 字（保证关键词在 2 行可见区内）；
  // 放不下时优先保住焦点起点
  let start = Math.max(0, focusStart - SNIPPET_PREFIX_UNITS)
  let end = start + SNIPPET_MAX_UNITS
  if (end < focusEnd) {
    end = Math.min(text.length, focusEnd)
    start = Math.max(0, end - SNIPPET_MAX_UNITS)
  }
  // 文本不足 SNIPPET_MAX_UNITS 时只把 end 收到文本末尾——不要为了「凑满 160 字」把 start
  // 往前挪：那样会把焦点推到 2 行可见区之外（第 135 轮 n=238、focusStart=138、start 被
  // 挪到 78 即此坑；修正后 start=focusStart-8，焦点稳在可见区内）。
  if (end > text.length) end = text.length
  if (start > focusStart) { start = focusStart; end = Math.min(text.length, start + SNIPPET_MAX_UNITS) }
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
}

// ── 正文文档缓存（默认模式的校验/摘要来源） ─────────────────────────────────

/**
 * 每个会话只保留「正文 text 块」（排除 tool-call 参数、工具结果、附件名、
 * reasoning），用于默认模式的正文校验和片段生成。
 *
 * 首次搜索每个候选会话读一次 readSession；之后 60 秒内的搜索/展开直接复用，
 * 避免反复读大日志。按会话数 + 总字符数双重上限做 LRU 淘汰，防止大日志
 * 无限占用内存。
 */
// 已持久化（非 live）的会话日志不会再变，正文文档可长期缓存；
// live 会话仍在写入，用短 TTL 避免搜不到最近内容。
const BODY_DOCS_TTL_PERSISTED_MS = 10 * 60_000
// live 会话仍在写入，缓存要短一点才能看到最新轮次。但 readSession 是**全量、
// 无增量参数**的契约（sessionQuery 没有 sinceSeq），每次补扫都要解压整份日志：
// 本会话实测 25MB / 12997 个 zstd 帧，一次约 2–4 秒。所以缓存不能太短——
// 3 秒等于「每次停顿都重读一遍」，120 秒是「一轮对话内只付一次代价」。
const BODY_DOCS_TTL_LIVE_MS = 120_000
const BODY_DOCS_MAX_SESSIONS = 40
const BODY_DOCS_MAX_CHARS = 128 * 1024 * 1024

/** 会话日志观察偶发不稳定（live 会话正在写入）时的重试次数与退避。 */
const PERSISTENCE_RETRY_ATTEMPTS = 3
const PERSISTENCE_RETRY_DELAY_MS = 250
const bodyDocsCache = new Map()
let bodyDocsChars = 0

function readBodyDocsEntry(sessionId, ttlMs) {
  const entry = bodyDocsCache.get(sessionId)
  if (entry === undefined) return undefined
  if (Date.now() - entry.at >= ttlMs) {
    bodyDocsCache.delete(sessionId)
    bodyDocsChars -= entry.chars
    return undefined
  }
  bodyDocsCache.delete(sessionId)
  bodyDocsCache.set(sessionId, entry)
  return entry
}

function writeBodyDocsEntry(sessionId, entry) {
  const existing = bodyDocsCache.get(sessionId)
  if (existing !== undefined) {
    bodyDocsCache.delete(sessionId)
    bodyDocsChars -= existing.chars
  }
  bodyDocsCache.set(sessionId, entry)
  bodyDocsChars += entry.chars
  while (bodyDocsCache.size > BODY_DOCS_MAX_SESSIONS || bodyDocsChars > BODY_DOCS_MAX_CHARS) {
    const oldestKey = bodyDocsCache.keys().next().value
    if (oldestKey === undefined) break
    const old = bodyDocsCache.get(oldestKey)
    bodyDocsChars -= old.chars
    bodyDocsCache.delete(oldestKey)
  }
}

/** 取（或构建）一个会话的正文文档；同时把 turn 区间写进 turn 缓存。 */
async function getBodyDocs(provider, sessionId, live) {
  const ttlMs = live === true ? BODY_DOCS_TTL_LIVE_MS : BODY_DOCS_TTL_PERSISTED_MS
  const cached = readBodyDocsEntry(sessionId, ttlMs)
  if (cached !== undefined) return cached

  const snapshot = await readSessionSnapshot(provider, sessionId)
  const docs = []
  let chars = 0
  for (const event of snapshot.events) {
    // 一条事件可能拆成多条文档（assistant/message 同时含思考与正文）。
    const foldedEntries = bodyEntriesOfEvent(event)
    for (const folded of foldedEntries) {
      docs.push({ seq: event.seq, type: event.type, time: event.time, kind: folded.kind, text: folded.text })
      chars += folded.text.length
    }
  }
  const entry = { at: Date.now(), docs, ranges: snapshot.ranges, updatedAt: snapshot.updatedAt, chars }
  writeBodyDocsEntry(sessionId, entry)
  rememberTurnEntry(sessionId, snapshot)
  return entry
}

/**
 * 默认模式：在一个会话的正文文档里为 query 找一条命中。
 * 优先使用 FTS 的 bestMatch（若它确实是正文命中，保留其排序/片段），
 * 否则取正文文档里第一条匹配并自行生成片段。
 */
/** 把请求里的 kinds 归一成 Set；空/非法 → null 表示「不限」。 */
function kindAllowedSet(kinds) {
  if (!Array.isArray(kinds) || kinds.length === 0) return null
  const set = new Set()
  for (const kind of kinds) {
    if (kind === 'user' || kind === 'assistant' || kind === 'reasoning' || kind === 'tool' || kind === 'steering') set.add(kind)
  }
  return set.size === 0 ? null : set
}

async function findBodyHit(provider, sessionId, ftsHit, query, live, kinds) {
  const matcher = queryMatcher(query)
  if (matcher === null) return null
  const allow = kindAllowedSet(kinds)
  const entry = await getBodyDocs(provider, sessionId, live)
  let chosen = null
  for (const doc of entry.docs) {
    if (allow !== null && !allow.has(doc.kind)) continue
    if (matcher.test(doc.text)) {
      chosen = doc
      break
    }
  }
  if (chosen === null) return null

  const ftsSeq = ftsHit !== null && ftsHit !== undefined && Number.isInteger(ftsHit.seq) ? ftsHit.seq : null
  if (ftsSeq !== null) {
    const ftsDoc = entry.docs.find((doc) => doc.seq === ftsSeq)
    if (ftsDoc !== undefined && (allow === null || allow.has(ftsDoc.kind)) && matcher.test(ftsDoc.text)) chosen = ftsDoc
  }
  // 片段一律由我们自己的正文重新剪：DSH 索引给回来的 snippet 是它自己的
  // 上下文窗口，常常不含查询词原文（实测搜「上下文」返回的片段里根本没有这三个字），
  // 前端拿它做高亮永远是空的。
  return {
    seq: chosen.seq,
    eventType: chosen.type,
    kind: chosen.kind,
    time: chosen.time,
    snippet: buildSnippet(chosen.text, query),
    turn: turnForSeq(entry.ranges, chosen.seq),
    updatedAt: entry.updatedAt,
  }
}

/**
 * 对仍在写入（live）的会话补扫尾部，把 FTS 索引没覆盖到的命中并进结果。
 *
 * 为什么需要：DSH 的全文索引在 turn 结束时才提交，`turn/start` 之后的整轮事件
 * 不在索引里（2026-12-11 实测：日志 maxSeq 23302、当前 turn 起点 23153，索引
 * 最新只到 23141）。用户搜索的典型时机恰恰是「刚说过话」，于是必然 0 命中。
 *
 * 这里只碰 live 会话（通常就是当前这一个），已索引的会话完全不受影响，
 * 正常搜索的耗时不变。补扫取**最后一条**命中而不是第一条——用户找的通常是
 * 最近那句，点进去落在旧位置等于没找对。
 */
/**
 * 在一个会话的正文里收集**全部**命中（从新到旧），最多 `limit` 条。
 *
 * FTS 只给会话级的一条 bestMatch，用户搜「上下文」这种常见词时会觉得
 * 「结果非常少」——不是没命中，是每个会话只展示了一条。这里把同一会话
 * 内的其余命中也挖出来，供结果行展开。
 */
async function collectBodyHits(provider, sessionId, query, live, kinds, limit) {
  const matcher = queryMatcher(query)
  if (matcher === null || limit <= 0) return []
  const allow = kindAllowedSet(kinds)
  const entry = await getBodyDocs(provider, sessionId, live)
  const hits = []
  for (let i = entry.docs.length - 1; i >= 0 && hits.length < limit; i -= 1) {
    const doc = entry.docs[i]
    if (allow !== null && !allow.has(doc.kind)) continue
    if (!matcher.test(doc.text)) continue
    hits.push({
      seq: doc.seq,
      turn: turnForSeq(entry.ranges, doc.seq),
      eventType: doc.type,
      kind: doc.kind,
      time: doc.time,
      snippet: buildSnippet(doc.text, query),
    })
  }
  return hits
}

async function supplementLiveSessions(provider, items, liveIds, headers, query, kinds, includeTools) {
  const matcher = queryMatcher(query)
  if (matcher === null) return 0
  const chosenKinds = kindAllowedSet(kinds)
  // 没勾「包含工具输出」时，补扫也不该把工具参数当正文命中——
  // 工具调用的 arguments 里全是路径、坐标、JSON 片段，用户搜的是人说的话。
  const allow = chosenKinds !== null
    ? chosenKinds
    : (includeTools === true ? null : new Set(['user', 'assistant', 'steering']))
  const bySession = new Map()
  for (const item of items) bySession.set(item.sessionId, item)

  // readSession 是全量读取，一次几十秒的量级；只补扫最近活跃的一两个会话，
  // 不遍历全部 live 会话。
  const targets = []
  for (const sessionId of liveIds) {
    targets.push(sessionId)
    if (targets.length >= 2) break
  }

  let touched = 0
  for (const sessionId of targets) {
    let entry
    try {
      entry = await getBodyDocs(provider, sessionId, true)
    } catch {
      continue
    }
    if (entry === undefined || !Array.isArray(entry.docs)) continue

    let chosen = null
    for (let i = entry.docs.length - 1; i >= 0; i -= 1) {
      const doc = entry.docs[i]
      if (allow !== null && !allow.has(doc.kind)) continue
      if (matcher.test(doc.text)) {
        chosen = doc
        break
      }
    }
    if (chosen === null) continue

    const hit = {
      seq: chosen.seq,
      turn: turnForSeq(entry.ranges, chosen.seq),
      eventType: chosen.type,
      kind: chosen.kind,
      time: chosen.time,
      snippet: buildSnippet(chosen.text, query),
    }
    const existing = bySession.get(sessionId)
    if (existing === undefined) {
      const header = headers.get(sessionId) ?? {}
      const createdAt = Number.isFinite(header.createdAt) ? header.createdAt : null
      const item = {
        sessionId,
        title: null,
        cwd: typeof header.cwd === 'string' ? header.cwd : null,
        createdAt,
        updatedAt: hit.time ?? entry.updatedAt ?? createdAt,
        turn: hit.turn,
        seq: hit.seq,
        eventType: hit.eventType,
        kind: hit.kind,
        snippet: hit.snippet,
        matchCount: 1,
        hasMoreHits: null,
        hits: [hit],
      }
      // 正在聊的会话最可能是用户要找的，放最前。
      items.unshift(item)
      bySession.set(sessionId, item)
      touched += 1
    } else if (existing.seq === null || hit.seq > existing.seq) {
      existing.seq = hit.seq
      existing.turn = hit.turn
      existing.eventType = hit.eventType
      existing.kind = hit.kind
      existing.updatedAt = hit.time ?? existing.updatedAt
      existing.snippet = hit.snippet
      existing.hits = [hit]
      touched += 1
    }
  }
  return touched
}

/**
 * readSession 一次，返回：事件数组、turn 区间表、最后事件时间。
 * 默认模式用它同时完成「正文校验 + turn 回填」，避免二次读日志。
 */
async function readSessionSnapshot(provider, sessionId) {
  const loaded = await provider.readSession(sessionId)
  const events = Array.isArray(loaded?.events) ? loaded.events : []
  const ranges = []
  let updatedAt = null
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'turn/start') {
      const turn = event.data?.turn
      if (Number.isInteger(turn) && turn >= 0 && Number.isInteger(event.seq)) {
        ranges.push({ seq: event.seq, turn })
      }
    }
    if (Number.isFinite(event.time) && (updatedAt === null || event.time > updatedAt)) {
      updatedAt = event.time
    }
  }
  return { events, ranges, updatedAt }
}

/** 把一次 readSession 的结果写进 turn 缓存（locate / 后续 expand 直接复用）。 */
function rememberTurnEntry(sessionId, snapshot) {
  cacheWrite(turnCache, sessionId, { ranges: snapshot.ranges, updatedAt: snapshot.updatedAt }, TURN_MAP_MAX_ENTRIES)
}

// ── expand 的辅助：标题 / 多命中 / 降级锚点 ────────────────────────────────

/**
 * 读取单会话标题（expand 用）。
 * `readTitleSnapshots([id])` 会读一次该会话日志来折叠标题；失败只是没有标题。
 */
async function readSessionTitle(provider, sessionId, signal) {
  if (typeof provider.readTitleSnapshots !== 'function') return null
  try {
    const results = await provider.readTitleSnapshots([sessionId], signal)
    const result = Array.isArray(results) ? results[0] : undefined
    const title = result?.status === 'fulfilled' ? result.value?.title?.title : undefined
    return typeof title === 'string' && title !== '' ? title : null
  } catch (error) {
    if (signal.aborted === true) throw new ApiError('aborted', '请求已取消')
    return null
  }
}

/**
 * 补取某会话的多命中（工具模式 expand 用）。
 * 失败返回 `degraded: true` 与空 hits；调用方会用首屏结果缓存兜底。
 */
async function collectExpandedHits(provider, sessionId, query, eventFilters, signal) {
  let page
  try {
    page = await provider.searchEvents({
      sessionId,
      query,
      filters: eventFilters,
      limit: EXPAND_HITS_LIMIT,
    }, { signal })
  } catch (error) {
    if (signal.aborted === true) throw new ApiError('aborted', '请求已取消')
    return { hits: [], hasMoreHits: false, degraded: true }
  }

  const hits = []
  const seenSeqs = new Set()
  const items = Array.isArray(page?.items) ? page.items : []
  for (const item of items) {
    const hit = toHit(item)
    if (!Number.isInteger(hit.seq) || seenSeqs.has(hit.seq)) continue
    seenSeqs.add(hit.seq)
    hits.push(hit)
  }

  return {
    hits,
    hasMoreHits: typeof page?.nextCursor === 'string' && page.nextCursor !== '',
    degraded: false,
  }
}

/**
 * 从首屏结果缓存里找出该会话的最佳命中（降级兜底 / expand 锚点）。
 * search 缓存 key 以 `query\0includeTools\0` 开头，先按前缀筛选再扫 items。
 */
function findCachedBestHit(sessionId, query, includeTools) {
  const prefix = `${query}\u0000${String(includeTools)}\u0000`
  for (const [key, entry] of searchCache) {
    if (!key.startsWith(prefix)) continue
    const items = entry.value?.items
    if (!Array.isArray(items)) continue
    for (const item of items) {
      if (item.sessionId !== sessionId) continue
      const first = Array.isArray(item.hits) ? item.hits[0] : undefined
      return toHit({
        seq: item.seq,
        type: item.eventType,
        time: first !== undefined && first !== null ? first.time : item.updatedAt,
        snippet: item.snippet,
      })
    }
  }
  return null
}

// ── 首屏搜索 ────────────────────────────────────────────────────────────────

/**
 * 首屏 search：可见性 → 结果缓存 → 一次 searchSessions（最多 2 页）→ 组响应。
 *
 * 仍然**不调用** `searchEvents` / `readTitleSnapshots`。默认（正文）模式会对
 * 候选会话读一次会话日志（带 60s 正文文档缓存）：FTS 的 assistant/message 文档
 * 包含 tool-call 参数、附件名等非正文内容，必须确认命中文字落在 text 块里，
 * 否则默认会搜到工具输出（用户明确要求默认只搜正文）。这次读取同时回填 turn。
 * `includeTools=true` 时不校验，走快速路径。
 */
/**
 * 「会话」模式：只搜会话标题。
 *
 * 不调 FTS——FTS 索引的是消息正文，正文命中并不是用户点「会话」时想要的东西。
 * 走「可见语料 + 批量读标题 + 本地包含匹配」：会话量级在几百到几千，
 * 一次 listSessions（15s 缓存）加一次 `readTitleSnapshots` 批量调用就够，
 * 比再建一条按标题的索引便宜得多，也不会让标题搜索混进正文噪音。
 */
async function searchSessionTitles(provider, request, visible, signal, startedAt) {
  const scope = request.sessionId
  const ids = []
  for (const id of visible.visibleIds) {
    if (scope !== null && id !== scope) continue
    ids.push(id)
  }
  if (ids.length === 0) {
    return { query: request.query, mode: 'session', tookMs: Date.now() - startedAt, truncated: false, items: [] }
  }

  const titles = new Map()
  if (typeof provider.readTitleSnapshots === 'function') {
    try {
      const results = await provider.readTitleSnapshots(ids, signal)
      if (Array.isArray(results)) {
        for (let index = 0; index < results.length && index < ids.length; index += 1) {
          const value = results[index]
          const title = value && value.status === 'fulfilled' && value.value && value.value.title
            ? value.value.title.title
            : undefined
          if (typeof title === 'string' && title !== '') titles.set(ids[index], title)
        }
      }
    } catch (error) {
      // 标题读不到就当这个会话没有标题：不致命，但不该让整次搜索失败。
      if (signal.aborted) throw error
    }
  }

  const needle = request.query.toLocaleLowerCase()
  const matched = []
  for (const id of ids) {
    const title = titles.get(id)
    if (title === undefined) continue
    if (!title.toLocaleLowerCase().includes(needle)) continue
    const header = visible.headers.get(id) ?? {}
    const createdAt = Number.isFinite(header.createdAt) ? header.createdAt : null
    const updatedAt = Number.isFinite(header.updatedAt) ? header.updatedAt : null
    if (request.since !== null && (updatedAt ?? createdAt ?? 0) < request.since) continue
    if (request.until !== null && (createdAt ?? updatedAt ?? 0) > request.until) continue
    matched.push({
      sessionId: id,
      title,
      cwd: typeof header.cwd === 'string' ? header.cwd : null,
      createdAt,
      updatedAt,
      turn: null,
      seq: null,
      eventType: null,
      kind: null,
      snippet: null,
      matchCount: 0,
      hasMoreHits: false,
      hits: [],
      // 只用于本次排序，返回前删掉，避免污染契约。
      sortKey: updatedAt ?? createdAt ?? 0,
    })
  }

  matched.sort((left, right) => right.sortKey - left.sortKey)
  const truncated = matched.length > request.limit
  const items = matched.slice(0, request.limit).map((item) => {
    delete item.sortKey
    return item
  })

  return { query: request.query, mode: 'session', tookMs: Date.now() - startedAt, truncated, items }
}

async function search(ctx, body, signal) {
  const startedAt = Date.now()
  const provider = requireProvider(ctx)
  const request = normalizeSearchRequest(body)

  // 先取可见性（有 15s 缓存），命中缓存时这一步只是内存查表。
  const visible = await getVisibleSessions(provider, signal)
  // 「会话」模式只搜标题，不走 FTS（见 searchSessionTitles）。
  if (request.mode === 'session') {
    return searchSessionTitles(provider, request, visible, signal, startedAt)
  }
  // 会话筛选：把可见集合收窄到指定会话（含 live 补扫的范围），
  // 这样「我知道内容在某个会话」时不会被别处的同名内容淹没。
  const scope = request.sessionId
  const visibleIds = scope === null ? visible.visibleIds : new Set([...visible.visibleIds].filter((id) => id === scope))
  const liveIds = scope === null ? visible.liveIds : new Set([...visible.liveIds].filter((id) => id === scope))
  const headers = visible.headers

  // 工具类结果的开关改由页签表达：选「全部」（kinds 为空）或「工具」时才把
  // tool/* 纳入候选。原来的独立勾选框已移除，不再需要第二个开关。
  const includeTools = request.kinds === null || request.kinds.indexOf('tool') >= 0

  const cacheKey = [
    request.query,
    String(includeTools),
    request.cwd ?? '',
    String(request.limit),
    (request.kinds ?? []).slice().sort().join(','),
    scope ?? '',
    request.sort,
    request.since === null ? '' : String(request.since),
    request.until === null ? '' : String(request.until),
    // hitsLimit 必须进缓存键：否则「加载更多」会命中上一次的 20 条缓存。
    String(request.hitsLimit),
  ].join('\u0000')

  const cachedData = cacheRead(searchCache, cacheKey, SEARCH_CACHE_TTL_MS)
  if (cachedData !== undefined) {
    return { ...cachedData, tookMs: 0, cached: true }
  }

  if (visibleIds.size === 0) {
    const empty = {
      query: request.query,
      tookMs: Date.now() - startedAt,
      truncated: false,
      items: [],
    }
    cacheWrite(searchCache, cacheKey, empty, SEARCH_CACHE_MAX_ENTRIES)
    return empty
  }

  // 默认（正文）模式会过滤「只命中工具输出/附件名」的会话，所以多收几个候选。
  const candidateLimit = includeTools
    ? request.limit
    : Math.min(MAX_SESSION_LIMIT + EXTRA_CANDIDATES, request.limit + EXTRA_CANDIDATES)

  let collection
  try {
    collection = await withPersistenceRetry(() => collectSessions(provider, {
      query: request.query,
      eventFilters: buildEventFilters(includeTools),
      sessionLimit: candidateLimit,
      // 每页也按 candidateLimit 要：之前没传 pageLimit，DSH 用它的默认页大小，
      // 再乘上最多 2 页，候选池只有几十个——结果被截断却又不提示。
      pageLimit: candidateLimit,
      cwd: request.cwd,
      visibleIds,
      headers,
      signal,
    }))
  } catch (error) {
    throw wrapSearchFailure(error, signal)
  }

  let entries
  if (includeTools) {
    // 工具模式：不做任何过滤，工具输出/附件名也算命中。
    entries = collection.items.map((session) => ({
      session,
      best: toHit(session.bestMatch),
      turn: null,
      updatedAt: null,
    }))
  } else {
    // 正文模式（快速）：不读会话日志，按片段特征排除 assistant 消息里的
    // 工具调用参数（JSON 痕迹/工具名前缀）。user/message 的索引文本只来自
    // text 块，本身就是正文。
    entries = []
    for (const session of collection.items) {
      const bestMatch = session.bestMatch
      if (bestMatch.type === 'assistant/message' && looksLikeToolText(bestMatch.snippet)) continue
      entries.push({ session, best: toHit(bestMatch), turn: null, updatedAt: null })
    }
  }

  // 类型筛选已经在上面「逐条重建命中」时统一做过了（findBodyHit 带 kinds），
  // 这里不再重复读一遍日志。

  // 截断推迟到过滤/排序之后：先砍再筛会让「近三天」这类条件把结果筛空。
  const items = []
  for (const entry of entries) {
    const header = entry.session.header
    const sessionId = header.id
    const createdAt = Number.isFinite(header.createdAt) ? header.createdAt : null
    // 无论是否按类型筛选，都用正文重建命中：
    // FTS 返回的 snippet 是它自己的上下文窗口，往往**不含查询词原文**——
    // 结果里看不到高亮、点击后也失去文本锚点，定位只能乱猜。
    let hit = null
    try {
      hit = await findBodyHit(provider, sessionId, entry.best, request.query, liveIds.has(sessionId), request.kinds)
    } catch {
      hit = null
    }
    // 正文里找不到 → 丢掉。宁可少一条，也不要「点进去什么都没有」的假阳性。
    if (hit === null) continue
    items.push({
      sessionId,
      title: null,
      cwd: typeof header.cwd === 'string' ? header.cwd : null,
      createdAt,
      updatedAt: hit.time ?? hit.updatedAt ?? createdAt,
      turn: hit.turn ?? null,
      seq: hit.seq,
      eventType: hit.eventType,
      kind: hit.kind ?? kindOfEventType(hit.eventType),
      snippet: hit.snippet,
      matchCount: 1,
      hasMoreHits: null,
      hits: [{ seq: hit.seq, turn: hit.turn, eventType: hit.eventType, kind: hit.kind, time: hit.time, snippet: hit.snippet }],
    })
  }

  // FTS 索引不含当前正在进行的这一轮（turn 结束才提交），对 live 会话补扫尾部。
  // 补扫是增强项：失败不影响已经拿到的结果。
  try {
    await supplementLiveSessions(provider, items, liveIds, headers, request.query, request.kinds, includeTools)
  } catch {
    // 忽略：已有关键结果仍然可用。
  }
  // 时间范围：按**命中消息**的时间过滤，不是会话创建时间——用户记得的是「那句话
  // 是什么时候说的」。`since`/`until` 都含界，选同一天即筛出当天。
  if (request.since !== null || request.until !== null) {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const at = items[i].updatedAt
      if (!Number.isFinite(at)) { items.splice(i, 1); continue }
      if (request.since !== null && at < request.since) { items.splice(i, 1); continue }
      if (request.until !== null && at > request.until) { items.splice(i, 1); continue }
    }
  }
  if (request.sort === 'newest') {
    items.sort((a, b) => (Number.isFinite(b.updatedAt) ? b.updatedAt : 0) - (Number.isFinite(a.updatedAt) ? a.updatedAt : 0))
  } else if (request.sort === 'oldest') {
    items.sort((a, b) => (Number.isFinite(a.updatedAt) ? a.updatedAt : 0) - (Number.isFinite(b.updatedAt) ? b.updatedAt : 0))
  }

  if (items.length > request.limit) items.length = request.limit

  // 给会话补齐多条命中。注意范围：筛选项默认就锁在「当前会话」，所以绝大多数搜索
  // 只会命中一个会话——给十几个会话各挖一堆纯属浪费（每挖一个都要读一次日志）。
  // 指定了会话范围就只补那一个，否则最多补前 3 个展示中的会话。
  // 每个会话收集 20 条：之前是 5，导致同一轮里的第 3、4…次命中根本拿不到；
  // 正文文档有 60 秒缓存，重复搜索不会重复读日志，放宽的代价可接受。
  // 每个会话收集多少条命中，允许前端「加载更多」逐步放大。
  // 之前写死 20，导致用户搜常见字（如「后」）时只能拿到从新到旧的前 20 条，
  // 更早的历史根本出不来。现在由请求指定，上限 200。
  const requestedHits = Number.isInteger(request.hitsLimit) && request.hitsLimit > 0
    ? Math.min(request.hitsLimit, MAX_HITS_PER_SESSION)
    : DEFAULT_HITS_PER_SESSION
  const HITS_PER_SESSION = requestedHits
  const MAX_SESSIONS_WITH_HITS = request.sessionId !== null ? 1 : 3
  for (let hitIndex = 0; hitIndex < items.length && hitIndex < MAX_SESSIONS_WITH_HITS; hitIndex += 1) {
    const item = items[hitIndex]
    if (Array.isArray(item.hits) && item.hits.length > 1) continue
    try {
      const more = await collectBodyHits(
        provider,
        item.sessionId,
        request.query,
        liveIds.has(item.sessionId),
        request.kinds,
        HITS_PER_SESSION,
      )
      if (more.length > 0) {
        // sort=newest/oldest 时，同一会话内的多条命中也要按命中消息时间排：
        // collectBodyHits 固定按文档倒序（新→旧）收集，不排的话「最早」时会话内仍是新→旧。
        if (request.sort === 'oldest') more.sort((a, b) => (a.time ?? 0) - (b.time ?? 0))
        else if (request.sort === 'newest') more.sort((a, b) => (b.time ?? 0) - (a.time ?? 0))
        item.hits = more
        item.matchCount = more.length
        item.seq = more[0].seq
        item.eventType = more[0].eventType
        item.kind = more[0].kind
        item.turn = more[0].turn
        item.snippet = more[0].snippet
        if (more[0].time !== undefined && more[0].time !== null) item.updatedAt = more[0].time
      }
    } catch {
      // 单个会话读取失败不影响整体结果
    }
  }

  // 展开 hits 后 item.updatedAt 可能变成「本次命中里的首条时间」，再按 sort 重排一次，
  // 保证「最早」按最早命中、「最新」按最新命中排（limit 截断在展开之前，通常 limit 足够大）。
  if (request.sort === 'newest' || request.sort === 'oldest') {
    const dir = request.sort === 'newest' ? -1 : 1
    items.sort((a, b) => {
      const at = Number.isFinite(a.updatedAt) ? a.updatedAt : 0
      const bt = Number.isFinite(b.updatedAt) ? b.updatedAt : 0
      return (at - bt) * dir
    })
  }

  const data = {
    query: request.query,
    tookMs: Date.now() - startedAt,
    truncated: collection.truncated || entries.length > request.limit,
    // 某个会话已经顶到本次请求的命中上限，说明它后面很可能还有更多，
    // 前端据此显示「加载更多」（把 hitsLimit 调大再来一次，有缓存很快）。
    hasMoreHits: items.some((item) => Array.isArray(item.hits) && item.hits.length >= requestedHits),
    hitsLimit: requestedHits,
    items,
  }
  cacheWrite(searchCache, cacheKey, data, SEARCH_CACHE_MAX_ENTRIES)
  return data
}

// ── expand：按需补多命中 + turn ─────────────────────────────────────────────

/**
 * expand：可见性校验 → 缓存 → 标题 + 多命中/正文文档 → 组响应。
 *
 * 默认模式直接扫正文文档（不需要 FTS 的 per-session 查询，也不含工具输出）；
 * 工具模式沿用 FTS 多命中并用会话日志回填 turn。
 */
async function expand(ctx, body, signal) {
  const startedAt = Date.now()
  const provider = requireProvider(ctx)
  const request = normalizeExpandRequest(body)

  const { visibleIds, headers } = await getVisibleSessions(provider, signal)
  // 不可见（不存在 / 无 cwd / 子代理）一律 not-found，不泄漏会话存在性。
  if (!visibleIds.has(request.sessionId)) {
    throw new ApiError('not-found', '会话不存在或不可见')
  }

  const cacheKey = [request.sessionId, request.query, String(request.includeTools)].join('\u0000')
  const cachedData = cacheRead(expandCache, cacheKey, EXPAND_CACHE_TTL_MS)
  if (cachedData !== undefined) {
    return { ...cachedData, tookMs: 0, cached: true }
  }

  const header = headers.get(request.sessionId) ?? {}
  const titlePromise = readSessionTitle(provider, request.sessionId, signal)

  let hits = []
  let hasMoreHits = false
  let updatedAt = null
  let title = null
  let degraded = false

  if (request.includeTools) {
    // 工具模式：沿用 FTS 的多命中 + 会话日志回填 turn。
    const [resolvedTitle, hitInfo, snapshot] = await Promise.all([
      titlePromise,
      withPersistenceRetry(() => collectExpandedHits(provider, request.sessionId, request.query, buildEventFilters(true), signal)),
      readSessionSnapshot(provider, request.sessionId).catch(() => ({ events: [], ranges: [], updatedAt: null })),
    ])
    title = resolvedTitle
    rememberTurnEntry(request.sessionId, snapshot)
    let rawHits = hitInfo.hits
    if (hitInfo.degraded) {
      degraded = true
      const fallback = findCachedBestHit(request.sessionId, request.query, true)
      rawHits = fallback === null ? [] : [fallback]
    }
    for (const hit of rawHits) hit.turn = turnForSeq(snapshot.ranges, hit.seq)
    hits = rawHits
    hasMoreHits = hitInfo.hasMoreHits
    updatedAt = snapshot.updatedAt
  } else {
    // 正文模式（快速）：用 FTS 多命中 + 片段特征过滤工具参数，不额外读日志。
    const [resolvedTitle, hitInfo, turnEntry] = await Promise.all([
      titlePromise,
      withPersistenceRetry(() => collectExpandedHits(provider, request.sessionId, request.query, buildEventFilters(false), signal)),
      loadTurnEntry(provider, request.sessionId),
    ])
    title = resolvedTitle
    let rawHits = hitInfo.hits
    if (hitInfo.degraded) {
      degraded = true
      const fallback = findCachedBestHit(request.sessionId, request.query, false)
      rawHits = fallback === null ? [] : [fallback]
    }
    rawHits = rawHits.filter((hit) => !(hit.eventType === 'assistant/message' && looksLikeToolText(hit.snippet)))
    // 首屏最佳命中（客户端带上来的 seq）排第一，保证展开列表与点击目标一致。
    const anchor = findCachedBestHit(request.sessionId, request.query, false)
    if (anchor !== null && Number.isInteger(request.seq) && anchor.seq === request.seq
      && !(anchor.eventType === 'assistant/message' && looksLikeToolText(anchor.snippet))) {
      rawHits = [anchor].concat(rawHits.filter((hit) => hit.seq !== anchor.seq))
    }
    for (const hit of rawHits) hit.turn = turnForSeq(turnEntry.ranges, hit.seq)
    hits = rawHits.slice(0, EXPAND_HITS_LIMIT)
    hasMoreHits = (hitInfo.hasMoreHits || rawHits.length > hits.length) && !hitInfo.degraded
    updatedAt = turnEntry.updatedAt
  }

  const createdAt = Number.isFinite(header.createdAt) ? header.createdAt : null
  const data = {
    sessionId: request.sessionId,
    title,
    // 最后一条事件时间；readSession 失败时回退 header.createdAt。
    updatedAt: updatedAt ?? createdAt,
    hits,
    matchCount: hits.length,
    hasMoreHits,
    tookMs: Date.now() - startedAt,
  }

  // 降级结果不缓存：给下一次重试留机会。
  if (!degraded) {
    cacheWrite(expandCache, cacheKey, data, EXPAND_CACHE_MAX_ENTRIES)
  }
  return data
}

// ── turn 映射 ───────────────────────────────────────────────────────────────

/**
 * 读取一个会话的 turn 区间表（`turn/start` 的 `{seq, turn}`，升序）与最后
 * 事件时间，带 60 秒 / 64 项 LRU 缓存。
 *
 * `readSession()` 是一次全量日志读取且没有 signal 形参（sessionQuery 契约），
 * 所以无法中途取消；失败不写缓存，本轮返回空 ranges（turn 全部为 null）。
 */
async function loadTurnEntry(provider, sessionId) {
  const cached = cacheRead(turnCache, sessionId, TURN_MAP_TTL_MS)
  // 只有「带 messages 字段」的缓存才算有效。
  // 旧版缓存结构是 { ranges, updatedAt }，没有 messages——如果直接复用，
  // locate 拿到的 peerSeqs/peerIndex 永远是 null，同轮定位就永远退化成「滚到轮次容器」。
  if (cached !== undefined && Array.isArray(cached.messages)) return cached

  let value
  try {
    const loaded = await provider.readSession(sessionId)
    const ranges = []
    // 每条「可索引消息」的 seq 属于哪一轮。前端靠这个在同一个 turn 内
    // 区分「第几条消息」——DOM 只有 data-chat-turn，没有消息级锚点。
    const messages = []
    let currentTurn = null
    let updatedAt = null
    const events = Array.isArray(loaded?.events) ? loaded.events : []

    // 只遍历一遍：turn/start 的 seq 天然升序（按日志顺序 append），可直接
    // 作为二分查找的区间表；最后一条事件的时间即 updatedAt。
    for (const event of events) {
      if (event === null || typeof event !== 'object') continue
      if (event.type === 'turn/start') {
        const turn = event.data?.turn
        if (Number.isInteger(turn) && turn >= 0 && Number.isInteger(event.seq)) {
          ranges.push({ seq: event.seq, turn })
          currentTurn = turn
        }
      } else if (currentTurn !== null && Number.isInteger(event.seq)) {
        // 与 bodyEntriesOfEvent 的口径保持一致：只算真正会进索引的消息。
        // 同时记下 kind 与 step：DSH 的聊天节点 key 形如
        //   `13:input-message<uuid>`（用户）/ `14:assistant-step<turn>:<step>`（助手）
        // 助手那条带 turn:step，能直接对上 DOM；用户消息每轮只有一条，用「该轮第一个
        // user 行」匹配即可。
        // DSH 0.4：插件发起的 user/message（source.kind 形如 plugin:dsh-restart-plus）也是开启新轮的用户侧消息——
        // dsh-restart-plus 的 resume 续接在 UI 里显示为「收到执行请求」通知消息；搜索索引会收录它，
        // 但旧逻辑只收 source.kind === 'user'，导致它 msgKind=null、peerSeqs 缺项，点击时定位不到。
        const sourceKind = event.data?.source?.kind
        if (event.type === 'user/message' && (sourceKind === 'user' || (typeof sourceKind === 'string' && sourceKind.indexOf('plugin:') === 0))) {
          messages.push({ seq: event.seq, turn: currentTurn, kind: 'user', step: null })
        } else if (event.type === 'assistant/message') {
          const step = Number.isInteger(event.data?.step) ? event.data.step : null
          messages.push({ seq: event.seq, turn: currentTurn, kind: 'assistant', step })
        }
      }
      if (Number.isFinite(event.time) && (updatedAt === null || event.time > updatedAt)) {
        updatedAt = event.time
      }
    }
    value = { ranges, messages, updatedAt }
  } catch {
    return { ranges: [], messages: [], updatedAt: null }
  }

  cacheWrite(turnCache, sessionId, value, TURN_MAP_MAX_ENTRIES)
  return value
}

/**
 * 二分查找「不大于 seq 的最近一个 turn」。
 *
 * 命中事件本身不是 turn/start 时（比如 assistant/message），它属于前面最近的
 * 那个 turn/start；seq 小于第一个 turn/start 时返回 null。
 */
function turnForSeq(ranges, seq) {
  if (!Array.isArray(ranges) || ranges.length === 0) return null
  if (!Number.isInteger(seq)) return null

  let low = 0
  let high = ranges.length - 1
  let best = null
  while (low <= high) {
    const mid = (low + high) >> 1
    if (ranges[mid].seq <= seq) {
      best = ranges[mid].turn
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

// ── locate：点击时才把 seq 换算成 turn ─────────────────────────────────────

/**
 * locate：可见性校验 → turn 缓存/readSession 二分 → `{ turn }`。
 * `seq` 缺省或为 null 时（标题命中场景）直接返回 turn=null，不读日志。
 */
async function locate(ctx, body, signal) {
  const startedAt = Date.now()
  const provider = requireProvider(ctx)
  const sessionId = normalizeSessionId(body.sessionId)

  let seq = null
  if (body.seq !== undefined && body.seq !== null) {
    if (!Number.isInteger(body.seq) || body.seq < 0) {
      throw new ApiError('bad-request', 'seq 必须是非负整数或 null')
    }
    seq = body.seq
  }

  const { visibleIds } = await getVisibleSessions(provider, signal)
  if (!visibleIds.has(sessionId)) {
    throw new ApiError('not-found', '会话不存在或不可见')
  }

  let turn = null
  let peerSeqs = null
  let peerIndex = null
  let msgKind = null
  let msgStep = null
  if (seq !== null) {
    const turnEntry = await loadTurnEntry(provider, sessionId)
    turn = turnForSeq(turnEntry.ranges, seq)
    // 同一轮内的消息 seq（升序）。前端用它把「第 k 条消息」映射到 DOM 里
    // 第 k 个命中位置——这是绕过「轮内无消息级锚点」的唯一办法。
    if (turn !== null && Array.isArray(turnEntry.messages)) {
      peerSeqs = []
      for (const item of turnEntry.messages) {
        if (item.turn === turn) peerSeqs.push(item.seq)
      }
      peerSeqs.sort((left, right) => left - right)
      peerIndex = peerSeqs.indexOf(seq)
      if (peerIndex < 0) peerIndex = null
    }
    // 该条消息的类型与 step：前端据此拼出 DSH 的节点 key 精确定位。
    if (Array.isArray(turnEntry.messages)) {
      const record = turnEntry.messages.find((item) => item.seq === seq)
      if (record !== undefined) {
        msgKind = record.kind ?? null
        msgStep = Number.isInteger(record.step) ? record.step : null
      }
    }
  }

  return { sessionId, seq, turn, peerSeqs, peerIndex, msgKind, msgStep, tookMs: Date.now() - startedAt }
}

// ── HTTP 入口 ───────────────────────────────────────────────────────────────

/**
 * 路由入口。
 *
 * - 只接受 POST；其它方法回 405 JSON（唯一非 200 的业务响应）。
 * - 监听 `res` 的 close 生成 AbortController，把 signal 一路传给 sessionQuery。
 * - 所有异常收敛成 `{ ok:false, error:{ code, message } }`，永不向上抛；
 *   意外错误按 60 秒窗口节流记一条日志。
 */
async function handleRequest(ctx, req, res) {
  if (req === null || typeof req !== 'object' || req.method !== 'POST') {
    sendJson(res, 405, fail('method-not-allowed', '该接口只接受 POST 请求'))
    return
  }

  const controller = new AbortController()
  const signal = controller.signal
  if (typeof res?.on === 'function') {
    res.on('close', () => {
      // 正常响应结束也会触发 close，writableEnded 用来排除这一种。
      if (res.writableEnded !== true) controller.abort()
    })
  }

  let body
  try {
    body = await readJsonBody(req, signal)
  } catch (error) {
    if (error instanceof ApiError && error.code !== 'aborted') {
      sendJson(res, 200, fail(error.code, error.message))
    }
    return
  }

  const action = body.action
  if (typeof action !== 'string' || action === '') {
    sendJson(res, 200, fail('bad-request', '缺少 action 字段'))
    return
  }

  try {
    switch (action) {
      case 'ping': {
        // version 2：客户端据此判断 Host 半是否已升级（v1 为 1）。
        const provider = getSessionQuery(ctx)
        sendJson(res, 200, {
          ok: true,
          data: { indexed: provider !== null && hasSearchApi(provider), version: 3 },
        })
        return
      }
      case 'search': {
        const data = await search(ctx, body, signal)
        sendJson(res, 200, { ok: true, data })
        return
      }
      case 'expand': {
        const data = await expand(ctx, body, signal)
        sendJson(res, 200, { ok: true, data })
        return
      }
      case 'locate': {
        const data = await locate(ctx, body, signal)
        sendJson(res, 200, { ok: true, data })
        return
      }
      case 'debug': {
        // 临时诊断：把前端收集到的 DOM 节点 key 落到磁盘，供排查定位问题。
        // 定位修好后应删除此分支。
        const payload = body && typeof body === 'object' ? body : {}
        try {
          const fs = await import('node:fs/promises')
          const path = await import('node:path')
          const os = await import('node:os')
          const file = path.join(os.homedir(), '.dsh', 'ss-debug.log')
          await fs.appendFile(file, JSON.stringify({ at: new Date().toISOString(), ...payload }) + '\n', 'utf8')
        } catch {
          /* 诊断失败不影响主流程 */
        }
        sendJson(res, 200, { ok: true, data: { ok: true } })
        return
      }
      default: {
        sendJson(res, 200, fail('bad-request', `未知 action：${action}`))
        return
      }
    }
  } catch (error) {
    // 客户端已断开：没有可写的连接，直接结束。
    if (error instanceof ApiError) {
      if (error.code === 'aborted') return
      sendJson(res, 200, fail(error.code, error.message))
      return
    }
    warnThrottled(ctx, error)
    sendJson(res, 200, fail('internal-error', errorMessage(error)))
  }
}

// ── Cordis 入口 ─────────────────────────────────────────────────────────────

/**
 * Cordis 插件入口。
 *
 * `inject` 声明 webServer 为硬依赖：没有 HTTP 载体的构建里本插件保持不激活。
 * 路由通过子 fiber 的 `effect` 挂载，插件卸载/热重载时 disposer 会移除路由，
 * 不会留下重复注册。
 */
export const inject = ['webServer']

export function apply(ctx, config) {
  void config // 当前没有可调参数；配置项留给后续需要时再加。

  ctx.inject(['webServer'], (scope) => {
    scope.effect(
      () => scope.webServer.register({
        kind: 'exact',
        path: API_PATH,
        handler: (req, res) => {
          // 返回 Promise，让 webServer 的 `await route.handler(...)` 等到本次
          // 请求处理完；内部再兜一层 catch，保证任何意外都尝试写回 JSON。
          return handleRequest(ctx, req, res).catch((error) => {
            warnThrottled(ctx, error)
            sendJson(res, 200, fail('internal-error', errorMessage(error)))
          })
        },
      }),
      'session-search: http api',
    )
  })

  // ── 后台预热 ──────────────────────────────────────────────────────────────
  //
  // 索引配置为 `openAt: 'first-search'` 时，第一次 searchSessions 会同步构建
  // 索引并做首次 reconcile（4~6s）。这里在插件激活 2.5s 后用最便宜的请求
  // （query:'a', limit:1）把这份成本前移到空闲时，用户真正搜索时命中已建好的
  // 索引。要求：
  //   - 定时器 + AbortController 都注册在 ctx.effect 里，插件卸载/重载时清理；
  //   - 不 await、不阻塞 apply 主链路（异常静默，绝不 throw）；
  //   - sessionQuery 不存在时直接跳过（headless 构建没有索引服务）。
  ctx.effect(() => {
    const controller = new AbortController()
    const timers = new Set()

    const attemptWarmup = (attempt) => {
      if (controller.signal.aborted) return
      const provider = getSessionQuery(ctx)
      if (provider === null || typeof provider.searchSessions !== 'function') return
      // 先包一层 Promise.resolve，连同步 throw 也落进 catch。
      Promise.resolve()
        .then(() => provider.searchSessions(
          { query: WARMUP_QUERY, limit: 1 },
          { signal: controller.signal },
        ))
        .catch(() => {
          // 索引构建/观察偶发失败（例如 live 会话正在写入）：稍后重试，别让
          // 用户第一次搜索承担冷启动 + 失败。
          if (attempt >= 2) return
          const retry = setTimeout(() => {
            timers.delete(retry)
            attemptWarmup(attempt + 1)
          }, 2000)
          if (typeof retry.unref === 'function') retry.unref()
          timers.add(retry)
        })
    }

    const timer = setTimeout(() => attemptWarmup(0), WARMUP_DELAY_MS)
    // 不阻止进程退出（headless/测试场景）；正常服务进程里不会走到这里。
    if (typeof timer.unref === 'function') timer.unref()

    return () => {
      clearTimeout(timer)
      for (const pending of timers) clearTimeout(pending)
      timers.clear()
      // 卸载时取消在途的首次 reconcile（signal 会传进后端）。
      controller.abort()
    }
  }, 'session-search: warm index')
}
