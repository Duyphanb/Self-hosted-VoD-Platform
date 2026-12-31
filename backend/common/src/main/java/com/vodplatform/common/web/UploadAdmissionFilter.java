package com.vodplatform.common.web;

import com.vodplatform.shared.error.ApiErrorFactory;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.web.RequestIds;
import com.vodplatform.upload.UploadReservation;
import com.vodplatform.upload.exception.UploadTooLargeException;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.http.MediaType;
import org.springframework.web.filter.OncePerRequestFilter;

import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** The pre-security route gate marks every allowed upload. Use the same mark after URL authorization. */
final class UploadAdmissionFilter extends OncePerRequestFilter {

    private final UploadReservations reservations;
    private final long limit;
    private final ArtworkServlet artwork;
    private final java.util.concurrent.Semaphore spools = new java.util.concurrent.Semaphore(2);
    private final ApiErrorFactory errors;
    private final ObjectMapper mapper;

    UploadAdmissionFilter(UploadReservations reservations, long limit, ApiErrorFactory errors, ObjectMapper mapper,
            ArtworkServlet artwork) {
        this.artwork = artwork;
        this.reservations = reservations;
        this.limit = limit;
        this.errors = errors;
        this.mapper = mapper;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        if (ArtworkServlet.matches(request)
                && Boolean.TRUE.equals(request.getAttribute(MultipartRouteFilter.UPLOAD_REQUEST))) {
            uploadArtwork(request, response);
            return;
        }
        if (!Boolean.TRUE.equals(request.getAttribute(MultipartRouteFilter.UPLOAD_REQUEST))
                || !MultipartRouteFilter.isMultipart(request.getContentType())) {
            chain.doFilter(request, response);
            return;
        }
        long length = request.getContentLengthLong();
        UploadReservations.Request reservation;
        try {
            if (length > limit) throw new UploadTooLargeException();
            // A declared empty body cannot spool a byte. The ledger requires a positive reservation.
            reservation = reservations.reserve(length < 0 ? limit : Math.max(1, length));
        } catch (ApiException failure) {
            var body = errors.create(failure.getStatus(), failure.getCode(), failure.getMessage(),
                    failure.getFieldErrors(), RequestIds.resolve(request));
            response.setStatus(failure.getStatus().value());
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.setContentType(MediaType.APPLICATION_JSON_VALUE);
            mapper.writeValue(response.getOutputStream(), body);
            return;
        }
        try (reservation) {
            try {
                String[] parts = request.getRequestURI().split("/");
                var revisions = request.getHeaders("X-Video-Target-Revision");
                String revision = revisions.hasMoreElements() ? revisions.nextElement() : null;
                if (revision != null && (revisions.hasMoreElements() || !revision.matches("[0-9a-f]{64}"))) {
                    throw new ApiException(org.springframework.http.HttpStatus.BAD_REQUEST,
                            "VALIDATION_ERROR", "Invalid video target revision");
                }
                var episode = com.vodplatform.shared.web.CanonicalUuid.parse(parts[parts.length - 2]);
                reservation.admit(episode, revision);
            } catch (IllegalArgumentException invalid) {
                response.setStatus(400);
                response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                mapper.writeValue(response.getOutputStream(), errors.create(
                        org.springframework.http.HttpStatus.BAD_REQUEST,
                        "VALIDATION_ERROR", "Invalid episode id",
                        java.util.List.of(new com.vodplatform.shared.error.ApiFieldError("episodeId", "Invalid UUID")),
                        RequestIds.resolve(request)));
                return;
            } catch (ApiException failure) {
                response.setStatus(failure.getStatus().value());
                response.setContentType(MediaType.APPLICATION_JSON_VALUE);
                mapper.writeValue(response.getOutputStream(), errors.create(failure.getStatus(), failure.getCode(),
                        failure.getMessage(), failure.getFieldErrors(), RequestIds.resolve(request)));
                return;
            }
            request.setAttribute(UploadReservation.class.getName(), reservation);
            // The synchronous dispatcher has finished multipart cleanup when it returns.
            chain.doFilter(request, response);
        }
    }

    private void uploadArtwork(HttpServletRequest request, HttpServletResponse response)
            throws IOException, ServletException {
        response.setHeader("Cache-Control", "no-store");
        try {
            if (artwork.replay(request, response)) return;
            long length = request.getContentLengthLong();
            long admitted = length < 0 ? ArtworkMultipart.REQUEST : Math.max(1, length);
            if (!spools.tryAcquire()) throw new com.vodplatform.upload.exception.UploadCapacityException();
            try (var reservation = reservations.reserve(admitted)) {
                request.setAttribute(UploadReservation.class.getName(), reservation);
                request.getServletContext().getNamedDispatcher(ArtworkServlet.NAME).forward(request, response);
            } finally {
                spools.release();
            }
        } catch (ApiException failure) {
            artwork.error(request, response, failure);
        } catch (org.springframework.dao.DataAccessException unavailable) {
            artwork.error(request, response, new com.vodplatform.upload.exception.UploadCapacityException());
        }
    }
}
