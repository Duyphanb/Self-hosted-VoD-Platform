package com.vodplatform.catalog.dto;

import jakarta.validation.constraints.NotNull;
import java.util.List;
import java.util.UUID;

public record CatalogOrderRequest(@NotNull List<@NotNull UUID> ids, String expectedVersion) {
}
