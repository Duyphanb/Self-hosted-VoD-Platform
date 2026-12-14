package com.vodplatform.common.support;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;

import com.vodplatform.shared.web.RequestIds;
import org.springframework.test.json.JsonComparator;
import org.springframework.test.web.servlet.ResultMatcher;

public final class CorrelatedError {
    private CorrelatedError() {
    }

    public static ResultMatcher correlatedError(String expected, JsonComparator comparator) {
        return result -> {
            var response = result.getResponse();
            var id = response.getHeader(RequestIds.HEADER);
            assertThat(id).matches("[A-Za-z0-9._-]{1,64}");
            assertThat(response.getHeaders(RequestIds.HEADER)).containsExactly(id);
            content().json(expected.replace("{{requestId}}", id), comparator).match(result);
        };
    }
}
