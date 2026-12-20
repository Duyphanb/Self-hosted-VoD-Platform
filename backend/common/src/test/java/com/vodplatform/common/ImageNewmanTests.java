package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;

import com.vodplatform.common.support.PostgresTestDatabase;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "server.address=127.0.0.1", "security.cors.allowed-origins=http://localhost",
        "auth.tokens.secret=test-only-secret-with-at-least-32-bytes",
        "auth.tokens.access-token-ttl=15m", "auth.tokens.refresh-token-ttl=7d"})
@EnabledIfEnvironmentVariable(named = "VOD_TEST_IMAGE_NEWMAN", matches = "true")
class ImageNewmanTests implements PostgresTestDatabase {
    @LocalServerPort int port;
    @org.springframework.beans.factory.annotation.Autowired org.springframework.jdbc.core.JdbcTemplate jdbc;

    @Test
    void runAgainstDisposableHttpServer() throws Exception {
        var root = Path.of("../..").toAbsolutePath().normalize();
        String owner = java.util.UUID.randomUUID().toString();
        var runner = new ProcessBuilder("python", "deploy/tests/newman-safe.py",
                "docs/testing/postman/vod-platform-sprint-8-images.postman_collection.json",
                "--env-var", "fixtureOwner=" + owner,
                "--env-var", "baseUrl=http://127.0.0.1:" + port, "--env-var", "origin=http://localhost")
                .directory(root.toFile()).inheritIO().start();
        try {
            assertThat(runner.waitFor(250, TimeUnit.SECONDS)).isTrue();
            assertThat(runner.exitValue()).isZero();
        } finally {
            jdbc.update("DELETE FROM users WHERE email=?", "image-" + owner + "@example.com");
        }
    }
}
