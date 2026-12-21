package com.vodplatform.common.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.storage.ObjectStorage;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.TransactionSystemException;

class ImageJobsTests {
    @Test
    void lostStagingCommitResponseRequiresLookupBeforeAnyStorageWrite() {
        var jdbc = mock(JdbcTemplate.class);
        var manager = mock(PlatformTransactionManager.class);
        var storage = mock(ObjectStorage.class);
        var status = mock(TransactionStatus.class);
        var intent = new ImageJobs.Intent(UUID.randomUUID(), UUID.randomUUID(), "poster", UUID.randomUUID());
        var reservation = mock(UploadReservations.Request.class);
        when(manager.getTransaction(any())).thenReturn(status);
        doThrow(new TransactionSystemException("lost reply")).when(manager).commit(status);
        when(jdbc.queryForList(anyString(), org.mockito.ArgumentMatchers.eq(String.class),
                org.mockito.ArgumentMatchers.eq(intent.title()))).thenReturn(List.of("DRAFT"));
        when(jdbc.queryForObject(anyString(), org.mockito.ArgumentMatchers.eq(Integer.class))).thenReturn(0);
        when(jdbc.update(anyString(), any(Object[].class))).thenReturn(1);
        var jobs = new ImageJobs(jdbc, manager, storage, null, true, "art");
        var error = catchThrowableOfType(ApiException.class, () -> jobs.begin(intent, reservation));
        assertThat(error.getStatus()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
        assertThat(error.getCode()).isEqualTo("UPLOAD_OUTCOME_UNKNOWN");
        verifyNoInteractions(storage);
    }
}
