import type { StartExamInput } from '@hanzi/shared'
import { ExamApiError } from './exam.api'

const VERSION = 1
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type StorageOptions = {
  storage?: Storage
  randomUUID?: () => string
  now?: () => string
}

type QueueOptions = StorageOptions & {
  userId: string
  attemptId: string
}

type OperationOptions = StorageOptions & {
  userId: string
  scope: string
}

export type ExamQueuedAnswer = {
  questionIndex: number
  selectedOptionId: string
  revision: number
  idempotencyKey: string
  queuedAt: string
}

export type ExamServerAnswer = {
  index: number
  selectedOptionId: string | null
  revision: number
}

export type ExamOperationInput =
  | { kind: 'START'; body: StartExamInput }
  | { kind: 'PLAY'; questionIndex: number }
  | { kind: 'SUBMIT' }

export type ExamPendingOperation = ExamOperationInput & {
  idempotencyKey: string
  createdAt: string
}

export class ExamStorageError extends Error {
  readonly code = 'EXAM_STORAGE_CORRUPT'
  constructor() { super('Dữ liệu bài thi đã lưu không hợp lệ và đã được xóa.') }
}

export class ExamStorageConflict extends Error {
  readonly code = 'EXAM_STORAGE_CONFLICT'
  constructor() { super('Dữ liệu bài thi thay đổi ở một tab khác. Vui lòng tải lại.') }
}

export function answerQueueKey(userId: string, attemptId: string): string {
  return `hanzi:exam-queue:${userId}:${attemptId}`
}

export function operationStorageKey(userId: string, scope: string): string {
  return `hanzi:exam-ops:${userId}:${scope}`
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(value).sort()
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index])
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function validInstant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function validQuestionIndex(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 19
}

function parseEntry(value: unknown): ExamQueuedAnswer {
  if (!record(value) || !exactKeys(value, [
    'questionIndex', 'selectedOptionId', 'revision', 'idempotencyKey', 'queuedAt',
  ])) throw new ExamStorageError()
  if (
    !validQuestionIndex(value.questionIndex)
    || !validUuid(value.selectedOptionId)
    || !Number.isInteger(value.revision)
    || Number(value.revision) < 1
    || !validUuid(value.idempotencyKey)
    || !validInstant(value.queuedAt)
  ) throw new ExamStorageError()
  return {
    questionIndex: value.questionIndex,
    selectedOptionId: value.selectedOptionId,
    revision: value.revision as number,
    idempotencyKey: value.idempotencyKey,
    queuedAt: value.queuedAt,
  }
}

function parseQueue(raw: string): ExamQueuedAnswer[] {
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new ExamStorageError() }
  if (!record(value) || !exactKeys(value, ['version', 'entries']) || value.version !== VERSION || !Array.isArray(value.entries)) {
    throw new ExamStorageError()
  }
  const byQuestion = new Map<number, ExamQueuedAnswer>()
  for (const entryValue of value.entries) {
    const entry = parseEntry(entryValue)
    const current = byQuestion.get(entry.questionIndex)
    if (!current || entry.revision > current.revision) byQuestion.set(entry.questionIndex, entry)
    else if (entry.revision === current.revision && entry.selectedOptionId !== current.selectedOptionId) {
      throw new ExamStorageError()
    }
  }
  return [...byQuestion.values()].sort((left, right) => left.queuedAt.localeCompare(right.queuedAt))
}

function sameEntry(left: ExamQueuedAnswer, right: ExamQueuedAnswer): boolean {
  return left.questionIndex === right.questionIndex
    && left.selectedOptionId === right.selectedOptionId
    && left.revision === right.revision
    && left.idempotencyKey === right.idempotencyKey
    && left.queuedAt === right.queuedAt
}

