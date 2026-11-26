import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

test('an oversized message can be read completely before continuing the original page', async t => {
  const rows = ['before', '长😀<&">\\\n'.repeat(9000), 'after'].map((content, i) => ({
    accountId: 'a', groupId: 'g', groupName: 'Fixture', messageId: String(i + 1), messageTime: 100 + i,
    senderUid: 'u', senderName: 'Fixture', senderAvatarUrl: null, senderProfileUrl: null, content,
    messageType: 321, subType: null, mediaType: 0, recallStatus: null, isRecalled: false,
    isSystem: false, messageKind: 'user_message', assets: [],
  }))
  const api = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (url.pathname === '/api/v1/messages/part') {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
      return
    }
    let data
    if (url.pathname === '/api/v1/messages/batch') {
      let body = ''
      for await (const chunk of req) body += chunk
      const { keys, raw } = JSON.parse(body)
      const row = rows.find(item => item.messageId === keys[0].messageId)
      data = { messages: row ? [raw ? { ...row, rawJson: { body: row.content } } : row] : [], missing: row ? [] : keys }
    } else if (url.pathname === '/api/v1/messages/context') {
      data = { messages: rows, targetMessageId: '2' }
    } else if (url.pathname === '/api/v1/messages/window') {
      const start = Number(url.searchParams.get('afterMessageId') || 0)
      data = { messages: rows.slice(start, start + Number(url.searchParams.get('limit'))) }
    } else {
      const from = Number(url.searchParams.get('cursor') || 0)
      const page = rows.slice(from, from + Number(url.searchParams.get('limit')))
      const next = from + page.length
      data = { messages: page, search: null, nextCursor: next < rows.length ? String(next) : null,
        pagination: { complete: next === rows.length, truncated: false, returnedMessageCount: page.length, pagesFetched: 1 } }
    }
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' }).end(gzipSync(JSON.stringify(data)))
  })
  await new Promise(ok => api.listen(0, '127.0.0.1', ok))
  const client = new Client({ name: 'oversize-test', version: '1' })
  t.after(async () => { await client.close(); await new Promise(ok => api.close(ok)) })
  await client.connect(new StdioClientTransport({ command: resolve('dist/weibogroup-mcp'), env: {
    WEIBOGROUP_API_ENDPOINT: 'http://127.0.0.1:' + api.address().port, WEIBOGROUP_API_KEY: 'wg_ai_' + 'x'.repeat(43),
  } }))
  const call = async (name, args) => {
    const result = await client.callTool({ name: 'weibo_' + name, arguments: args })
    assert.ok(!result.isError, result.content[0].text.slice(0, 240))
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
    assert.ok(!result.content[0].text.includes('\n  "'))
    return result.structuredContent
  }
  const search = cursor => call('searchMessages', { limit: 2, ...(cursor && { cursor }) })
  const first = await search()
  assert.deepEqual(first.messages.map(row => row.messageId), ['1', '2'])
  assert.equal(first.messages[1].content, rows[1].content)
  assert.ok(Buffer.byteLength(first.messages[1].content) > 24000)
  const next = await search(first.nextCursor)
  assert.deepEqual(next.messages.map(row => row.messageId), ['3'])
  assert.equal(next.nextCursor, null)
  const args = { accountId: 'a', groupId: 'g', messageId: '2' }
  const readAll = async (args) => {
    let cursor, text = '', count = 0
    do {
      const part = await call('readMessagePart', { ...args, ...(cursor && { cursor }) })
      assert.equal(part.startByte, Buffer.byteLength(text))
      text += part.text
      assert.equal(part.endByte, Buffer.byteLength(text))
      cursor = part.nextCursor
      assert.ok(++count < 300)
    } while (cursor)
    assert.ok(count > 1)
    return text
  }
  assert.equal(await readAll(args), rows[1].content)
  const json = JSON.parse(await readAll({ ...args, field: 'messageJson', raw: true }))
  assert.equal(json.rawJson.body, rows[1].content)
  const context = await call('getMessageContext', { ...args, pageSize: 2 })
  assert.equal(context.messages[1].content, rows[1].content)
  assert.equal((await call('getMessageContext', { ...args, pageSize: 2, pageCursor: context.nextPageCursor })).messages[0].messageId, '3')
  const window = await call('getMessageWindow', { accountId: 'a', groupId: 'g', afterMessageId: '1', limit: 1 })
  assert.equal(window.messages[0].content, rows[1].content)
  assert.equal((await call('getMessageWindow', window.pagination.continuation)).messages[0].messageId, '3')
  rows[2].quote = { sender: 'Fixture', text: '引用'.repeat(20000), nested: null }
  const last = await search(first.nextCursor)
  assert.equal(last.messages[0].quote.text, rows[2].quote.text)
  assert.equal(last.nextCursor, null)
  const part = await call('readMessagePart', args)
  rows[1].content += 'changed'
  const stale = await client.callTool({ name: 'weibo_readMessagePart', arguments: { ...args, cursor: part.nextCursor } })
  assert.equal(stale.isError, true)
  assert.match(stale.content[0].text, /MESSAGE_PART_STALE/)
  rows[2].content = '界'.repeat(1500000)
  const large = await search(first.nextCursor)
  assert.equal(large.messages[0].content, rows[2].content)
  assert.equal(large.nextCursor, null)
})
