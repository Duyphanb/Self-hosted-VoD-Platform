package com.vodplatform.common.web;

import com.vodplatform.shared.web.RequestIdContext;
import com.vodplatform.shared.web.RequestIds;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpFilter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;

/** Run on every dispatch, including an ERROR nested within an active REQUEST. */
final class RequestCorrelationFilter extends HttpFilter {
    @Override
    protected void doFilter(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String id = RequestIds.resolve(request);
        try (var ignored = new RequestIdContext(id)) {
            response.setHeader(RequestIds.HEADER, id);
            try {
                chain.doFilter(request, response);
            } catch (ServletException | RuntimeException failure) {
                // An unhandled exception reaching Tomcat is logged with its full message and causes.
                // Dispatch the same container 500 without exposing the exception's request data.
                if (response.isCommitted() || request.getDispatcherType() == jakarta.servlet.DispatcherType.ERROR) {
                    throw new ServletException("Request processing failed");
                }
                response.sendError(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            }
        }
    }
}
