# Sprint 9B verification

[PR #395](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/395) groups the four
[planning IDs](../requirements/SPRINT-9.md). See [ADR-010](../architecture/adr/ADR-010.md) D29–D36
and the [cutover procedure](../deployment/README.md) before changing a running installation.
Use disposable projects and synthetic data. The pull request records the tested revisions, CI and review.

## Evidence by behavior

| Cases | Exercise | Evidence to check |
| --- | --- | --- |
| A01–03, A07 | Create or leave a draft, follow its returned ID, lose a save response, switch accounts | `AdminMovieFormPage.test.tsx` checks form errors, draft safety, routing and retained filters. |
| A04–06 | Distinguish parts, planned and created episodes, review labels and the 200-row cap | `AdminContentPages.test.tsx`, `bulkEpisodePreview.test.ts` and the Studio shell fixtures exercise these paths. |
| A08–09 | Replace a draft video, protect publication and recheck the winner | Check upload transactions, Vietsub integration and the real playback smoke. |
| A10–16 | List asset history, filter, retry and race an upload or another retry | Run `VideoAssetAdminIntegrationTests` and `UploadTransactionTests` with PostgreSQL. Check the stored RAW reference and number of new jobs. |
| A17–22 | Dispatch, rank across pages, hold, pause and overlap gates | Check relay tests, PostgreSQL rank and clock assertions, worker dependency tests and the simulation below. |
| A23–26 | Cancel, lose a heartbeat or commit reply, restart, deliver late | `worker-orchestration-smoke.py` runs real RabbitMQ, PostgreSQL, Silo and FFmpeg. Inspect acknowledgement, paired terminal status, private output and reservation cleanup. |
| A27 | Drain an old delivery and interrupt a migration | Use the isolated rehearsal below. |
| A28–33 | Inspect queue context and server rank, act across tabs, retry a subset, lose a response | See `shell.spec.ts`, `batchUpload.test.ts` and the administrator API integration suite. |
| A34–38 | Confirm a numbering basis, isolate ambiguous pairs and detect changed targets | Check the pairing and coordinator tests, including separate parts of 13, 10 and 12 episodes. VideoUploadApiIntegrationTests changes a reviewed target before admission and during storage, checking the 409 and RAW compensation. |
| A39 | Exercise the multipart boundary | Verify actual request length, HTTP status, stored object size and job count. |
| A40–44 | Send 35 files sequentially, stop, navigate, reload and handle server or network failures | Shell fixtures check the browser and the coordinator tests check classified errors and unsent files. |
| A45, A48 | Recover from a storage failure through manual retry, review and publish | `chrome-playback-smoke.py` checks two attempts on one asset and real authenticated HLS playback. |
| A46–47 | Check reflow, focus, Vietnamese input and account isolation | Playwright shell fixtures in Chromium and Firefox exercise 320, 390, 768, 1024 and 1440 CSS pixels, enlarged text, keyboard navigation and sign-out in another tab. |
| A49 | Check the entire change against main | Compare immutable migrations, OpenAPI references, role tests, CI results and independent review on the final diff. |

Run the backend common reactor and worker Maven `verify`, frontend `npm run lint`, `npm run build`,
Vitest and `npm run test:e2e`. The Python smoke drivers live under `deploy/tests/`. Use a distinct
project name for every run. Frontend route fixtures use simulated API responses. The PostgreSQL suites
and Chrome smoke cover the server and storage separately.

## Eligible time simulation

On disposable PostgreSQL 16.15, populate 35 waiting pairs with 12 LOW, 12 NORMAL and 11 HIGH.
Use the production `encoding_waiting` view with a 1,800-second interval. Simulate 180 selections,
advancing all eligible waits by 30 seconds per selection and replacing each winner with a younger HIGH.
Count the selected jobs by their original tier. All 35 initial jobs were selected.

| Original priority | Selections | Eligible seconds p50 | p95 | Maximum | Jobs promoted | Steps |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| LOW | 12 | 3765 | 3913.5 | 3930 | 12 | 24 |
| NORMAL | 12 | 1965 | 2113.5 | 2130 | 12 | 12 |
| HIGH | 156 | 690 | 1050 | 1050 | 0 | 0 |

These are simulated wait times. Encoding duration and deployment capacity require separate measurements.

## Isolated rehearsal

1. Start V30 at the base of the PR. Stop its consumer and accept a synthetic clip. Require a confirmed
   outbox row and a waiting broker message. Resume the old consumer, require one READY attempt and record QA.
2. Close ingress. Check admissions, reservations, multipart work, broker ready and unacknowledged counts
   and dead letters before changing binaries. Stop the old services. Compare a separate database restore
   and SHA-256 manifests of the original, saved and restored RAW, HLS and thumbnail objects.
3. Apply V31 through V33 with writers stopped. Compare the asset, attempt, QA and frame data and object manifests.
   Exercise rejected standalone FAILED writes as the worker and recheck authorization on a retried PUT.
   Hold the gate across a promotion at dispatch and claim. Check heartbeat cessation on refused cancellation.
   Separately test refusal with queued work, rollback inside the DDL transaction and isolated database
   restore on each side of the change. After new writes, keep a compatible reader if old code cannot
   represent the new state. Never roll a running system back over accepted work.
4. On a fresh 9B stack, pause dispatch and send requests through Nginx. A 2,000,000,000-byte body plus
   164 bytes of multipart framing and a 2,147,483,647-byte total request both returned 202 with exact
   object sizes. A declared 2,048 MiB file plus framing and requests over the 2,048 MiB boundary
   returned 413 before body transmission. Framing varies with the client.
