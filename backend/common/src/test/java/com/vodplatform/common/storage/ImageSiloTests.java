package com.vodplatform.common.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.minio.MakeBucketArgs;
import io.minio.MinioClient;
import io.minio.PutObjectArgs;
import java.io.ByteArrayInputStream;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;

/** Private synthetic 192x288 WebP from the two-colour canvas in shell.spec.ts. No application credentials. */
@EnabledIfEnvironmentVariable(named = "VOD_TEST_IMAGE_SILO", matches = "true")
class ImageSiloTests {
    private static final String IMAGE =
            "pgsty/silo@sha256:c20d112390b9a9ce8c11b8af95ad35bcaa62f4759663c09c936cd8d2b511f329";

    @Test
    void realSignedGetAndBoundedVerification() throws Exception {
        String key = "titles/" + UUID.randomUUID() + "/poster/" + UUID.randomUUID() + "/p192.webp";
        String secret = UUID.randomUUID().toString();
        String user = "fixture";
        String bucket = "vod-thumbnails";
        try (var server = new GenericContainer<>(DockerImageName.parse(IMAGE))
                .withEnv("MINIO_ROOT_USER", user).withEnv("MINIO_ROOT_PASSWORD", secret)
                .withEnv("MINIO_BROWSER", "off").withCommand("server", "/data")
                .withExposedPorts(9000).waitingFor(Wait.forHttp("/minio/health/live"))) {
            server.start();
            String endpoint = "http://" + server.getHost() + ":" + server.getMappedPort(9000);
            byte[] bytes;
            try (var input = getClass().getResourceAsStream("/p11/poster.webp")) {
                bytes = input.readAllBytes();
            }
            try (var admin = MinioClient.builder().endpoint(endpoint).credentials(user, secret)
                    .region("us-east-1").build()) {
                admin.makeBucket(MakeBucketArgs.builder().bucket(bucket).build());
                admin.putObject(PutObjectArgs.builder().bucket(bucket).object(key).contentType("image/webp")
                        .stream(new ByteArrayInputStream(bytes), (long) bytes.length, -1L).build());
            }
            var reads = new ImageReads(new StorageProperties(endpoint, user, secret, 2000, 2000, 2000, "vod-hls"),
                    bucket);
            var logger = (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(ImageReads.class);
            var previous = logger.getLevel();
            logger.setLevel(ch.qos.logback.classic.Level.DEBUG);
            try {
                String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
                var file = new ImageReads.Manifest(key, bytes.length, hash);
                var burst = new java.util.ArrayList<java.util.concurrent.CompletableFuture<byte[]>>();
                for (int tab = 0; tab < 5; tab++) {
                    for (int slot = 0; slot < 4; slot++) burst.add(reads.fetch(file));
                }
                for (var result : burst) assertThat(result.get(6, TimeUnit.SECONDS)).isEqualTo(bytes);
                // The pinned Silo closes idle connections after about 30 s. The very first reads
                // after a pause must succeed without retrying a failed signed GET.
                TimeUnit.SECONDS.sleep(36);
                for (int slot = 0; slot < 4; slot++) {
                    assertThat(reads.fetch(file).get(6, TimeUnit.SECONDS)).isEqualTo(bytes);
                }
                assertThat(reads.fetch(new ImageReads.Manifest(key + ".missing", 1, hash))
                        .get(6, TimeUnit.SECONDS)).isNull();
                for (var invalid : java.util.List.of(new ImageReads.Manifest(key, bytes.length, "0".repeat(64)),
                        new ImageReads.Manifest(key, bytes.length - 1, hash),
                        new ImageReads.Manifest(key, bytes.length + 1, hash))) {
                    assertThatThrownBy(() -> reads.fetch(invalid).get(6, TimeUnit.SECONDS))
                            .isInstanceOf(ExecutionException.class);
                }
            } finally {
                logger.setLevel(previous);
                reads.close();
            }
        }
    }
}
