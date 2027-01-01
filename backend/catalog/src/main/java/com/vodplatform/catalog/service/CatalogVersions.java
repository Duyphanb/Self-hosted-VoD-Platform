package com.vodplatform.catalog.service;

import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.http.HttpStatus;

/** Keep versions lossless across JSON clients. Never substitute a newly read version on a failed write. */
public final class CatalogVersions {
    private CatalogVersions() {
    }

    public static long parse(String value, String field) {
        if (value == null || !value.matches("0|[1-9][0-9]{0,18}")) {
            throw invalid(field);
        }
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException overflow) {
            throw invalid(field);
        }
    }

    public static String query(HttpServletRequest request, String field, boolean required) {
        String[] values = request.getParameterValues(field);
        if (values == null && !required) {
            return null;
        }
        if (values == null || values.length != 1) {
            throw invalid(field);
        }
        parse(values[0], field);
        return values[0];
    }

    public static void require(long actual, String expected) {
        if (actual != parse(expected, "expectedVersion")) {
            throw conflict();
        }
    }

    public static ApiException conflict() {
        return new ApiException(HttpStatus.CONFLICT, "CATALOG_VERSION_CONFLICT", "Review the current version");
    }

    private static CatalogValidationException invalid(String field) {
        return new CatalogValidationException(List.of(new ApiFieldError(field, "expected one nonnegative bigint")));
    }
}
