package com.vodplatform.common.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vodplatform.shared.web.RequestIdContext;
import com.vodplatform.shared.web.RequestIds;
import jakarta.servlet.DispatcherType;
import java.util.concurrent.Executors;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class RequestCorrelationFilterTests {
    private final RequestCorrelationFilter filter = new RequestCorrelationFilter();

    @Test
    void redispatchReusesTheAttributeAndAlwaysReleasesTheThread() throws Exception {
        var request = new MockHttpServletRequest();
        var response = new MockHttpServletResponse();
        request.addHeader(RequestIds.HEADER, "edge-123");
        for (var type : new DispatcherType[]{DispatcherType.REQUEST, DispatcherType.ASYNC, DispatcherType.ERROR}) {
            request.setDispatcherType(type);
            filter.doFilter(request, response, (req, res) -> {
                assertThat(MDC.get("requestId")).isEqualTo("edge-123");
                assertThat(response.getHeaders(RequestIds.HEADER)).containsExactly("edge-123");
            });
            request.removeHeader(RequestIds.HEADER);
            assertThat(MDC.get("requestId")).isNull();
        }
        var next = new MockHttpServletRequest();
        next.addHeader(RequestIds.HEADER, "not a valid id");
        response.reset();
        assertThatThrownBy(() -> filter.doFilter(next, response, (req, res) -> {
            assertThat(MDC.get("requestId")).matches("[a-f0-9-]{36}").isEqualTo(response.getHeader(RequestIds.HEADER));
            response.flushBuffer();
            throw new java.io.IOException("private message", new IllegalStateException("private cause"));
        })).isInstanceOf(java.io.IOException.class)
                .hasMessage("Request processing interrupted requestId=" + response.getHeader(RequestIds.HEADER))
                .hasNoCause();
        assertThat(response.getStatus()).isEqualTo(200);
        assertThat(MDC.get("requestId")).isNull();
    }

    @Test
    void asyncPoolReusesOneThreadWithoutSharingAnIdOrUnrelatedMetadata() throws Exception {
        try (var pool = Executors.newSingleThreadExecutor()) {
            var decorator = RequestIdContext.decorator();
            try (var ignored = new RequestIdContext("request.one");
                 var other = MDC.putCloseable("other", "unrelated")) {
                pool.submit(decorator.decorate(() -> {
                    assertThat(MDC.get("requestId")).isEqualTo("request.one");
                    assertThat(MDC.get("other")).isNull();
                })).get();
            }
            assertThat(pool.submit(() -> MDC.get("requestId")).get()).isNull();
        }
    }
}
