# Protected viewer images (8.19)

Use a disposable Docker daemon or isolated test project. Keep existing media and volumes untouched.
Use JDK 21 and the project Node toolchain. No new dependency is required.

- Run `python deploy/tests/schema-snapshot.py` and `python deploy/tests/image-migration-smoke.py`.
  The latter upgrades 100 titles and tests the runtime roles and replacement attempt.
- Run `python deploy/tests/nginx-edge-smoke.py`. The image branches verify transport and local edge errors with a stub.
  The existing storage-runtime-smoke audit adds private image probes to its isolated Silo project.
- With `VOD_TEST_IMAGE_SILO=true`, run
  `mvn -f backend/pom.xml -pl common -am test -Dtest=ImageReadsTests,ImageServingIntegrationTests,ImageSiloTests -Dsurefire.failIfNoSpecifiedTests=false`.
  The read test stalls both the physical call and the body reader through cancellation. A servlet error signal
  triggers immediate cancellation. A TCP reset during a silent read may first become observable at the caller
  deadline on Tomcat. The socket test records elapsed time and does not prove early reset detection.
  The opt-in adapter test owns an isolated Silo instance. Its synthetic 192 by 288 WebP was drawn using the
  two rectangles in the P11 Playwright test. The IAM probe uses separate scoped identities.
- In frontend run `npm test -- boundedRead imageCache moviesApi seriesApi` and
  `npm run test:e2e -- --project=chromium -g P11`. Run P20b separately for the placeholder baseline.
  Include `player.spec.ts` for hls.js regression under the same image-only policy as Nginx.
  The browser uses controlled responses. It checks real WebP decoding, box geometry, pagehide, pageshow,
  grant-only reuse, missed marker notifications and URL revocation.
- The [Newman collection](postman/vod-platform-sprint-8-images.postman_collection.json) creates a disposable viewer.
  Set `VOD_TEST_IMAGE_NEWMAN=true` and include `ImageNewmanTests` in the Maven selector to run automatically.
  For manual tests set baseUrl to a disposable local base and origin to its allowed browser origin. Run only on isolated data.

Admin reads and upload remain future slices. Never use a bearer URL or record response bytes,
storage keys, session markers or credentials in diagnostics.

## Post-encode integrity and variants (8.20 and 8.32)

- Run the worker unit suite with JDK 21 and deploy/tests/worker-ffmpeg-tests.sh on an isolated Docker daemon.
  PostEncodeFfmpegTests covers packet loss, a decodable VFR cut, black openings and the recheck.
  WorkerPipelineProcessorTests also has a tagged pipeline case for corruption outside the six targets.
- Run image-migration-smoke.py for the V19 to V21 upgrade, attempt and privilege denials, deleted UUID,
  atomic publication and isolated DB restore. P12_RESTORE_WEBP optionally identifies a generated local w320
  fixture for the inventory. The default is a byte-length and digest fixture, not an image decoder test.
- Use fresh projects for service-identity-smoke.py, storage-runtime-smoke.py and worker-orchestration-smoke.py.
  Follow their project guards and teardown requirements. Reconcile the stored WebP hashes after a lost READY
  response. Rehearse the [offline restore](../deployment/README.md#worker-frames-820-and-832) independently.
- T1-v1 uses the first eligible 10/20/35/50/65/80 percent presentation. Reject at least 95 percent black
  (full-range luma up to 16) or white (245 or above) before padding. Use the pinned decoder and retained HLS
  for reproduction. Keep T1 pending blinded D4 evidence. The D2 quality trials and D6 browser, media and
  cost gates remain distinct from a successful worker build.
