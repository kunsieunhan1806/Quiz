import { createHash } from 'node:crypto'

export type RuntimeMediaAsset = Readonly<{
  id: string
  sourcePath: string
  runtimePath: string
  sha256: string
}>

type RuntimeMediaResponse = Readonly<{
  status: () => number
  headers: () => Record<string, string>
  body: () => Promise<Buffer>
  dispose: () => Promise<void>
}>

export type RuntimeMediaRequest = Readonly<{
  get: (url: string, options: { headers: Record<string, string> }) => Promise<RuntimeMediaResponse>
}>

class RuntimeMediaFailure extends Error {}

function mediaFailure(index: number, id: string, classification: string): RuntimeMediaFailure {
  const safeId = /^[a-z0-9-]{1,100}$/u.test(id) ? id : 'invalid-id'
  return new RuntimeMediaFailure(`Runtime media asset ${index} (${safeId}) failed ${classification}`)
}

function hasReservedRuntimeClassification(asset: RuntimeMediaAsset): boolean {
  return [asset.id, asset.runtimePath].some((value) => /(?:^|[-_/])(?:16|mock)(?=[-_/ .]|$)/iu.test(value))
}

export function assertRuntimeMediaManifestClassifications(assets: readonly RuntimeMediaAsset[]): void {
  if (assets.length !== 122) throw new Error('Runtime media manifest failed locked length classification')
  if (new Set(assets.map((asset) => asset.id)).size !== 122) throw new Error('Runtime media manifest failed unique id classification')
  if (new Set(assets.map((asset) => asset.runtimePath)).size !== 122) throw new Error('Runtime media manifest failed unique path classification')
  if (assets.some(hasReservedRuntimeClassification)) throw new Error('Runtime media manifest failed reserved mock classification')
}

export async function verifyRuntimeMediaAsset(
  request: RuntimeMediaRequest,
  origin: string,
  asset: RuntimeMediaAsset,
  index: number,
): Promise<void> {
  let response: RuntimeMediaResponse
  try {
    response = await request.get(new URL(`/${asset.runtimePath}`, origin).href, {
      headers: { accept: 'audio/mpeg' },
    })
  } catch {
    throw mediaFailure(index, asset.id, 'transport classification')
  }

  let failure: RuntimeMediaFailure | undefined
  try {
    if (response.status() !== 200) throw mediaFailure(index, asset.id, 'HTTP status classification')
    if (!/^audio\/(?:mpeg|mp3)(?:;|$)/iu.test(response.headers()['content-type'] ?? '')) throw mediaFailure(index, asset.id, 'MIME classification')
    let body: Buffer
    try { body = await response.body() } catch { throw mediaFailure(index, asset.id, 'body classification') }
    if (body.length === 0) throw mediaFailure(index, asset.id, 'empty body classification')
    if (createHash('sha256').update(body).digest('hex') !== asset.sha256) throw mediaFailure(index, asset.id, 'SHA-256 classification')
  } catch (cause) {
    failure = cause instanceof RuntimeMediaFailure
      ? cause
      : mediaFailure(index, asset.id, 'response classification')
  }

  try { await response.dispose() } catch {
    failure ??= mediaFailure(index, asset.id, 'disposal classification')
  }
  if (failure) throw failure
}
