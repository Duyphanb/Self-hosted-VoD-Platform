package com.vodplatform.common.support;

import com.vodplatform.catalog.persistence.Movie;
import com.vodplatform.catalog.persistence.MovieRepository;
import com.vodplatform.catalog.persistence.MovieStatus;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

/** Rows needed to set up full-context tests without relying on the endpoint under test. */
public final class DatabaseFixtures {
    private DatabaseFixtures() {
    }

    public static void insertUser(JdbcTemplate jdbc, UUID id, String email, String passwordHash,
            String displayName, Timestamp at) {
        jdbc.update("""
                insert into users (id, email, password_hash, display_name, status, created_at, updated_at)
                values (?, ?, ?, ?, 'ACTIVE', coalesce(?, now()), coalesce(?, now()))
                """, id, email, passwordHash, displayName, at, at);
    }

    public static void removeUser(JdbcTemplate jdbc, UUID id) {
        jdbc.update("delete from users where id = ?", id);
    }

    public static void insertTitle(JdbcTemplate jdbc, UUID id, String name, String slug, String description,
            String status, String contentType, Integer year, Timestamp created, Timestamp updated) {
        jdbc.update("""
                insert into titles (id, title, slug, description, status, content_type, release_year,
                                    created_at, updated_at)
                values (?, ?, ?, ?, ?, ?, ?, coalesce(?, now()), coalesce(?, now()))
                """, id, name, slug, description, status, contentType, year, created, updated);
    }

    /** Persists the film and its automatic episode through the existing JPA fixture path. */
    public static UUID saveFilmTitle(MovieRepository movies, String name, String slugPrefix, String description,
            int releaseYear, MovieStatus status, Instant created) {
        UUID id = UUID.randomUUID();
        movies.saveAndFlush(new Movie(id, name, slugPrefix + id, description, releaseYear, null, status, created));
        return id;
    }

    public static void insertAsset(JdbcTemplate jdbc, UUID id, UUID episodeId, String status, Integer duration,
            Timestamp created, Timestamp updated) {
        insertAsset(jdbc, id, episodeId, status, duration, "fixture", id.toString(), null, null, created, updated);
    }

    public static void insertAsset(JdbcTemplate jdbc, UUID id, UUID episodeId, String status, Integer duration,
            String rawBucket, String rawKey, String hlsBucket, String hlsKey, Timestamp created, Timestamp updated) {
        jdbc.update("""
                insert into video_assets (id, episode_id, status, duration_seconds, raw_bucket, raw_object_key,
                                          hls_bucket, hls_master_object_key, created_at, updated_at)
                values (?, ?, ?, ?, ?, ?, ?, ?, coalesce(?, now()), coalesce(?, now()))
                """, id, episodeId, status, duration, rawBucket, rawKey, hlsBucket, hlsKey, created, updated);
    }

    public static void removeRelease(JdbcTemplate jdbc, UUID asset) {
        jdbc.update("delete from vietsub_history where asset_id=?", asset);
        jdbc.update("delete from subtitle_tracks where asset_id=?", asset);
        jdbc.update("delete from subtitle_sets where asset_id=?", asset);
    }

    public static void removeAssets(JdbcTemplate jdbc, UUID episode) {
        jdbc.queryForList("select id from video_assets where episode_id=?", UUID.class, episode)
                .forEach(asset -> removeRelease(jdbc, asset));
        if (jdbc.queryForObject("select count(*) from episodes where id=? and active_video_asset_id is not null",
                Integer.class, episode) == 0) {
            jdbc.update("delete from video_assets where episode_id=?", episode);
        }
    }

    public static void insertApproved(JdbcTemplate jdbc, UUID id, UUID episode, Integer duration,
                                      Timestamp at, UUID reviewer) {
        insertAsset(jdbc, id, episode, "READY", duration, "fixture", id.toString(), "vod-hls",
                "video-assets/" + id + "/attempt-1/master.m3u8", at, at);
        approveHard(jdbc, id, reviewer, 1);
    }

    public static void approveHard(JdbcTemplate jdbc, UUID id, UUID reviewer, int attempt) {
        approveCandidate(jdbc, id, reviewer, attempt);
        selectApproved(jdbc, id);
    }

    public static void selectApproved(JdbcTemplate jdbc, UUID asset) {
        // Some read tests start with a legacy published shell. First selection always happens privately.
        var restore = jdbc.queryForList("""
                select t.id as title, e.id as episode, t.content_type='MOVIE' as movie,
                       case when t.content_type='MOVIE' then t.status else e.status end as previous
                from titles t join episodes e on e.title_id=t.id join video_assets a on a.episode_id=e.id
                where a.id=? and e.active_video_asset_id is null
                  and (case when t.content_type='MOVIE' then t.status else e.status end)<>'DRAFT'
                """, asset);
        for (var row : restore) {
            if ((boolean) row.get("movie")) jdbc.update("update titles set status='DRAFT' where id=?", row.get("title"));
            else jdbc.update("update episodes set status='DRAFT' where id=?", row.get("episode"));
        }
        jdbc.update("""
                with selected as (
                    update video_assets set timeline_id=coalesce(
                        (select a.timeline_id from episodes e join video_assets a on a.id=e.active_video_asset_id
                         where e.id=video_assets.episode_id), gen_random_uuid())
                    where id=? returning episode_id,id
                )
                update episodes e set active_video_asset_id=s.id, activation_generation=activation_generation+1
                from selected s where e.id=s.episode_id
                """, asset);
        for (var row : restore) {
            if ((boolean) row.get("movie")) {
                jdbc.update("update titles set status=? where id=?", row.get("previous"), row.get("title"));
            } else {
                jdbc.update("update episodes set status=? where id=?", row.get("previous"), row.get("episode"));
            }
        }
    }

    public static void approveCandidate(JdbcTemplate jdbc, UUID id, UUID reviewer, int attempt) {
        readyJob(jdbc, id, attempt);
        jdbc.update("insert into subtitle_sets values (?,0)", id);
        jdbc.update("""
                insert into vietsub_history(asset_id,revision,episode_id,attempt,set_revision,status,mode,
                        digests,reviewer,evidence)
                select id,1,episode_id,?,0,'APPROVED','HARD','{}',?,'{"decision":"APPROVE","mode":"HARD"}'
                from video_assets where id=?
                """, String.valueOf(attempt), reviewer, id);
    }

    public static void readyJob(JdbcTemplate jdbc, UUID asset, int attempt) {
        jdbc.update("""
                insert into encoding_jobs(id, video_asset_id, status, attempt, queued_at, finished_at)
                values (?,?,'READY',?,now(),now()) on conflict (video_asset_id,attempt) do nothing
                """, UUID.randomUUID(), asset, attempt);
    }

    public static void insertProgress(JdbcTemplate jdbc, UUID userId, UUID episodeId, int position,
            Integer duration, boolean finished, Timestamp played, Timestamp created) {
        jdbc.update("""
                insert into playback_progress (user_id, episode_id, current_seconds, duration_seconds, finished,
                                               last_played_at, created_at, updated_at, timeline_id)
                values (?, ?, ?, ?, ?, ?, ?, ?, coalesce((select a.timeline_id from episodes e
                    join video_assets a on a.id=e.active_video_asset_id where e.id=?), gen_random_uuid()))
                """, userId, episodeId, position, duration, finished, played, created, created, episodeId);
    }
}
