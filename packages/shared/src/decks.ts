import { type Static, Type } from '@sinclair/typebox'

export const deckConstraints = {
  titleMaxLength: 120,
  descriptionMaxLength: 1000,
  tagMaxCount: 10,
  tagMaxLength: 30,
  cardMaxCount: 500,
  hanziMaxLength: 30,
  pinyinMaxLength: 100,
  meaningMaxLength: 200,
  exampleMaxLength: 300,
} as const

export const DeckVisibility = Type.Union([Type.Literal('PRIVATE'), Type.Literal('PUBLIC')])
export const HskLevel = Type.Union(['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6'].map((level) => Type.Literal(level)))

const deckInputProperties = {
  title: Type.String({ minLength: 1, maxLength: deckConstraints.titleMaxLength + 128 }),
  description: Type.Optional(Type.String({ maxLength: deckConstraints.descriptionMaxLength + 256 })),
  visibility: Type.Optional(DeckVisibility),
  hskLevel: Type.Optional(Type.Union([HskLevel, Type.Null()])),
  tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: deckConstraints.tagMaxLength + 90 }), { maxItems: 100 })),
} as const

export const DeckInput = Type.Object(deckInputProperties, { additionalProperties: false })

const cardInputProperties = {
  hanzi: Type.String({ minLength: 1, maxLength: deckConstraints.hanziMaxLength + 64 }),
  pinyin: Type.String({ minLength: 1, maxLength: deckConstraints.pinyinMaxLength + 128 }),
  meaningVi: Type.String({ minLength: 1, maxLength: deckConstraints.meaningMaxLength + 256 }),
  exampleZh: Type.Optional(Type.String({ maxLength: deckConstraints.exampleMaxLength + 256 })),
  examplePinyin: Type.Optional(Type.String({ maxLength: deckConstraints.exampleMaxLength + 256 })),
  exampleVi: Type.Optional(Type.String({ maxLength: deckConstraints.exampleMaxLength + 256 })),
} as const

export const CardInput = Type.Object(cardInputProperties, { additionalProperties: false })

export const CardWriteInput = Type.Object({
  id: Type.String({ format: 'uuid' }),
  ...cardInputProperties,
}, { additionalProperties: false })

export const ReplaceCardsInput = Type.Object({
  cards: Type.Array(Type.Union([CardInput, CardWriteInput]), { maxItems: deckConstraints.cardMaxCount }),
}, { additionalProperties: false })

export const CreateDeckAggregateInput = Type.Object({
  ...deckInputProperties,
  cards: Type.Array(CardWriteInput, { maxItems: deckConstraints.cardMaxCount }),
}, { additionalProperties: false })

export const UpdateDeckAggregateInput = Type.Object({
  ...deckInputProperties,
  visibility: DeckVisibility,
  version: Type.Integer({ minimum: 1 }),
  cards: Type.Array(CardWriteInput, { maxItems: deckConstraints.cardMaxCount }),
}, { additionalProperties: false })

export type DeckInput = Static<typeof DeckInput>
export type CardInput = Static<typeof CardInput>
export type CardWriteInput = Static<typeof CardWriteInput>
export type ReplaceCardsInput = Static<typeof ReplaceCardsInput>
export type CreateDeckAggregateInput = Static<typeof CreateDeckAggregateInput>
export type UpdateDeckAggregateInput = Static<typeof UpdateDeckAggregateInput>
export type DeckVisibility = Static<typeof DeckVisibility>
export type HskLevel = Static<typeof HskLevel>

export type DeckOwnerSummary = { id: string; displayName: string }
export type DeckCard = CardInput & { id: string; position: number }
export type DeckDetail = {
  id: string; title: string; description: string; visibility: DeckVisibility; hskLevel: HskLevel | null
  tags: string[]; sourceDeckId: string | null; owner: DeckOwnerSummary; cards: DeckCard[]
  version: number; createdAt: string; updatedAt: string; canEdit: boolean; canCopy: boolean
}