export function createExamQueue(options: QueueOptions) {
  const storage = options.storage ?? localStorage
  const key = answerQueueKey(options.userId, options.attemptId)
  const randomUUID = options.randomUUID ?? (() => crypto.randomUUID())
  const now = options.now ?? (() => new Date().toISOString())
  let quarantineError: ExamStorageError | null = null
  let entries: ExamQueuedAnswer[] = []
  let pendingFlush: Promise<{ sent: number; remaining: number }> | null = null
  const pendingQuestions = new Map<number, { key: string; request: Promise<boolean> }>()

  const persist = (): void => {
    if (entries.length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify({ version: VERSION, entries }))
  }

  const read = (surfaceCorruption = false): ExamQueuedAnswer[] => {
    const raw = storage.getItem(key)
    if (raw === null) return []
    try {
      return parseQueue(raw)
    } catch {
      storage.removeItem(key)
      quarantineError = new ExamStorageError()
      if (surfaceCorruption) throw quarantineError
      return []
    }
  }

  entries = read()
  persist()

  const settleSnapshot = (snapshot: ExamQueuedAnswer): void => {
    const candidates = [...entries, ...read(true)]
    const byQuestion = new Map<number, ExamQueuedAnswer>()
    for (const candidate of candidates) {
      if (candidate.questionIndex === snapshot.questionIndex) {
        if (sameEntry(candidate, snapshot) || candidate.revision < snapshot.revision) continue
        if (candidate.revision === snapshot.revision) {
          if (candidate.selectedOptionId === snapshot.selectedOptionId) continue
          throw new ExamStorageConflict()
        }
      }
      const current = byQuestion.get(candidate.questionIndex)
      if (!current || candidate.revision > current.revision) byQuestion.set(candidate.questionIndex, candidate)
      else if (candidate.revision === current.revision && candidate.selectedOptionId !== current.selectedOptionId) {
        throw new ExamStorageConflict()
      }
    }
    entries = [...byQuestion.values()].sort((left, right) => left.queuedAt.localeCompare(right.queuedAt))
    persist()
  }

  const api = {
    get entries(): ExamQueuedAnswer[] { return entries.map((entry) => ({ ...entry })) },
    get quarantineError(): ExamStorageError | null { return quarantineError },

    select(questionIndex: number, selectedOptionId: string, serverRevision: number): ExamQueuedAnswer {
      const current = entries.find((entry) => entry.questionIndex === questionIndex)
      if (current?.selectedOptionId === selectedOptionId) return { ...current }
      const entry: ExamQueuedAnswer = {
        questionIndex,
        selectedOptionId,
        revision: Math.max(serverRevision, current?.revision ?? 0) + 1,
        idempotencyKey: randomUUID(),
        queuedAt: now(),
      }
      entries = [...entries.filter((candidate) => candidate.questionIndex !== questionIndex), entry]
        .sort((left, right) => left.queuedAt.localeCompare(right.queuedAt))
      persist()
      return { ...entry }
    },

    mergeServer(serverAnswers: ExamServerAnswer[]): ExamQueuedAnswer[] {
      for (const server of serverAnswers) {
        const local = entries.find((entry) => entry.questionIndex === server.index)
        if (!local) continue
        if (server.revision === local.revision && server.selectedOptionId !== local.selectedOptionId) {
          throw new ExamStorageConflict()
        }
        if (server.revision >= local.revision) {
          entries = entries.filter((entry) => entry.questionIndex !== server.index)
        }
      }
      persist()
      return api.entries
    },

    syncFromStorage(serverAnswers: ExamServerAnswer[]): ExamQueuedAnswer[] {
      const remote = read(true)
      const merged = new Map<number, ExamQueuedAnswer>()
      for (const entry of [...entries, ...remote]) {
        const current = merged.get(entry.questionIndex)
        if (!current || entry.revision > current.revision) merged.set(entry.questionIndex, entry)
        else if (entry.revision === current.revision && entry.selectedOptionId !== current.selectedOptionId) {
          throw new ExamStorageConflict()
        }
      }
      entries = [...merged.values()].sort((left, right) => left.queuedAt.localeCompare(right.queuedAt))
      persist()
      return api.mergeServer(serverAnswers)
    },

    handleStorageEvent(event: StorageEvent, serverAnswers: ExamServerAnswer[]): ExamQueuedAnswer[] {
      if (event.key !== key) return api.entries
      return api.syncFromStorage(serverAnswers)
    },

    clear(): void {
      entries = []
      storage.removeItem(key)
    },

    flushQuestion(
      questionIndex: number,
      send: (entry: ExamQueuedAnswer) => Promise<unknown>,
    ): Promise<boolean> {
      const snapshot = entries.find((entry) => entry.questionIndex === questionIndex)
      if (!snapshot) return Promise.resolve(false)
      const pending = pendingQuestions.get(questionIndex)
      if (pending?.key === snapshot.idempotencyKey) return pending.request
      const dispatch = async (): Promise<boolean> => {
        try {
          await send({ ...snapshot })
          settleSnapshot(snapshot)
          return true
        } catch (cause) {
          const error = cause instanceof ExamApiError ? cause : null
          const retain = error === null
            || error.status === 0
            || error.status >= 500
            || error.code === 'EXAM_ANSWER_STALE'
            || error.code === 'EXAM_FINISHED'
          if (!retain) {
            settleSnapshot(snapshot)
          }
          throw cause
        }
      }
      const run = pending
        ? pending.request.catch(() => false).then(() => {
          const latest = entries.find((entry) => entry.questionIndex === questionIndex)
          return latest && sameEntry(latest, snapshot) ? dispatch() : false
        })
        : dispatch()
      const request = run.finally(() => {
        if (pendingQuestions.get(questionIndex)?.request === request) pendingQuestions.delete(questionIndex)
      })
      pendingQuestions.set(questionIndex, { key: snapshot.idempotencyKey, request })
      return request
    },

    flush(send: (entry: ExamQueuedAnswer) => Promise<unknown>): Promise<{ sent: number; remaining: number }> {
      if (pendingFlush) return pendingFlush
      const run = async (): Promise<{ sent: number; remaining: number }> => {
        let sent = 0
        for (const snapshot of [...entries]) {
          const current = entries.find((entry) => entry.questionIndex === snapshot.questionIndex)
          if (!current || !sameEntry(current, snapshot)) continue
          if (await api.flushQuestion(snapshot.questionIndex, send)) sent += 1
        }
        return { sent, remaining: entries.length }
      }
      const request = run().finally(() => {
        if (pendingFlush === request) pendingFlush = null
      })
      pendingFlush = request
      return request
    },
  }
  return api
}

