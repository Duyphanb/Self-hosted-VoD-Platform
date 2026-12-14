
package com.vodplatform.progress.exception;

import com.vodplatform.shared.error.ApiException;
import org.springframework.http.HttpStatus;

public class ProgressSupersededException extends ApiException {
    public ProgressSupersededException() {
        super(HttpStatus.CONFLICT, "PROGRESS_SUPERSEDED", "Playback progress has been superseded");
    }
}
