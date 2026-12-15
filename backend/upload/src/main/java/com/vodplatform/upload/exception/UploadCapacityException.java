package com.vodplatform.upload.exception;

import com.vodplatform.shared.error.ApiException;

import org.springframework.http.HttpStatus;

public final class UploadCapacityException extends ApiException {

    public UploadCapacityException() {
        super(HttpStatus.SERVICE_UNAVAILABLE, "UPLOAD_CAPACITY_UNAVAILABLE",
                "Upload capacity is temporarily unavailable; it was not accepted");
    }
}
