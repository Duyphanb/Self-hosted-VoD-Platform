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
                              @NotNull @Min(0) Long progressGeneration,
                              @JsonDeserialize(using = ActivationDeserializer.class)
                              @NotNull String activationGeneration) {
    static final class ActivationDeserializer extends ValueDeserializer<String> {
        @Override
        public String deserialize(JsonParser parser, DeserializationContext context) {
            var node = context.readTree(parser);
            if (!node.isString()) return null;
            var value = node.asString();
            if (!value.matches("0|[1-9][0-9]{0,18}")) return null;
            return value.length() < 19 || value.compareTo(Long.toString(Long.MAX_VALUE)) <= 0 ? value : null;
        }
    }

    static final class GenerationDeserializer extends ValueDeserializer<Long> {
        @Override
        public Long deserialize(JsonParser parser, DeserializationContext context) {
            var value = context.readTree(parser);
            return value.isIntegralNumber() && value.canConvertToLong() ? value.longValue() : null;
        }
    }
}
