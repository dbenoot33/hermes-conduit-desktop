/**
 * Studio's engine on a Hermes host, as the Conduit plugin starts it (`node studio-engine.mjs`, engine.ts):
 *
 * - STUDIO_ROOT: Studio's folder in the Hermes home, where films and the engine's own files go;
 * - STUDIO_FFMPEG and STUDIO_FFPROBE: the tools the plugin found (each checked again here);
 * - STUDIO_AUTHORITY=1 when Hermes' gateway owns its sessions.
 *
 * Stdout is the wire to the plugin (stdioLink.ts), so whatever the engine logs goes to stderr, which the plugin keeps
 * in its log. It stops when the plugin says so or its stdin closes.
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { toolVersion, type Tools } from '../main/studio/media'
import { HOST_COMPUTER, HostEngine } from './engine'
import { StdioLink } from './stdioLink'

declare const __ENGINE_VERSION__: string

async function toolsFrom(env: NodeJS.ProcessEnv): Promise<Tools | null> {
  const ffmpeg = env.STUDIO_FFMPEG || 'ffmpeg'
  const ffprobe = env.STUDIO_FFPROBE || 'ffprobe'
  return (await toolVersion(ffmpeg)) && (await toolVersion(ffprobe)) ? { ffmpeg, ffprobe } : null
}

async function main(): Promise<void> {
  const root = process.env.STUDIO_ROOT
  if (!root) {
    console.error('CollaborativeIA Studio engine: STUDIO_ROOT names no folder')
    process.exit(2)
  }
  // the wire is stdout's alone
  console.log = console.error
  console.info = console.error
  const exchange = join(root, 'engine', 'exchange')
  // files left from a run that ended mid-ask
  rmSync(exchange, { recursive: true, force: true })
  let engine: HostEngine | null = null
  const end = () => {
    engine?.stop()
    engine = null
    // what the films save on close is written by now; the plugin restarts the engine when it wants it again
    setTimeout(() => process.exit(0), 200).unref()
  }
  const link = new StdioLink({ input: process.stdin, output: process.stdout, exchange, authority: process.env.STUDIO_AUTHORITY === '1', onStop: end, onClose: end })
  const tools = await toolsFrom(process.env)
  engine = new HostEngine({ root, link, tools })
  // hello is the wire's first line: the engine's first asks (the relay's poll) come after it
  link.hello({ computer: HOST_COMPUTER.id, version: typeof __ENGINE_VERSION__ === 'string' ? __ENGINE_VERSION__ : 'dev', ffmpeg: !!tools })
  engine.start()
  process.on('SIGTERM', end)
  process.on('SIGINT', end)
}

void main().catch(e => {
  console.error('CollaborativeIA Studio engine failed to start:', (e as Error).stack ?? e)
  process.exit(1)
})
