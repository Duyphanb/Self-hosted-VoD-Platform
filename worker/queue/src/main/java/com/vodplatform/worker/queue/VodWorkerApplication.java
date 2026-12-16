package com.vodplatform.worker.queue;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication(scanBasePackages = "com.vodplatform.worker")
public class VodWorkerApplication {

    public static void main(String[] args) {
        // The isolated supervisor never starts Spring, a listener, a web server or any service client.
        if (args.length == 1 && "--media-sandbox".equals(args[0])) {
            SandboxSupervisor.start();
            return;
        }
        SpringApplication.run(VodWorkerApplication.class, args);
    }
}
