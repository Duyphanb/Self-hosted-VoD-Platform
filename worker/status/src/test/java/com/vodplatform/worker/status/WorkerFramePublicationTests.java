package com.vodplatform.worker.status;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.status.WorkerJobStatus.Attempt;
import com.vodplatform.worker.status.WorkerJobStatus.FinishOutcome;
import com.vodplatform.worker.status.WorkerJobStatus.HlsObject;
import com.vodplatform.worker.status.WorkerJobStatus.Manifest;
import com.vodplatform.worker.status.WorkerJobStatus.Ready;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class WorkerFramePublicationTests {
    private final DataSource source = mock(DataSource.class);
    private final Connection connection = mock(Connection.class);
    private final Savepoint point = mock(Savepoint.class);
    private final PreparedStatement publish = mock(PreparedStatement.class);
    private final Attempt attempt = new Attempt(UUID.randomUUID(), UUID.randomUUID(), 1);
    private final Ready ready = new Ready(new HlsObject("hls", "master.m3u8"),
            new MediaMetadata(Duration.ofSeconds(6), 320, 180, 0, false, "h264", null),
            List.of(), new Manifest(UUID.randomUUID(), 0, 0, 0, 0, 0, List.of()));

    @BeforeEach
    void readyPair() throws SQLException {
        var pair = mock(PreparedStatement.class);
        var rows = mock(ResultSet.class);
        when(source.getConnection()).thenReturn(connection);
        when(connection.prepareStatement(contains("FROM video_assets WHERE"))).thenReturn(pair);
        when(connection.prepareStatement(contains("FROM encoding_jobs job"))).thenReturn(pair);
        when(connection.prepareStatement(contains("UPDATE video_assets"))).thenReturn(pair);
        when(connection.prepareStatement(contains("UPDATE encoding_jobs"))).thenReturn(pair);
        when(pair.executeUpdate()).thenReturn(1);
        when(pair.executeQuery()).thenReturn(rows);
        when(rows.next()).thenReturn(true);
        when(rows.getString("status")).thenReturn("PROCESSING");
        when(connection.setSavepoint()).thenReturn(point);
        when(connection.prepareStatement(contains("publish_frame"))).thenReturn(publish);
    }

    @ParameterizedTest
    @ValueSource(strings = {"42501", "42883", "23514", "22023", "P0001", "57014", "55P03"})
    void optionalRejectionRollsBackOnlyTheFrame(String state) throws SQLException {
        when(publish.execute()).thenThrow(new SQLException("fixture", state));
        var finish = new WorkerJobStatus(source).finish(attempt, ready);
        assertThat(finish.outcome()).isEqualTo(FinishOutcome.COMPLETED);
        var order = inOrder(connection);
        order.verify(connection).rollback(point);
        order.verify(connection).releaseSavepoint(point);
        order.verify(connection).commit();
        verify(connection, never()).rollback();
    }

    @org.junit.jupiter.api.Test
    void failedSavepointRollbackAbortsTheWholePair() throws SQLException {
        when(publish.execute()).thenThrow(new SQLException("fixture", "57014"));
        doThrow(new SQLException("fixture", "08006")).when(connection).rollback(point);
        assertThatThrownBy(() -> new WorkerJobStatus(source).finish(attempt, ready))
                .isInstanceOfSatisfying(SQLException.class, error -> assertThat(error.getSQLState()).isEqualTo("08006"));
        verify(connection).rollback();
        verify(connection, never()).commit();
    }

    @ParameterizedTest
    @ValueSource(strings = {"40P01", "40001", "08006", "57P01"})
    void transactionFailureRetainsTheOriginalRetryPolicy(String state) throws SQLException {
        when(publish.execute()).thenThrow(new SQLException("fixture", state));
        assertThatThrownBy(() -> new WorkerJobStatus(source).finish(attempt, ready))
                .isInstanceOfSatisfying(SQLException.class, error -> assertThat(error.getSQLState()).isEqualTo(state));
        verify(connection).rollback();
        verify(connection, never()).commit();
    }
}
