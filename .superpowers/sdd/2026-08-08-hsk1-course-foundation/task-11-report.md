# Task 11 report

Status: DONE

- RED: `npm.cmd test -w @hanzi/web -- LessonPage.test.ts course-components.test.ts` failed because `DialogueStep.vue` and `save-and-exit` did not exist.
- GREEN: focused web suite passes (3 files, 39 tests); shared contract (22), API presenter/service (3), content loader (10), web typecheck, and content validation pass.
- Safe fields: presenter converts only validated manifest `runtimePath` values to public `{ id, url }`; no source paths/hashes are exposed. Dialogue exposes versioned Hanzi/pinyin/Vietnamese lines; writing targets are explicit content fields.
- Audio: native audio only; 0.75/1 rates, transcript visibility, segment stop, error events, and stop/listener teardown on source, user, and unmount. Errors never complete a step.
- Save/exit loads progress then saves active step with its exact revision before navigation. Store-owned assessment submission completes the COURSE session exactly once; answer scoring remains server-side.
- Writing links use official deck UUID and a per-character query; unavailable stroke handling remains isolated in the existing Writing page.
- Workspace supports semantic horizontal/mobile step navigation, independent language toggles with language attributes, six vocabulary cards, and server-issued assessment UI.
- Files: course page/components; shared/content/API contracts and tests; Lesson 1 content. Pre-commit code diff hash: `9733f02388e89cf15299fa44beeb620ffb87743e`.
