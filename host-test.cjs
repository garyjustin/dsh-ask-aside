/**
 * dsh-ask-aside 宿主半测试（不需要 DSH、不发网络请求）。
 *
 *   node host-test.cjs
 *
 * 覆盖：
 *   1. 路由能被 webServer 注册（status / map / release）
 *   2. `POST /map` 落盘映射（原子写、字段齐全）
 *   3. `POST /release` 把 id 记进 released，且 `GET /map` 能读回
 *   4. 换侧线（再 `POST /map`）时 released 不被抹掉（用户对某条会话的决定）
 *   5. 参数校验（缺 parent/side → 400）；没有映射时释放是幂等成功
 */
'use strict'

const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { pathToFileURL } = require('node:url')

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ask-aside-host-'))
  process.env.DSH_HOME = home

  const routes = []
  const ctx = {
    effect(run) { run(); return () => {} },
    webServer: {
      register(route) { routes.push(route); return () => {} }
    }
  }

  const plugin = await import(pathToFileURL(path.join(__dirname, 'index.js')).href)
  assert.strictEqual(plugin.name, 'dsh-ask-aside')
  assert.deepStrictEqual(Array.from(plugin.inject), ['webServer'])
  plugin.apply(ctx)
  assert.strictEqual(routes.length, 1, '应当注册一条 prefix 路由')
  assert.strictEqual(routes[0].kind, 'prefix')
  assert.strictEqual(routes[0].path, '/dsh-ask-aside/api')
  const handler = routes[0].handler

  function request(method, url, body) {
    const req = new Readable({ read() {} })
    req.method = method
    req.url = url
    if (body !== undefined) req.push(JSON.stringify(body))
    req.push(null)
    return req
  }

  async function call(method, url, body) {
    const res = {
      status: 0,
      headers: null,
      body: '',
      writeHead(status, headers) { this.status = status; this.headers = headers },
      end(chunk) { if (chunk !== undefined) this.body += String(chunk) }
    }
    await handler(request(method, url, body), res)
    let json = null
    try { json = JSON.parse(res.body) } catch (error) { json = null }
    return { status: res.status, headers: res.headers, json, text: res.body }
  }

  /* ---- 1. status ---- */
  {
    const out = await call('GET', '/dsh-ask-aside/api/status')
    assert.strictEqual(out.status, 200)
    assert.strictEqual(out.json.ok, true)
    assert.strictEqual(out.json.name, 'dsh-ask-aside')
    assert.strictEqual(out.headers['cache-control'], 'no-store')
  }

  /* ---- 2. POST /map 落盘 ---- */
  {
    const out = await call('POST', '/dsh-ask-aside/api/map', { parent: 'p1', side: 's1', strategy: 'inherit' })
    assert.strictEqual(out.status, 200)
    assert.strictEqual(out.json.ok, true)
    assert.strictEqual(out.json.entry.side, 's1')
    assert.strictEqual(out.json.entry.strategy, 'inherit')
    assert.ok(out.json.entry.at > 0)

    const file = path.join(home, 'dsh-ask-aside-map.json')
    assert.ok(fs.existsSync(file), '映射应当原子写进 <DSH_HOME>/dsh-ask-aside-map.json')
    const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.strictEqual(disk.p1.side, 's1')

    const read = await call('GET', '/dsh-ask-aside/api/map')
    assert.strictEqual(read.status, 200)
    assert.strictEqual(read.json.map.p1.side, 's1')
  }

  /* ---- 3. POST /release 记进 released ---- */
  {
    const out = await call('POST', '/dsh-ask-aside/api/release', { parent: 'p1', side: 's1' })
    assert.strictEqual(out.status, 200)
    assert.strictEqual(out.json.ok, true)
    assert.deepStrictEqual(Array.from(out.json.map.p1.released), ['s1'], '释放标记应当回给客户端')

    const read = await call('GET', '/dsh-ask-aside/api/map')
    assert.deepStrictEqual(Array.from(read.json.map.p1.released), ['s1'], '释放标记应当落盘')
    // 幂等：再点一次不多一条
    const again = await call('POST', '/dsh-ask-aside/api/release', { parent: 'p1', side: 's1' })
    assert.deepStrictEqual(Array.from(again.json.map.p1.released), ['s1'])
  }

  /* ---- 4. 换侧线不撤销释放 ---- */
  {
    const out = await call('POST', '/dsh-ask-aside/api/map', { parent: 'p1', side: 's2', strategy: 'quote' })
    assert.strictEqual(out.json.entry.side, 's2')
    assert.strictEqual(out.json.entry.strategy, 'quote')
    assert.deepStrictEqual(Array.from(out.json.entry.retired), ['s1'], '老侧线应当进 retired')
    assert.deepStrictEqual(Array.from(out.json.entry.released), ['s1'], 'released 不该被换侧线抹掉')

    const released = await call('POST', '/dsh-ask-aside/api/release', { parent: 'p1', side: 's2' })
    assert.deepStrictEqual(Array.from(released.json.map.p1.released), ['s1', 's2'])
  }

  /* ---- 5. 参数校验与无映射释放 ---- */
  {
    const missingSide = await call('POST', '/dsh-ask-aside/api/release', { parent: 'p1' })
    assert.strictEqual(missingSide.status, 400)
    assert.strictEqual(missingSide.json.error, 'parent-and-side-required')

    const missingParent = await call('POST', '/dsh-ask-aside/api/map', { side: 's9' })
    assert.strictEqual(missingParent.status, 400)

    const orphan = await call('POST', '/dsh-ask-aside/api/release', { parent: 'nobody', side: 'ghost' })
    assert.strictEqual(orphan.status, 200, '没有映射时释放应当幂等成功（本来就没藏）')
    assert.strictEqual(orphan.json.ok, true)
    assert.deepStrictEqual(Array.from(Object.keys(orphan.json.map)), ['p1'], '不该凭空造映射条目')

    const badJson = await call('POST', '/dsh-ask-aside/api/release', undefined)
    assert.strictEqual(badJson.status, 400, '空 body 应当按缺参数处理')
  }

  fs.rmSync(home, { recursive: true, force: true })
  console.log('HOST TEST OK — 映射落盘 / 释放标记 / 换侧线保留释放 / 参数校验 全部通过')
}

main().catch((error) => {
  console.error('HOST TEST FAILED')
  console.error(error)
  process.exit(1)
})
