/**
 * dsh-ask-aside 冒烟测试（不依赖浏览器、不依赖 DSH）。
 *
 *   node smoke-test.cjs
 *
 * 覆盖：
 *   1. bundle 能被 loader 加载，导出 apply / inject
 *   2. apply 在服务就绪时注册「问答」tab，并挂上划词浮层
 *   3. 会话日志折叠：fork 种子史被 session/end-seed 挡住、用户/助手消息成行、
 *      失败尝试带出原因、turn/end 收尾
 *   4. 首问拼装包含引文
 *   5. store 的 patch / reset 语义
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert')

/* ---------------- 最小 DOM / React 替身 ---------------- */

function createElement(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [],
    attributes: {},
    style: {},
    setAttribute(name, value) { this.attributes[name] = String(value) },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null },
    removeAttribute(name) { delete this.attributes[name] },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child },
    removeChild(child) { this.children = this.children.filter(item => item !== child) },
    querySelector() { return null },
    closest() { return null },
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } },
    get parentNode() { return this.__parent || null },
    set parentNode(value) { this.__parent = value }
  }
  return el
}

const head = createElement('head')
const body = createElement('body')
const document = {
  head,
  body,
  createElement,
  getElementById: () => null,
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => []
}

const roots = []
const React = {
  createElement(type, props, ...children) {
    return { type, props: Object.assign({}, props, children.length === 0 ? {} : { children }) }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useRef(value) { return { current: value } },
  useSyncExternalStore(subscribe, getSnapshot) {
    if (typeof subscribe === 'function') subscribe(() => {})
    return getSnapshot()
  }
}

const loaded = []
const sandbox = {
  window: {
    __ModuleLoader__: { load(definition) { loaded.push(definition) } },
    innerHeight: 900,
    innerWidth: 1440,
    addEventListener() {},
    removeEventListener() {},
    getSelection() { return null }
  },
  document,
  console,
  setTimeout,
  clearTimeout,
  AbortController,
  Uint8Array,
  Array,
  Object,
  Math,
  Number,
  String,
  Boolean,
  JSON,
  Promise,
  Error,
  Date,
  Map,
  Set,
  Symbol
}
sandbox.globalThis = sandbox
sandbox.crypto = { getRandomValues: (array) => { for (let i = 0; i < array.length; i += 1) array[i] = (i * 37 + 11) % 256; return array } }
sandbox.window.document = document
sandbox.window.crypto = sandbox.crypto

const source = fs.readFileSync(path.join(__dirname, 'lib', 'client.js'), 'utf8')
vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })

assert.strictEqual(loaded.length, 1, '应当只注册一个模块定义')
const definition = loaded[0]
assert.strictEqual(definition.id, 'dsh-ask-aside')

const exportsObject = definition.factory((name) => {
  if (name === 'react') return React
  if (name === 'react-dom/client') return { createRoot: () => ({ render() {}, unmount() {} }) }
  throw new Error(`意外的 require：${name}`)
})

assert.strictEqual(typeof exportsObject.apply, 'function')
assert.deepStrictEqual(Array.from(exportsObject.inject), ['sessions', 'remote', 'remote.session', 'workspaces'])
const test = exportsObject.__test__
assert.ok(test && typeof test.foldSessionEvent === 'function')

/* ---------------- apply：注册 tab ---------------- */

const registeredTabs = []
const registeredSlots = []
const services = {
  sidebarRightTabs: { register: (tab) => { registeredTabs.push(tab); return () => {} } },
  sidebarRight: { openTab() {}, openTabIn() {} },
  slots: {
    register(definition) { registeredSlots.push(definition); return definition },
    inject(name, run) { run(); return () => {} }
  }
}
const ctx = {
  get: (name) => (name === 'sidebarRightTabs' ? services.sidebarRightTabs
    : name === 'sidebarRight' ? services.sidebarRight
      : name === 'slots' ? services.slots
        : name === 'sessions' ? { list: { getSnapshot: () => ({ byId: {}, ids: [] }) } }
          : undefined),
  effect: (run) => { run() },
  remote: { session: {} },
  sessions: { list: { getSnapshot: () => ({ byId: {}, ids: [] }) } },
  workspaces: { list: { getSnapshot: () => ({ items: [] }) } }
}
exportsObject.apply(ctx)

