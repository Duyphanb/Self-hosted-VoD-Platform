package com.vodplatform.shared.web;

import org.slf4j.MDC;
import org.springframework.core.task.TaskDecorator;

/** Propagate only the request id. Never copy other thread or authentication state. */
public final class RequestIdContext implements AutoCloseable {
    public static final String KEY = "requestId";
    private final String previous = MDC.get(KEY);

    public RequestIdContext(String id) {
        set(id);
    }

    private static void set(String id) {
        if (id == null) {
            MDC.remove(KEY);
        } else {
            MDC.put(KEY, id);
        }
    }

    @Override
    public void close() {
        // A nested ERROR dispatch or an inline task can return to a still active outer request.
        set(previous);
    }

    public static TaskDecorator decorator() {
        return task -> {
            String id = MDC.get(KEY);
            return () -> {
                try (var ignored = new RequestIdContext(id)) {
                    task.run();
                }
            };
        };
    }
}
