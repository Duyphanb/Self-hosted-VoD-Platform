package com.vodplatform.catalog.editorial.admin;

import com.fasterxml.jackson.annotation.JsonSetter;
import com.fasterxml.jackson.annotation.Nulls;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import com.vodplatform.shared.validation.ControlCharacters;
import com.vodplatform.shared.validation.UnicodeText;
import com.vodplatform.shared.validation.UnicodeWhitespace;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.ObjectReader;

/** Decode once before entering CatalogWriteRetry. No mutable input survives into a retry. */
@Component
final class EditorialRequests {
    private final ObjectReader reader;

    EditorialRequests(ObjectMapper mapper) {
        reader = mapper.reader()
                .with(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
                .with(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
    }

    record Fields(String name, String description, List<UUID> titleIds) {
    }

    record Edit(Fields fields, long expectedRevision) {
    }

    record Transition(long expectedRevision, long expectedHomeRevision) {
    }

    record HomeChange(long expectedHomeRevision, List<UUID> pinIds, List<UUID> heroTitleIds) {
    }

    private record EditBody(String name, String description, List<UUID> titleIds, String expectedRevision) {
    }

    private record TransitionBody(String expectedRevision, String expectedHomeRevision) {
    }

    // Omission preserves an order, [] clears it, and explicit null must not mean either.
    private static final class HomeBody {
        @JsonSetter String expectedHomeRevision;
        @JsonSetter(nulls = Nulls.FAIL) List<UUID> pinIds;
        @JsonSetter(nulls = Nulls.FAIL) List<UUID> heroTitleIds;
    }

    Fields create(HttpServletRequest body) {
        var input = decode(body, Fields.class);
        return fields(input.name(), input.description(), input.titleIds());
    }

    Edit edit(HttpServletRequest body) {
        var input = decode(body, EditBody.class);
        return new Edit(fields(input.name(), input.description(), input.titleIds()),
                revision("expectedRevision", input.expectedRevision()));
    }

    Transition transition(HttpServletRequest body) {
        var input = decode(body, TransitionBody.class);
        return new Transition(revision("expectedRevision", input.expectedRevision()),
                revision("expectedHomeRevision", input.expectedHomeRevision()));
    }

    HomeChange home(HttpServletRequest body) {
        var input = decode(body, HomeBody.class);
        if (input.pinIds == null && input.heroTitleIds == null) {
            throw invalid("pinIds", "provide pinIds or heroTitleIds");
        }
        return new HomeChange(revision("expectedHomeRevision", input.expectedHomeRevision),
                input.pinIds == null ? null : ids("pinIds", input.pinIds, 3),
                input.heroTitleIds == null ? null : ids("heroTitleIds", input.heroTitleIds, 5));
    }

    private <T> T decode(HttpServletRequest body, Class<T> type) {
        try {
            if (MediaType.APPLICATION_JSON.includes(MediaType.parseMediaType(body.getContentType()))) {
                T input = reader.forType(type).readValue(body.getInputStream());
                if (input != null) return input;
            }
        } catch (tools.jackson.core.JacksonException | IllegalArgumentException | IOException ignored) {
            // Do not propagate input fragments in a parser exception.
        }
        throw new ApiException(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST", "Request body is missing or malformed");
    }

    private static Fields fields(String name, String description, List<UUID> titleIds) {
        checkText("name", name, 100);
        checkText("description", description, 500);
        if (ControlCharacters.containsControlCharacter(name) || UnicodeWhitespace.trim(name).isEmpty()) {
            throw invalid("name", "must be nonblank and contain no control characters");
        }
        if (ControlCharacters.containsControlCharacterOtherThanTabOrLineBreak(description)) {
            throw invalid("description", "contains a disallowed control character");
        }
        return new Fields(UnicodeWhitespace.trim(name), description, ids("titleIds", titleIds, 200));
    }

    private static void checkText(String field, String text, int limit) {
        if (text == null || text.codePointCount(0, text.length()) > limit) {
            throw invalid(field, "must be present and at most " + limit + " characters");
        }
        if (UnicodeText.containsUnpairedSurrogate(text)) throw invalid(field, UnicodeText.UNPAIRED_SURROGATE);
    }

    private static List<UUID> ids(String field, List<UUID> input, int limit) {
        if (input == null || input.size() > limit || input.contains(null)
                || new HashSet<>(input).size() != input.size()) {
            throw invalid(field, "must be an array of at most " + limit + " distinct UUIDs");
        }
        return List.copyOf(input);
    }

    private static long revision(String field, String value) {
        if (value != null && value.matches("0|[1-9][0-9]{0,18}")) {
            try {
                return Long.parseLong(value);
            } catch (NumberFormatException ignored) {
                // Outside the nonnegative bigint range.
            }
        }
        throw invalid(field, "must be a nonnegative bigint in decimal form");
    }

    static CatalogValidationException invalid(String field, String message) {
        return new CatalogValidationException(List.of(new ApiFieldError(field, message)));
    }
}
