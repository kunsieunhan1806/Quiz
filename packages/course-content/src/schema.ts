import { Type, type Static } from '@sinclair/typebox'

const Id = Type.String({ minLength: 1 })
const Text = Type.String({ minLength: 1 })
const Sha256 = Type.String({ pattern: '^[a-f0-9]{64}$' })
const AudioAssetIds = Type.Optional(Type.Array(Id))

export const OverviewStepSchema = Type.Object({ id: Id, type: Type.Literal('OVERVIEW'), title: Text, body: Text, audioAssetIds: AudioAssetIds }, { additionalProperties: false })
export const VocabularyStepSchema = Type.Object({ id: Id, type: Type.Literal('VOCABULARY'), title: Text, cardIds: Type.Array(Id), audioAssetIds: AudioAssetIds }, { additionalProperties: false })
export const DialogueStepSchema = Type.Object({ id: Id, type: Type.Literal('DIALOGUE'), title: Text, lines: Type.Array(Type.Object({ speaker: Text, hanzi: Text, pinyin: Text, vietnamese: Text }, { additionalProperties: false }), { minItems: 1 }), audioAssetIds: Type.Array(Id) }, { additionalProperties: false })
export const GrammarStepSchema = Type.Object({ id: Id, type: Type.Literal('GRAMMAR'), title: Text, explanation: Text, audioAssetIds: AudioAssetIds }, { additionalProperties: false })
export const PronunciationWritingStepSchema = Type.Object({ id: Id, type: Type.Literal('PRONUNCIATION_WRITING'), title: Text, prompts: Type.Array(Text, { minItems: 1 }), writingTargets: Type.Array(Text, { minItems: 1 }), audioAssetIds: AudioAssetIds }, { additionalProperties: false })
export const AssessmentStepSchema = Type.Object({ id: Id, type: Type.Literal('ASSESSMENT'), title: Text, questionIds: Type.Array(Id, { minItems: 1 }), audioAssetIds: AudioAssetIds }, { additionalProperties: false })
export const PrivateStepSchema = Type.Union([OverviewStepSchema, VocabularyStepSchema, DialogueStepSchema, GrammarStepSchema, PronunciationWritingStepSchema, AssessmentStepSchema])

export const PrivateAssessmentQuestionSchema = Type.Object({
  id: Id,
  kind: Type.Union([Type.Literal('LISTENING'), Type.Literal('READING'), Type.Literal('VOCABULARY'), Type.Literal('GRAMMAR')]),
  prompt: Text,
  audioAssetIds: Type.Optional(Type.Array(Id, { minItems: 1, uniqueItems: true })),
  options: Type.Array(Type.Object({ id: Id, text: Text }, { additionalProperties: false }), { minItems: 2 }),
  correctOptionId: Id,
  explanation: Text,
  sourceCardId: Type.Union([Id, Type.Null()]),
}, { additionalProperties: false })

export const PrivateCheckpointQuestionSchema = Type.Object({
  ...PrivateAssessmentQuestionSchema.properties,
  lessonId: Id,
  sourceQuestionId: Id,
}, { additionalProperties: false })

export const PrivateCheckpointSchema = Type.Object({
  id: Id,
  version: Type.Integer({ minimum: 1 }),
  order: Type.Integer({ minimum: 1 }),
  titleVi: Text,
  description: Text,
  lessonIds: Type.Array(Id, { minItems: 1, uniqueItems: true }),
  questions: Type.Union([
    Type.Array(PrivateCheckpointQuestionSchema, { minItems: 20, maxItems: 20 }),
    Type.Array(PrivateCheckpointQuestionSchema, { minItems: 40, maxItems: 40 }),
  ]),
}, { additionalProperties: false })

