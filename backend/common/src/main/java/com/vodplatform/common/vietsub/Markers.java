package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.MarkerSet.conflict;
import static com.vodplatform.common.vietsub.MarkerTimes.invalid;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;
import java.util.UUID;
import tools.jackson.databind.JsonNode;

/** Binding values are strings so that no database generation loses precision in JavaScript. */
final class Markers {
    private Markers() {}

    enum Action { READ, SAVE, CONFIRM, DISCARD, PLAN, COPY }

    record Identity(UUID titleId, UUID episodeId, String orderVersion, UUID videoAssetId,
                    String attempt, String activationGeneration, String revision) {
        Binding binding() {
            return new Binding(attempt, activationGeneration, revision);
        }
    }

    record Copy(Identity source, Identity target, long offsetMs) {
        void validate(UUID id) {
            if (source == null || target == null || !id.equals(target.videoAssetId)
                    || source.videoAssetId == null || id.equals(source.videoAssetId)
                    || source.titleId == null || !source.titleId.equals(target.titleId)
                    || source.episodeId == null || target.episodeId == null) throw invalid("copy");
            version(source.orderVersion);
            version(target.orderVersion);
            source.binding().validate();
            target.binding().validate();
        }
    }

    record Binding(String attempt, String activationGeneration, String revision) {
        void validate() {
            version(attempt);
            version(activationGeneration);
            version(revision);
            if (attempt.equals("0")) throw invalid("attempt");
        }

        void require(Identity actual) {
            if (!equals(actual.binding())) throw conflict();
        }
    }

    private static void version(String text) {
        if (text == null || !text.matches("0|[1-9][0-9]{0,18}")) throw invalid("version");
        try {
            Long.parseLong(text);
        } catch (NumberFormatException overflow) {
            throw invalid("version");
        }
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Draft(String attempt, String activationGeneration, String revision, MarkerTimes.Range opening,
                 MarkerTimes.Range ending, List<MarkerTimes.Chapter> chapters) {
        static Draft from(Identity id, MarkerTimes data) {
            return data == null ? null : new Draft(id.attempt, id.activationGeneration, id.revision,
                    data.opening(), data.ending(), data.chapters());
        }

        Binding binding() {
            return new Binding(attempt, activationGeneration, revision);
        }

        MarkerTimes times() {
            return new MarkerTimes(opening, ending, chapters);
        }
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Confirmed(String revision, MarkerTimes.Range opening, MarkerTimes.Range ending,
                     List<MarkerTimes.Chapter> chapters) {
        static Confirmed from(String revision, MarkerTimes times) {
            return times == null ? null : new Confirmed(revision, times.opening(), times.ending(), times.chapters());
        }
    }

    record Candidates(String status, List<MarkerTimes.Chapter> chapters) {}

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record State(UUID titleId, UUID episodeId, String orderVersion, UUID videoAssetId, String attempt,
                 String activationGeneration, String revision, boolean active, UUID timelineId,
                 Long playableEndMs, JsonNode sourceStreams, Candidates chapterCandidates, Draft draft,
                 String confirmedRevision, String origin, Confirmed confirmed) {}
}
