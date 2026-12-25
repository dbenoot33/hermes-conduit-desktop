import { accessSync, chmodSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { saveCutCopy } from '../src/main/studio/saveCutCopy'

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, copyFile: vi.fn(fs.copyFile) }
})
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, renameSync: vi.fn(fs.renameSync), rmdirSync: vi.fn(fs.rmdirSync), accessSync: vi.fn(fs.accessSync) }
})

let dir: string, from: string, dest: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'studio-cut-copy-'))
  from = join(dir, 'preview.mp4')
  dest = join(dir, 'saved.mp4')
  writeFileSync(from, 'new cut')
  writeFileSync(dest, 'original')
})
afterEach(() => {
  vi.resetAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it.each(['partial copy', 'rename', 'locked file'])('preserves the old copy after a refused %s and allows retry', async failure => {
  const refuse = () => { throw Object.assign(new Error('refused'), { code: 'EPERM' }) }
  if (failure === 'partial copy') {
    vi.mocked(copyFile).mockImplementationOnce(async (_, part) => {
      writeFileSync(part, 'part')
      refuse()
    })
  } else if (failure === 'rename') vi.mocked(renameSync).mockImplementationOnce(refuse)
  else vi.mocked(accessSync).mockImplementationOnce(refuse)

  await expect(saveCutCopy(from, dest)).rejects.toThrow('refused')
  expect(readFileSync(dest, 'utf8')).toBe('original')
  expect(readdirSync(dir).sort()).toEqual(['preview.mp4', 'saved.mp4'])
  await saveCutCopy(from, dest)
  expect(readFileSync(dest, 'utf8')).toBe('new cut')
})

it('takes Stop during the copy before committing any bytes', async () => {
  let stopped = false
  const saving = saveCutCopy(from, dest, undefined, () => stopped)
  stopped = true
  await expect(saving).rejects.toThrow('stopped')
  expect(readFileSync(dest, 'utf8')).toBe('original')
  expect(renameSync).not.toHaveBeenCalled()
})

it('leaves a newer save in place when an earlier copy finishes late', async () => {
  const latest = join(dir, 'latest.mp4')
  writeFileSync(latest, 'latest')
  await expect(saveCutCopy(from, dest, () => saveCutCopy(latest, dest))).rejects.toThrow(/destination changed/)
  expect(readFileSync(dest, 'utf8')).toBe('latest')
})

it('reports success once committed even if the empty staging folder cannot be removed', async () => {
  vi.mocked(rmdirSync).mockImplementationOnce(() => { throw new Error('busy') })
  await saveCutCopy(from, dest)
  expect(rmdirSync).toHaveBeenCalledOnce()
  expect(readFileSync(dest, 'utf8')).toBe('new cut')
})

it.skipIf(process.platform === 'win32')('keeps a private destination private', async () => {
  chmodSync(dest, 0o600)
  await saveCutCopy(from, dest)
  expect(statSync(dest).mode & 0o777).toBe(0o600)
})
