package com.vodplatform.catalog.dto;

import com.fasterxml.jackson.annotation.JsonUnwrapped;

public record AdminMovieSummaryResponse(@JsonUnwrapped MovieSummaryResponse title, String version) {
    public static AdminMovieSummaryResponse of(MovieSummary summary) {
        return new AdminMovieSummaryResponse(MovieSummaryResponse.of(summary), Long.toString(summary.editVersion()));
    }
}
