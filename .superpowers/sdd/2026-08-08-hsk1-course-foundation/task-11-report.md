# Task 11 report

Status: DONE (review round 3 commit pending)

- RED: `npm.cmd test -w @hanzi/web -- LessonPage.test.ts course-components.test.ts` failed because `DialogueStep.vue` and `save-and-exit` did not exist.
- GREEN: focused web suite passes (3 files, 39 tests); shared contract (22), API presenter/service (3), content loader (10), web typecheck, and content validation pass.
- Safe fields: presenter converts only validated manifest `runtimePath` values to public `{ id, url }`; no source paths/hashes are exposed. Dialogue exposes versioned Hanzi/pinyin/Vietnamese lines; writing targets are explicit content fields.
- Audio: native audio only; 0.75/1 rates, transcript visibility, segment stop, error events, and stop/listener teardown on source, user, and unmount. Errors never complete a step.
- Save/exit loads progress then saves active step with its exact revision before navigation. Store-owned assessment submission completes the COURSE session exactly once; answer scoring remains server-side.
- Writing links use official deck UUID and a per-character query; unavailable stroke handling remains isolated in the existing Writing page.
- Workspace supports semantic horizontal/mobile step navigation, independent language toggles with language attributes, six vocabulary cards, and server-issued assessment UI.
- Files: course page/components; shared/content/API contracts and tests; Lesson 1 content. Pre-commit code diff hash: `9733f02388e89cf15299fa44beeb620ffb87743e`.
- Review RED/GREEN: added regressions failed for missing session start (1), abandon ownership (2), writing query target (1), and result outcome branches (4); focused web is now 54/54, shared 22/22, API 3/3, content 10/10, plus web typecheck.
- Review hardening: owned session starts once after context, completes before save-exit navigation, and abandons by expected ID; valid CJK query scopes writing queue; resume validates progress cursor; stale lesson/assessment results are cleared; audio identity callbacks are generation-guarded. Diff hash: `efaf58b77a763e425f9a6ac6f95691a739fd4ef1`.
- Review round 2 RED/GREEN: added expected-session ownership regression failed against the old completion signature; focused web is now 55/55, shared 22/22, content 10/10, and web typecheck passes. Completion/assessment now require expected session ID and generation, while page operations snapshot route/session identity and auth swaps reload a fresh route context.
- Review round 3 RED/GREEN: direct native-audio test initially caught stale deferred play behavior/assertion shape; focused web now passes 57/57 (LessonPage, course store, components, WritingPage), shared 22/22, content 10/10, and web typecheck. Save/submit suppress stale-route/context errors; direct audio coverage verifies no autoplay, rate options, transcript, segment reset, listener teardown, and stale-play disposal.
