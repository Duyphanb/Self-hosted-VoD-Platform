package com.vodplatform.catalog.dto;

import java.util.UUID;

public record AdminGenreResponse(UUID id, String name, String slug, String version) {
}
