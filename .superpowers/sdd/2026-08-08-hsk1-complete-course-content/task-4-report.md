# Task 4 report — HSK 1 Lessons 6–10

- Date: 2026-08-08
- Implementer/source reviewer: Codex
- Required starting HEAD: `c0b6b007c16bfe9439ea82f1f4ecc75b283f079d`
- Branch: `codex/hanzi-app`
- Required commit message: `content: add HSK1 lessons six through ten`

## Immutable source proof

The source corpus `E:\STUDY IN HOME\Quiz\Quiz\HSK1` was treated as read-only. The strict external-source validator passed both before production edits and after implementation:

- Inventory: 129 files = 5 PDF + 123 MP3 + 1 other file.
- Declared aggregate SHA-256 before/after: `e3c3e315cd688defe71c5f62a43cdd462fb92e3a79a6d97468875db5592a47ca`.
- Reproducible ordered 129-file snapshot SHA-256 before/after: `722f9808cd1fe1643c34e43ecdddbbdbbdf86824e27132f74dd5c8f62525ed55`.
- Strict post-change report: 10 lessons, 1 checkpoint, 92 source audio entries, 92 runtime audio entries.

No file in the external corpus was renamed, normalized, repaired, or written.

## Rendered source review

All required pages were rendered with Poppler at 120 dpi, assembled into legible review montages, and opened for direct visual inspection. OCR/ASR was used only as a draft aid.

| Lesson | Textbook printed pages | Textbook physical pages | Workbook | Writing | Answer/tapescript evidence |
|---|---:|---:|---:|---:|---|
| 6 | 52–59 | 50–57 | 39–46 | 12–13 | BH 2; BT 10–11 |
| 7 | 60–67 | 58–65 | 47–54 | 14–15 | BH 2; BT 12–13 |
| 8 | 68–75 | 66–73 | 55–62 | 16–17 | BH 3; BT 14–15 |
| 9 | 76–83 | 74–81 | 63–70 | 18–20 | BH 3; BT 16–17 |
| 10 | 84–92 | 82–90 | 71–78 | 21–22 | BH 3–4; BT 18–20 |
| Culture | 93 | 91 | — | — | visually reconciled with the L10 dialogue names |

The complete answer PDFs were rendered at the scoped ranges used in review: BH pages 1–6 and BT pages 9–22. Boundary pages were inspected so no lesson answer/tapescript section was truncated.

Canonical reconciliation results:

- L6 preserves `会/不会`, degree adverb `很`, and `怎么` before the verb.
- L7 preserves month/day/weekday order, noun-predicate dates, and serial verbs for destination plus purpose.
- L8 preserves `想`, `多少`, classifiers, and `元/块` money usage; direct source recheck confirmed `一个杯子`, not the rejected low-resolution draft `十个杯子`.
- L9 preserves predicate/prepositional uses of `在`, repeated official entries for `在/哪儿`, position words, and `呢`.
- L10 preserves existential `有`, `和`, `能`, and `请`. Culture content is limited to source-backed surname-before-given-name, common surnames 张/王/李/赵, compound surname examples 欧阳/上官/诸葛, and surname-plus-occupation forms such as 李老师/王医生.
- Source gaps: none. No required source page/audio was missing, corrupt, or contradictory. No unresolved source mismatch.

Per-lesson page, vocabulary, assessment, writing, ASR-correction, and two-source evidence is recorded in `lesson-06-review.md` through `lesson-10-review.md`.

## End-to-end audio audit

Every one of the exact 32 source MP3 files was fully decoded through its final frame and listened/reconciled in numeric order. Total audited duration: 4592.387 s.

