package com.vodplatform.upload.web;

import com.vodplatform.encoding.admin.AssetFilters;
import com.vodplatform.encoding.admin.EncodingQueue;
import com.vodplatform.encoding.admin.QueueControls;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin/encoding-queue")
@PreAuthorize("hasRole('ADMIN')")
public class EncodingQueueController {
    private final EncodingQueue queue;
    private final QueueControls controls;

    public EncodingQueueController(EncodingQueue queue, QueueControls controls) {
        this.queue = queue;
        this.controls = controls;
    }

    @GetMapping
    public EncodingQueue.Result list(@RequestParam MultiValueMap<String, String> query) {
        return queue.list(AssetFilters.parse(query), query.containsKey("view") ? query.getFirst("view") : "NEXT");
    }

    @PutMapping
    public QueueControls.Result pause(@RequestBody QueueControls.Pause command) {
        return controls.pause(command);
    }

    @PutMapping("/jobs/{jobId}")
    public ResponseEntity<QueueControls.Result> change(@PathVariable UUID jobId,
                                                       @RequestBody QueueControls.Change command) {
        var result = controls.change(jobId, command);
        return ResponseEntity.status("STOPPING".equals(result.phase()) ? 202 : 200).body(result);
    }
}
