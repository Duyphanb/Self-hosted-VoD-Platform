package com.vodplatform.catalog.dto;

import com.fasterxml.jackson.annotation.JsonIgnore;
import java.util.UUID;

/** The order token is only exposed by the admin detail mapper. */
public record FranchiseReference(UUID id, String name, int order, @JsonIgnore String orderVersion) {
    public FranchiseReference(UUID id, String name, int order) {
        this(id, name, order, null);
    }
}
