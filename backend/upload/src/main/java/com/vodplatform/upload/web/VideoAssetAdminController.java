package com.vodplatform.upload.web;

import com.vodplatform.encoding.admin.AssetFilters;
import com.vodplatform.encoding.admin.AssetHistory;
import com.vodplatform.encoding.admin.EncodingRetry;
import com.vodplatform.shared.web.RequestIds;
import com.vodplatform.upload.VideoAssetStatusResponse;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin/video-assets")
@PreAuthorize("hasRole('ADMIN')")
public class VideoAssetAdminController {
    private final AssetHistory history;
    private final EncodingRetry retry;

    public VideoAssetAdminController(AssetHistory history, EncodingRetry retry) {
        this.history = history;
        this.retry = retry;
    }

    @GetMapping
    public AssetHistory.Result list(@RequestParam MultiValueMap<String, String> query) {
        return history.list(AssetFilters.parse(query));
    }

    @PostMapping("/{videoAssetId}/retry")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public VideoAssetStatusResponse retry(@PathVariable String videoAssetId, HttpServletRequest request) {
        var id = AssetFilters.assetId(videoAssetId);
        retry.retry(id, RequestIds.existing(request));
        return VideoAssetStatusResponse.queued(id);
    }
}