function parseStartBody(value: unknown): StartExamInput {
  if (!record(value) || !exactKeys(value, ['hskLevel', 'questionCount'])) throw new ExamStorageError()
  if (value.hskLevel !== 'HSK1' || (value.questionCount !== 10 && value.questionCount !== 20)) {
    throw new ExamStorageError()
  }
  return { hskLevel: value.hskLevel, questionCount: value.questionCount }
}

function parseOperation(value: unknown): ExamPendingOperation {
  if (!record(value) || !validUuid(value.idempotencyKey) || !validInstant(value.createdAt)) {
    throw new ExamStorageError()
  }
  if (value.kind === 'START' && exactKeys(value, ['kind', 'body', 'idempotencyKey', 'createdAt'])) {
    return { kind: 'START', body: parseStartBody(value.body), idempotencyKey: value.idempotencyKey, createdAt: value.createdAt }
  }
  if (value.kind === 'PLAY' && exactKeys(value, ['kind', 'questionIndex', 'idempotencyKey', 'createdAt']) && validQuestionIndex(value.questionIndex)) {
    return { kind: 'PLAY', questionIndex: value.questionIndex, idempotencyKey: value.idempotencyKey, createdAt: value.createdAt }
  }
  if (value.kind === 'SUBMIT' && exactKeys(value, ['kind', 'idempotencyKey', 'createdAt'])) {
    return { kind: 'SUBMIT', idempotencyKey: value.idempotencyKey, createdAt: value.createdAt }
  }
  throw new ExamStorageError()
}

function operationIdentity(operation: ExamOperationInput): string {
  return operation.kind === 'PLAY' ? `PLAY:${operation.questionIndex}` : operation.kind
}

