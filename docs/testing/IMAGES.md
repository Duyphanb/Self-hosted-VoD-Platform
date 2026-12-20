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

Admin reads, worker generation and upload remain future slices. Never use a bearer URL or record response bytes,
storage keys, session markers or credentials in diagnostics.
