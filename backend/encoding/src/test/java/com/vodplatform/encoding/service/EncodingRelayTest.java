package com.vodplatform.encoding.service;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import org.junit.jupiter.api.Test;

class EncodingRelayTest {
    @Test
    void relayDelegatesOneSelectionToTheSameDispatcherAsUpload() {
        var service = mock(EncodingJobService.class);
        new EncodingRelay(service).relayOnce();
        verify(service).relay();
    }
}