assert.strictEqual(registeredTabs.length, 1, '应当注册一个 tab 类型')
assert.strictEqual(registeredTabs[0].kind, 'ask-aside')
assert.strictEqual(registeredTabs[0].title(), '问答')
assert.strictEqual(registeredSlots.length, 2, '应当注册一个面板 + 一个主输入框入口')
assert.strictEqual(registeredSlots[0].name, 'sidebar.right.pane.tab')
assert.strictEqual(registeredSlots[0].key, 'dsh-ask-aside:ask')
assert.strictEqual(registeredSlots[1].name, 'conversation.input.left')
assert.strictEqual(registeredSlots[1].id, 'ask-aside.entry')
assert.strictEqual(typeof registeredSlots[0], 'object')

/* ---------------- 日志折叠 ---------------- */

function ev(type, seq, data) { return { type, seq, data } }

{
  const view = test.emptyView()
  // fork 切点：只有 inherited: true 的 end-seed 才是种子分界
  test.foldSessionEvent(view, ev('session/end-seed', 40, { inherited: true }))
  test.foldSessionEvent(view, ev('user/message', 20, { content: [{ type: 'text', text: '种子里的话' }] }))
  test.foldSessionEvent(view, ev('user/message', 41, { source: { kind: 'user' }, content: [{ type: 'text', text: '什么是 SBRT？' }] }))
  // DSH 0.2.x 的真实形状：正文在 data.message.content，reasoning 块不进正文
  test.foldSessionEvent(view, ev('assistant/message', 42, {
    message: { role: 'assistant', content: [{ type: 'reasoning', text: '先想一下' }, { type: 'text', text: '立体定向放疗。' }] }
  }))
  test.foldSessionEvent(view, ev('user/message', 43, { source: { kind: 'plugin' }, content: [{ type: 'text', text: '注入的运行时上下文' }] }))
  assert.deepStrictEqual(Array.from(view.rows, r => r.role), ['user', 'assistant'])
  assert.strictEqual(view.rows[0].text, '什么是 SBRT？')
  assert.strictEqual(view.rows[1].text, '立体定向放疗。')
}

{
  // 恢复标记（不带 inherited）不能移动分界线：重启后之前问过的轮次还得在
  const view = test.emptyView()
  view.endSeedSeq = 10
  test.foldSessionEvent(view, ev('user/message', 12, { source: { kind: 'user' }, content: [{ type: 'text', text: '第一轮' }] }))
  test.foldSessionEvent(view, ev('assistant/message', 13, {
    message: { role: 'assistant', content: [{ type: 'text', text: '第一轮回答' }] }
  }))
  test.foldSessionEvent(view, ev('session/end-seed', 14, {}))
  test.foldSessionEvent(view, ev('user/message', 16, { source: { kind: 'user' }, content: [{ type: 'text', text: '第二轮' }] }))
  assert.strictEqual(view.endSeedSeq, 10, '恢复标记不该被当成 fork 切点')
  assert.deepStrictEqual(Array.from(view.rows, r => r.text), ['第一轮', '第一轮回答', '第二轮'])
}

{
  // 快照预扫描同样只认 inherited
  const marker = test.emptyView()
  test.foldSeedMarker(marker, ev('session/end-seed', 5, {}))
  test.foldSeedMarker(marker, ev('session/end-seed', 7, { inherited: true }))
  test.foldSeedMarker(marker, ev('session/end-seed', 9, {}))
  assert.strictEqual(marker.endSeedSeq, 7)
}

{
  // 扁平形状留作老版本回退
  const view = test.emptyView()
  test.foldSessionEvent(view, ev('assistant/message', 3, { content: [{ type: 'text', text: '旧形状' }] }))
  assert.strictEqual(view.rows.length, 1)
  assert.strictEqual(view.rows[0].text, '旧形状')
}

{
  // settlement 必须收掉流式行：纯工具步没有正文，live 也不能留
  const view = test.emptyView()
  view.live = { text: '正在打字' }
  const changed = test.foldSessionEvent(view, ev('assistant/message', 5, {
    message: { role: 'assistant', content: [{ type: 'tool-call' }] }
  }))
  assert.strictEqual(changed, true)
  assert.strictEqual(view.live, null)
  assert.strictEqual(view.rows.length, 0)
}

