import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

test('uses the ranged archive endpoint, binds continuation to the key, and propagates access failures', async t => {
  const key = { accountId: 'a', groupId: 'g', messageId: 'm' }
  const body = 'x'.repeat(1024 * 1024)
  const version = 'c'.repeat(24)
  const paths = new Set()
  let wireBytes = 0, requests = 0, denied = false
  const api = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    paths.add(url.pathname)
    requests++
    if (denied) return res.writeHead(403, { 'content-type': 'application/json' }).end('{"code":"API_TOKEN_REVOKED"}')
    assert.equal(req.method, 'GET')
    const cursor = url.searchParams.get('cursor')
    const start = cursor ? Number(cursor.split('_')[1]) : 0
    const end = Math.min(body.length, start + Number(url.searchParams.get('partBytes')))
    const payload = JSON.stringify({ messageKey: key, field: 'content', text: body.slice(start, end), startByte: start, endByte: end,
      totalBytes: body.length, nextCursor: end < body.length ? version + '_' + end : null })
    wireBytes += Buffer.byteLength(payload)
    res.writeHead(200, { 'content-type': 'application/json' }).end(payload)
  })
  await new Promise(ok => api.listen(0, '127.0.0.1', ok))
  const client = new Client({ name: 'parts', version: '1' })
  t.after(async () => { await client.close(); await new Promise(ok => api.close(ok)) })
  await client.connect(new StdioClientTransport({ command: resolve('dist/weibogroup-mcp'), env: {
    WEIBOGROUP_API_ENDPOINT: 'http://127.0.0.1:' + api.address().port, WEIBOGROUP_API_KEY: 'wg_ai_' + 'x'.repeat(43),
  } }))
  const call = args => client.callTool({ name: 'weibo_readMessagePart', arguments: { ...key, ...args } })
  let cursor, firstCursor, output = ''
  do {
    const result = await call(cursor ? { cursor } : {})
    assert.ok(!result.isError, result.content[0].text.slice(0, 200))
    const part = result.structuredContent
    assert.equal(part.startByte, output.length)
    output += part.text
    cursor = part.nextCursor
    firstCursor ??= cursor
  } while (cursor)
  assert.equal(output, body)
  assert.equal(requests, 16)
  assert.ok(wireBytes < body.length + 8192)
  assert.deepEqual([...paths], ['/api/v1/messages/part'])
  assert.ok((await call({ cursor: firstCursor, messageId: 'other' })).isError)
  assert.equal(requests, 16)
  denied = true
  const revoked = await call({ cursor: firstCursor })
  assert.ok(revoked.isError)
  assert.match(revoked.content[0].text, /API_TOKEN_REVOKED/)
})

test('a legacy archive serves subsequent parts by key when the part endpoint is unavailable', async t => {
  const key = { accountId: 'a', groupId: 'g', messageId: 'm' }
  const row = { ...key, groupName: 'Fixture', messageTime: 1, senderUid: 'u', senderName: 'User',
    senderAvatarUrl: null, senderProfileUrl: null, content: 'abc😀', messageType: 1, subType: null, mediaType: 0,
    recallStatus: null, isRecalled: false, isSystem: false, messageKind: 'user_message', assets: [] }
  const paths = []
  const api = createServer((req, res) => {
    paths.push(new URL(req.url, 'http://localhost').pathname)
    if (paths.at(-1) === '/api/v1/messages/part') return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ messages: [row], missing: [] }))
  })
  await new Promise(ok => api.listen(0, '127.0.0.1', ok))
  const client = new Client({ name: 'legacy-parts', version: '1' })
  t.after(async () => { await client.close(); await new Promise(ok => api.close(ok)) })
  await client.connect(new StdioClientTransport({ command: resolve('dist/weibogroup-mcp'), env: {
    WEIBOGROUP_API_ENDPOINT: 'http://127.0.0.1:' + api.address().port, WEIBOGROUP_API_KEY: 'wg_ai_' + 'x'.repeat(43),
  } }))
  const read = async args => {
    const result = await client.callTool({ name: 'weibo_readMessagePart', arguments: { ...key, partBytes: 4, ...args } })
    assert.ok(!result.isError, result.content[0].text)
    return result.structuredContent
  }
  const first = await read({})
  const last = await read({ cursor: first.nextCursor })
  assert.equal(first.text + last.text, row.content)
  assert.equal(last.nextCursor, null)
  assert.deepEqual(paths, ['/api/v1/messages/part', '/api/v1/messages/batch', '/api/v1/messages/batch'])
})