| Source ID | Duration (s) | Source ID | Duration (s) |
|---|---:|---|---:|
| `hsk1-audio-course-06-01` | 40.465 | `hsk1-audio-course-06-02` | 32.086 |
| `hsk1-audio-course-06-03` | 37.545 | `hsk1-audio-course-06-04` | 53.028 |
| `hsk1-audio-workbook-06-01` | 532.558 | `hsk1-audio-workbook-06-02` | 200.986 |
| `hsk1-audio-course-07-01` | 47.289 | `hsk1-audio-course-07-02` | 31.487 |
| `hsk1-audio-course-07-03` | 33.559 | `hsk1-audio-course-07-04` | 56.490 |
| `hsk1-audio-workbook-07-01` | 529.998 | `hsk1-audio-workbook-07-02` | 209.006 |
| `hsk1-audio-course-08-01` | 43.058 | `hsk1-audio-course-08-02` | 32.491 |
| `hsk1-audio-course-08-03` | 34.408 | `hsk1-audio-course-08-04` | 59.605 |
| `hsk1-audio-workbook-08-01` | 507.925 | `hsk1-audio-workbook-08-02` | 199.471 |
| `hsk1-audio-course-09-01` | 53.068 | `hsk1-audio-course-09-02` | 37.630 |
| `hsk1-audio-course-09-03` | 21.840 | `hsk1-audio-course-09-04` | 57.778 |
| `hsk1-audio-workbook-09-01` | 514.351 | `hsk1-audio-workbook-09-02` | 207.229 |
| `hsk1-audio-course-10-01` | 48.300 | `hsk1-audio-course-10-02` | 42.038 |
| `hsk1-audio-course-10-03` | 30.394 | `hsk1-audio-course-10-04` | 20.010 |
| `hsk1-audio-course-10-05` | 53.551 | `hsk1-audio-course-10-06` | 52.015 |
| `hsk1-audio-workbook-10-01` | 503.301 | `hsk1-audio-workbook-10-02` | 269.427 |

Per-lesson totals: L6 896.668 s; L7 907.829 s; L8 876.958 s; L9 891.896 s; L10 1019.036 s. Draft ASR homophone/traditional-character errors were corrected only after comparison to rendered textbook/workbook/tapescript/answer pages. Examples include `詹嗎→怎么`, `捍遇→汉语`, `言/快→钱/块`, repeated `小猫在哪儿→小猫在那儿`, `一生→医生`, and `合/理/细棚→和/里/谢朋`.

## TDD evidence

Semantic RED was captured before production/content/media edits:

- Node 24 loader: 2 failed, 32 passed. Failures proved course version 3 and exact Lessons 6–10/order were missing; the added assertions also cover 10 version-1 lessons, six-step structure, two-syllable tone practice, writing targets, official ID formulas, 32 new tracks, 91 lesson tracks plus intro = 92, and unique runtime paths.
- Node 24 focused sync: 1 failed, 6 passed with `track configuration is not registered for HSK lesson 6`. Tests also require exact sorted L6–10 destinations and source hashes, reject L11, and reject mixed registered/unregistered plans before any copy.

GREEN evidence:

- Focused sync: 1 test file, 7/7 passed.
- Focused/full loader: 1 test file, 34/34 passed.
- Course validator and strict external-source validator: both passed with 10 lessons, 1 unchanged checkpoint, and 92/92 audio.
- Privacy projection integration test: 1 file, 4/4 passed against the isolated test-designated PostgreSQL database. An initial diagnostic attempt stopped before collection because `TEST_DATABASE_URL` was absent; the documented isolated `db-test` service was then started, migrated, tested, and removed with its project network.
- API Node 24 typecheck: passed.
- Web Node 24 typecheck: passed.
- Lint: passed with zero warnings.
- Root build: passed, including strict content validation, package builds, generated local Hanzi data, and Vite production build.
- `git diff --check`: passed.

## Media inventory and copy proof

- Runtime before: 60 files / 60 MP3 / 85,784,802 bytes.
- Runtime after: 92 files / 92 MP3 / 159,290,412 bytes.
- Added: exactly 32 MP3 / 73,505,610 bytes = 22 course + 10 workbook.
- Lesson audio total after: 91; intro: 1; runtime/source manifest total: 92.
- Selected-source mapping SHA-256 before: `6806bbb19978ceb0319c8ec6ae0fe0c7136538fe9bd52bff93ebee7d8fea46f4`.
- Selected-source mapping SHA-256 after: `c146645c1aabd22b411e7586fa3c7283b6180044c049b2e215c327141d1a007e`.

