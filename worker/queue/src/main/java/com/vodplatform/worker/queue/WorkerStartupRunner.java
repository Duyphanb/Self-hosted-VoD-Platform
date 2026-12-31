package com.vodplatform.worker.queue;

import com.vodplatform.worker.cleanup.WorkerStartupRecovery;
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

@Component
public final class WorkerStartupRunner implements ApplicationRunner {
    private final WorkerStartupRecovery recovery;
    private final WorkerDiskAdmission admission;
    private final SimpleMessageListenerContainer listener;

    public WorkerStartupRunner(WorkerStartupRecovery recovery, SimpleMessageListenerContainer listener,
                               WorkerDiskAdmission admission) {
        this.admission = admission;
        this.recovery = recovery;
        this.listener = listener;
    }

    @Override
    public void run(ApplicationArguments args) {
        admission.awaitPredecessorTail();
        recovery.recover();
        admission.register();
        try {
            listener.start();
        } catch (RuntimeException ignored) {
            throw new IllegalStateException("Worker startup could not start the encoding listener");
        }
    }
}
