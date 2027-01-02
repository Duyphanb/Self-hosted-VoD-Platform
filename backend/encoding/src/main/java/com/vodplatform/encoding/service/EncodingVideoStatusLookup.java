package com.vodplatform.encoding.service;

import com.vodplatform.catalog.dto.ImageDescriptor;
import com.vodplatform.catalog.persistence.MovieStatus;
import com.vodplatform.catalog.service.VideoStatusLookup;
import com.vodplatform.encoding.persistence.VideoAssetRepository;
import com.vodplatform.encoding.persistence.VideoAssetStatus;
import java.util.Collection;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/** Resolves catalog availability in one set-based statement, without a catalog-to-encoding edge. */
@Service
@Transactional(readOnly = true)
public class EncodingVideoStatusLookup implements VideoStatusLookup {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private final VideoAssetRepository assets;

    public EncodingVideoStatusLookup(VideoAssetRepository assets) {
        this.assets = assets;
    }

    @Override
    public Map<UUID, String> videoStatuses(Collection<UUID> movieIds) {
        Objects.requireNonNull(movieIds, "movieIds");
        if (movieIds.isEmpty()) {
            return Map.of();
        }
        return toStatuses(assets.findVideoStatusRows(movieIds));
    }

    @Override
    public Map<UUID, AdminVideo> adminEpisodeVideos(Collection<UUID> episodeIds) {
        if (episodeIds.isEmpty()) return Map.of();
        var videos = new HashMap<UUID, AdminVideo>();
        for (Object[] row : assets.findAdminEpisodeVideoRows(episodeIds)) {
            List<SourceStream> streams = row[2] == null ? null
                    : List.of(JSON.readValue(row[2].toString(), SourceStream[].class));
            videos.put(UUID.fromString(row[0].toString()), new AdminVideo((String) row[1], streams,
                    row[3] == null ? null : UUID.fromString(row[3].toString()),
                    ((Number) row[4]).longValue(), Math.toIntExact(((Number) row[5]).longValue())));
        }
        return Map.copyOf(videos);
    }

    @Override
    public String viewerVideoStatus(UUID movieId) {
        return assets.viewerVideoStatus(movieId);
    }

    private static Map<UUID, String> toStatuses(Collection<Object[]> rows) {
        Map<UUID, String> statuses = new HashMap<>();
        for (Object[] row : rows) {
            UUID movieId = row[0] instanceof UUID uuid ? uuid : UUID.fromString(row[0].toString());
            if (row[1] != null) {
                statuses.put(movieId, VideoAssetStatus.valueOf(row[1].toString()).name());
            }
        }
        return Map.copyOf(statuses);
    }

    @Override
    public Map<UUID, Availability> titleAvailability(Collection<UUID> titleIds, Collection<MovieStatus> statuses) {
        if (titleIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, Availability> result = new HashMap<>();
        boolean viewer = statuses.size() == 1 && statuses.contains(MovieStatus.PUBLISHED);
        var names = statuses.stream().map(Enum::name).toList();
        for (Object[] row : assets.findTitleAvailability(titleIds, names, viewer)) {
            UUID id = UUID.fromString(row[0].toString());
            var summary = result.computeIfAbsent(id, ignored -> new Availability(((Number) row[1]).intValue(),
                    ((Number) row[2]).intValue(), ((Number) row[3]).longValue() > 0,
                    row[4] == null ? null : new ImageDescriptor(UUID.fromString((String) row[4]), new ArrayList<>())));
            if (summary.poster() != null) {
                String path = (viewer ? "" : "/admin") + "/titles/" + id + "/images/poster/"
                        + row[4] + "/" + row[5];
                summary.poster().variants().add(new ImageDescriptor.Variant((String) row[5],
                        (Integer) row[6], (Integer) row[7], (Integer) row[8], path));
            }
        }
        return Map.copyOf(result);
    }
}
