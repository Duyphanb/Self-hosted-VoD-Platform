package com.vodplatform.catalog.editorial;

import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.service.CatalogPaging;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.List;
import org.springframework.util.MultiValueMap;

/** ADR-021 uses smaller pages than Browse. Reject empty and repeated parameters before conversion. */
public record EditorialPage(int page, int size) {
    public static EditorialPage parse(MultiValueMap<String, String> query) {
        return new EditorialPage(number(query, "page", 0, CatalogPaging.MAX_PAGE, 0),
                number(query, "size", 1, 24, CatalogPaging.DEFAULT_PAGE_SIZE));
    }

    private static int number(MultiValueMap<String, String> query, String key, int min, int max, int fallback) {
        var values = query.get(key);
        if (values == null) return fallback;
        if (values.size() == 1 && values.getFirst() != null && values.getFirst().matches("[0-9]+")) {
            try {
                int number = Integer.parseInt(values.getFirst());
                if (number >= min && number <= max) return number;
            } catch (NumberFormatException overflow) {
                // Report the same range error for numbers outside the integer domain.
            }
        }
        throw new CatalogValidationException(List.of(
                new ApiFieldError(key, "Must be an integer between " + min + " and " + max)));
    }

    public int offset() {
        return page * size;
    }
}