{
  const view = test.emptyView()
  view.endSeedSeq = 10
  const changed = test.foldSessionEvent(view, ev('assistant/attempt', 12, {
    stream: [{ type: 'chunk', chunk: { type: 'text-delta', text: '半句' } },
      { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'error', failure: { message: 'upstream 502' } } } }]
  }))
  assert.strictEqual(changed, true)
  assert.strictEqual(view.rows.length, 1)
  assert.strictEqual(view.rows[0].failure, 'upstream 502')
}

{
  const view = test.emptyView()
  view.live = { text: '正在打字' }
  assert.strictEqual(test.foldSessionEvent(view, ev('turn/end', 9, {})), true)
  assert.strictEqual(view.live, null)
}

/* ---------------- 首问拼装 ---------------- */

{
  const text = test.composeFirstMessage({ text: '肾动脉交感神经消融', role: 'assistant' }, '这里指的是什么？')
  assert.ok(text.includes('> 肾动脉交感神经消融'), '应带引用块')
  assert.ok(text.includes('这里指的是什么？'), '应带问题')
  assert.ok(text.includes('原文'))
}

/* ---------------- store ---------------- */

{
  const store = test.createStore()
  store.beginAsk('session-a', { text: '引文', role: 'assistant' })
  assert.strictEqual(store.get().parentSessionId, 'session-a')
  assert.strictEqual(store.get().sideSessionId, null)
  assert.strictEqual(store.get().strategy, 'inherit')
  store.patch({ strategy: 'quote' })
  store.patch({ sideSessionId: 'session-b', usedStrategy: 'quote' })
  assert.strictEqual(store.get().strategy, 'quote')
  // reset 保留策略偏好、清掉引文
  store.reset('session-c')
  assert.strictEqual(store.get().parentSessionId, 'session-c')
  assert.strictEqual(store.get().strategy, 'quote')
  assert.strictEqual(store.get().quote, null)
  // 值没变时不触发订阅（useSyncExternalStore 依赖引用稳定）
  let calls = 0
  store.subscribe(() => { calls += 1 })
  const snapshot = store.get()
  store.patch({ phase: 'idle' })
  assert.strictEqual(store.get(), snapshot, '无变化不应换引用')
  store.patch({ phase: 'error', error: 'x' })
  assert.strictEqual(calls, 1)
}

/* ---------------- 「留在列表」：隐藏规则 / 映射 / store ---------------- */

{
  // 默认：当前侧线 + 退休的都从左侧列表藏掉
  assert.deepStrictEqual(Array.from(test.sideIdsOf({ side: 's1', retired: ['s2', 's3'] })), ['s1', 's2', 's3'])
  // 释放过的 id 不再藏（它仍留在映射里，面板照旧接着它聊）
  assert.deepStrictEqual(Array.from(test.sideIdsOf({ side: 's1', retired: ['s2'], released: ['s1'] })), ['s2'])
  assert.deepStrictEqual(Array.from(test.sideIdsOf({ side: 's1', retired: ['s2'], released: ['s2'] })), ['s1'])
  // 脏数据不炸：没有 released 字段、released 不是数组、entry 是 null
  assert.deepStrictEqual(Array.from(test.sideIdsOf({ side: 's1', released: 'bad' })), ['s1'])
  assert.deepStrictEqual(Array.from(test.sideIdsOf(null)), [])
  assert.deepStrictEqual(Array.from(test.releasedIdsOf({ released: ['a', '', 3] })), ['a'])
  // markReleased 幂等，且不动别的字段
  const entry = { side: 's1', strategy: 'inherit', at: 1, retired: ['s0'] }
  const marked = test.markReleased(entry, 's1')
  assert.deepStrictEqual(Array.from(marked.released), ['s1'])
  assert.deepStrictEqual(Array.from(marked.retired), ['s0'])
  assert.strictEqual(test.markReleased(marked, 's1'), marked, '重复释放应当幂等')
  assert.strictEqual(test.markReleased(null, 's1'), null, '没有映射时不该凭空造条目')
  // store 记住释放状态；换会话（reset）后清掉
  const store = test.createStore()
  store.beginAsk('session-a', null)
  assert.strictEqual(store.get().sideReleased, false)
  store.patch({ sideSessionId: 'session-b', sideReleased: true })
  assert.strictEqual(store.get().sideReleased, true)
  store.reset('session-c')
  assert.strictEqual(store.get().sideReleased, false)
}

