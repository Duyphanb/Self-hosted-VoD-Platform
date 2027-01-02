package com.vodplatform.catalog.exception;

import com.vodplatform.shared.error.ApiException;
import org.springframework.http.HttpStatus;

public final class PublicationConflictException extends ApiException {
    public PublicationConflictException() {
        super(HttpStatus.CONFLICT, "PUBLICATION_CONFLICT", "Confirm the current publication plan first.");
    }
}
