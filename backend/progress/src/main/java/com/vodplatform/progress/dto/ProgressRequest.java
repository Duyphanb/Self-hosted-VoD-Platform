package com.vodplatform.progress.dto;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import java.util.UUID;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.ValueDeserializer;
import tools.jackson.databind.annotation.JsonDeserialize;

/** ADR-011 D10: client duration is accepted for compatibility and ignored. */
public record ProgressRequest(@NotNull UUID videoAssetId, @NotNull @Min(0) Integer currentSeconds,
                              @Min(0) Integer durationSeconds, @NotNull Boolean finished,
                              @JsonDeserialize(using = GenerationDeserializer.class)
                              @NotNull @Min(0) Long progressGeneration) {
    static final class GenerationDeserializer extends ValueDeserializer<Long> {
        @Override
        public Long deserialize(JsonParser parser, DeserializationContext context) {
            var value = context.readTree(parser);
            return value.isIntegralNumber() && value.canConvertToLong() ? value.longValue() : null;
        }
    }
}
