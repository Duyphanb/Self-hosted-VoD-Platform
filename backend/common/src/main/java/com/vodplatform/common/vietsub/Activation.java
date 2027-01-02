package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.CueParser.invalid;

import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;

final class Activation {
    private Activation() {}

    enum Timeline { SAME, NEW }
    enum Visibility { PUBLIC, PRIVATE }
    enum Effect { KEEP, DROP, COPY }
    enum Block {
        VIDEO_ASSET_NOT_ACTIVATABLE, ACTIVATION_CONFLICT, ACTIVATION_CARRY_INVALID, VIETSUB_REQUIRED;

        ApiException error() {
            if (this == ACTIVATION_CARRY_INVALID) {
                return new ApiException(HttpStatus.CONFLICT, name(), "Carried cue exceeds target duration",
                        List.of(new ApiFieldError("target", "Cue ends outside this cut")));
            }
            return new ApiException(HttpStatus.CONFLICT, name(), "Refresh the selection and review eligibility");
        }
    }

    record Binding(UUID videoAssetId, String attempt, String setRevision, String reviewRevision,
                   String markerRevision) {
        void validate() {
            if (videoAssetId == null || attempt == null || attempt.isBlank()) throw invalid("binding");
            version(setRevision);
            version(reviewRevision);
            version(markerRevision);
        }
    }

    record Request(UUID titleId, UUID episodeId, String expectedTitleVersion, String expectedEpisodeVersion,
                   String expectedOrderVersion, String expectedActivationGeneration, Timeline timeline, Binding active,
                   Binding target, Effect expectedEffect, Effect expectedMarkerEffect, Visibility expectedVisibility) {

        void validate(UUID asset) {
            if (titleId == null || episodeId == null || timeline == null || expectedEffect == null
                    || expectedMarkerEffect == null || expectedVisibility == null || target == null
                    || !asset.equals(target.videoAssetId())) {
                throw invalid("activation");
            }
            if (active != null) active.validate();
            target.validate();
            version(expectedTitleVersion);
            version(expectedEpisodeVersion);
            version(expectedOrderVersion);
            version(expectedActivationGeneration);
        }
    }

    static void version(String value) {
        if (value == null || !value.matches("0|[1-9][0-9]{0,18}")) throw invalid("version");
        try {
            Long.parseLong(value);
        } catch (NumberFormatException overflow) {
            throw invalid("version");
        }
    }

    record Result(UUID episodeId, UUID activeVideoAssetId, UUID timelineId, String activationGeneration) {}
    record Track(String label, String language, boolean forced, boolean primary, String origin,
                 UUID rightsRootId, boolean available) {}
    record Plan(Request confirmation, List<Block> reasons, boolean resumeKept, String targetMode, String reviewStatus,
                List<Track> before, List<Track> after, boolean hardCleanupRequired) {}

    record Episode(UUID titleId, UUID id, String titleVersion, String version, String orderVersion, long generation,
                   UUID activeId, boolean draft, boolean visible) {}

    // Equality includes every value that affects the copy, but excludes per-asset IDs and timestamps.
    record Cue(String label, String language, boolean forced, boolean primary, String origin, UUID root,
               boolean revoked, String format, String rightsNote, String digest, int size, long end, boolean intact) {
        Cue carried() {
            return new Cue(label, language, forced, primary, "CARRIED", root, revoked, format, rightsNote,
                    digest, size, end, intact);
        }

        Track track(boolean blocked) {
            return new Track(label, language, forced, primary, origin, root, !blocked && !revoked && intact);
        }
    }

    record Version(Binding binding, UUID timeline, boolean usable, int seconds, String review, String mode,
                   boolean approved, boolean cleanup, List<Cue> cues, MarkerSet markers) {
        boolean hard() {
            return cleanup || "HARD".equals(mode);
        }

        boolean broken() {
            return cues.stream().anyMatch(cue -> cue.revoked || !cue.intact);
        }
    }

    record Selection(Episode episode, Version active, Version target) {
        MarkerSet nextMarkers(Timeline timeline) {
            MarkerSet current = target.markers;
            if (timeline == Timeline.SAME && current.own() == null && active != null
                    && active.markers.confirmed() != null) {
                return current.carry(active.markers.confirmed(), new MarkerSet.Source(active.binding.videoAssetId,
                        Integer.parseInt(active.binding.attempt), active.markers.confirmedRevision()));
            }
            return current.carry(null, null);
        }

        void validateMarkers(Timeline timeline, long end) {
            MarkerTimes times = nextMarkers(timeline).confirmed();
            if (times == null) return;
            try {
                times.validate(end);
            } catch (ApiException invalid) {
                throw new ApiException(HttpStatus.CONFLICT, Block.ACTIVATION_CARRY_INVALID.name(),
                        "Markers exceed target duration",
                        List.of(new ApiFieldError("markers." + invalid.getMessage(), "Outside the selected cut")));
            }
        }

        Plan plan(Timeline timeline) {
            var reasons = new ArrayList<Block>();
            boolean same = timeline == Timeline.SAME;
            boolean first = active == null;
            if (!target.usable || target.binding.videoAssetId.equals(episode.activeId)
                    || first && (same || !episode.draft || target.timeline != null)) {
                reasons.add(Block.VIDEO_ASSET_NOT_ACTIVATABLE);
            }

            MarkerSet markers = nextMarkers(timeline);
            Effect markerEffect = markers.equals(target.markers) ? Effect.KEEP
                    : markers.carried() == null ? Effect.DROP : Effect.COPY;
            if (target.markers.draft() != null) reasons.add(Block.ACTIVATION_CONFLICT);
            var own = target.cues.stream().filter(cue -> cue.origin.equals("OWN")).toList();
            boolean inherit = same && !first && own.isEmpty();
            var after = inherit ? active.cues.stream().map(Cue::carried).toList() : own;
            boolean change = !target.cues.equals(after);
            Effect effect = !change ? Effect.KEEP : after.isEmpty() ? Effect.DROP : Effect.COPY;
            if ((!own.isEmpty() && !target.approved) || (inherit && active.broken())
                    || (inherit && active.hard() && !active.cues.isEmpty())) {
                reasons.add(Block.ACTIVATION_CONFLICT);
            }
            if (inherit && after.stream().anyMatch(cue -> cue.end > Math.min(43_200_000L, target.seconds * 1000L))) {
                reasons.add(Block.ACTIVATION_CARRY_INVALID);
            }
            boolean cleanup = target.cleanup || (target.hard() && !after.isEmpty());
            if ((first || !episode.draft) && (change || cleanup || !target.approved)) {
                reasons.add(Block.VIETSUB_REQUIRED);
            }
            Request confirmation = new Request(episode.titleId, episode.id, episode.titleVersion, episode.version,
                    episode.orderVersion, Long.toString(episode.generation), timeline,
                    first ? null : active.binding, target.binding, effect, markerEffect,
                    episode.visible ? Visibility.PUBLIC : Visibility.PRIVATE);
            return new Plan(confirmation, List.copyOf(reasons), same && !first, target.mode, target.review,
                    target.cues.stream().map(cue -> cue.track(target.hard())).toList(),
                    after.stream().map(cue -> cue.track(cleanup)).toList(), cleanup);
        }

        void confirm(Request expected) {
            Plan actual = plan(expected.timeline);
            if (!actual.confirmation.equals(expected)) throw Block.ACTIVATION_CONFLICT.error();
            if (!actual.reasons.isEmpty()) throw actual.reasons.getFirst().error();
        }
    }
}
