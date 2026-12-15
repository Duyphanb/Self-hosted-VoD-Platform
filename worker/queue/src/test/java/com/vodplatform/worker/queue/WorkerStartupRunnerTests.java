package com.vodplatform.worker.queue;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.vodplatform.worker.cleanup.WorkerStartupRecovery;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer;

class WorkerStartupRunnerTests {
    private final WorkerStartupRecovery recovery = mock(WorkerStartupRecovery.class);
    private final SimpleMessageListenerContainer listener = mock(SimpleMessageListenerContainer.class);
    private final WorkerDiskAdmission admission = mock(WorkerDiskAdmission.class);
    private final WorkerStartupRunner runner = new WorkerStartupRunner(recovery, listener, admission);

    @Test
    void startsOnlyAfterRecovery() {
        runner.run(null);
        var order = inOrder(recovery, admission, listener);
        order.verify(recovery).recover();
        order.verify(admission).register();
        order.verify(listener).start();
    }

    @Test
    void ledgerFailureStopsStartupBeforeTheListener() {
        doThrow(new IllegalStateException("fixture")).when(admission).register();
        assertThrows(IllegalStateException.class, () -> runner.run(null));
        verify(listener, never()).start();
    }

    @Test
    void leavesListenerStoppedIfRecoveryCannotFinish() {
        doThrow(new IllegalStateException("Worker startup database recovery could not complete"))
                .when(recovery).recover();
        assertThrows(IllegalStateException.class, () -> runner.run(null));
        verify(listener, never()).start();
    }
}