function parseOperationStorage(raw: string): ExamPendingOperation[] {
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new ExamStorageError() }
  if (!record(value) || !exactKeys(value, ['version', 'operations']) || value.version !== VERSION || !Array.isArray(value.operations)) {
    throw new ExamStorageError()
  }
  const operations = value.operations.map(parseOperation)
  const identities = new Set<string>()
  for (const operation of operations) {
    const identity = operationIdentity(operation)
    if (identities.has(identity)) throw new ExamStorageError()
    identities.add(identity)
  }
  if (operations.filter((operation) => operation.kind === 'PLAY').length > 1) throw new ExamStorageError()
  return operations
}

function sameOperationInput(operation: ExamPendingOperation, input: ExamOperationInput): boolean {
  if (operation.kind !== input.kind) return false
  if (operation.kind === 'START' && input.kind === 'START') {
    return operation.body.hskLevel === input.body.hskLevel
      && operation.body.questionCount === input.body.questionCount
  }
  if (operation.kind === 'PLAY' && input.kind === 'PLAY') return operation.questionIndex === input.questionIndex
  return operation.kind === 'SUBMIT' && input.kind === 'SUBMIT'
}

function sameOperation(left: ExamPendingOperation, right: ExamPendingOperation): boolean {
  return sameOperationInput(left, right)
    && left.idempotencyKey === right.idempotencyKey
    && left.createdAt === right.createdAt
}

export function createExamOperationStore(options: OperationOptions) {
  const storage = options.storage ?? localStorage
  const key = operationStorageKey(options.userId, options.scope)
  const randomUUID = options.randomUUID ?? (() => crypto.randomUUID())
  const now = options.now ?? (() => new Date().toISOString())
  let operations: ExamPendingOperation[] = []
  let quarantineError: ExamStorageError | null = null
  const persist = (): void => {
    if (operations.length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify({ version: VERSION, operations }))
  }
  const read = (surfaceCorruption = false): ExamPendingOperation[] => {
    const raw = storage.getItem(key)
    if (raw === null) return []
    try { return parseOperationStorage(raw) } catch {
      storage.removeItem(key)
      quarantineError = new ExamStorageError()
      if (surfaceCorruption) throw quarantineError
      return []
    }
  }
  operations = read()

  const reconcile = (
    remote: ExamPendingOperation[],
    accepted?: ExamPendingOperation,
  ): ExamPendingOperation[] => {
    const merged = [...operations]
    for (const candidate of remote) {
      const current = merged.find((operation) => operationIdentity(operation) === operationIdentity(candidate))
      if (current) {
        if (!sameOperation(current, candidate)) throw new ExamStorageConflict()
      } else {
        merged.push(candidate)
      }
    }
    const next = accepted ? merged.filter((operation) => !sameOperation(operation, accepted)) : merged
    if (next.filter((operation) => operation.kind === 'PLAY').length > 1) throw new ExamStorageConflict()
    return next
  }

  const api = {
    get operation(): ExamPendingOperation | null { return operations[0] ? { ...operations[0] } : null },
    get operations(): ExamPendingOperation[] { return operations.map((operation) => ({ ...operation })) },
    get quarantineError(): ExamStorageError | null { return quarantineError },

    ensure(input: ExamOperationInput): ExamPendingOperation {
      operations = reconcile(read(true))
      const identity = operationIdentity(input)
      const current = operations.find((operation) => operationIdentity(operation) === identity)
      if (current) {
        if (!sameOperationInput(current, input)) throw new ExamStorageConflict()
        return { ...current }
      }
      if (input.kind === 'PLAY' && operations.some((operation) => operation.kind === 'PLAY')) {
        throw new ExamStorageConflict()
      }
      const operation = { ...input, idempotencyKey: randomUUID(), createdAt: now() } as ExamPendingOperation
      operations = [...operations, operation]
      persist()
      return { ...operation }
    },

    accept(expected: ExamPendingOperation): void {
      operations = reconcile(read(true), expected)
      persist()
    },

    syncFromStorage(): ExamPendingOperation[] {
      operations = reconcile(read(true))
      persist()
      return api.operations
    },

    clear(): void {
      operations = []
      storage.removeItem(key)
    },
  }
  return api
}
