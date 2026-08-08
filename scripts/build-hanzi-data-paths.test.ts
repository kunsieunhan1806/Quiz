import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assertPhysicalPathInside } from './build-hanzi-data.js'

describe('physical stroke-data path guard', () => {
  let fixtureRoot: string
  let publicRoot: string
  let outsideRoot: string

  beforeEach(async () => {
    fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'hanzi-data-paths-'))
    publicRoot = path.join(fixtureRoot, 'public')
    outsideRoot = path.join(fixtureRoot, 'outside')
    await mkdir(publicRoot)
    await mkdir(outsideRoot)
  })

  afterEach(async () => {
    await rm(fixtureRoot, { recursive: true, force: true })
  })

  it('accepts regular directories and files physically contained by the expected root', async () => {
    const dataRoot = path.join(publicRoot, 'hanzi-data')
    const dataFile = path.join(dataRoot, '你.json')
    await mkdir(dataRoot)
    await writeFile(dataFile, '{}')

    await expect(assertPhysicalPathInside(publicRoot, dataRoot, 'fixture', 'directory')).resolves.toBe(dataRoot)
    await expect(assertPhysicalPathInside(dataRoot, dataFile, 'fixture', 'file')).resolves.toBe(dataFile)
  })

  it('rejects a symlinked output directory even when its target exists', async () => {
    const linkedRoot = path.join(publicRoot, 'hanzi-data')
    await symlink(outsideRoot, linkedRoot, 'dir')

    await expect(assertPhysicalPathInside(publicRoot, linkedRoot, 'fixture', 'directory')).rejects.toThrow(/symbolic link/)
  })

  it('rejects a symlinked character file even when its bytes are readable', async () => {
    const dataRoot = path.join(publicRoot, 'hanzi-data')
    const outsideFile = path.join(outsideRoot, '你.json')
    const linkedFile = path.join(dataRoot, '你.json')
    await mkdir(dataRoot)
    await writeFile(outsideFile, '{}')
    await symlink(outsideFile, linkedFile, 'file')

    await expect(assertPhysicalPathInside(dataRoot, linkedFile, 'fixture', 'file')).rejects.toThrow(/symbolic link/)
  })
})
