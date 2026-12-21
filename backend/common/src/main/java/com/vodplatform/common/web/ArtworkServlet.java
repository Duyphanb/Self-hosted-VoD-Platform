package com.vodplatform.common.web;

import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiErrorFactory;
import com.vodplatform.shared.web.RequestIds;
import com.vodplatform.upload.exception.UploadCapacityException;
import com.vodplatform.upload.UploadReservation;
import jakarta.servlet.MultipartConfigElement;
import jakarta.servlet.http.HttpServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import tools.jackson.databind.ObjectMapper;

/** Named dispatch only, after the normal security chain. Never resolve parts through the video dispatcher. */
final class ArtworkServlet extends HttpServlet {
    static final String NAME = "adminArtwork";
    static final String INTENT = NAME + ".intent";
    static final String BOUNDARY = NAME + ".boundary";
    private static final Pattern PATH = Pattern.compile("/api/v1/admin/titles/([^/]+)/images/(poster|backdrop)");
    private final ImageJobs jobs;
    private final ObjectMapper mapper;
    private final Path directory;
    private final ApiErrorFactory errors;

    ArtworkServlet(ImageJobs jobs, ObjectMapper mapper, MultipartConfigElement config, ApiErrorFactory errors) {
        this.errors = errors;
        this.jobs = jobs;
        this.mapper = mapper;
        directory = Path.of(config.getLocation());
    }

    static boolean matches(HttpServletRequest request) {
        return "POST".equals(request.getMethod()) && PATH.matcher(request.getRequestURI()).matches();
    }

    boolean replay(HttpServletRequest request, HttpServletResponse response) throws IOException {
        var path = PATH.matcher(request.getRequestURI());
        var keys = Collections.list(request.getHeaders("Idempotency-Key"));
        if (!path.matches() || keys.size() != 1) throw ArtworkMultipart.malformed();
        var intent = new ImageJobs.Intent(uuid(request.getUserPrincipal().getName()), uuid(path.group(1)),
                path.group(2), uuid(keys.getFirst()));
        request.setAttribute(BOUNDARY, ArtworkMultipart.boundary(request));
        request.setAttribute(INTENT, intent);
        var previous = jobs.find(intent, true);
        if (previous == null) {
            try {
                jobs.checkTitle(intent);
                jobs.requireProcessor();
                return false;
            } catch (ApiException conflict) {
                // Another request may have bound our key since the first lookup.
                previous = jobs.find(intent, true);
                if (previous == null) throw conflict;
            }
        }
        send(response, 200, previous);
        return true;
    }

    private static UUID uuid(String string) {
        try {
            var id = UUID.fromString(string);
            if (!id.toString().equalsIgnoreCase(string)) throw ArtworkMultipart.malformed();
            return id;
        } catch (IllegalArgumentException invalid) {
            throw ArtworkMultipart.malformed();
        }
    }

    @Override
    protected void doPost(HttpServletRequest request, HttpServletResponse response) throws IOException {
        try {
            accept(request, response);
        } catch (ApiException failure) {
            error(request, response, failure);
        } catch (org.springframework.dao.DataAccessException unavailable) {
            error(request, response, new UploadCapacityException());
        }
    }

    void error(HttpServletRequest request, HttpServletResponse response, ApiException failure) throws IOException {
        response.setStatus(failure.getStatus().value());
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        mapper.writeValue(response.getOutputStream(), errors.create(failure.getStatus(), failure.getCode(),
                failure.getMessage(), failure.getFieldErrors(), RequestIds.resolve(request)));
    }

    private void accept(HttpServletRequest request, HttpServletResponse response) throws IOException {
        var reservation = (UploadReservations.Request) request.getAttribute(UploadReservation.class.getName());
        var intent = (ImageJobs.Intent) request.getAttribute(INTENT);
        var admission = jobs.begin(intent, reservation);
        if (admission.replay()) {
            send(response, 200, admission.snapshot());
            return;
        }
        UUID id = admission.snapshot().jobId();
        ImageJobs.Snapshot snapshot;
        try {
            Path spool = Files.createTempFile(directory, "upload_", ".tmp");
            try {
                byte[] boundary = (byte[]) request.getAttribute(BOUNDARY);
                var file = ArtworkMultipart.parse(request, boundary, spool);
                snapshot = jobs.queue(intent, id, file, reservation);
            } finally {
                reservation.beforeSpoolCleanup();
                try {
                    Files.deleteIfExists(spool);
                } catch (IOException cleanup) {
                    // The startup sweep owns the leftover. Never disavow a committed QUEUED response.
                    org.slf4j.LoggerFactory.getLogger(ArtworkServlet.class).warn("Artwork spool cleanup deferred");
                }
            }
        } catch (IOException unavailable) {
            // STAGING already exists. Preserve the lookup reference until recovery resolves it.
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "UPLOAD_STORAGE_UNAVAILABLE", "Spool unavailable");
        } finally {
            jobs.stopped(id);
        }
        send(response, 202, snapshot);
    }

    private void send(HttpServletResponse response, int status, ImageJobs.Snapshot snapshot) throws IOException {
        response.setStatus(status);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        mapper.writeValue(response.getOutputStream(), snapshot);
    }
}
