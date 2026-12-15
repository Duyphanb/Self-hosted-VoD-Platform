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
    private final ApiErrorFactory errors;
    private final ObjectMapper mapper;

    UploadAdmissionFilter(UploadReservations reservations, long limit, ApiErrorFactory errors, ObjectMapper mapper) {
        this.reservations = reservations;
        this.limit = limit;
        this.errors = errors;
        this.mapper = mapper;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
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
            request.setAttribute(UploadReservation.class.getName(), reservation);
            // The synchronous dispatcher has finished multipart cleanup when it returns.
            chain.doFilter(request, response);
        }
    }
}
