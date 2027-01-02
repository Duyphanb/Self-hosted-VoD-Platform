# Sprint 9D · Markers and chapters

The [editor contract](../architecture/adr/ADR-019.md#d6-sprint-9-markers-and-chapters) follows S5.
Keep #377 and #378 in order in the same PR. Use synthetic uploads and disposable projects.

## Admin and worker checkpoint (#377)

- Run `mvn -f backend/pom.xml -pl common -am -Dtest=ActivationIntegrationTests,MarkerTimesTest,VietsubIntegrationTests -Dsurefire.failIfNoSpecifiedTests=false test`
  with PostgreSQL Testcontainers. Check both bindings, current admin session, no-store, draft and
  confirmed revisions, competing edit and activation in both orders, double confirmation on an
  active title, rollback after carry and SAME and NEW with stale carry under an explicit empty OWN.
- Run `python deploy/tests/activation-migration-smoke.py` with Docker for the
  [cutover](../deployment/README.md#marker-and-chapter-cutover-v38). Check V37 restore, zero seeded
  sets, clean and upgraded V38, disabled guard rejection, runtime roles and a separate V38 restore.
- Run `python deploy/tests/worker-dependency-smoke.py --project s5w7-markers-01` with a fresh name.
  Verify a wrong chapter job rolls back the READY pair. The retry owns the result, including
  an optional timeout, even after a late finish. Run a fresh project with `--before-p24a`
  for the historical READY contract. That fixture has no chapter column.
- On Linux run `mvn -f worker/pom.xml -pl queue -am -Dtest=ChapterDataTests,ChapterStageTests,MediaSandboxTests,SandboxExchangeTests,WorkerPipelineProcessorTests -Dsurefire.failIfNoSpecifiedTests=false test`.
  Check rational times, malformed replies, 200 and 201 chapters, timeout, cancellation and restart.
- From `frontend`, use `npm test -- src/features/movies/markers src/features/movies/release`
  and the hosted shell and Chrome smoke workflows. Check keyboard entry, composition,
  zoom, forced colors, axe, narrow and wide views and preservation of unsaved work.
  Use authenticated HLS for the frame test. Compare the captured time to the presented frame
  after a seek, save, reread and discard. Count only one Preview open.

## Fixture observations

Use six synthetic chapter starts at 0, 3000, 6000, 10000, 15000 and 20000 ms with unique Unicode
labels. Compare every point and label against the source and the verified EXTINF sum. Check that
Preview requires authentication and retrieve the first, middle and last media segments. The READY
attempt and job must match the database result. No candidate may automatically create a draft.

| Local disposable stack input | Observed outcome |
| --- | --- |
| MP4 with front and tail metadata, and variable frame rate | Six unchanged points for each input |
| MP4 of 2,146,384,535 bytes, tail moov at 2,146,351,062, multipart body 2,146,384,676 bytes | Six unchanged points within the 2048 MiB envelope |
| MKV with PGS, SubRip and ASS, first video packet at 21 ms | Six points starting at zero. PGS preserved privately, both text streams reported as dropped |
| No chapters, invalid label and late origin | NONE, INVALID and UNMAPPED respectively. All three reached READY |
| Same timing source without the sandbox overlay | UNAVAILABLE. Manual save and confirmation worked with no publication, QA or viewer progress |

One earlier cold exchange timed out. Without terminal evidence the fence kept later dispatches
unavailable. The supervisor now loads the bounded parser before advertising readiness and the worker
reserves 650 ms of the existing five seconds for cancellation. The four small boundary cases passed
on a fresh stack after this change. The near-limit upload was measured before this startup adjustment.
A separate bounded demux on that input produced 8,277 bytes in 394 ms. Throughput varies by host.
The text inventory contains no extracted subtitle payloads. Adoption and source storage belong to 9.11.
