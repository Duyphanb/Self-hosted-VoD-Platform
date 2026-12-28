package com.vodplatform.catalog.editorial.viewer;

import com.vodplatform.catalog.dto.ImageDescriptor;
import com.vodplatform.catalog.dto.MovieSummaryResponse;
import java.util.List;
import java.util.UUID;

/** All order and counts here are post-visibility. Null collage slots preserve the visible member order. */
public final class EditorialResponses {
    private EditorialResponses() {}

    public record Page<T>(List<T> items, long totalElements, int page, int size) {}

    public record Summary(UUID id, String name, int visibleCount, List<ImageDescriptor> posters) {}

    public record Detail(UUID id, String name, int visibleCount, List<ImageDescriptor> posters,
                         String description, Page<MovieSummaryResponse> members) {}

    public record Chip(UUID id, String name) {}

    public record Pin(UUID id, String name, int visibleCount, List<MovieSummaryResponse> items) {}

    public record Slide(UUID titleId, String title, ImageDescriptor backdrop, UUID episodeId, String action) {}
}
