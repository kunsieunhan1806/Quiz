import type { ApiErrorEnvelope, CardInput, CreateDeckAggregateInput, DeckDetail, DeckInput, HskLevel, UpdateDeckAggregateInput } from '@hanzi/shared'
import { authorizedFetch } from '../auth/auth.api'
import { useAuthStore } from '../auth/auth.store'

export class DeckApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details: unknown = null) { super(message) }
}

export type ExploreResult = { items: DeckDetail[]; page: number; pageSize: number; total: number }
export type ExploreFilters = { q?: string; tag?: string; hskLevel?: HskLevel; page?: number; pageSize?: number }

export function deckErrorMessage(code: string): string {
  switch (code) {
    case 'VALIDATION_FAILED': return 'Vui lòng kiểm tra lại thông tin đã nhập.'
    case 'PUBLISH_REQUIRES_CARDS': return 'Cần ít nhất hai thẻ hợp lệ để công khai bộ thẻ.'
    case 'DECK_NOT_FOUND': return 'Không tìm thấy bộ thẻ hoặc bạn không có quyền xem.'
    case 'DECK_FORBIDDEN': return 'Bạn không có quyền thực hiện thao tác này.'
    case 'AUTH_REQUIRED': return 'Vui lòng đăng nhập để tiếp tục.'
    case 'DECK_VERSION_CONFLICT': return 'Bộ thẻ đã được thay đổi ở nơi khác. Hãy tải lại trước khi lưu.'
    case 'CARD_ID_CONFLICT': return 'Một thẻ không còn thuộc bộ thẻ này. Hãy tải lại trước khi lưu.'
    case 'NETWORK_ERROR': return 'Không thể kết nối đến máy chủ. Vui lòng thử lại.'
    default: return 'Không thể hoàn tất yêu cầu. Vui lòng thử lại.'
  }
}

async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  const auth = useAuthStore()
  let response: Response
  try { response = await authorizedFetch(path, { ...init, signal }, auth) } catch (cause) {
    if (signal?.aborted) throw signal.reason ?? cause
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    throw new DeckApiError(0, 'NETWORK_ERROR', deckErrorMessage('NETWORK_ERROR'))
  }
  if (!response.ok) {
    let envelope: ApiErrorEnvelope | undefined
    try { envelope = await response.json() as ApiErrorEnvelope } catch { /* A status remains useful without a body. */ }
    const code = envelope?.error.code ?? 'REQUEST_FAILED'
    throw new DeckApiError(response.status, code, deckErrorMessage(code), envelope?.error.details)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

function body(value: object): RequestInit { return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) } }

export const decksApi = {
  listOwned: (signal?: AbortSignal): Promise<DeckDetail[]> => request('/api/v1/decks', {}, signal),
  get: (id: string, signal?: AbortSignal): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}`, {}, signal),
  create: (input: DeckInput, signal?: AbortSignal): Promise<DeckDetail> => request('/api/v1/decks', body(input), signal),
  createAggregate: (input: CreateDeckAggregateInput, signal?: AbortSignal): Promise<DeckDetail> => request('/api/v1/decks/aggregate', body(input), signal),
  update: (id: string, input: Partial<DeckInput>, signal?: AbortSignal): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }, signal),
  replaceCards: (id: string, cards: CardInput[], signal?: AbortSignal): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}/cards`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cards }) }, signal),
  updateAggregate: (id: string, input: UpdateDeckAggregateInput, signal?: AbortSignal): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}/aggregate`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }, signal),
  remove: (id: string, signal?: AbortSignal): Promise<void> => request(`/api/v1/decks/${encodeURIComponent(id)}`, { method: 'DELETE' }, signal),
  copy: (id: string, signal?: AbortSignal): Promise<DeckDetail> => request(`/api/v1/decks/${encodeURIComponent(id)}/copy`, { method: 'POST' }, signal),
  explore: (filters: ExploreFilters, signal?: AbortSignal): Promise<ExploreResult> => {
    const query = new URLSearchParams()
    if (filters.q?.trim()) query.set('q', filters.q.trim())
    if (filters.tag?.trim()) query.set('tag', filters.tag.trim())
    if (filters.hskLevel) query.set('hskLevel', filters.hskLevel)
    query.set('page', String(filters.page ?? 1))
    query.set('pageSize', String(filters.pageSize ?? 12))
    return request(`/api/v1/explore/decks?${query.toString()}`, {}, signal)
  },
}
