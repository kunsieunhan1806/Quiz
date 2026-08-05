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

export const DeckInput = Type.Object({
  title: Type.String({ minLength: 1, maxLength: deckConstraints.titleMaxLength }),
  description: Type.Optional(Type.String({ maxLength: deckConstraints.descriptionMaxLength })),
  visibility: Type.Optional(DeckVisibility),
  hskLevel: Type.Optional(Type.Union([HskLevel, Type.Null()])),
  tags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: deckConstraints.tagMaxLength }), { maxItems: deckConstraints.tagMaxCount })),
}, { additionalProperties: false })

export const CardInput = Type.Object({
  hanzi: Type.String({ minLength: 1, maxLength: deckConstraints.hanziMaxLength }),
  pinyin: Type.String({ minLength: 1, maxLength: deckConstraints.pinyinMaxLength }),
  meaningVi: Type.String({ minLength: 1, maxLength: deckConstraints.meaningMaxLength }),
  exampleZh: Type.Optional(Type.String({ maxLength: deckConstraints.exampleMaxLength })),
  examplePinyin: Type.Optional(Type.String({ maxLength: deckConstraints.exampleMaxLength })),
  exampleVi: Type.Optional(Type.String({ maxLength: deckConstraints.exampleMaxLength })),
}, { additionalProperties: false })

export const ReplaceCardsInput = Type.Object({
  cards: Type.Array(CardInput, { maxItems: deckConstraints.cardMaxCount }),
}, { additionalProperties: false })

export type DeckInput = Static<typeof DeckInput>
export type CardInput = Static<typeof CardInput>
export type ReplaceCardsInput = Static<typeof ReplaceCardsInput>
export type DeckVisibility = Static<typeof DeckVisibility>
export type HskLevel = Static<typeof HskLevel>

export type DeckOwnerSummary = { id: string; displayName: string }
export type DeckCard = CardInput & { id: string; position: number }
export type DeckDetail = {
  id: string; title: string; description: string; visibility: DeckVisibility; hskLevel: HskLevel | null
  tags: string[]; sourceDeckId: string | null; owner: DeckOwnerSummary; cards: DeckCard[]
  createdAt: string; updatedAt: string; canEdit: boolean; canCopy: boolean
}
