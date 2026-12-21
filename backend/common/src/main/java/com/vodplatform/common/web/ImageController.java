package com.vodplatform.common.web;

import com.vodplatform.auth.security.AccessTokenAuthenticationConverter.ImageProof;
import com.vodplatform.auth.security.AuthStateUnavailableException;
import com.vodplatform.common.storage.ImageReads;
import com.vodplatform.common.storage.ImageReads.Manifest;
import com.vodplatform.shared.error.ApiErrorFactory;
import com.vodplatform.shared.web.RequestIds;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.AuthenticationException;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.context.request.async.DeferredResult;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectMapper;

@RestController
public class ImageController {
    private static final Logger LOG = LoggerFactory.getLogger(ImageController.class);
    private static final Map<String, Integer> CAPS = Map.of("p192", 36, "p384", 80, "p576", 144,
            "w320", 40, "w640", 100, "w960", 180, "w1440", 300, "w1920", 450);
    private enum Scope {
        VIEWER("viewer_image_variants"), ADMIN("admin_image_variants");

        private final String view;

        Scope(String view) {
            this.view = view;
        }
    }

    private final ExecutorService completions = Executors.newVirtualThreadPerTaskExecutor();
    private final ScheduledThreadPoolExecutor deadlines = new ScheduledThreadPoolExecutor(1,
            Thread.ofPlatform().daemon().name("image-caller").factory());
    private final JdbcClient jdbc;
    private final ImageReads reads;
    private final ApiErrorFactory errors;
    private final ObjectMapper mapper;

    public ImageController(JdbcClient jdbc, ImageReads reads, ApiErrorFactory errors, ObjectMapper mapper) {
        deadlines.setRemoveOnCancelPolicy(true);
        this.jdbc = jdbc;
        this.reads = reads;
        this.errors = errors;
        this.mapper = mapper;
    }

    @jakarta.annotation.PreDestroy
    void stop() {
        deadlines.shutdownNow();
        completions.shutdownNow();
    }

    public record Grant(String ownerType, String ownerId, String kind, String version) {
        boolean valid() {
            return canonical(ownerId) && canonical(version) && (
                    ("title".equals(ownerType) && ("poster".equals(kind) || "backdrop".equals(kind)))
                    || ("episode".equals(ownerType) && "frame".equals(kind)));
        }

        private static boolean canonical(String value) {
            try {
                return value != null && UUID.fromString(value).toString().equals(value);
            } catch (IllegalArgumentException invalid) {
                return false;
            }
        }
    }

    @RequestMapping("/api/v1/images/grants")
    public ResponseEntity<?> grants(HttpServletRequest request) throws IOException {
        return grants(request, Scope.VIEWER);
    }

    @RequestMapping("/api/v1/admin/images/grants")
    public ResponseEntity<?> adminGrants(HttpServletRequest request) throws IOException {
        return grants(request, Scope.ADMIN);
    }