/* ---------------- 任务进度 ---------------- */

{
  assert.strictEqual(test.formatProgressDuration(12000), '12 秒')
  assert.strictEqual(test.formatProgressDuration(192000), '3 分 12 秒')
  assert.strictEqual(test.formatProgressDuration(3600000), '1 小时')
  assert.strictEqual(test.formatProgressDuration(3840000), '1 小时 4 分')

  const payload = {
    ok: true,
    tasks: [
      { id: 'session-other', task: '别的会话', status: 'running' },
      { id: 'session-1', task: '写代码', stages: ['调研', '实现', '验证'], current: 1, pct: 50, status: 'running', action: '正在编辑 lib/client.js' }
    ]
  }
  const picked = test.pickProgressTask(payload, 'session-1')
  assert.strictEqual(picked.task, '写代码')
  assert.strictEqual(picked.current, 1)
  assert.strictEqual(picked.pct, 50)
  assert.deepStrictEqual(Array.from(picked.stages), ['调研', '实现', '验证'])
  // 不是这个会话的就不显示（否则别的窗口的任务会串到这个面板）
  assert.strictEqual(test.pickProgressTask(payload, 'session-missing'), null)
  assert.strictEqual(test.pickProgressTask(payload, '').task, '别的会话')
  assert.strictEqual(test.pickProgressTask({ ok: false }, 'session-1'), null)
  // 宿主兜底路由：单条匿名 task 也认
  assert.strictEqual(test.pickProgressTask({ ok: true, task: { task: '匿名任务', status: 'blocked' } }, 'session-2').task, '匿名任务')
  // 签名相同 → 面板不重渲染
  assert.strictEqual(test.progressSignature(picked), test.progressSignature(test.pickProgressTask(payload, 'session-1')))
  assert.notStrictEqual(test.progressSignature(picked), test.progressSignature(null))
}

/* ---------------- 选词「提问」按钮的位置 ---------------- */

{
  const viewport = { width: 1000, height: 800 }
  // 默认贴在选区上方（跟老版 study-ask 的按钮一个位置）
  const mid = test.planPopoverPlacement({ left: 100, top: 300, right: 300, bottom: 320, width: 200, height: 20 }, viewport, null)
  assert.strictEqual(mid.left, 200)
  assert.strictEqual(mid.top, 262)
  // 选区贴着屏幕顶：翻到下方
  const top = test.planPopoverPlacement({ left: 100, top: 10, right: 300, bottom: 30, width: 200, height: 20 }, viewport, null)
  assert.strictEqual(top.left, 200)
  assert.strictEqual(top.top, 38)
  // 跟宿主的「引用文本」撞上了，就换到另一边
  const anchor = { left: 150, right: 250, top: 250, bottom: 280 }
  const flipped = test.planPopoverPlacement({ left: 100, top: 300, right: 300, bottom: 320, width: 200, height: 20 }, viewport, anchor)
  assert.strictEqual(flipped.left, 200)
  assert.strictEqual(flipped.top, 328)
  // 选区在屏幕最左边时按钮不越界
  const left = test.planPopoverPlacement({ left: -100, top: 300, right: 10, bottom: 320, width: 110, height: 20 }, viewport, null)
  assert.strictEqual(left.left, 36)
}

/* ---------------- markdown 渲染器 ---------------- */

{
  const nodes = test.renderMarkdown('# 标题\n\n**粗** 和 `code`\n\n- 一\n- 二\n\n```js\nconst a = 1\n```')
  assert.ok(nodes.length >= 4, `渲染块数过少：${nodes.length}`)
}

console.log('SMOKE TEST OK — tab 注册 / 日志折叠 / 首问拼装 / store / markdown 全部通过')