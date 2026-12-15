package com.vodplatform.catalog.service;

import java.math.BigDecimal;
import java.util.UUID;

/** Reads the viewer's private title fields in one query. */
public interface TitleLibraryState {
    State find(UUID userId, UUID titleId);

    record State(String status, BigDecimal rating) {
    }
}