    private ResponseEntity<?> grants(HttpServletRequest request, Scope scope) throws IOException {
        if (!request.getMethod().equals("POST")) return method("POST");
        if (request.getContentLengthLong() > 16384) return oversized();
        Grant[] items;
        try {
            if (!MediaType.APPLICATION_JSON.includes(MediaType.parseMediaType(request.getContentType()))) {
                return malformed();
            }
            byte[] bytes = request.getInputStream().readNBytes(16385);
            if (bytes.length > 16384) return oversized();
            items = mapper.readerFor(Grant[].class)
                    .with(tools.jackson.core.StreamReadFeature.STRICT_DUPLICATE_DETECTION)
                    .with(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                    .with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readValue(bytes);
            if (items == null || items.length < 1 || items.length > 64) return malformed();
        } catch (RuntimeException invalid) {
            return malformed();
        }
        var distinct = new HashSet<Grant>();
        var params = new ArrayList<Object>();
        var tuples = new ArrayList<String>();
        for (var item : items) {
            if (item == null || !item.valid() || !distinct.add(item)) return malformed();
            if (scope == Scope.ADMIN && !item.ownerType().equals("title")) return malformed();
            tuples.add("(?, ?, ?)");
            params.add(UUID.fromString(item.ownerId()));
            params.add(item.kind());
            params.add(UUID.fromString(item.version()));
        }
        try {
            var found = jdbc.sql("""
                    SELECT DISTINCT owner_id, kind, version FROM %s
                    WHERE (owner_id, kind, version) IN (
                    """.formatted(scope.view) + String.join(",", tuples) + ")").params(params).query((row, index) ->
                    new Grant("frame".equals(row.getString(2)) ? "episode" : "title",
                            row.getString(1), row.getString(2), row.getString(3))).set();
            return ResponseEntity.ok(java.util.Arrays.stream(items).map(found::contains).toList());
        } catch (RuntimeException failure) {
            return unavailable();
        }
    }

    private record Outcome(HttpStatus status, String code, byte[] bytes) {
        static Outcome missing(Grant tuple) {
            String code = tuple.ownerType().equals("title") ? "TITLE_NOT_FOUND" : "EPISODE_NOT_FOUND";
            return new Outcome(HttpStatus.NOT_FOUND, code, null);
        }

        static Outcome unavailable() {
            return new Outcome(HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE", null);
        }
    }

    @RequestMapping("/api/v1/{owners:titles|episodes}/{id}/images/{kind}/{version}/{variant}")
    public DeferredResult<ResponseEntity<?>> image(Authentication authentication, HttpServletRequest request,
            @PathVariable String owners, @PathVariable String id, @PathVariable String kind,
            @PathVariable String version, @PathVariable String variant) {
        return image(authentication, request, owners, id, kind, version, variant, Scope.VIEWER);
    }

    @RequestMapping("/api/v1/admin/titles/{id}/images/{kind}/{version}/{variant}")
    public DeferredResult<ResponseEntity<?>> adminImage(Authentication authentication, HttpServletRequest request,
            @PathVariable String id, @PathVariable String kind, @PathVariable String version,
            @PathVariable String variant) {
        return image(authentication, request, "titles", id, kind, version, variant, Scope.ADMIN);
    }

    private DeferredResult<ResponseEntity<?>> image(Authentication authentication, HttpServletRequest request,
            String owners, String id, String kind, String version, String variant, Scope scope) {
        var proof = (ImageProof) authentication.getDetails();
        var result = new DeferredResult<ResponseEntity<?>>(Math.max(1, proof.remaining() / 1_000_000));
        var tuple = new Grant(owners.equals("titles") ? "title" : "episode", id, kind, version);
        String requestId = RequestIds.resolve(request);
        var finished = new AtomicBoolean();
        Consumer<Outcome> finish = outcome -> {
            if (!finished.compareAndSet(false, true)) return;
            var response = proof.remaining() > 0 ? outcome : Outcome.unavailable();
            result.setResult(response.bytes() == null
                    ? ResponseEntity.status(response.status()).body(errors.create(response.status(), response.code(),
                            response.status().getReasonPhrase(), List.of(), requestId))
                    : ResponseEntity.ok().contentLength(response.bytes().length)
                            .contentType(MediaType.parseMediaType("image/webp")).body(response.bytes()));
        };
        if (!tuple.valid() || !CAPS.containsKey(variant)) {
            finish.accept(Outcome.missing(tuple));
            return result;
        }

        // A single deadline covers both DB checks, queueing, storage and verification. JDBC stalls
        // cannot keep the servlet waiting. Only ImageReads can return a physical slot.
        var task = completions.submit(() -> finish.accept(serve(proof, tuple, variant, scope)));
        Runnable expire = () -> {
            finish.accept(Outcome.unavailable());
            task.cancel(true);
        };
        var timer = deadlines.schedule(expire, proof.remaining(), TimeUnit.NANOSECONDS);
        result.onTimeout(expire);
        Runnable cancel = () -> {
            finished.set(true);
            timer.cancel(false);
            task.cancel(true);
        };
        result.onError(error -> cancel.run());
        result.onCompletion(cancel);
        return result;
    }

    private Outcome serve(ImageProof proof, Grant tuple, String variant, Scope scope) {
        try {
            var before = lookup(tuple, variant, scope);
            if (before == null) return Outcome.missing(tuple);
            if (proof.remaining() <= 0 || Thread.currentThread().isInterrupted()) return Outcome.unavailable();
            var pending = reads.fetch(before);
            byte[] bytes;
            try {
                bytes = pending.get(proof.remaining(), TimeUnit.NANOSECONDS);
            } finally {
                pending.cancel(false);
            }
            if (bytes == null) LOG.warn("Missing image version={}", tuple.version());
            proof.recheck().run();
            var after = lookup(tuple, variant, scope);
            if (bytes == null || !before.equals(after)) return Outcome.missing(tuple);
            return new Outcome(HttpStatus.OK, null, bytes);
        } catch (AuthStateUnavailableException outage) {
            return new Outcome(HttpStatus.SERVICE_UNAVAILABLE, AuthStateUnavailableException.CODE, null);
        } catch (AuthenticationException revoked) {
            return new Outcome(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", null);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return Outcome.unavailable();
        } catch (java.util.concurrent.ExecutionException | java.util.concurrent.TimeoutException
                | RuntimeException outage) {
            return Outcome.unavailable();
        }
    }

    private Manifest lookup(Grant tuple, String variant, Scope scope) {
        var manifest = jdbc.sql("""
                SELECT object_key, byte_length, encode(sha256, 'hex') FROM %s
                WHERE owner_id = ? AND kind = ? AND version = ? AND variant = ?
                """.formatted(scope.view))
                .params(UUID.fromString(tuple.ownerId()), tuple.kind(), UUID.fromString(tuple.version()), variant)
                .query((row, index) -> new Manifest(row.getString(1), row.getInt(2), row.getString(3)))
                .optional().orElse(null);
        if (manifest != null && (manifest.length() <= 0 || manifest.length() > CAPS.get(variant) * 1024)) {
            throw new IllegalStateException();
        }
        return manifest;
    }

    private ResponseEntity<?> method(String allow) {
        return ResponseEntity.status(405).header("Allow", allow).build();
    }

    private ResponseEntity<?> malformed() {
        return error(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST");
    }

    private ResponseEntity<?> oversized() {
        return error(HttpStatus.CONTENT_TOO_LARGE, "PAYLOAD_TOO_LARGE");
    }

    private ResponseEntity<?> unavailable() {
        return error(HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE");
    }

    private ResponseEntity<?> error(HttpStatus status, String code) {
        return ResponseEntity.status(status).body(errors.create(status, code, status.getReasonPhrase(), List.of()));
    }
}
