package com.vodplatform.worker.queue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.UUID;
import java.util.function.Supplier;
import javax.sql.DataSource;

/** The domain lock covers both the filesystem sample and its use by the admission function. */
final class WorkerDiskLedger {
    enum Decision { GRANTED, PAUSED, SHORT, MISMATCH }

    private final DataSource source;
    private final Path root;
    private final long headroom;
    private final WorkerDiskBudget.FreeSpace freeSpace;
    private final UUID incarnation = UUID.randomUUID();

    WorkerDiskLedger(DataSource source, Path root, long headroom, WorkerDiskBudget.FreeSpace freeSpace) {
        this.source = source;
        this.root = root;
        this.headroom = headroom;
        this.freeSpace = freeSpace;
    }

    UUID incarnation() {
        return incarnation;
    }

    void register() throws SQLException {
        locked(connection -> query(connection, "SELECT disk_register('WORKER', ?, ?, ?)",
                incarnation, Files.getFileStore(root).getTotalSpace(), headroom));
    }

    Decision reserve(UUID id, UUID job, long total, boolean finalize) throws SQLException {
        String result = locked(connection -> query(connection, "SELECT disk_reserve('WORKER', ?, ?, ?, ?, ?, ?)",
                incarnation, id, job, total, freeSpace.bytes(root), finalize));
        return Decision.valueOf(result);
    }

    Decision reserveSandbox(UUID id, UUID job, long total) throws SQLException {
        String result = locked(connection -> query(connection, "SELECT public.disk_reserve_sandbox(?, ?, ?, ?, ?)",
                incarnation, id, job, total, freeSpace.bytes(root)));
        return Decision.valueOf(result);
    }

    void releaseSandbox(UUID id) throws SQLException {
        locked(connection -> query(connection, "SELECT public.disk_release_sandbox(?, ?)", incarnation, id));
    }

    void report(UUID id, long bytes) throws SQLException {
        locked(connection -> query(connection, "SELECT disk_report('WORKER', ?, ?, ?, null::uuid)",
                incarnation, id, bytes));
    }

    void release(UUID id, boolean clearHold) throws SQLException {
        locked(connection -> query(connection, "SELECT disk_release('WORKER', ?, ?, ?)", incarnation, id, clearHold));
    }

    void reconcile(Supplier<UUID[]> known) throws SQLException {
        // Snapshot after locking. Otherwise a new reservation could commit between snapshot and lock.
        locked(connection -> query(connection, "SELECT disk_reconcile('WORKER', ?, ?)",
                incarnation, connection.createArrayOf("uuid", known.get())));
    }

    private String locked(Operation operation) throws SQLException {
        try (var connection = source.getConnection()) {
            connection.setAutoCommit(false);
            try {
                try (var lock = connection.prepareStatement(
                        "SELECT mode FROM disk_domains WHERE name = 'media' FOR UPDATE");
                        var rows = lock.executeQuery()) {
                    if (!rows.next()) throw new SQLException("Missing media domain");
                }
                String result = operation.execute(connection);
                connection.commit();
                return result;
            } catch (IOException | SQLException | RuntimeException failure) {
                connection.rollback();
                throw failure;
            }
        } catch (IOException ignored) {
            throw new SQLException("Cannot measure worker filesystem");
        }
    }

    private static String query(Connection connection, String sql, Object... arguments) throws SQLException {
        try (var statement = connection.prepareStatement(sql)) {
            for (int i = 0; i < arguments.length; i++) statement.setObject(i + 1, arguments[i]);
            try (var rows = statement.executeQuery()) {
                if (!rows.next()) throw new SQLException("Missing disk ledger result");
                return rows.getString(1);
            }
        }
    }

    @FunctionalInterface
    private interface Operation {
        String execute(Connection connection) throws SQLException, IOException;
    }
}
