/** Serves the built website demo (out/demo) on a free local port, for the checks that click through it. */
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

const root = resolve(import.meta.dirname, '../out/demo')
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm' }

export async function serveDemo() {
  const server = createServer(async (req, res) => {
    try {
      // A malformed escape (/%zz) throws here, and answers 404 like any other bad path.
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^([/\\])+/, '')
      const file = resolve(root, path || 'index.html')
      if (!file.startsWith(root + sep)) throw new Error('outside the build')
      const body = await readFile(file)
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
      res.end(body)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() }
}