Every copied destination SHA-256 matched its original source SHA-256:

```text
course-06-01 cc0a60056cecbb6e27a74a41aea45e640e9615a59a8e1dfc171b1fc8d0728df3
course-06-02 0f0dbde63ca767826af55db722c111eb15e80c3203f6720c55d29782029c9035
course-06-03 c06c7679be68d747466330462837fc0d28e9239c4276a6eca267425463c678c7
course-06-04 b139894c3a48073d484a8a58ecd580d406f9860fb28bb068fee892c3427ea7f8
workbook-06-01 91ae6b7e715833893a1709552c034f20841e6fdaf7992c7ad4b70ffd8a5980af
workbook-06-02 c37f6747474245d5a9ca3cb84ed1061d2688af99d5bfecbccd313532ae469b60
course-07-01 f6d0f5aecde6aee03ec28cf2fe7dd57a47913f3d8901c672f1e4fe39978930f7
course-07-02 c780f4a16fa515a6dca9d00c4701aa2c777bc1a799b1a0e30ad3e13614d5a438
course-07-03 f642e152b4332d78f9404b1ce14c5e7907ceeb38ba53e564f3fae6a59a8f7f32
course-07-04 c4ff1965d4682461a82287a5efd8fec9156b3480ed63b8f73a511e2557d97bff
workbook-07-01 96cdaa522fd07e8f302706014d89b70570947c6a1a1e1a8bb7b985ccb3f1b1f7
workbook-07-02 c0b0768651047513a11f60f1f8c5264fe2eeba9488bdcf353a0086ef499e40e1
course-08-01 4340660d4f623c441e2b53cbd1a6e84860899006813acf56940b0fa9a3a2ee9d
course-08-02 f3c557de3f81d28604f8038fc77d2d346ed4cddfa1c15da1294c9058d8e7fbc2
course-08-03 05f078822c6e5d5a592cb162304c1e5cd65f9edcad8b032f511054f53c7a51db
course-08-04 53480a3cf41bccf5f09169db2359a7d406d6d10f953d83698d5bf59d0a0014cc
workbook-08-01 5263722f335194e34d41b20dd75012ab378a80bfd7f931201fdeaa28126c89a0
workbook-08-02 e7830a35cf78c2e1ee960fdf4249c3e6617f6fedf3fc8a12663b3ad840f110ec
course-09-01 15e5bc64467a962c8db2b978cd69d6917c93a2991a4f86c13a41461992f50971
course-09-02 f8faa12bc2e4f8c5fbc8c7916257fd151c9b0b10d1d5d36ba5289a316304a565
course-09-03 67a80f77add9caa4ec73f37d13852377d13c6f08f77e66c228026d7eb468d4b4
course-09-04 f4574ed676b3d061c9e63a51429901de7d7898f8bb68f149324674fec67a9f5c
workbook-09-01 98cc24d07ac47add115dcd1978ba0ce30021189f558f06d8aec62abcf109700c
workbook-09-02 c1e82df2dfe5b2d278b91c583a35ac02f786591e892eeeecdad8ac323d93fd60
course-10-01 3a5f23feb0f03167810f31573775502801660875d767eb00c458c1c0e3eebab3
course-10-02 0b38cee777a87358265efa01005f18e759b10f6c26c5a088c45e822537cc7fb4
course-10-03 ddfd3a2e90156551bdfc1e1d94432d7d1a6db7d48d2f993af47b14ff20ba44ae
course-10-04 5bf92b458d8be6c5f45cc104c70661f1ffa4fcdc6e4d7477ffff45e291d8e597
course-10-05 ccd605740af73e62aaba015920dd085b466b3dd06bb79b7101efd03bc3b07b7a
course-10-06 c4ee5d11f7157468ef4feb1decb17ab930fee4728da269373fe9de7b63dc67c8
workbook-10-01 d82e8b1e83a7f4e9bd46b92cbae651053e40053c353510d1c641e4578b573262
workbook-10-02 c1eb093fc8fd57d370fa7fa7380875837a135f1602309eb176ec6b480cfc8829
```

