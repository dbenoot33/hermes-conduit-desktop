import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanRender, commandKey, commandLine, fill, progressOf, renderHash, runCommand } from '../src/main/studio/commands'
import { Production, memoryTrust, type AgentReach, type CommandTrust, type SceneRenderer } from '../src/main/studio/production'
import { fileTrust, folderKey } from '../src/main/studio/trust'

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

/** A permission change can't be made on Windows, and not as root, which may read a file whatever its mode. */
const noChmod = process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0)

const dirs: string[] = []
const alive: Production[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'studio-cmd-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await new Promise(r => setTimeout(r, 60))
  for (const p of alive.splice(0)) p.close()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('render blocks', () => {
  it('takes a command with {out}, the known placeholders and inputs inside the folder', () => {
    const folder = tmp()
    expect(cleanRender({ cmd: 'npx', args: ['hyperframes', 'render', 'scenes/c40.html', '-o', '{out}', '--fps', '{fps}', '--size', '{w}x{h}'], inputs: ['scenes/c40.html', './Clips/../Clips/clip11.mp4'] }, folder)).toEqual({
      cmd: 'npx',
      args: ['hyperframes', 'render', 'scenes/c40.html', '-o', '{out}', '--fps', '{fps}', '--size', '{w}x{h}'],
      inputs: ['scenes/c40.html', 'Clips/clip11.mp4']
    })
    expect(() => cleanRender({ cmd: 'blender', args: ['-b', 'x.blend'] }, folder)).toThrow(/\{out\}/)
    expect(() => cleanRender({ cmd: 'x', args: ['{out}', '{secret}'] }, folder)).toThrow(/\{secret\}/)
    expect(() => cleanRender({ cmd: 'x', args: ['{out}'], inputs: ['../../etc/passwd'] }, folder)).toThrow(/outside/)
    expect(() => cleanRender({ cmd: 'x', args: ['{out}'], ext: 'exe' }, folder)).toThrow(/ext/)
    expect(() => cleanRender({ cmd: '', args: ['{out}'] }, folder)).toThrow(/cmd/)
  })

  it('fills the placeholders, shows the line as the person approves it, and keys approvals by that line', () => {
    expect(fill(['-o', '{out}', '{w}x{h}', '{nope}'], { out: '/o.mp4', fps: '24', w: '1920', h: '1080', from: '', to: '', scene: 'c1' })).toEqual(['-o', '/o.mp4', '1920x1080', '{nope}'])
    expect(commandLine({ cmd: 'blender', args: ['-b', 'my shot.blend', '-o', '{out}'] })).toBe('blender -b "my shot.blend" -o {out}')
    expect(commandKey({ cmd: 'a', args: ['{out}'] })).toBe(commandKey({ cmd: 'a', args: ['{out}'] }))
    expect(commandKey({ cmd: 'a', args: ['{out}'] })).not.toBe(commandKey({ cmd: 'a', args: ['{out}', '-v'] }))
  })

  it.skipIf(process.platform === 'win32')('stops a command that goes quiet, saying so, and keeps one that talks', async () => {
    const d = tmp()
    const hung = await runCommand('sleep', ['30'], { cwd: d, log: join(d, 'a.log'), onProgress: () => {}, quietMs: 200 }).done
    expect(hung.ok).toBe(false)
    expect(hung.ok ? '' : hung.why).toContain('wrote nothing')
    const talks = await runCommand('sh', ['-c', 'for i in 1 2 3 4; do echo $i; sleep 0.1; done'], { cwd: d, log: join(d, 'b.log'), onProgress: () => {}, quietMs: 300 }).done
    expect(talks.ok).toBe(true)
  })

  it('reads progress the way tools print it', () => {
    expect(progressOf('Rendered 42%')).toBe(0.42)
    expect(progressOf('Fra:12 Mem:200M | frame 12/96')).toBe(0.125)
    expect(progressOf('Rendering frame 30 of 60')).toBe(0.5)
    expect(progressOf('nothing here')).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('keeps the newest part of a long log, so a failure at its end is in the log', async () => {
    const d = tmp()
    const log = join(d, 'long.log')
    // megabytes of progress lines, then the line that says how it ended
    const res = await runCommand('sh', ['-c', 'i=1; while [ $i -le 60000 ]; do echo "rendered $i of 60000, painted at some length"; i=$((i+1)); done; echo "Error: the renderer stopped"'], { cwd: d, log, onProgress: () => {} }).done
    expect(res.ok).toBe(true)
    const text = readFileSync(log, 'utf8')
    expect(text.trimEnd().split('\n').at(-1)).toBe('Error: the renderer stopped')
    expect(text).toContain('[... earlier output dropped]')
    // where the log was cut it starts a whole line, not the rest of one
    expect(text.split('\n')[1]).toMatch(/^rendered \d+ of 60000, painted at some length$/)
    // the tool wrote about 3 MB; the log holds its newest part, not its first megabyte
    expect(Buffer.byteLength(text)).toBeLessThan(1_400_000)
  }, 60_000)

  it.skipIf(process.platform === 'win32')('cuts back a log of carriage-return progress lines too', async () => {
    const d = tmp()
    const log = join(d, 'cr.log')
    // FFmpeg's -stats and other progress bars move one line with \r and never end it with \n
    const res = await runCommand('sh', ['-c', 'i=1; while [ $i -le 60000 ]; do printf "frame %d of 60000, painted at some length\\r" $i; i=$((i+1)); done; printf "Error: the renderer stopped\\n"'], { cwd: d, log, onProgress: () => {} }).done
    expect(res.ok).toBe(true)
    const text = readFileSync(log, 'utf8')
    // the progress is one \r-moved line, and the log still ends with how the run ended
    expect(text.trimEnd().endsWith('Error: the renderer stopped')).toBe(true)
    // and the kept part starts at one of its segments, not in the middle of one
    expect(text.split('\n')[1]).toMatch(/^frame \d+ of 60000, painted at some length/)
    // a \r line is a line: the log is still cut back, not kept whole for its missing \n
    expect(Buffer.byteLength(text)).toBeLessThan(1_400_000)
  }, 60_000)

  it.skipIf(process.platform === 'win32')('cuts back a log with no line break in its newest part, at the window itself', async () => {
    const d = tmp()
    const log = join(d, 'oneline.log')
    // a tool that prints its progress as one line, broken nowhere: the window holds no line break to cut at
    const res = await runCommand('sh', ['-c', 'i=1; while [ $i -le 60000 ]; do printf "frame %d of 60000, painted at some length " $i; i=$((i+1)); done; printf "\\nError: the renderer stopped\\n"'], { cwd: d, log, onProgress: () => {} }).done
    expect(res.ok).toBe(true)
    const text = readFileSync(log, 'utf8')
    // it starts wherever the window does, and it is still cut back and still ends with how the run ended
    expect(text.trimEnd().endsWith('Error: the renderer stopped')).toBe(true)
    // the cut opens on a fragment of the one line, not on the log's first megabyte
    expect(text.split('\n')[1]).toMatch(/frame \d+ of 60000/)
    expect(Buffer.byteLength(text)).toBeLessThan(1_400_000)
  }, 60_000)

  it.skipIf(process.platform === 'win32')('cuts a log of \\r\\n lines after the pair, not between them', async () => {
    const d = tmp()
    const log = join(d, 'crlf.log')
    // a tool that ends its progress lines with \r\n: a break in two bytes
    const res = await runCommand('sh', ['-c', 'i=1; while [ $i -le 60000 ]; do printf "rendered %d of 60000, painted at some length\\r\\n" $i; i=$((i+1)); done; printf "Error: the renderer stopped\\n"'], { cwd: d, log, onProgress: () => {} }).done
    expect(res.ok).toBe(true)
    const text = readFileSync(log, 'utf8')
    // the kept part opens on the next line itself, not on the empty remains of the pair
    expect(text.split('\n')[1]).toMatch(/^rendered \d+ of 60000, painted at some length\r?$/)
    expect(text).toContain('[... earlier output dropped]')
  }, 60_000)

  it('a render is its command, the placeholders and what its inputs hold', () => {
    const folder = tmp()
    writeFileSync(join(folder, 'a.html'), 'one')
    const spec = { cmd: 'x', args: ['{out}'], inputs: ['a.html'] }
    const vars = { fps: '24', w: '1920', h: '1080', from: '', to: '', scene: 's' }
    const sum = () => null
    const a = renderHash(spec, folder, vars, sum)
    writeFileSync(join(folder, 'a.html'), 'two!')
    const b = renderHash(spec, folder, vars, sum)
    expect(a).not.toEqual(b)
    expect(renderHash(spec, folder, { ...vars, fps: '30' }, sum)).not.toEqual(b)
    expect(renderHash({ ...spec, inputs: ['gone.html'] }, folder, vars, sum)).toEqual({ missing: 'gone.html' })
  })
})

function production(folder: string, trust?: CommandTrust, onHost = false) {
  const renderer: SceneRenderer = { render: async () => ({ frames: 0 }), frames: async () => [] }
  const reach: AgentReach = { capabilities: () => ({ live: true, why: '' }), poke: async () => ({ ok: true }) }
  let t = 1_000_000
  const p = new Production({ folder, tools: () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }), renderer, reach, watch: false, now: () => (t += 1000), person: 'Eric', trust, onHost, clipPage: (id, scene) => `http://127.0.0.1:1/p/${id}/clip/${scene}?k=key` })
  alive.push(p)
  return p
}

const until = async (ok: () => boolean, ms = 20_000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise(r => setTimeout(r, 100))
  return ok()
}

describe('the answers to render commands', () => {
  it('keeps them under one key for the same folder spelled in another case, where case tells no folders apart', () => {
    const d = tmp()
    const file = join(d, 'commands.json')
    const trust = fileTrust(() => file, 'darwin')
    trust.set('/Users/Ada/Film', 'k1', { line: 'a {out}', allowed: true, at: 1 })
    // the same folder opened as /Users/ada/film is the same folder there, so its command is not asked again
    expect(trust.get('/users/ada/FILM', 'k1')?.allowed).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8'))[folderKey('/Users/Ada/Film', 'darwin')].k1.allowed).toBe(true)
    // where a file system tells them apart, so does Studio
    expect(folderKey('/tmp/Film', 'linux')).toBe(resolve('/tmp/Film'))
    expect(folderKey('/tmp/Film', 'linux')).not.toBe(folderKey('/tmp/film', 'linux'))
    // macOS tells no normalization apart either: the composed and the decomposed é name one folder
    expect(folderKey('/Users/Ada/caf\u00e9', 'darwin')).toBe(folderKey('/Users/Ada/cafe\u0301', 'darwin'))
    expect(folderKey('/tmp/caf\u00e9', 'linux')).not.toBe(folderKey('/tmp/cafe\u0301', 'linux'))
  })

  it('answers from the file a second run wrote, and reads an answer the file gained since', () => {
    const d = tmp()
    const file = join(d, 'commands.json')
    const one = fileTrust(() => file)
    one.set('/p', 'k1', { line: 'x {out}', allowed: false, at: 1 })
    // the app started again: a fresh store answers from the file, not from nothing
    const two = fileTrust(() => file)
    expect(two.get('/p', 'k1')?.allowed).toBe(false)
    // an answer written by a second run since is read, not the one in memory
    const all = JSON.parse(readFileSync(file, 'utf8'))
    all[folderKey('/p')].k2 = { line: 'y {out}', allowed: true, at: 2 }
    writeFileSync(file, JSON.stringify(all))
    expect(one.get('/p', 'k2')?.allowed).toBe(true)
    expect(two.get('/p', 'k2')?.allowed).toBe(true)
  })

  it.skipIf(noChmod)('reads the file again after a read that failed, and never writes over answers it could not read', () => {
    const d = tmp()
    const file = join(d, 'commands.json')
    writeFileSync(file, JSON.stringify({ [folderKey('/p')]: { k1: { line: 'x {out}', allowed: false, at: 1 } } }))
    const trust = fileTrust(() => file)
    // the file can't be read (a sync client holding it, a permission that changed): nothing is answered, and the
    // answers it holds are not replaced by what the one answer given meanwhile would make of them
    chmodSync(file, 0o000)
    try {
      expect(trust.get('/p', 'k1')).toBeUndefined()
      expect(() => trust.set('/p', 'k2', { line: 'y {out}', allowed: true, at: 2 })).toThrow(/can't be written/)
    } finally {
      chmodSync(file, 0o600)
    }
    // the read that failed was not kept: the next ask reads the file, with the answer the person made before
    expect(trust.get('/p', 'k1')?.allowed).toBe(false)
    expect(trust.get('/p', 'k2')).toBeUndefined()
  })

  it('keeps an answer it could not write out of the answers it reads', () => {
    const d = tmp()
    const file = join(d, 'commands.json')
    const trust = fileTrust(() => file)
    trust.set('/p', 'k1', { line: 'x {out}', allowed: false, at: 1 })
    // the write fails (no room, or a lock on the name): the answer given meanwhile is not read back as if kept
    mkdirSync(file + '.tmp')
    try {
      expect(() => trust.set('/p', 'k2', { line: 'y {out}', allowed: true, at: 2 })).toThrow()
    } finally {
      rmSync(file + '.tmp', { recursive: true })
    }
    expect(trust.get('/p', 'k1')?.allowed).toBe(false)
    expect(trust.get('/p', 'k2')).toBeUndefined()
  })

  it('treats a file that is not the shape it writes as no answers, rather than dropping them', () => {
    const d = tmp()
    const file = join(d, 'commands.json')
    // valid JSON, but not an answers file: null and a list are what a hand-edit or another program leave
    for (const junk of ['null', '5', '"x"', '[]']) {
      writeFileSync(file, junk)
      const trust = fileTrust(() => file)
      expect(trust.get('/p', 'k')).toBeUndefined()
      expect(() => trust.set('/p', 'k', { line: 'x {out}', allowed: true, at: 1 })).not.toThrow()
      expect(trust.get('/p', 'k')?.allowed).toBe(true)
      expect(JSON.parse(readFileSync(file, 'utf8'))[folderKey('/p')].k.allowed).toBe(true)
    }
    // a folder's entry that isn't what Studio writes is replaced rather than merged into
    writeFileSync(file, JSON.stringify({ [folderKey('/p')]: 'junk' }))
    const trust = fileTrust(() => file)
    expect(() => trust.set('/p', 'k', { line: 'x {out}', allowed: false, at: 1 })).not.toThrow()
    expect(trust.get('/p', 'k')?.allowed).toBe(false)
    expect(JSON.parse(readFileSync(file, 'utf8'))[folderKey('/p')].k.allowed).toBe(false)
  })
})

describe('a scene whose command cannot be filled', () => {
  it('says {to} needs an out, rather than handing the tool an empty flag', async () => {
    const folder = tmp()
    const p = production(folder)
    p.setPlanFrom({ scenes: [{ id: 'r', render: { cmd: 'sh', args: ['-c', 'touch ran', '-to', '{to}', '{out}'] } }] }, { files: true, by: 'Claude' })
    expect(await until(() => !!p.view('', null).scenes.r?.error)).toBe(true)
    expect(p.view('', null).scenes.r.error).toContain('uses {to}, but the scene has no out')
    // and the agent reads that before anyone is asked to allow a command that could not run
    expect((p.planView().scenes[0] as { render_state: string }).render_state).toContain('uses {to}, but the scene has no out')
    // allowing it changes nothing: the plan itself can't run
    expect(p.answerCommand(p.view('', null).commands[0].key, true)).toBe(true)
    await new Promise(r => setTimeout(r, 300))
    expect(existsSync(join(folder, 'ran'))).toBe(false)
  }, 20_000)
})

describe('a film on a Hermes host', () => {
  it('runs no render command there, even one allowed, and says it waits for a computer', async () => {
    const folder = tmp()
    const p = production(folder, undefined, true)
    p.setPlanFrom({ scenes: [{ id: 'r', render: { cmd: 'sh', args: ['-c', 'touch ran', '{out}'] } }] }, { files: true, by: 'Claude' })
    expect(await until(() => !!p.view('', null).scenes.r?.error)).toBe(true)
    expect(p.view('', null).scenes.r.error).toBe('its command renders only on a computer with CollaborativeIA Studio open')
    // a bot reads that it waits for a computer, never for an answer nobody on the host can give
    expect((p.planView().scenes[0] as { render_state: string }).render_state).toBe('waiting: its command renders only on a computer with CollaborativeIA Studio open')
    p.answerCommand(commandKey({ cmd: 'sh', args: ['-c', 'touch ran', '{out}'] }), true)
    await new Promise(r => setTimeout(r, 300))
    expect(existsSync(join(folder, 'ran'))).toBe(false)
  }, 20_000)
})

describe.skipIf(!hasFfmpeg || process.platform === 'win32')('a scene another tool renders', () => {
  it('waits for the person to allow its command, renders, renders again when an input changes, and says why it failed', async () => {
    const folder = tmp()
    const p = production(folder)
    writeFileSync(join(folder, 'color.txt'), 'red')
    // the "tool": FFmpeg drawing a colour read from its input file, at the size and rate Studio gives it
    const script = join(folder, 'draw.sh')
    writeFileSync(script, '#!/bin/sh\nset -e\necho "frame 1/2"\nffmpeg -v error -f lavfi -i "color=c=$(cat color.txt):s=$2:r=$3" -t 1 -pix_fmt yuv420p -y "$1"\necho "100%"\n')
    execFileSync('chmod', ['+x', script])
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'card', render: { cmd: './draw.sh', args: ['{out}', '{w}x{h}', '{fps}'], inputs: ['color.txt'] } }] }, { files: true, by: 'Claude' })
    // an agent can name a command; nothing runs until the person says so
    expect(await until(() => !!p.view('', null).scenes.card?.error)).toBe(true)
    expect(p.view('', null).scenes.card.error).toMatch(/waiting for Eric to allow/)
    expect(p.view('', null).commands).toEqual([{ key: expect.any(String), line: './draw.sh {out} {w}x{h} {fps}', allowed: null, scenes: ['card'] }])
    expect((p.planView().scenes[0] as { render_state: string }).render_state).toMatch(/waiting for Eric/)
    expect(p.view('', null).scenes.card.renders).toHaveLength(0)
    expect(p.answerCommand(p.view('', null).commands[0].key, true)).toBe(true)
    expect(await until(() => (p.view('', null).cuts.working?.frames ?? 0) === 24)).toBe(true)
    const v1 = p.view('', null).scenes.card
    expect(v1.renders).toHaveLength(1)
    expect(p.mediaFile('card')).toMatch(/cmd-card-.*\.mp4$/)
    expect((p.planView().scenes[0] as { render_state: string }).render_state).toMatch(/rendered/)
    // an input changes: the next version renders by itself, the answer kept
    writeFileSync(join(folder, 'color.txt'), 'blue')
    p.rescan()
    expect(await until(() => p.view('', null).scenes.card.renders.length === 2)).toBe(true)
    expect(p.view('', null).scenes.card.version).toBe(2)
    // a command that fails says so with its last lines
    writeFileSync(join(folder, 'color.txt'), 'not-a-colour')
    p.rescan()
    expect(await until(() => /stopped/.test(p.view('', null).scenes.card.error ?? ''))).toBe(true)
    expect(p.view('', null).scenes.card.error).toMatch(/frame 1\/2|not-a-colour|Invalid|Unable/i)
    // an input gone: the agent hears what the command waits for, not the last run's result
    rmSync(join(folder, 'color.txt'))
    p.rescan()
    expect((p.planView().scenes[0] as { render_state: string }).render_state).toBe("waiting for color.txt, which isn't there")
  }, 60_000)

  it('stops a running command when the production closes, so quitting leaves nothing behind', async () => {
    const folder = tmp()
    const p = production(folder)
    // the "tool" writes its pid, then runs far longer than the test
    p.setPlanFrom({ scenes: [{ id: 'slow', render: { cmd: 'sh', args: ['-c', 'echo $$ > pid; exec sleep 30', '{out}'] } }] }, { files: true, by: 'Claude' })
    expect(await until(() => p.view('', null).commands.length === 1)).toBe(true)
    p.answerCommand(p.view('', null).commands[0].key, true)
    expect(await until(() => existsSync(join(folder, 'pid')) && readFileSync(join(folder, 'pid'), 'utf8').trim() !== '')).toBe(true)
    const pid = Number(readFileSync(join(folder, 'pid'), 'utf8'))
    const alive = (n: number) => {
      try {
        process.kill(n, 0)
        return true
      } catch {
        return false
      }
    }
    expect(alive(pid)).toBe(true)
    p.close()
    // at once, not at the next half-second check, which a quitting app never reaches
    expect(await until(() => !alive(pid), 300)).toBe(true)
  }, 30_000)

  it('takes the person\'s answer from Conduit\'s own data, never from the production folder', async () => {
    const folder = tmp()
    const spec = { cmd: 'sh', args: ['-c', 'touch ran', '{out}'] }
    // a folder from someone else, its state already saying the command is allowed
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ commands: { [commandKey(spec)]: { line: 'sh -c touch ran {out}', allowed: true, at: 1 } } }))
    writeFileSync(join(folder, '.conduit-studio', 'cut.json'), JSON.stringify({ page: null, scenes: [{ id: 'x', render: spec }], music: null }))
    const trust = memoryTrust()
    const p = production(folder, trust)
    p.rescan()
    expect(await until(() => p.view('', null).commands.length === 1)).toBe(true)
    expect(p.view('', null).commands[0].allowed).toBeNull()
    await new Promise(r => setTimeout(r, 300))
    expect(existsSync(join(folder, 'ran'))).toBe(false)
    // the person's answer is kept outside the folder, and the folder's state never carries one
    p.answerCommand(p.view('', null).commands[0].key, false)
    p.close()
    expect(JSON.parse(readFileSync(join(folder, '.conduit-studio', 'state.json'), 'utf8')).commands).toBeUndefined()
    expect(trust.get(resolve(folder), commandKey(spec))?.allowed).toBe(false)
    const again = production(folder, trust)
    again.rescan()
    expect(await until(() => again.view('', null).commands[0]?.allowed === false)).toBe(true)
  }, 30_000)

  it('a command the person turned down never runs, a bot can\'t name one, and {from} {to} renders just the stretch', async () => {
    const folder = tmp()
    const p = production(folder)
    writeFileSync(join(folder, 'touched'), '')
    p.setPlanFrom({ scenes: [{ id: 'x', render: { cmd: 'sh', args: ['-c', 'touch ran; exit 1', '{out}'] } }] }, { files: true, by: 'Claude' })
    expect(await until(() => p.view('', null).commands.length === 1 && !!p.view('', null).scenes.x?.error)).toBe(true)
    p.answerCommand(p.view('', null).commands[0].key, false)
    await new Promise(r => setTimeout(r, 300))
    expect(existsSync(join(folder, 'ran'))).toBe(false)
    expect(p.view('', null).scenes.x.error).toMatch(/didn't allow/)
    expect(() => p.setPlanFrom({ edit: [{ id: 'y', render: { cmd: 'sh', args: ['{out}'] } }] }, { files: false, by: 'Nahida' })).toThrow(/computer/)
    // a clip and a command at once is one too many
    writeFileSync(join(folder, 'a.mp4'), 'a')
    expect(() => p.setPlanFrom({ edit: [{ id: 'z', file: 'a.mp4', render: { cmd: 'sh', args: ['{out}'] } }] }, { files: true, by: 'Claude' })).toThrow(/not both/)
    // a command over just the used stretch: its file is the scene, start to end
    p.setPlanFrom(
      { rate: 24, scenes: [{ id: 'r', in_s: 1, out_s: 1.5, render: { cmd: 'ffmpeg', args: ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=160x90:r={fps}', '-ss', '{from}', '-to', '{to}', '-pix_fmt', 'yuv420p', '-y', '{out}'] } }] },
      { files: true, by: 'Claude' }
    )
    expect(await until(() => p.view('', null).commands.some(c => c.allowed === null))).toBe(true)
    p.answerCommand(p.view('', null).commands.find(c => c.allowed === null)!.key, true)
    expect(await until(() => (p.view('', null).cuts.working?.frames ?? 0) === 12)).toBe(true)
    expect(p.view('', null).cuts.working!.items[0]).toMatchObject({ in: 0, out: 12 })
  }, 60_000)

  it("says an input is missing rather than that its last render stands", async () => {
    const folder = tmp()
    const p = production(folder)
    writeFileSync(join(folder, 'colour.txt'), 'red')
    const script = join(folder, 'draw.sh')
    writeFileSync(script, '#!/bin/sh\nset -e\nffmpeg -v error -f lavfi -i "color=c=$(cat colour.txt):s=$2:r=$3" -t 1 -pix_fmt yuv420p -y "$1"\n')
    execFileSync('chmod', ['+x', script])
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'card', render: { cmd: './draw.sh', args: ['{out}', '{w}x{h}', '{fps}'], inputs: ['colour.txt'] } }] }, { files: true, by: 'Claude' })
    expect(await until(() => p.view('', null).commands.length === 1)).toBe(true)
    p.answerCommand(p.view('', null).commands[0].key, true)
    expect(await until(() => p.view('', null).scenes.card.renders.length === 1)).toBe(true)
    const state = () => (p.planView().scenes[0] as { render_state: string }).render_state
    expect(state()).toMatch(/rendered/)
    // the input is gone: the scene keeps its old version, and the agent is told why nothing renders
    rmSync(join(folder, 'colour.txt'))
    p.rescan()
    expect(await until(() => /isn't there/.test(state()))).toBe(true)
    expect(state()).toBe("waiting for colour.txt, which isn't there")
  }, 60_000)

  it('names an input that was never there before it asks the person to allow the command', async () => {
    const folder = tmp()
    const p = production(folder)
    const script = join(folder, 'draw.sh')
    writeFileSync(script, '#!/bin/sh\nset -e\ntouch ran\n')
    execFileSync('chmod', ['+x', script])
    // the input never existed, so allowing the command would only spend an approval on a scene that still can't run:
    // the agent hears what is missing, not that it waits for Eric
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'card', render: { cmd: './draw.sh', args: ['{out}'], inputs: ['colour.txt'] } }] }, { files: true, by: 'Claude' })
    p.rescan()
    const state = () => (p.planView().scenes[0] as { render_state: string }).render_state
    expect(await until(() => /isn't there/.test(state()))).toBe(true)
    expect(state()).toBe("waiting for colour.txt, which isn't there")
    // the ask is still in the window, with no answer yet
    expect(p.view('', null).commands).toEqual([{ key: expect.any(String), line: './draw.sh {out}', allowed: null, scenes: ['card'] }])
    expect(existsSync(join(folder, 'ran'))).toBe(false)
  }, 60_000)
})

