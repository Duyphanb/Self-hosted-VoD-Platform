package com.vodplatform.catalog.dto;

import java.util.List;
import java.util.UUID;

public record ImageDescriptor(UUID version, List<Variant> variants) {
    public record Variant(String id, int width, int height, int byteLength, String path) {}
}
