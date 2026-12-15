package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;

import com.vodplatform.common.support.BearerSessionFixture;
import com.vodplatform.common.support.PostgresTestDatabase;
import com.vodplatform.shared.web.RequestIds;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.UUID;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "auth.tokens.secret=test-only-secret-with-at-least-32-bytes")
@Import(RequestCorrelationIntegrationTests.Endpoints.class)
@ExtendWith(OutputCaptureExtension.class)
class RequestCorrelationIntegrationTests implements PostgresTestDatabase {
    private static final String SENTINEL = "private-139-" + UUID.randomUUID();
    private final HttpClient client = HttpClient.newHttpClient();
    @LocalServerPort int port;
    @Autowired ObjectMapper mapper;
    @RegisterExtension final BearerSessionFixture sessions = new BearerSessionFixture();

    @TestConfiguration(proxyBeanMethods = false)
    static class Endpoints {
        @Bean
        Probe correlationProbe() {
            return new Probe();
        }
    }

    @RestController
    static class Probe {
        @GetMapping("/api/v1/me/correlation/async")
        Callable<String> async() {
            return () -> MDC.get("requestId");
        }

        @GetMapping("/api/v1/me/correlation/failure")
        void fail() {
            throw new IllegalStateException(SENTINEL);
        }

        @GetMapping("/api/v1/me/correlation/io")
        void ioFailure() throws IOException {
            throw new IOException(SENTINEL, new IllegalStateException(SENTINEL));
        }

        @GetMapping(value = "/api/v1/health", headers = "X-Test-Container-Error=true")
        void sendError(HttpServletResponse response) throws IOException {
            response.sendError(400);
        }
    }

    private HttpRequest.Builder request(String path, String id) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
                .header("Accept", "application/json").header("Cookie", "fixture=" + SENTINEL)
                .header(RequestIds.HEADER, id);
    }

    private HttpResponse<String> send(HttpRequest.Builder builder, int status) throws Exception {
        var response = client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).isEqualTo(status);
        assertThat(response.headers().allValues(RequestIds.HEADER)).hasSize(1);
        return response;
    }

    private void rejected(HttpRequest.Builder builder, int status, CapturedOutput output) throws Exception {
        var response = send(builder, status);
        var id = response.headers().firstValue(RequestIds.HEADER).orElseThrow();
        assertThat(mapper.readTree(response.body()).path("requestId").asString()).isEqualTo(id);
        assertThat(output.getAll().lines().anyMatch(line -> line.contains("[requestId=" + id + "]")
                && line.contains("status=" + status))).isTrue();
    }

    @Test
    void validationSecurityAndContainerErrorsAgreeWithoutSensitiveValues(CapturedOutput output) throws Exception {
        String auth = "Bearer " + sessions.token("ROLE_USER");
        rejected(request("/api/v1/titles", "auth.id").header("Authorization", "Bearer " + SENTINEL), 401, output);
        rejected(request("/api/v1/admin/titles", "forbidden.id").header("Authorization", auth), 403, output);
        rejected(request("/api/v1/titles?page=" + SENTINEL, "validation.id").header("Authorization", auth),
                400, output);
        rejected(request("/api/v1/health", "container.id").header("X-Test-Container-Error", "true"), 400, output);
        rejected(request("/api/v1/me/correlation/io", "io.id").header("Authorization", auth), 500, output);
        rejected(request("/api/v1/me/correlation/failure", "failure.id").header("Authorization", auth), 500, output);
        assertThat(output.getAll().contains(SENTINEL) || output.getAll().contains(auth)).isFalse();
    }

    @Test
    void asyncWorkAndEarlyRejectionsUseOneId(CapturedOutput output) throws Exception {
        String auth = "Bearer " + sessions.token("ROLE_USER");
        var async = send(request("/api/v1/me/correlation/async", "async.id").header("Authorization", auth), 200);
        assertThat(async.body()).contains("async.id");
        rejected(request("/api/v1/titles", "multipart.id").header("Content-Type", "multipart/form-data"), 400, output);
        var cors = send(request("/api/v1/titles", "cors.id").header("Origin", "https://other.example")
                .header("Access-Control-Request-Method", "GET").method("OPTIONS", HttpRequest.BodyPublishers.noBody()),
                403);
        assertThat(cors.headers().firstValue(RequestIds.HEADER)).contains("cors.id");
        rejected(request("/error", "external.id"), 401, output);
        var unsafe = send(request("/api/v1/health", "invalid " + SENTINEL), 200);
        assertThat(unsafe.headers().firstValue(RequestIds.HEADER).orElseThrow()).matches("[a-f0-9-]{36}");
        assertThat(output.getAll().contains(SENTINEL) || output.getAll().contains(auth)).isFalse();
    }
}