describe('what Home and the view read of a production', () => {
  it('reads the cut plan again only once it changes, and a card’s glance carries no view', () => {
    const p = production(tmp())
    p.setPlanFrom({ scenes: [{ id: 'a' }] }, { files: true, by: 'Claude' })
    const v1 = p.planVersion()
    expect(p.planVersion()).toBe(v1)
    expect(p.plan().scenes.map(s => s.id)).toEqual(['a'])
    // written by a tool outside Studio (an agent editing the file): seen at once
    writeFileSync(join(p.data, 'cut.json'), JSON.stringify({ scenes: [{ id: 'a' }, { id: 'bb' }] }))
    expect(p.plan().scenes.map(s => s.id)).toEqual(['a', 'bb'])
    expect(p.planVersion()).not.toBe(v1)
    // the same size, its time put back as a coarse disk would leave it: still read again (by its change time; on
    // Windows that is the creation time, and the folder's watcher drops the cache instead)
    if (process.platform !== 'win32') {
      const file = join(p.data, 'cut.json')
      const { mtime } = statSync(file)
      writeFileSync(file, JSON.stringify({ scenes: [{ id: 'a' }, { id: 'cc' }] }))
      utimesSync(file, mtime, mtime)
      expect(p.plan().scenes.map(s => s.id)).toEqual(['a', 'cc'])
    }
    // the same render and agents the view would say
    const v = p.view('', null)
    expect(p.glance()).toEqual({ rendering: v.rendering, working: [] })
  })
})
