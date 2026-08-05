import type { ApiErrorEnvelope, CardInput, DeckDetail, DeckInput, HskLevel } from '@hanzi/shared'
import { authorizedFetch } from '../auth/auth.api'
import { useAuthStore } from '../auth/auth.store'

export class DeckApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details: unknown = null) { super(message) }
}

export type ExploreResult = { items: DeckDetail[]; page: number; pageSize: number; total: number }
export type ExploreFilters = { q?: string; tag?: string; hskLevel?: HskLevel; page?: number; pageSize?: number }

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const auth = useAuthStore()
  let response: Response
  try { response = await authorizedFetch(path, init, auth) } catch { throw new DeckApiError(0, 'NETWORK_ERROR', 'Không thể kết nối đến máy chủ') }
  if (!response.ok) {
    let envelope: ApiErrorEnvelope | undefined
    try { envelope = await response.json() as ApiErrorEnvelope } catch { /* A status remains useful without a body. */ }
    throw new DeckApiError(response.status, envelope?.error.code ?? 'REQUEST_FAILED', envelope?.error.message ?? 'Yêu cầu không thành công', envelope?.error.details)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

function body(value: object): RequestInit { return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) } }

export const decksApi = {
  listOwned: (): Promise<DeckDetail[]> => request('/api/v1/decks'),
  get: (id: string): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}`),
  create: (input: DeckInput): Promise<DeckDetail> => request('/api/v1/decks', body(input)),
  update: (id: string, input: Partial<DeckInput>): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }),
  replaceCards: (id: string, cards: CardInput[]): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}/cards`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cards }) }),
  remove: (id: string): Promise<void> => request(`/api/v1/decks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  copy: (id: string): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}/copy`, { method: 'POST' }),
  explore: (filters: ExploreFilters): Promise<ExploreResult> => {
    const query = new URLSearchParams()
    if (filters.q?.trim()) query.set('q', filters.q.trim())
    if (filters.tag?.trim()) query.set('tag', filters.tag.trim())
    if (filters.hskLevel) query.set('hskLevel', filters.hskLevel)
    query.set('page', String(filters.page ?? 1))
    query.set('pageSize', String(filters.pageSize ?? 12))
    return request(`/api/v1/explore/decks?${query.toString()}`)
  },
}
