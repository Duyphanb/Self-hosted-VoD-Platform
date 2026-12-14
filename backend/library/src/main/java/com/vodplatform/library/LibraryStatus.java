
package com.vodplatform.library;

import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.List;
import org.springframework.http.HttpStatus;

public enum LibraryStatus {
    PLANNING, WATCHING, COMPLETED, PAUSED, DROPPED, REWATCHING;

    static LibraryStatus parse(String value) {
        for (var status : values()) {
            if (status.name().equals(value)) return status;
        }
        throw invalid("status");
    }

    static ApiException invalid(String field) {
        return new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "Request validation failed",
                List.of(new ApiFieldError(field, "must be a supported value")));
    }
}
