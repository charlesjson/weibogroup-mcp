// Run against a built checkout of charlesjson/dsh-weibogroup v0.6.4.
import descriptions from './tool-descriptions.json' with { type: 'json' }
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
const dist = pathToFileURL(resolve(process.argv[2], 'dist') + '/')
const { archiveToolCatalog } = await import(new URL('api/catalog.js', dist))
const { messagePageTool } = await import(new URL('api/message-pages.js', dist))
const { imageQuerySchema } = await import(new URL('vendor/image-payload.js', dist))
const operations = [...archiveToolCatalog().operations.values()].map(op => ({
  method: op.method, route: op.routePath, bindings: op.arguments,
  body: op.hasRequestBody, response: op.tool.outputSchema, tool: messagePageTool(op.tool),
}))
operations.push({
  tool: { name: 'readMessageImage', description: 'Read one archived picture as MCP image content using the exact identifiers from its message assets.', inputSchema: imageQuerySchema, annotations: { readOnlyHint: true } },
}, {
  tool: { name: 'downloadExport', description: 'Save a ready export to a new local file. Returns path, bytes and coverage.', inputSchema: { type: 'object', required: ['id'], additionalProperties: false, properties: { id: { type: 'string', format: 'uuid' } } }, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false } },
})
const keySchema = operations.find(op => op.tool.name === 'getMessagesBatch').tool.inputSchema.properties.keys.items
operations.push({ tool: {
  name: 'readMessagePart',
  inputSchema: { ...keySchema, properties: { ...keySchema.properties,
    field: { type: 'string', enum: ['content', 'messageJson'], default: 'content' },
    raw: { type: 'boolean', default: false, description: 'Include raw archive fields for messageJson.' },
    partBytes: { type: 'integer', minimum: 4, maximum: 2147483647, default: 65536, description: 'Preferred UTF-8 bytes per part, ending at a Unicode character boundary.' },
    expectedContentHash: { type: 'string', pattern: '^[a-f0-9]{16}$' },
    cursor: { type: 'string', pattern: '^(?:p1_[a-f0-9]{24}_)?[a-f0-9]{24}_[0-9]{1,10}$' },
  } },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
} })
for (const { tool } of operations) {
  if (['searchMessages', 'getMessageWindow', 'getMessageContext'].includes(tool.name)) {
    const field = tool.name === 'getMessageContext' ? 'pageSize' : 'limit'
    tool.inputSchema.properties[field].description = 'Messages per page: default 10, maximum 20. Follow the returned continuation.'
  }
  const description = descriptions[tool.name]
  if (!description) throw new Error('Missing MCP guidance for ' + tool.name)
  tool.description = description
}
await writeFile(new URL('../catalog.json', import.meta.url), JSON.stringify(operations, null, 2) + '\n')
