import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
const emptyAccounts = { accounts: [], nextCursor: null }

test('the release executable discovers and calls tools through stdio', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'weibogroup-mcp-'))
  const connection = join(dir, 'connection.json')
  const exportDir = join(dir, 'downloads')
  const token = 'wg_ai_' + 'x'.repeat(43)
  const id = '12345678-1234-4234-8234-123456789abc'
  let bytes = Buffer.from('name,value\nexample,1\n')
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1kAAAAASUVORK5CYII=', 'base64')
  const hash = data => createHash('sha256').update(data).digest('hex')
  const key = { accountId: 'a', groupId: 'g', messageId: 'm', assetType: 'image', assetKey: 'asset' }
  const job = {
    id, kind: 'messages', accountId: 'a', groupId: 'g', format: 'csv', status: 'ready',
    createdAt: 1, finishedAt: 2, expiresAt: 9999999999999, filename: '../test.csv',
    contentType: 'text/csv', size: bytes.length, errorCode: null,
    result: { messageCount: 1, rowLimit: 10, truncated: false },
  }
  let shortDownload = false
  const requests = []
  const api = createServer((req, res) => {
    requests.push(req.url)
    if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(401).end()
    const path = new URL(req.url, 'http://localhost').pathname
    if (path === '/api/v1/accounts/a/groups/g/read-position' && req.method === 'POST') {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        assert.deepEqual(JSON.parse(body), { messageId: '101' })
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          readMessageId:'101', readMessageTime:123, unreadCount:1, firstUnreadMessageId:'102',
        }))
      })
      return
    }
    if (path === '/api/v1/accounts/a/groups/g/read-all' && req.method === 'POST') {
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        readMessageId: '102', readMessageTime: 123, unreadCount: 0, firstUnreadMessageId: null,
      }))
    }
    if (req.method === 'GET' && path === '/api/v1/accounts/a/groups/g/unread-messages') {
      return res.writeHead(200, { 'content-type':'application/json' }).end(JSON.stringify({
        messages:[{ messageId:'102', senderUid:'7', senderName:'Alice', messageTime:123, messageKind:'text',
          recalled:false, content:'原文', contentTruncated:false, citationUrl:'https://archive.example/?messageId=102' }],
        unreadCount:1, sampled:false, missingMessageIds:[], throughMessageId:'102', nextCursor:null,
      }))
    }
    if (path === '/api/v1/messages') {
      const searchParams = new URL(req.url, 'http://localhost').searchParams
      if (searchParams.get('q') === 'schema_violation_probe') {
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          messages: [{
            accountId: 'a', groupId: 'g', groupName: 'G', messageId: '102', messageTime: 'PRIVATE_PII_DO_NOT_LEAK',
            senderUid: '7', senderName: 'Alice', senderAvatarUrl: null, senderProfileUrl: null,
            content: 'PRIVATE_CONTENT_DO_NOT_LEAK', messageType: 321, subType: null, mediaType: 0,
            recallStatus: null, isRecalled: false, isSystem: false, messageKind: 'user_message', assets: [],
          }],
          nextCursor: null,
          search: null,
          pagination: { complete: true, pagesFetched: 1, returnedMessageCount: 1, truncated: false },
        }))
      }
      if (searchParams.get('includeSearchMetadata') === 'false') {
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          messages: [{
            accountId: '8014516591', groupId: '4761715839862414', groupName: 'G', messageId: '201', messageTime: 1797300000,
            senderUid: '7', senderName: 'Alice', senderAvatarUrl: null, senderProfileUrl: null,
            content: '阿图因 OR 工作流', messageType: 321, subType: null, mediaType: 0,
            recallStatus: null, isRecalled: false, isSystem: false, messageKind: 'user_message',
            assets: [], futureField: 'ignored-by-output-schema',
          }],
          nextCursor: null,
          search: {
            appliedMode: 'lexical', candidateLimit: null, candidateSetTruncated: false,
            embeddingModel: null, fallbackReason: null, lexicalCandidateCount: 10,
            requestedMode: 'lexical', semanticApplied: false, semanticCandidateCount: 0,
            tookMs: 451, futureDiag: true,
          },
          pagination: { complete: true, pagesFetched: 1, returnedMessageCount: 1, truncated: false },
        }))
      }
      if (searchParams.get('searchMode') === 'hybrid') {
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          messages: [{
            accountId: 'a', groupId: 'g', groupName: 'G', messageId: '102', messageTime: 123,
            senderUid: '7', senderName: 'Alice', senderAvatarUrl: null, senderProfileUrl: null,
            content: '语义与关键词命中消息', messageType: 321, subType: null, mediaType: 0,
            recallStatus: null, isRecalled: false, isSystem: false, messageKind: 'user_message',
            assets: [],
            search: {
              score: 0.91, mode: 'hybrid', matchSource: 'hybrid', lexicalScore: 0.7, semanticScore: 0.88,
              snippet: '语义与关键词命中消息',
              highlights: [{ field: 'content', start: 3, end: 6, matchedText: '关键词' }],
              snippetHighlights: [{ start: 3, end: 6 }],
            },
          }],
          nextCursor: null,
          search: {
            requestedMode: 'hybrid', appliedMode: 'hybrid', semanticApplied: true,
            fallbackReason: null, fallbackDetail: null, embeddingModel: 'text-embedding-3-small',
            candidateLimit: 200, semanticCandidateCount: 12, lexicalCandidateCount: 5,
            candidateSetTruncated: false, tookMs: 24, embeddingMs: 9, embeddingCached: true, indexCoverage: 0.95,
          },
          pagination: { complete: true, pagesFetched: 1, returnedMessageCount: 1, truncated: false },
        }))
      }
      const cursor = searchParams.get('cursor')
      const cursors = Array.from({ length: 3 }, (_, i) => 'a'.repeat(314) + i)
      const page = cursor === null ? 0 : cursors.indexOf(cursor) + 1
      if (cursor !== null && page === 0) return res.writeHead(400).end()
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        messages: [], search: null, nextCursor: cursors[page] ?? null,
        pagination: { complete: page === 3, pagesFetched: 1, returnedMessageCount: 0, truncated: false },
      }))
    }
    if (path === '/api/v1/accounts') {
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(
        emptyAccounts))
    }
    if (path === '/api/v1/messages/image') {
      return res.writeHead(200, {
        'content-type': 'image/png', 'x-weibogroup-image-sha256': hash(image), 'x-weibogroup-image-count': '1',
        'x-weibogroup-image-preview': '0', 'x-weibogroup-image-binding': hash(JSON.stringify([...Object.values(key), 0])),
      }).end(image)
    }
    if (path === '/api/v1/exports/' + id)
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ job }))
    if (path === '/api/v1/exports/' + id + '/download') {
      res.writeHead(200, { 'content-type': job.contentType })
      res.write(bytes.subarray(0, 2))
      return res.end(shortDownload ? undefined : bytes.subarray(2))
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  const client = new Client({ name: 'integration-test', version: '1' })
  t.after(async () => {
    await client.close()
    await new Promise(resolve => api.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  await client.connect(new StdioClientTransport({
    command: resolve('dist/weibogroup-mcp'), cwd: dir,
    env: { WEIBOGROUP_CONNECTION_FILE: connection, WEIBOGROUP_EXPORT_DIR: exportDir },
  }))
  const { tools } = await client.listTools()
  assert.equal(new Set(tools.map(tool => tool.name)).size, 57)
  assert.ok(tools.every(tool => tool.name.startsWith('weibo_')))
  assert.ok(!tools.some(tool => /sendGroup|recallGroup|sendDirectMessage|recallDirectMessage|deleteDirectMessage|destroyAllPublicDirectMessages|setDirectMessageBlock|setPublicDirectMessageBlock|setConversationPin|setGroupNotificationSetting|markDirectMessageRead|fetchGroupMessagesLive|fetchDirectMessagesLive|syncWeiboEmojis/.test(tool.name)))
  assert.ok(!tools.some(tool => tool.name === 'weibo_getWordCloud'))
  assert.ok(tools.some(tool => tool.name === 'weibo_markGroupAllRead'))
  assert.ok(tools.some(tool => tool.name === 'weibo_listDirectMessageContacts'))
  assert.ok(tools.some(tool => tool.name === 'weibo_resolveShortUrl'))
  const createUser = tools.find(tool => tool.name === 'weibo_createUserExport')
  assert.deepEqual(createUser.inputSchema.properties.format.enum, ['zip'])
  const call = (name, args = {}) => client.callTool({ name: 'weibo_' + name, arguments: args })
  assert.equal((await call('listAccounts')).isError, true)
  await writeFile(connection, JSON.stringify({ baseUrl: 'http://127.0.0.1:' + api.address().port, apiToken: token }), { mode: 0o600 })
  assert.ok(!(await call('listAccounts')).isError)
  assert.equal((await call('searchMessages', { limit: 21 })).isError, true)
  assert.equal((await call('downloadExport', { id: '../bad' })).isError, true)
  assert.equal((await call('readMessageImage', {})).isError, true)
  assert.equal((await call('createUserExport', { accountId: 'a', groupId: 'g', senderUid: '123', format: 'pdf' })).isError, true)
  assert.deepEqual(requests, ['/api/v1/accounts'])
  const evidence = await call('getUnreadMessages', { accountId:'a', groupId:'g' })
  assert.ok(!evidence.isError)
  assert.equal(evidence.structuredContent.messages[0].content, '原文')
  assert.equal(evidence.structuredContent.nextCursor, null)
  const marked = await call('markGroupRead', { accountId:'a',groupId:'g',messageId:'101' })
  assert.ok(!marked.isError)
  assert.match(marked.content[0].text, /firstUnreadMessageId/)
  const markedAll = await call('markGroupAllRead', { accountId:'a', groupId:'g' })
  assert.ok(!markedAll.isError)
  assert.equal(markedAll.structuredContent.unreadCount, 0)
  const hybrid = await call('searchMessages', { q: '关键词', sort: 'relevance', searchMode: 'hybrid', detail: 'full' })
  assert.ok(!hybrid.isError, hybrid.content[0].text)
  assert.equal(hybrid.structuredContent.search.tookMs, 24)
  assert.equal(hybrid.structuredContent.search.embeddingCached, true)
  assert.equal(hybrid.structuredContent.search.indexCoverage, 0.95)
  assert.equal(hybrid.structuredContent.messages[0].search.matchSource, 'hybrid')
  assert.deepEqual(hybrid.structuredContent.messages[0].search.snippetHighlights, [{ start: 3, end: 6 }])
  const lexicalAdditive = await call('searchMessages', {
    accountId: '8014516591',
    groupId: '4761715839862414',
    from: '2026-12-08',
    to: '2026-12-15',
    q: '阿图因 OR AXHlKcEa OR 漏洞奖金 OR 闭源软件 OR BzU7g OR 工作流 OR 挖洞 OR 挖漏洞',
    limit: 20,
    includeSearchMetadata: false,
  })
  assert.ok(!lexicalAdditive.isError, lexicalAdditive.content[0].text)
  assert.equal(lexicalAdditive.structuredContent.messages.length, 1)
  assert.equal(lexicalAdditive.structuredContent.search.tookMs, 451)
  assert.equal(lexicalAdditive.structuredContent.search.lexicalCandidateCount, 10)
  const schemaFail = await call('searchMessages', { q: 'schema_violation_probe' })
  assert.equal(schemaFail.isError, true)
  assert.match(schemaFail.content[0].text, /^upstream response does not match archive schema \(\/messages\/0\/messageTime/)
  assert.ok(!schemaFail.content[0].text.includes('PRIVATE_PII_DO_NOT_LEAK'))
  assert.ok(!schemaFail.content[0].text.includes('PRIVATE_CONTENT_DO_NOT_LEAK'))
  let cursor
  let resumeCursor
  for (let page = 1; page <= 4; page++) {
    const result = await call('searchMessages', cursor ? { cursor } : {})
    assert.ok(!result.isError)
    cursor = result.structuredContent.nextCursor
    if (page < 4) {
      assert.match(cursor, /^pg_[a-f0-9]{16}$/)
      resumeCursor = result.structuredContent.pagination.resumeCursor
      assert.equal(resumeCursor.length, 315)
    }
  }
  assert.equal(cursor, null)
  assert.equal((await call('searchMessages', { cursor: resumeCursor })).structuredContent.nextCursor, null)
  const invalid = await call('searchMessages', { cursor: 'pg_unknown' })
  assert.equal(invalid.isError, true)
  assert.match(invalid.content[0].text, /resumeCursor/)
  const picture = await call('readMessageImage', key)
  assert.deepEqual(picture.content[1], { type: 'image', mimeType: 'image/png', data: image.toString('base64') })
  const file = (await call('downloadExport', { id })).structuredContent
  assert.deepEqual(await readFile(file.path), bytes)
  assert.ok(file.path.startsWith(join(exportDir, 'export-')))
  assert.equal(file.coverage.messageCount, 1)
  const legacyBytes = Buffer.from('%PDF-1.4\nfixture')
  Object.assign(job, { kind: 'user', format: 'pdf', filename: 'legacy.pdf', contentType: 'application/pdf', size: legacyBytes.length })
  bytes = legacyBytes
  const legacy = (await call('downloadExport', { id })).structuredContent
  assert.equal(legacy.filename, 'legacy.pdf')
  assert.deepEqual(await readFile(legacy.path), legacyBytes)
  const previous = await readdir(exportDir)
  shortDownload = true
  assert.equal((await call('downloadExport', { id })).isError, true)
  assert.deepEqual(await readdir(exportDir), previous)
  Object.assign(job, {
    status: 'running', startedAt: 2, finishedAt: null, expiresAt: null, filename: null, contentType: null, size: null,
    progress: { stage: 'packaging', processed: 50, total: 100, assetsDone: 5, assetsTotal: 10, bytesWritten: 2048, percent: 50, updatedAt: 3 },
    params: { from: '2026-12-01', to: '2026-12-14', keyword: 'a;b' },
  })
  const runningJob = await call('getExportJob', { id })
  assert.ok(!runningJob.isError, runningJob.content[0].text)
  assert.equal(runningJob.structuredContent.job.progress.stage, 'packaging')
  Object.assign(job, { status: 'canceled', errorCode: 'EXPORT_CANCELED', errorMessage: 'Export was canceled' })
  delete job.progress
  const canceledJob = await call('getExportJob', { id })
  assert.ok(!canceledJob.isError, canceledJob.content[0].text)
  assert.equal(canceledJob.structuredContent.job.status, 'canceled')
  const canceledDownload = await call('downloadExport', { id })
  assert.equal(canceledDownload.isError, true)
  assert.match(canceledDownload.content[0].text, /EXPORT_CANCELED/)
  Object.assign(job, { status: 'failed', errorCode: 'EXPORT_TOO_LARGE', errorMessage: 'Too large' })
  const failedDownload = await call('downloadExport', { id })
  assert.equal(failedDownload.isError, true)
  assert.match(failedDownload.content[0].text, /EXPORT_JOB_FAILED: EXPORT_TOO_LARGE/)
})

test('flags and environment bind each API endpoint to its own key', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'weibogroup-credentials-'))
  const seen = []
  const api = createServer((req, res) => {
    seen.push([req.url, req.headers.authorization])
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(
      emptyAccounts))
  })
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise(resolve => api.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  const base = 'http://127.0.0.1:' + api.address().port
  const token = ch => 'wg_ai_' + ch.repeat(43)
  const env = { WEIBOGROUP_CONNECTION_FILE: join(dir, 'missing.json'),
    WEIBOGROUP_API_ENDPOINT: base + '/one/api/v1/', WEIBOGROUP_API_KEY: token('a') }
  const command = resolve('dist/weibogroup-mcp')
  for (const args of [[], ['--api-endpoint', base + '/two', '--api-key', token('b')]]) {
    const client = new Client({ name: 'config-test', version: '1' })
    try {
      await client.connect(new StdioClientTransport({ command, args, env }))
      const result = await client.callTool({ name: 'weibo_listAccounts', arguments: {} })
      assert.ok(!result.isError)
    } finally { await client.close() }
  }
  assert.deepEqual(seen, [['/one/api/v1/accounts', 'Bearer ' + token('a')], ['/two/api/v1/accounts', 'Bearer ' + token('b')]])
  const { spawnSync } = await import('node:child_process')
  for (const [args, extraEnv] of [
    [['--api-endpoint', base], env],
    [[], { WEIBOGROUP_API_KEY: token('a') }],
    [['--api-endpoint', 'http://archive.example', '--api-key', token('b')], {}],
  ]) {
    const failed = spawnSync(command, args, { env: extraEnv, cwd: dir, encoding: 'utf8' })
    assert.equal(failed.status, 2)
    assert.equal(failed.stdout, '')
    assert.ok(!failed.stderr.includes('wg_ai_'))
  }
})
