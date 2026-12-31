package com.vodplatform.encoding.service;

import org.springframework.stereotype.Component;

/** Recover a missed post-commit trigger or an unconfirmed nomination even without further uploads. */
@Component
public class EncodingRelay {
    private final EncodingJobService service;

    public EncodingRelay(EncodingJobService service) {
        this.service = service;
    }

    public void relayOnce() {
        service.relay();
    }
}
