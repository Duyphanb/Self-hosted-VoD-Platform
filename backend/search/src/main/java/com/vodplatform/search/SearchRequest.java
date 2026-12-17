package com.vodplatform.search;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.persistence.ContentType;
import com.vodplatform.catalog.service.BrowseQuery;
import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.shared.error.ApiFieldError;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import tools.jackson.core.JsonParser;
import tools.jackson.core.JsonToken;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ValueDeserializer;
import tools.jackson.databind.annotation.JsonDeserialize;

@JsonDeserialize(using = SearchRequest.Reader.class)
public record SearchRequest(
        String q,
        String genre,
        @Min(MovieService.MIN_RELEASE_YEAR) @Max(MovieService.MAX_RELEASE_YEAR) Integer year,
        ContentType type,
        @JsonIgnore Map<String, List<String>> fields,
        @JsonIgnore String invalidField
) {
    public SearchRequest(String q, String genre, Integer year, ContentType type) {
        this(q, genre, year, type, Map.of(), null);
    }

    BrowseQuery filters(UUID viewer) {
        if (invalidField != null) {
            throw new CatalogValidationException(List.of(new ApiFieldError(invalidField, "is not an allowed value")));
        }
        var parameters = new HashMap<>(fields);
        if (type != null) {
            parameters.put("type", List.of(type.name()));
        }
        return BrowseQuery.forSearch(viewer, parameters, genre, year);
    }

    // Preserve raw decimal tokens and duplicates. Tree binding can round a between-step rating to a valid one.
    static final class Reader extends ValueDeserializer<SearchRequest> {
        @Override
        public SearchRequest deserialize(JsonParser parser, DeserializationContext context) {
            if (!parser.hasToken(JsonToken.START_OBJECT)) {
                return context.reportInputMismatch(SearchRequest.class, "Expected an object");
            }
            String query = null;
            String genre = null;
            Integer year = null;
            ContentType type = null;
            var fields = new HashMap<String, List<String>>();
            String invalid = null;
            while (parser.nextToken() == JsonToken.PROPERTY_NAME) {
                String name = parser.currentName();
                JsonToken token = parser.nextToken();
                switch (name) {
                    case "q" -> {
                        if (token != JsonToken.VALUE_STRING && token != JsonToken.VALUE_NULL) {
                            return context.reportInputMismatch(SearchRequest.class, "q must be a JSON string");
                        }
                        query = token == JsonToken.VALUE_NULL ? null : parser.getString();
                    }
                    case "genre" -> genre = parser.readValueAs(String.class);
                    case "year" -> year = parser.readValueAs(Integer.class);
                    case "type" -> type = parser.readValueAs(ContentType.class);
                    case "types", "genreId", "libraryStatus", "genreMode", "requiredGenreId",
                            "yearFrom", "yearTo", "progress", "ratingMin", "ratingMax", "unrated", "sort" -> {
                        List<String> values = values(name, token, parser);
                        if (values.isEmpty() || fields.putIfAbsent(name, values) != null) {
                            invalid = name;
                        }
                    }
                    default -> parser.skipChildren();
                }
            }
            return new SearchRequest(query, genre, year, type, fields, invalid);
        }

        private static List<String> values(String name, JsonToken token, JsonParser parser) {
            boolean valid = switch (name) {
                case "types", "genreId", "libraryStatus" -> token == JsonToken.START_ARRAY;
                case "yearFrom", "yearTo" -> token == JsonToken.VALUE_NUMBER_INT;
                case "ratingMin", "ratingMax" -> token.isNumeric();
                case "unrated" -> token.isBoolean();
                default -> token == JsonToken.VALUE_STRING;
            };
            if (!valid) {
                parser.skipChildren();
                return List.of();
            }
            if (token != JsonToken.START_ARRAY) {
                return List.of(parser.getString());
            }
            List<String> values = new ArrayList<>();
            while (parser.nextToken() != JsonToken.END_ARRAY) {
                if (parser.hasToken(JsonToken.VALUE_STRING)) {
                    values.add(parser.getString());
                } else {
                    parser.skipChildren();
                    valid = false;
                }
            }
            return valid ? values : List.of();
        }
    }

    static String readQuery(JsonNode query) {
        if (query == null || query.isNull()) {
            return null;
        }
        if (!query.isTextual()) {
            throw new IllegalArgumentException("q must be a JSON string");
        }
        return query.asString();
    }
}
