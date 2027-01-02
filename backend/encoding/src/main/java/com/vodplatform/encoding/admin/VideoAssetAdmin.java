package com.vodplatform.encoding.admin;

import com.vodplatform.encoding.persistence.VideoAssetStatus;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.UUID;

public record VideoAssetAdmin(
        UUID id, UUID titleId, String titleName, UUID episodeId, String episodeLabel, VideoAssetStatus status,
        Integer durationSeconds, Integer width, Integer height, String codec, String failureCode, String failureReason,
        Integer latestAttempt, Instant queuedAt, Instant startedAt, Instant finishedAt, boolean retryEligible,
        boolean superseded, boolean active, boolean candidate, boolean retired, Instant createdAt, Instant updatedAt) {

    static VideoAssetAdmin read(ResultSet row) throws SQLException {
        var status = VideoAssetStatus.valueOf(row.getString("status"));
        boolean latest = row.getBoolean("newest");
        boolean failed = status == VideoAssetStatus.FAILED;
        var failure = failed ? EncodingFailure.fromStorage(row.getString("failure_reason")) : null;
        boolean active = row.getBoolean("is_current");
        boolean retired = row.getBoolean("retired");
        boolean candidate = status == VideoAssetStatus.READY && !active && !retired && !row.getBoolean("has_timeline");
        boolean historical = (status == VideoAssetStatus.READY && !active && !candidate) || (failed && !latest);
        return new VideoAssetAdmin(
                row.getObject("id", UUID.class), row.getObject("title_id", UUID.class), row.getString("title"),
                row.getObject("episode_id", UUID.class), row.getString("episode_label"), status,
                row.getObject("duration_seconds", Integer.class), row.getObject("width", Integer.class),
                row.getObject("height", Integer.class), row.getString("codec"),
                failure == null ? null : failure.name(), failure == null ? null : failure.reason(),
                row.getObject("attempt", Integer.class), time(row, "queued_at"), time(row, "started_at"),
                time(row, "finished_at"), failed && latest, historical, active, candidate, retired,
                time(row, "created_at"), time(row, "updated_at"));
    }

    static Instant time(ResultSet row, String column) throws SQLException {
        var timestamp = row.getTimestamp(column);
        return timestamp == null ? null : timestamp.toInstant();
    }
}
