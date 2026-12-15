package com.vodplatform.common.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.vodplatform.encoding.exception.UploadDatabaseException;
import com.vodplatform.upload.exception.UploadCapacityException;

import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

class UploadReservationsTests {

    private final UploadLedger ledger = mock(UploadLedger.class);
    private final UploadFixture.Disk disk = new UploadFixture.Disk();
    private final UploadReservations reservations = new UploadReservations(ledger, disk, 512, disk);

    @Test
    void cannotReserveUntilStartupWaitAndRegistrationCommit() {
        disk.advance(14);
        reservations.maintain();
        assertThatThrownBy(() -> reservations.reserve(10)).isInstanceOf(UploadCapacityException.class);
        verifyNoInteractions(ledger);

        when(ledger.register(disk.total(), UploadFixture.Disk.HEADROOM))
                .thenThrow(new IllegalStateException()).thenReturn(List.of(UUID.randomUUID()));
        disk.advance(1);
        reservations.maintain();
        assertThatThrownBy(() -> reservations.reserve(10)).isInstanceOf(UploadCapacityException.class);
        reservations.maintain();
        when(ledger.reserve(any(), eq(20L), any())).thenReturn("GRANTED");
        var request = reservations.reserve(10);
        request.close();
        request.close();
        verify(ledger).release(any());
    }

    @Test
    void storageTailStartsAfterLastCallAndNeverReleasesAWriter() {
        disk.advance(15);
        reservations.maintain();
        when(ledger.reserve(any(), eq(200L), any())).thenReturn("GRANTED");
        var request = reservations.reserve(100);
        request.storageEnded();
        disk.advance(120);
        reservations.maintain();
        verify(ledger, never()).release(any());

        request.storageEnded();
        disk.advance(2);
        request.close();
        disk.advance(12);
        reservations.maintain();
        verify(ledger, never()).release(any());

        disk.advance(1);
        reservations.maintain();
        verify(ledger).release(any());
    }

    @Test
    void ambiguousInsertAndFailedReleaseStayRegisteredUntilReleaseRetrySucceeds() {
        disk.advance(15);
        reservations.maintain();
        var inserted = new AtomicReference<UUID>();
        when(ledger.reserve(any(), anyLong(), any())).thenAnswer(call -> {
            inserted.set(call.getArgument(0));
            throw new IllegalStateException("ambiguous commit");
        });
        doThrow(new IllegalStateException()).doThrow(new IllegalStateException()).doNothing()
                .when(ledger).release(any());
        assertThatThrownBy(() -> reservations.reserve(50)).isInstanceOf(UploadCapacityException.class);
        reservations.maintain();
        verify(ledger, times(2)).release(inserted.get());
        reservations.maintain();
        reservations.maintain();
        verify(ledger, times(3)).release(inserted.get());
    }

    @Test
    void inaccessibleSpoolAndFailedSubjectReportFailClosed() throws IOException {
        var broken = mock(UploadReservations.Space.class);
        when(broken.total()).thenThrow(new IOException());
        var unregistered = new UploadReservations(ledger, broken, 512, disk);
        disk.advance(15);
        unregistered.maintain();
        assertThatThrownBy(() -> unregistered.reserve(8)).isInstanceOf(UploadCapacityException.class);
        verifyNoInteractions(ledger);

        reservations.maintain();
        when(ledger.reserve(any(), anyLong(), any())).thenReturn("GRANTED");
        var asset = UUID.randomUUID();
        doThrow(new IllegalStateException()).when(ledger).report(any(), eq(5L), eq(asset));
        try (var request = reservations.reserve(8)) {
            assertThatThrownBy(() -> request.spooled(asset, 5)).isInstanceOf(UploadDatabaseException.class);
        }
        verify(ledger).release(any());
    }

    @Test
    void lostReductionReplyRetriesBeforeTomcatMayUnlinkAndKeepsTheStoredObjectCredit() {
        disk.advance(15);
        reservations.maintain();
        when(ledger.reserve(any(), anyLong(), any())).thenReturn("GRANTED");
        var request = reservations.reserve(100);
        request.spooled(UUID.randomUUID(), 80);
        request.storageEnded();
        request.stored(80);
        doThrow(new IllegalStateException("lost reply")).doNothing().when(ledger).report(any(), eq(80L), eq(null));
        request.beforeSpoolCleanup();
        verify(ledger, times(2)).report(any(), eq(80L), eq(null));
        verify(ledger, never()).release(any());
        request.close();
        disk.advance(15);
        reservations.maintain();
        verify(ledger).release(any());
    }

    @Test
    void headroomCannotBeDisabledOrOverflow() {
        assertThatThrownBy(() -> new UploadReservations(ledger, disk, 479, disk))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new UploadReservations(ledger, disk, Long.MAX_VALUE, disk))
                .isInstanceOf(ArithmeticException.class);
    }
}