The sync CLI registered only Lessons 6–10. Focused tests prove Lesson 11 and mixed Lesson 1/11 requests fail during plan construction before destination creation or copy.

## Scope and cleanup proof

- Checkpoint 1 SHA-256 before/after: `66c7ade622ae7e826cfc515e8d77d9bd69286a5a921582491a9379518d55aebc`.
- No Prisma seed/schema/migration, frontend behavior, checkpoint question/route/schema, Docker definition, E2E infrastructure, or user data file was changed.
- 155 temporary render/montage directory entries were removed after visual review. The temporary tree no longer exists.
- No `.sync-*`, temporary audio, OCR, ASR transcript, rendered page, or analysis artifact remains.
- The isolated `hanzi-integration` DB container/network were removed after the privacy test.

## Commit and independent review

The verified implementation was committed with the exact message `content: add HSK1 lessons six through ten` as `9e50c0984dd42032533d2e656f6b1b867f456e83`. An independent Codex reviewer read the complete brief, this report, and the full base-to-commit diff on 2026-08-08. The initial verdict contained no Critical or Minor findings and two Important findings:

1. The semantic suite did not lock exact L6–10 writing arrays, lesson-specific pronunciation progression, grammar markers, or L10 culture facts.
2. This report still had future-tense commit/review placeholders.

The first finding was verified, not accepted on assertion alone. Four schema-valid controlled mutations were applied together: remove L6 writing target `读`, change L8's tone-3 progression to tone 1, remove L9 `在/哪儿/呢` grammar, and remove L10 culture. The old suite remained GREEN at 34/34, proving the coverage gap. Exact semantic assertions were then added and produced RED in sequence as each earlier mutation was restored:

- Missing L6 `读`: 1 failed / 33 passed at the exact writing-array assertion.
- Wrong L8 tone-3 progression: 1 failed / 33 passed at the exact pronunciation-progression assertion.
- Missing L9 `在/哪儿/呢`: 1 failed / 33 passed at the grammar-marker assertion.
- Missing L10 culture: 1 failed / 33 passed at the culture-fact assertion.

Restoring the original L10 text showed a real small omission: the review evidence recorded common surnames `张、王、李、赵`, but the public culture paragraph did not yet include them. The rendered culture page was rechecked against the existing review record, and one source-backed sentence listing those four surnames was added. No other production content or media changed.

Fix scope:

- `packages/course-content/test/loader.test.ts`: exact writing-target arrays, first lesson-specific two-syllable/tone prompt, grammar progression, and L10 name-culture contracts.
- `content/courses/hsk1/lessons/10-wo-neng-zuo-zher-ma.json`: source-backed common-surname sentence only.
- This report: commit, review, RED/GREEN, fix, and scoped re-review evidence.

Post-fix GREEN verification:

- Focused/full loader: 34/34 passed.
- Focused sync: 7/7 passed.
- Strict external-source validation: 10 lessons, 1 checkpoint, 92 source and 92 runtime audio; aggregate and snapshot hashes unchanged.
- Privacy projection integration: 4/4 passed on the isolated test database, which was removed afterward.
- API/web typechecks: passed.
- Lint: passed with zero warnings.
- Root build: passed.
- `git diff --check`: passed.

The same independent reviewer performed a scoped read-only re-review of the two technical fix files. Scoped verdict: no Critical, Important, or Minor findings; prior semantic-coverage Important resolved; code/content ready after this report-only completion. The final amended commit retains the exact required message; its resulting SHA is reported in the final handoff because a commit cannot embed its own SHA without changing it.
