package com.vodplatform.encoding.persistence;

import static com.vodplatform.catalog.persistence.ConstraintViolations.isViolationOf;
import static org.assertj.core.api.Assertions.assertThat;

import java.sql.SQLException;
import org.hibernate.exception.ConstraintViolationException;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;

class EncodingConstraintsTest {

    @Test
    void matchesTheBarePostgresqlIndexNameThroughTheCauseChain() {
        Throwable failure = new IllegalStateException(new DataIntegrityViolationException("duplicate",
                violation("ux_video_assets_episode_in_flight")));

        assertThat(isViolationOf(
                failure, EncodingConstraints.VIDEO_ASSETS_EPISODE_IN_FLIGHT)).isTrue();
        assertThat(isViolationOf(failure, EncodingConstraints.VIDEO_ASSETS_RAW_OBJECT)).isFalse();
    }

    @Test
    void matchesTheQualifiedCaseInsensitiveH2Name() {
        Throwable failure = violation("PUBLIC.UX_VIDEO_ASSETS_RAW_OBJECT INDEX PUBLIC.UX_VIDEO_ASSETS_RAW_OBJECT_INDEX_7");

        assertThat(isViolationOf(failure, EncodingConstraints.VIDEO_ASSETS_RAW_OBJECT)).isTrue();
        assertThat(isViolationOf(
                failure, EncodingConstraints.VIDEO_ASSETS_EPISODE_IN_FLIGHT)).isFalse();
    }

    @Test
    void matchesAQuotedSchemaQualifiedName() {
        assertThat(isViolationOf(violation("\"public\".\"ux_encoding_jobs_asset_attempt\""),
                EncodingConstraints.ENCODING_JOBS_ASSET_ATTEMPT)).isTrue();
    }

    @Test
    void rejectsPrefixesMessagesAndUnknownNames() {
        assertThat(isViolationOf(violation("ux_video_assets_episode_in_flight_old"),
                EncodingConstraints.VIDEO_ASSETS_EPISODE_IN_FLIGHT)).isFalse();
        assertThat(isViolationOf(
                violation(null), EncodingConstraints.VIDEO_ASSETS_EPISODE_IN_FLIGHT)).isFalse();
        assertThat(isViolationOf(new IllegalStateException("ux_video_assets_episode_in_flight"),
                EncodingConstraints.VIDEO_ASSETS_EPISODE_IN_FLIGHT)).isFalse();
        assertThat(isViolationOf(
                null, EncodingConstraints.VIDEO_ASSETS_EPISODE_IN_FLIGHT)).isFalse();
    }

    private static ConstraintViolationException violation(String name) {
        return new ConstraintViolationException("duplicate", new SQLException("duplicate"), name);
    }
}
