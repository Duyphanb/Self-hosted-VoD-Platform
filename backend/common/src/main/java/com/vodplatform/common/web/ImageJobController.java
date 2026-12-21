package com.vodplatform.common.web;

import com.vodplatform.shared.error.ApiException;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ImageJobController {
    private final ImageJobs jobs;

    ImageJobController(ImageJobs jobs) {
        this.jobs = jobs;
    }

    @GetMapping("/api/v1/admin/titles/{id}/images/{kind:poster|backdrop}/jobs/by-request/{key}")
    @PreAuthorize("hasRole('ADMIN')")
    public ImageJobs.Snapshot status(Authentication authentication, @PathVariable UUID id,
            @PathVariable String kind, @PathVariable UUID key) {
        var intent = new ImageJobs.Intent(UUID.fromString(authentication.getName()), id, kind, key);
        ImageJobs.Snapshot result;
        try {
            result = jobs.find(intent, false);
        } catch (org.springframework.dao.DataAccessException unavailable) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE", "Status unavailable");
        }
        if (result == null) throw new ApiException(HttpStatus.NOT_FOUND, "IMAGE_JOB_NOT_FOUND", "Job not found");
        return result;
    }
}
