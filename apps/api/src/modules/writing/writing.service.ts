import {
  extractCjkCharacters,
  type RecordWritingAttemptInput,
  type StudyAttemptResult,
} from '@hanzi/shared'
import { randomUUID } from 'node:crypto'
import { AppError } from '../../errors.js'
import { Prisma } from '../../generated/prisma/client.js'
import { StudyService, studyAttemptRequestHash } from '../study/study.service.js'
import { WritingRepository } from './writing.repository.js'

export class WritingService {
  constructor(
    private readonly repository: WritingRepository,
    private readonly studyService: StudyService,
  ) {}

  recordAttempt(
    userId: string,
    idempotencyKey: string,
    input: RecordWritingAttemptInput,
  ): Promise<StudyAttemptResult> {
    const requestHash = studyAttemptRequestHash('writing', input)
    return this.studyService.executeIdempotentAttempt({
      userId,
      idempotencyKey,
      requestHash,
      run: async (transaction, now) => {
        const deck = await this.repository.lockDeck(transaction, input.deckId)
        const session = await this.repository.lockStudySession(transaction, input.sessionId)
        const card = await this.repository.lockCard(transaction, input.cardId)

        if (!session || session.userId !== userId) sessionNotFound()
        if (session.endedAt) sessionClosed()
        if (session.mode !== 'WRITING') sessionModeMismatch()
        if (!deck || (deck.ownerId !== userId && deck.visibility !== 'PUBLIC')) deckNotFound()
        if (session.deckId !== input.deckId) sessionDeckMismatch()
        if (!card || card.deckId !== input.deckId) cardNotFound()
        if (!extractCjkCharacters(card.hanzi).includes(input.character)) validation('character')

        const attemptId = randomUUID()
        const result: StudyAttemptResult = {
          attemptId,
          answeredAt: now.toISOString(),
        }
        return {
          attempt: {
            id: attemptId,
            userId,
            deckId: input.deckId,
            cardId: input.cardId,
            sessionId: input.sessionId,
            mode: 'WRITING',
            rating: null,
            isCorrect: input.completed,
            metadata: {
              character: input.character,
              strokeCount: input.strokeCount,
              mistakes: input.mistakes,
              hints: input.hints,
              completed: input.completed,
            },
            answeredAt: now,
            idempotencyKey,
            requestHash,
            resultSnapshot: result as Prisma.InputJsonObject,
          },
          result,
        }
      },
    })
  }
}

function validation(field: 'character'): never {
  throw new AppError(400, 'VALIDATION_FAILED', 'Request validation failed', [{ field }])
}
function deckNotFound(): never { throw new AppError(404, 'DECK_NOT_FOUND', 'Deck not found') }
function cardNotFound(): never { throw new AppError(404, 'CARD_NOT_FOUND', 'Card not found') }
function sessionNotFound(): never { throw new AppError(404, 'STUDY_SESSION_NOT_FOUND', 'Study session not found') }
function sessionClosed(): never { throw new AppError(409, 'STUDY_SESSION_CLOSED', 'Study session is closed') }
function sessionModeMismatch(): never { throw new AppError(409, 'STUDY_SESSION_MODE_MISMATCH', 'Study session mode does not match') }
function sessionDeckMismatch(): never { throw new AppError(409, 'STUDY_SESSION_DECK_MISMATCH', 'Study session deck does not match') }
