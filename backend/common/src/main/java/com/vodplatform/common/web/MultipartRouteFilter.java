package com.vodplatform.common.web;

import com.vodplatform.auth.config.SecurityConfiguration;
import com.vodplatform.shared.error.ApiErrorFactory;
import com.vodplatform.shared.web.RequestIds;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.web.firewall.RequestRejectedException;
import org.springframework.security.web.firewall.StrictHttpFirewall;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.web.filter.OncePerRequestFilter;

import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * Rejects multipart outside the upload operation before any parameter reader can trigger Tomcat's
 * multipart parser. This filter never reads parameters, parts or the body. The allowed operation
 * still passes through the production security chain before Spring's lazy multipart resolution.
 *
 * <p>Mark the matched operation for upload-specific container error messages.
 */
public final class MultipartRouteFilter extends OncePerRequestFilter {

    static final String UPLOAD_REQUEST = MultipartRouteFilter.class.getName() + ".upload";

    private static final RequestMatcher EDITORIAL = new org.springframework.security.web.util.matcher.OrRequestMatcher(
            PathPatternRequestMatcher.pathPattern("/api/v1/admin/collections/**"),
            PathPatternRequestMatcher.pathPattern("/api/v1/admin/home-editorial"),
            PathPatternRequestMatcher.pathPattern("/api/v1/collections/**"),
            PathPatternRequestMatcher.pathPattern("/api/v1/titles/{id}/collections"),
            PathPatternRequestMatcher.pathPattern("/api/v1/home/collections"),
            PathPatternRequestMatcher.pathPattern("/api/v1/home/hero"));

    private static final RequestMatcher UPLOAD =
            PathPatternRequestMatcher.pathPattern(
                    HttpMethod.POST, "/api/v1/admin/episodes/{episodeId}/video");

    // This gate runs before FilterChainProxy: preserve its default strict URL rules when deciding
    // either upload exception. In particular, PathPattern alone ignores semicolon path parameters.
    private final StrictHttpFirewall firewall = new StrictHttpFirewall();

    private static String auditRoute(String uri) {
        if (uri.contains("/subtitles/preview/")) return "preview-track";
        return uri.endsWith("/preview") ? "preview-info" : "subtitle";
    }

    private final ApiErrorFactory errors;

    private final ObjectMapper mapper;

    public MultipartRouteFilter(ApiErrorFactory errors, ObjectMapper mapper) {
        this.errors = errors;
        this.mapper = mapper;
    }

    @Override
    protected boolean shouldNotFilterAsyncDispatch() {
        return false;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String uri = request.getRequestURI();
        if (uri.startsWith("/api/v1/admin/video-assets/") || uri.startsWith("/api/v1/video-assets/")) {
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("X-Content-Type-Options", "nosniff");
            String requestId = RequestIds.resolve(request);
            try {
                if (isSubtitleUpload(request)) {
                    if (request.getAttribute("subtitle.type") == null)
                        request.setAttribute("subtitle.type", request.getContentType());
                    chain.doFilter(new jakarta.servlet.http.HttpServletRequestWrapper(request) {
                        @Override public String getContentType() { return "application/octet-stream"; }
                    }, response);
                    return;
                }
                dispatchProtectedRequest(request, response, chain);
                return;
            } finally {
                if (response.getStatus() >= 400) {
                    String id = uri.substring(uri.indexOf("video-assets/") + 13).split("/", -1)[0];
                    org.slf4j.LoggerFactory.getLogger(MultipartRouteFilter.class)
                            .info("route={} status={} requestId={} assetId={}",
                                    auditRoute(uri), response.getStatus(),
                                    requestId, id.matches("[a-fA-F0-9-]{36}") ? id : null);
                }
            }
        }
        if (uri.startsWith("/hls/admin/video-assets/")) {
            // HlsRouteFilter owns correlation, no-store and denial audit for this namespace.
            dispatchProtectedRequest(request, response, chain);
            return;
        }
        if (EDITORIAL.matches(request)) {
            response.setHeader("Cache-Control", "private, no-store");
            dispatchProtectedRequest(request, response, chain);
            return;
        }
        if (SecurityConfiguration.IMAGE_ENDPOINTS.matches(request)) {
            request.setAttribute(SecurityConfiguration.IMAGE_DEADLINE, System.nanoTime() + 5_000_000_000L);
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("X-Content-Type-Options", "nosniff");
            // Image methods and multipart are rejected after bearer validation, before MVC.
            chain.doFilter(request, response);
            return;
        }
        if (isUpload(request)) {
            request.setAttribute(UPLOAD_REQUEST, Boolean.TRUE);
            RequestIds.resolve(request);
            chain.doFilter(request, response);
            return;
        }
        if (!isMultipart(request.getContentType())) {
            chain.doFilter(request, response);
            return;
        }
        var body =
                errors.create(
                        HttpStatus.BAD_REQUEST,
                        "MALFORMED_REQUEST",
                        "Multipart body is not allowed on this route",
                        List.of(),
                        RequestIds.resolve(request));
        response.setStatus(HttpStatus.BAD_REQUEST.value());
        response.setCharacterEncoding(StandardCharsets.UTF_8.name());
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        mapper.writeValue(response.getOutputStream(), body);
    }

    private static void dispatchProtectedRequest(HttpServletRequest request, HttpServletResponse response,
            FilterChain chain) throws IOException, ServletException {
        if (!isMultipart(request.getContentType())) {
            chain.doFilter(request, response);
            return;
        }
        // Prevent multipart resolution. Reject after fresh bearer authorization, before MVC.
        request.setAttribute(SecurityConfiguration.UNSUPPORTED_MULTIPART, Boolean.TRUE);
        chain.doFilter(new jakarta.servlet.http.HttpServletRequestWrapper(request) {
            @Override public String getContentType() { return "application/octet-stream"; }
        }, response);
    }

    private boolean isSubtitleUpload(HttpServletRequest request) {
        String uuid = "[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}";
        String base = "/api/v1/admin/video-assets/" + uuid + "/subtitles";
        try {
            var checked = firewall.getFirewalledRequest(request);
            try {
                String uri = checked.getRequestURI();
                return "POST".equals(checked.getMethod()) && uri.matches(base)
                        || "PUT".equals(checked.getMethod()) && uri.matches(base + "/" + uuid);
            } finally {
                checked.reset();
            }
        } catch (RequestRejectedException | IllegalArgumentException invalidPath) {
            return false;
        }
    }

    static boolean isMultipart(String contentType) {
        if (contentType == null) {
            return false;
        }
        String mediaType = contentType.split(";", 2)[0].trim();
        return mediaType.regionMatches(true, 0, "multipart/", 0, "multipart/".length());
    }

    private boolean isUpload(HttpServletRequest request) {
        if (!HttpMethod.POST.matches(request.getMethod())) {
            return false;
        }
        try {
            var checked = firewall.getFirewalledRequest(request);
            try {
                return UPLOAD.matches(checked) || ArtworkServlet.matches(checked);
            } finally {
                checked.reset();
            }
        } catch (RequestRejectedException | IllegalArgumentException invalidPath) {
            return false;
        }
    }
}
