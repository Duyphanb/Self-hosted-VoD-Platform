package com.vodplatform.common.web;

import com.vodplatform.shared.web.RequestIdContext;
import com.vodplatform.shared.web.RequestIds;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpFilter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Run on every dispatch, including an ERROR nested within an active REQUEST. */
final class RequestCorrelationFilter extends HttpFilter {
    private static final Logger log = LoggerFactory.getLogger(RequestCorrelationFilter.class);

    @Override
    protected void doFilter(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String id = RequestIds.resolve(request);
        try (var ignored = new RequestIdContext(id)) {
            response.setHeader(RequestIds.HEADER, id);
            try {
                chain.doFilter(request, response);
            } catch (IOException | ServletException | RuntimeException failure) {
                // An unhandled exception reaching Tomcat is logged with its full message and causes.
                // Dispatch the same container 500 without exposing the exception's request data.
                if (response.isCommitted() || request.getDispatcherType() == DispatcherType.ERROR) {
                    // Preserve stream aborts. Tomcat logs the replacement after this MDC scope closes.
                    log.warn("Request processing interrupted");
                    String message = "Request processing interrupted requestId=" + id;
                    if (failure instanceof IOException) {
                        throw new IOException(message);
                    }
                    throw new ServletException(message);
                }
                response.sendError(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            }
        }
    }
}
