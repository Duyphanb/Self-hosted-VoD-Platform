package com.vodplatform.catalog.service;

import com.vodplatform.catalog.persistence.MovieStatus;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Catalog-owned port for video availability (ADR-010). A movie is READY only with an activated
 * version. A candidate alone still awaits release. Operational status otherwise uses the newest
 * upload, excluding cancelled and retired media. Implementations resolve
 * a non-empty collection in one statement, and an empty collection without querying.
 */
public interface VideoStatusLookup {

    Map<UUID, String> videoStatuses(Collection<UUID> movieIds);

    Map<UUID, Availability> titleAvailability(Collection<UUID> titleIds, Collection<MovieStatus> statuses);

    /** Current playback status and newest upload report can come from different assets. Admin only. */
    Map<UUID, AdminVideo> adminEpisodeVideos(Collection<UUID> episodeIds);

    record AdminVideo(String status, List<SourceStream> sourceStreams, UUID currentReadyAssetId,
                      long activationGeneration, int candidateCount) {}

    record SourceStream(int index, String type, String codec, String language, String outcome, String reason) {}

    /** Count episodes before joining poster sizes so summaries still cost one batch, including empty titles. */
    record Availability(int episodes, int playableEpisodes, boolean processing,
                        com.vodplatform.catalog.dto.ImageDescriptor poster) {
        public Availability(int episodes, int playableEpisodes, boolean processing) {
            this(episodes, playableEpisodes, processing, null);
        }

        public static final Availability EMPTY = new Availability(0, 0, false);

        public static Availability singleEpisode(String videoStatus) {
            return switch (videoStatus == null ? "" : videoStatus) {
                case "READY" -> new Availability(1, 1, false);
                case "UPLOADED", "QUEUED", "PROCESSING" -> new Availability(1, 0, true);
                default -> new Availability(1, 0, false);
            };
        }

        public String label() {
            if (playableEpisodes > 0) {
                return "PLAYABLE";
            }
            return processing ? "PROCESSING" : "UNAVAILABLE";
        }
    }

    default String viewerVideoStatus(UUID movieId) {
        return videoStatus(movieId);
    }

    default String videoStatus(UUID movieId) {
        return videoStatuses(List.of(movieId)).get(movieId);
    }
}
