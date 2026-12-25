// Studio's video encoder: NVENC when a real encode proves it works, x264 otherwise, with the
// same fixed GOP and no B-frames either way, and a CPU fallback when a hardware encode fails.
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  GOP,
  assemble,
  conform,
  conformVideo,
  encodeArgs,
  encoder,
  fallBackToCpu,
  proxyArgs,
  resolveVideoEncoding,
  videoEncoder,
  type Tools
} from '../src/main/studio/media'
import { DATA_DIR, Production, type AgentReach, type SceneRenderer } from '../src/main/studio/production'

const dir = mkdtempSync(join(tmpdir(), 'studio-encoding-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function script(name: string, body: string): string {
  const f = join(dir, name)
  writeFileSync(f, `#!/bin/sh\n${body}\n`)
  chmodSync(f, 0o755)
  return f
}

const has = (cmd: string) => {
  try {
    execFileSync(cmd, ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

const waitFor = async <T>(read: () => T | undefined, ms = 10_000): Promise<T | undefined> => {
  const until = Date.now() + ms
  for (;;) {
    const v = read()
    if (v) return v
    if (Date.now() > until) return undefined
    await new Promise(r => setTimeout(r, 50))
  }
}

describe('encodeArgs', () => {
  it('keeps x264 flags for CPU and gives NVENC its own, with the same fixed GOP and no B-frames', () => {
    const cpu = encodeArgs(30)
    expect(cpu).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-g', String(GOP), '-bf', '0', '-r', '30']))
    const gpu = encodeArgs(30, 'h264_nvenc')
    expect(gpu).toEqual(
      expect.arrayContaining(['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '20', '-b:v', '0', '-g', String(GOP), '-bf', '0', '-no-scenecut', '1', '-forced-idr', '1', '-r', '30'])
    )
    expect(gpu).not.toContain('libx264')
    expect(gpu).not.toContain('veryfast')
    expect(gpu).not.toContain('-crf')
    expect(gpu).not.toContain('-sc_threshold')
    expect(gpu).not.toContain('-keyint_min')
  })
})

describe('proxyArgs', () => {
  it('gives video proxies NVENC with its own quality control, leaving stills and sounds alone', () => {
    const gpu = proxyArgs('video', 'in.mov', 'out.mp4', 'h264_nvenc')
    expect(gpu).toEqual(expect.arrayContaining(['-c:v', 'h264_nvenc', '-cq', '28', '-b:v', '0']))
    expect(gpu).not.toContain('libx264')
    expect(proxyArgs('video', 'in.mov', 'out.mp4')).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-crf', '28']))
    expect(proxyArgs('image', 'in.png', 'out.jpg', 'h264_nvenc')).not.toContain('h264_nvenc')
    expect(proxyArgs('audio', 'in.wav', 'out.m4a', 'h264_nvenc')).not.toContain('h264_nvenc')
  })
})

describe('resolveVideoEncoding', () => {
  it('picks NVENC only after an actual encode succeeds, and probes once per FFmpeg', async () => {
    const count = join(dir, 'probe-count')
    const ok = script('ffmpeg-ok.sh', `echo x >> "${count}"\nexit 0`)
    const tools: Tools = { ffmpeg: ok, ffprobe: 'ffprobe' }
    expect(await resolveVideoEncoding(tools, 'auto')).toEqual({ preference: 'auto', encoder: 'h264_nvenc', reason: null })
    expect(await resolveVideoEncoding(tools, 'auto')).toEqual({ preference: 'auto', encoder: 'h264_nvenc', reason: null })
    expect(readFileSync(count, 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('probes again when GPU is chosen explicitly, so a driver that failed once can work again', async () => {
    const count = join(dir, 'probe-count-gpu')
    const file = join(dir, 'ffmpeg-gpu.sh')
    const write = (works: boolean) => {
      writeFileSync(file, `#!/bin/sh\necho x >> "${count}"\n${works ? 'exit 0' : 'echo "no NVENC" >&2\nexit 1'}\n`)
      chmodSync(file, 0o755)
    }
    write(false)
    const tools: Tools = { ffmpeg: file, ffprobe: 'ffprobe' }
    expect((await resolveVideoEncoding(tools, 'auto')).encoder).toBe('libx264')
    write(true)
    // the explicit choice probes again and finds the GPU working
    expect((await resolveVideoEncoding(tools, 'gpu')).encoder).toBe('h264_nvenc')
    expect((await resolveVideoEncoding(tools, 'auto')).encoder).toBe('h264_nvenc')
  })

  it('falls back to CPU with the FFmpeg reason when NVENC cannot encode', async () => {
    const fail = script('ffmpeg-fail.sh', 'echo "[h264_nvenc @ 0x1] Cannot load libcuda.so.1" >&2\nexit 1')
    const tools: Tools = { ffmpeg: fail, ffprobe: 'ffprobe' }
    const auto = await resolveVideoEncoding(tools, 'auto')
    expect(auto.preference).toBe('auto')
    expect(auto.encoder).toBe('libx264')
    expect(auto.reason).toContain('Cannot load libcuda.so.1')
    expect(await resolveVideoEncoding(tools, 'gpu')).toEqual({ preference: 'gpu', encoder: 'libx264', reason: auto.reason })
  })

  it('uses CPU without running the probe when CPU is chosen', async () => {
    const count = join(dir, 'cpu-count')
    const ok = script('ffmpeg-cpu.sh', `echo x >> "${count}"\nexit 0`)
    const tools: Tools = { ffmpeg: ok, ffprobe: 'ffprobe' }
    expect(await resolveVideoEncoding(tools, 'cpu')).toEqual({ preference: 'cpu', encoder: 'libx264', reason: null })
    expect(existsSync(count)).toBe(false)
  })
})

describe('fallBackToCpu', () => {
  it('remembers a failed hardware encode as the fallback reason for later encodes', () => {
    const tools: Tools = {
      ffmpeg: join(dir, 'never-run'),
      ffprobe: 'ffprobe',
      video: { preference: 'auto', encoder: 'h264_nvenc', reason: null }
    }
    fallBackToCpu(tools, new Error('FFmpeg stopped (1): [h264_nvenc] driver error'))
    expect(tools.video).toEqual({ preference: 'auto', encoder: 'libx264', reason: '[h264_nvenc] driver error' })
    expect(videoEncoder(tools)).toBe('libx264')
  })
})

describe.skipIf(!has('ffmpeg') || !has('ffprobe'))('runtime fallback', () => {
  it('retries a failed NVENC encode on x264 and switches the session to CPU', async () => {
    const wrapper = script('ffmpeg-wrapper.sh', 'case " $* " in *" h264_nvenc "*) echo "nvenc init failed" >&2; exit 1;; esac\nexec ffmpeg "$@"')
    const src = join(dir, 'src.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x36:r=30', '-frames:v', '20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', src])
    const tools: Tools = {
      ffmpeg: wrapper,
      ffprobe: 'ffprobe',
      video: { preference: 'auto', encoder: 'h264_nvenc', reason: null }
    }
    const out = join(dir, 'out.mp4')
    expect(await conform(tools, src, out, { w: 64, h: 36 }, 30)).toBe(20)
    expect(tools.video).toEqual({ preference: 'auto', encoder: 'libx264', reason: 'nvenc init failed' })
  }, 60_000)

  it('leaves the hardware encoder in place when the CPU retry fails too, so a different error is not blamed on it', async () => {
    const alwaysFail = script('ffmpeg-always-fail.sh', 'echo "no such file" >&2; exit 1')
    const tools: Tools = {
      ffmpeg: alwaysFail,
      ffprobe: 'ffprobe',
      video: { preference: 'auto', encoder: 'h264_nvenc', reason: null }
    }
    await expect(conform(tools, join(dir, 'missing.mp4'), join(dir, 'never.mp4'), { w: 64, h: 36 }, 30)).rejects.toThrow('no such file')
    expect(tools.video).toEqual({ preference: 'auto', encoder: 'h264_nvenc', reason: null })
  })

  it('keeps no Cut whose pieces were made with two encoders', async () => {
    const wrapper = script('ffmpeg-cut-wrapper.sh', 'case " $* " in *" h264_nvenc "*) echo "nvenc init failed" >&2; exit 1;; esac\nexec ffmpeg "$@"')
    const src = join(dir, 'cut-src.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x36:r=30', '-frames:v', '60', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', src])
    const tools: Tools = {
      ffmpeg: wrapper,
      ffprobe: 'ffprobe',
      video: { preference: 'auto', encoder: 'h264_nvenc', reason: null }
    }
    // the shot was made with the CPU encoder, the Cut is made with the hardware one that fails here
    const items = [{ file: src, in: 0, out: 45, encoded: 'libx264' as const }]
    const cuts = join(dir, 'cuts-encoder-changed')
    await expect(assemble(tools, join(dir, 'parts-encoder-changed'), cuts, items, null)).rejects.toThrow('The video encoder changed')
    expect(readdirSync(cuts).filter(f => f.startsWith('cut-'))).toHaveLength(0)
  }, 60_000)
})

describe.skipIf(!has('ffmpeg') || !has('ffprobe'))('one encoder per run', () => {
  const clip = (name: string, frames: number) => {
    const f = join(dir, name)
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x36:r=30', '-frames:v', String(frames), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', f])
    return f
  }

  const production = (folder: string, tools: Tools, renderer: SceneRenderer) => {
    let t = 1_000_000
    const reach: AgentReach = { capabilities: () => ({ live: true, why: '' }), poke: async () => ({ ok: true }) }
    return new Production({ folder, tools: () => tools, renderer, reach, watch: false, now: () => (t += 1000), person: 'tester' })
  }


  it('conformVideo uses the pinned encoder and says when a hardware run fell back to CPU', async () => {
    const args = join(dir, 'pin-args.txt')
    const wrapper = script('ffmpeg-pin-wrapper.sh', `echo "$*" >> "${args}"\ncase " $* " in *" h264_nvenc "*) echo "nvenc init failed" >&2; exit 1;; esac\nexec ffmpeg "$@"`)
    const src = clip('pin-src.mp4', 20)
    // the session is on CPU, the run pins NVENC: the hardware encoder is tried first, fails, and x264 makes the file
    const tools: Tools = { ffmpeg: wrapper, ffprobe: 'ffprobe', video: { preference: 'cpu', encoder: 'libx264', reason: null } }
    const r = await conformVideo(tools, src, join(dir, 'pin-out.mp4'), { w: 64, h: 36 }, 30, false, 'h264_nvenc')
    expect(r).toEqual({ frames: 20, encoder: 'libx264' })
    expect(readFileSync(args, 'utf8')).toContain('h264_nvenc')
    // the session was already on CPU, so the fallback leaves its reason alone
    expect(tools.video).toEqual({ preference: 'cpu', encoder: 'libx264', reason: null })
  }, 60_000)

  it('records the encoder a render started with, not one the session moved to while it ran', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'studio-pin-render-'))
    const src = clip('pin-render.mp4', 30)
    const tools: Tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', video: { preference: 'auto', encoder: 'h264_nvenc', reason: null } }
    const asked: unknown[] = []
    const renderer: SceneRenderer = {
      render: async (_url, out, opts) => {
        cpSync(src, out)
        asked.push(opts.encoder)
        // another film's hardware fallback (or a change in Settings) while this render is running
        tools.video = { preference: 'auto', encoder: 'libx264', reason: 'other film' }
        return { frames: 30 }
      },
      frames: async () => []
    }
    const p = production(folder, tools, renderer)
    try {
      p.setPlanFrom({ page: 'http://localhost:5173/', scenes: [{ id: 'page' }] }, { files: true, by: 'tester' })
      const enc = await waitFor(() => p.view('', null).scenes.page?.renders.at(-1)?.encoder)
      expect(asked).toEqual(['h264_nvenc'])
      expect(enc).toBe('h264_nvenc')
    } finally {
      p.close()
      await p.settled()
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }, 60_000)

  it('builds the Cut again with the CPU encoder when a hardware fallback interrupts the first build', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'studio-retry-cut-'))
    const src = clip('retry-src.mp4', 24)
    // the hardware attempt writes part of its file before it fails, as a real failing NVENC encode does
    const wrapper = script('ffmpeg-retry-wrapper.sh', 'case " $* " in *" h264_nvenc "*) for last in "$@"; do :; done; echo partial > "$last"; echo "nvenc init failed" >&2; exit 1;; esac\nexec ffmpeg "$@"')
    const tools: Tools = { ffmpeg: wrapper, ffprobe: 'ffprobe', video: { preference: 'auto', encoder: 'h264_nvenc', reason: null } }
    const renderer: SceneRenderer = {
      render: async (_url, out) => {
        cpSync(src, out)
        return { frames: 24 }
      },
      frames: async () => []
    }
    const p = production(folder, tools, renderer)
    try {
      p.setPlanFrom({ page: 'http://localhost:5173/', scenes: [{ id: 'page' }] }, { files: true, by: 'tester' })
      const cut = await waitFor(() => p.view('', null).cuts.working?.file)
      expect(cut).toBeTruthy()
      expect(p.view('', null).log.some(l => l.m.includes('retrying with the new encoder'))).toBe(true)
      // the failed hardware attempt left no partial temp file behind
      expect(readdirSync(join(folder, DATA_DIR, 'parts')).filter(f => f.endsWith('.tmp.mp4'))).toEqual([])
    } finally {
      p.close()
      await p.settled()
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }, 60_000)
})

describe.skipIf(!has('ffmpeg') || !has('ffprobe'))('an orphan render file', () => {
  it('is made again with the job encoder instead of being adopted with an encoder that may not be its own', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'studio-orphan-'))
    const old = join(dir, 'orphan-old.mp4')
    const fresh = join(dir, 'orphan-new.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x36:r=30', '-frames:v', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', old])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x36:r=30', '-frames:v', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', fresh])
    const tools: Tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', video: { preference: 'auto', encoder: 'h264_nvenc', reason: null } }
    let ready = false
    const asked: unknown[] = []
    const renderer: SceneRenderer = {
      render: async (_url, out, opts) => {
        cpSync(fresh, out)
        asked.push(opts.encoder)
        return { frames: 10 }
      },
      frames: async () => []
    }
    let t = 1_000_000
    const reach: AgentReach = { capabilities: () => ({ live: true, why: '' }), poke: async () => ({ ok: true }) }
    const p = new Production({ folder, tools: () => (ready ? tools : null), renderer, reach, watch: false, now: () => (t += 1000), person: 'tester' })
    try {
      p.setPlanFrom({ page: 'http://localhost:5173/', scenes: [{ id: 'page' }] }, { files: true, by: 'tester' })
      const hash = p.view('', null).scenes.page?.hash
      expect(hash).toBeTruthy()
      // a file no record knows (its record was pruned while the file was locked, or a crash before the record was saved)
      mkdirSync(join(folder, DATA_DIR, 'renders'), { recursive: true })
      cpSync(old, join(folder, DATA_DIR, 'renders', `page-${hash}.mp4`))
      ready = true
      void (p as any).kick()
      const rec = await waitFor(() => p.view('', null).scenes.page?.renders.at(-1))
      expect(asked).toEqual(['h264_nvenc'])
      expect(rec?.frames).toBe(10)
      expect(rec?.encoder).toBe('h264_nvenc')
    } finally {
      p.close()
      await p.settled()
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }, 60_000)
})

describe.skipIf(!has('ffmpeg') || !has('ffprobe'))('encoder blame and command scenes', () => {
  const open = (folder: string, tools: Tools, renderer: SceneRenderer) => {
    let t = 1_000_000
    const reach: AgentReach = { capabilities: () => ({ live: true, why: '' }), poke: async () => ({ ok: true }) }
    return new Production({ folder, tools: () => tools, renderer, reach, watch: false, now: () => (t += 1000), person: 'tester' })
  }

  it('does not blame the hardware encoder for an FFmpeg error that did not come from an encoder', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'studio-blame-'))
    const tools: Tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', video: { preference: 'auto', encoder: 'h264_nvenc', reason: null } }
    const renderer: SceneRenderer = {
      // a source, layer or concat FFmpeg could not read: the error names no encoder
      render: async () => {
        throw new Error('FFmpeg stopped (1): No space left on device')
      },
      frames: async () => []
    }
    const p = open(folder, tools, renderer)
    try {
      p.setPlanFrom({ page: 'http://localhost:5173/', scenes: [{ id: 'page' }] }, { files: true, by: 'tester' })
      const err = await waitFor(() => p.view('', null).scenes.page?.error)
      expect(err).toContain('No space left')
      // no CPU fallback: the session stays on the encoder it chose
      expect(tools.video).toEqual({ preference: 'auto', encoder: 'h264_nvenc', reason: null })
    } finally {
      p.close()
      await p.settled()
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }, 30_000)

  it('re-runs a command scene whose out file is an orphan instead of conforming a missing raw file', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'studio-orphan-cmd-'))
    const draw = join(folder, 'draw.sh')
    writeFileSync(draw, '#!/bin/sh\nset -e\nffmpeg -v error -f lavfi -i color=c=red:s=64x36:r=24 -frames:v 10 -pix_fmt yuv420p -y "$1"\n')
    chmodSync(draw, 0o755)
    const tools: Tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', video: { preference: 'auto', encoder: 'h264_nvenc', reason: null } }
    const renderer: SceneRenderer = { render: async () => ({ stale: true }), frames: async () => [] }
    const p = open(folder, tools, renderer)
    try {
      p.setPlanFrom({ rate: 24, scenes: [{ id: 'card', render: { cmd: './draw.sh', args: ['{out}'] } }] }, { files: true, by: 'tester' })
      expect(await waitFor(() => p.view('', null).scenes.card?.error)).toMatch(/waiting for tester to allow/)
      const hash = p.view('', null).scenes.card.hash
      expect(hash).toBeTruthy()
      // an orphan out file from a pruned render; the command's own raw file is gone with its record
      mkdirSync(join(folder, DATA_DIR, 'renders'), { recursive: true })
      cpSync(join(dir, 'orphan-old.mp4'), join(folder, DATA_DIR, 'renders', `card-${hash}.mp4`))
      expect(p.answerCommand(p.view('', null).commands[0].key, true)).toBe(true)
      const rec = await waitFor(() => p.view('', null).scenes.card?.renders.at(-1), 20_000)
      expect(rec?.frames).toBe(10)
      expect(p.view('', null).scenes.card.error).toBeNull()
    } finally {
      p.close()
      await p.settled()
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }, 60_000)
})

describe.skipIf(!has('ffmpeg') || !has('ffprobe'))('the streaming encoder error', () => {
  it('names the encoder that failed, so the job can blame it', async () => {
    const wrapper = script('ffmpeg-enc-wrapper.sh', 'case " $* " in *" h264_nvenc "*) echo "nvenc init failed" >&2; exit 1;; esac\nexec ffmpeg "$@"')
    const tools: Tools = { ffmpeg: wrapper, ffprobe: 'ffprobe', video: { preference: 'auto', encoder: 'h264_nvenc', reason: null } }
    const enc = encoder(tools, join(dir, 'enc-out.mp4'), { w: 64, h: 36 }, 30, 'h264_nvenc')
    await expect(enc.finish()).rejects.toMatchObject({ encoder: 'h264_nvenc' })
    await enc.abort()
  })
})
