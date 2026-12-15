package com.vodplatform.common.web;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Duration;

/** Isolated clock and capacity for cached test contexts sharing one PostgreSQL server. */
@Import(UploadFixture.Disk.class)
public interface UploadFixture {

    @TestConfiguration(proxyBeanMethods = false)
    @Primary
    class Disk implements UploadAdmissionConfiguration.Ticker, UploadReservations.Space {
        public static final long HEADROOM = 512L << 20;
        public volatile long usable;
        private volatile long now;

        @Override
        public long total() {
            return 64L << 30;
        }

        @Override
        public long free() {
            return usable;
        }

        @Override
        public long getAsLong() {
            return now;
        }

        public void advance(int seconds) {
            now += Duration.ofSeconds(seconds).toNanos();
        }
    }

    @BeforeEach
    default void register(@Autowired Disk disk, @Autowired UploadReservations reservations) {
        disk.usable = disk.total();
        disk.advance(15);
        reservations.maintain();
    }

    @AfterEach
    default void drain(@Autowired Disk disk, @Autowired UploadReservations reservations,
            @Autowired JdbcTemplate jdbc) throws Exception {
        // The HTTP response can arrive before the outer filter finishes its finally block.
        for (int i = 0; i < 100; i++) {
            disk.advance(15);
            reservations.maintain();
            if (count(jdbc) == 0) return;
            Thread.sleep(20);
        }
        assertThat(count(jdbc)).isZero();
    }

    private static int count(JdbcTemplate jdbc) {
        return jdbc.queryForObject("select count(*) from disk_reservations where holder_role='BACKEND'", Integer.class);
    }

    @AfterAll
    static void forgetHolder(@Autowired JdbcTemplate jdbc) {
        jdbc.update("delete from disk_ledger_holders where role='BACKEND'");
    }
}
