package com.vodplatform.catalog.dto;

import com.fasterxml.jackson.annotation.JsonAnySetter;
import java.util.List;

/** Collect unsupported fields here so they produce validation errors instead of being silently ignored. */
public final class BulkEpisodeCreateRequest {
    public List<Row> episodes;
    public String expectedOrderVersion;
    private boolean unsupported;

    @JsonAnySetter
    void reject(String key, Object value) {
        unsupported = true;
    }

    public boolean hasUnsupportedFields() {
        return unsupported;
    }

    public static final class Row {
        public String displayLabel;
        public String name;
        private boolean unsupported;

        @JsonAnySetter
        void reject(String key, Object value) {
            unsupported = true;
        }

        public boolean hasUnsupportedFields() {
            return unsupported;
        }
    }
}