export const OfficialDeckCardSchema = Type.Object({ id: Id, hanzi: Text, pinyin: Text, meaningVi: Text, exampleZh: Text, examplePinyin: Text, exampleVi: Text }, { additionalProperties: false })
export const OfficialDeckSeedSchema = Type.Object({ id: Id, title: Text, description: Text, cards: Type.Array(OfficialDeckCardSchema) }, { additionalProperties: false })
export const PrivateLessonSchema = Type.Object({
  id: Id, version: Type.Integer({ minimum: 1 }), order: Type.Integer({ minimum: 1 }), titleZh: Text, titleVi: Text, description: Text,
  deck: OfficialDeckSeedSchema,
  steps: Type.Array(PrivateStepSchema, { minItems: 1 }),
  assessment: Type.Object({ questions: Type.Array(PrivateAssessmentQuestionSchema) }, { additionalProperties: false }),
  checkpointQuestionBank: Type.Optional(Type.Array(PrivateAssessmentQuestionSchema, { minItems: 1 })),
}, { additionalProperties: false })
export const PlannedLessonSlotSchema = Type.Object({
  id: Id, order: Type.Integer({ minimum: 1 }), titleZh: Text, titleVi: Text,
}, { additionalProperties: false })
export const CourseStageSchema = Type.Object({
  id: Id, order: Type.Integer({ minimum: 1 }), titleVi: Text,
  lessons: Type.Array(PlannedLessonSlotSchema, { minItems: 1 }),
}, { additionalProperties: false })
const SourceInventoryLessonItemsSchema = Type.Object({
  lessonId: Id,
  items: Type.Array(Text, { minItems: 1, uniqueItems: true }),
}, { additionalProperties: false })
export const PrivateSourceInventorySchema = Type.Object({
  vocabulary: Type.Object({
    outOfLevelVocabulary: Type.Array(Type.Object({ cardId: Id, hanzi: Text }, { additionalProperties: false }), { minItems: 1 }),
    canonicalAliases: Type.Array(Type.Object({ cardId: Id, sourceHanzi: Text, canonicalHanzi: Text }, { additionalProperties: false }), { minItems: 1 }),
  }, { additionalProperties: false }),
  writing: Type.Object({
    characterIntroductions: Type.Array(SourceInventoryLessonItemsSchema, { minItems: 1 }),
    strokes: Type.Array(SourceInventoryLessonItemsSchema, { minItems: 1 }),
    strokeOrderRules: Type.Array(SourceInventoryLessonItemsSchema, { minItems: 1 }),
    structures: Type.Array(SourceInventoryLessonItemsSchema, { minItems: 1 }),
    components: Type.Array(SourceInventoryLessonItemsSchema, { minItems: 1 }),
  }, { additionalProperties: false }),
}, { additionalProperties: false })
export const CourseDocumentSchema = Type.Object({
  id: Id, version: Type.Integer({ minimum: 1 }), title: Text, completionLessonId: Id,
  stages: Type.Array(CourseStageSchema, { minItems: 1 }),
  lessons: Type.Array(Type.Object({ id: Id, order: Type.Integer({ minimum: 1 }), path: Text }, { additionalProperties: false })),
  checkpoints: Type.Array(Type.Object({ id: Id, order: Type.Integer({ minimum: 1 }), path: Text }, { additionalProperties: false })),
  sourceInventory: Type.Optional(PrivateSourceInventorySchema),
}, { additionalProperties: false })
export const MediaManifestSchema = Type.Object({ sourceMappingSha256: Sha256, assets: Type.Array(Type.Object({ id: Id, sourcePath: Text, runtimePath: Text, sha256: Sha256 }, { additionalProperties: false })) }, { additionalProperties: false })
export const SourceManifestSchema = Type.Object({
  sourceRoot: Text,
  aggregateSha256: Sha256,
  selectedAssetsSha256: Sha256,
  verificationSnapshot: Type.Object({
    algorithm: Type.Literal('ordered-relative-path-tab-sha256-utf8-crlf-v1'),
    sha256: Sha256,
    orderedPaths: Type.Array(Text, { minItems: 1, uniqueItems: true }),
  }, { additionalProperties: false }),
  inventory: Type.Object({
    fileCount: Type.Integer({ minimum: 1 }),
    pdfCount: Type.Integer({ minimum: 0 }),
    mp3Count: Type.Integer({ minimum: 0 }),
    pageCount: Type.Integer({ minimum: 0 }),
    audioDuration: Text,
  }, { additionalProperties: false }),
  selectedAssets: Type.Array(Type.Object({ sourcePath: Text, runtimePath: Text, sha256: Sha256 }, { additionalProperties: false })),
}, { additionalProperties: false })
export const CourseContentAttestationSchema = Type.Object({
  schema: Type.Literal('hanzi-course-content-attestation/v2'),
  courseId: Id,
  courseVersion: Type.Integer({ minimum: 1 }),
  sourceAggregateSha256: Sha256,
  sourceVerificationSnapshotSha256: Sha256,
  courseDocumentSha256: Sha256,
  mediaManifestSha256: Sha256,
  registeredContentSha256: Sha256,
}, { additionalProperties: false })

export type PrivateStep = Static<typeof PrivateStepSchema>
export type PrivateAssessmentQuestion = Static<typeof PrivateAssessmentQuestionSchema>
export type PrivateCheckpointQuestion = Static<typeof PrivateCheckpointQuestionSchema>
export type PrivateCheckpoint = Static<typeof PrivateCheckpointSchema>
export type OfficialDeckSeed = Static<typeof OfficialDeckSeedSchema>
export type PrivateLesson = Static<typeof PrivateLessonSchema>
export type PlannedLessonSlot = Static<typeof PlannedLessonSlotSchema>
export type CourseStage = Static<typeof CourseStageSchema>
export type PrivateSourceInventory = Static<typeof PrivateSourceInventorySchema>
export type CourseDocument = Static<typeof CourseDocumentSchema>
export type MediaManifest = Static<typeof MediaManifestSchema>
export type SourceManifest = Static<typeof SourceManifestSchema>
export type CourseContentAttestation = Static<typeof CourseContentAttestationSchema>
export type PrivateCourse = { id: string; version: number; title: string; completionLessonId: string; stages: CourseStage[]; lessons: PrivateLesson[]; checkpoints: PrivateCheckpoint[]; audio: Array<{ id: string; runtimePath: string }> }
export type CourseValidationReport = { courseId: string; lessonCount: number; checkpointCount: number; officialVocabularyCount: number; outOfLevelVocabularyCount: number; lessonAudioCount: number; introAudioCount: number; sourceAudioCount: number; runtimeAudioCount: number; sourceAggregateSha256: string; sourceVerificationSnapshotSha256: string }
