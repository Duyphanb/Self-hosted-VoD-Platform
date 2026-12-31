package com.vodplatform.encoding.admin;

import com.vodplatform.catalog.service.CatalogPaging;
import com.vodplatform.encoding.persistence.VideoAssetStatus;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import org.springframework.http.HttpStatus;
import org.springframework.util.MultiValueMap;

public record AssetFilters(UUID titleId, UUID episodeId, VideoAssetStatus status, int page, int size) {

    public static AssetFilters parse(MultiValueMap<String, String> query) {
        return new AssetFilters(
                parameter(query, "titleId", AssetFilters::id, null),
                parameter(query, "episodeId", AssetFilters::id, null),
                parameter(query, "status", VideoAssetStatus::valueOf, null),
                parameter(query, "page", n -> number(n, 0, CatalogPaging.MAX_PAGE), 0),
                parameter(query, "size", n -> number(n, 1, CatalogPaging.MAX_PAGE_SIZE), CatalogPaging.DEFAULT_PAGE_SIZE));
    }

    private static <T> T parameter(MultiValueMap<String, String> query, String name,
                                   Function<String, T> parse, T fallback) {
        if (!query.containsKey(name)) return fallback;
        String value = query.getFirst(name);
        if (query.get(name).size() != 1 || value == null || value.isBlank()) throw invalid(name);
        try {
            return parse.apply(value);
        } catch (IllegalArgumentException failure) {
            throw invalid(name);
        }
    }

    public static UUID assetId(String value) {
        try {
            return id(value);
        } catch (IllegalArgumentException failure) {
            throw invalid("videoAssetId");
        }
    }

    private static UUID id(String value) {
        UUID id = UUID.fromString(value);
        if (!id.toString().equalsIgnoreCase(value)) throw new IllegalArgumentException();
        return id;
    }

    private static int number(String value, int minimum, int maximum) {
        if (!value.matches("[0-9]+")) throw new IllegalArgumentException();
        int number = Integer.parseInt(value);
        if (number < minimum || number > maximum) throw new IllegalArgumentException();
        return number;
    }

    private static ApiException invalid(String field) {
        return new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "Request validation failed",
                List.of(new ApiFieldError(field, "Invalid parameter")));
    }
}
