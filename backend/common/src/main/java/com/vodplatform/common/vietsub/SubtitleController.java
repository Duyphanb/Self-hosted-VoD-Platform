package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.CueParser.invalid;

import org.springframework.security.core.Authentication;
import org.springframework.web.context.request.async.DeferredResult;
import com.vodplatform.shared.web.RequestIds;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.security.Principal;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

@RestController
class SubtitleController {
    private static final String BASE = "/api/v1/admin/video-assets/{asset}";
    private static final String TRACKS = BASE + "/subtitles";
    private final Semaphore slots = new Semaphore(2);
    private final SubtitleService service;

    SubtitleController(SubtitleService service) {
        this.service = service;
    }

    int availableSlots() {
        return slots.availablePermits();
    }

    @GetMapping(TRACKS)
    Object list(@PathVariable UUID asset) {
        return service.snapshot(asset, "list");
    }

    @GetMapping(BASE + "/preview")
    Object preview(@PathVariable UUID asset, Principal actor) {
        Object result = service.snapshot(asset, "preview");
        LoggerFactory.getLogger(SubtitleController.class).info("Preview adminId={} assetId={} requestId={}",
                actor.getName(), asset, RequestIds.current().orElse(null));
        return result;
    }

    @GetMapping(BASE + "/vietsub-review")
    Object review(@PathVariable UUID asset) {
        return service.snapshot(asset, "review");
    }

    @PostMapping(TRACKS)
    @ResponseStatus(HttpStatus.CREATED)
    DeferredResult<Object> add(@PathVariable UUID asset, HttpServletRequest request) throws IOException {
        return replace(asset, null, request);
    }

    @PutMapping(TRACKS + "/{track:[0-9a-fA-F-]{36}}")
    DeferredResult<Object> replace(@PathVariable UUID asset, @PathVariable UUID track,
                                   HttpServletRequest request) throws IOException {
        Authentication actor = actor(request);
        return new SubtitleBody(request, slots, input ->
                service.write(asset, track, "upload", input.metadata(), input, actor)).result();
    }

    @DeleteMapping(TRACKS + "/{track}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void remove(@PathVariable UUID asset, @PathVariable UUID track, HttpServletRequest request) {
        var binding = new java.util.HashMap<String, Object>();
        request.getParameterMap().forEach((field, values) -> {
            if (values.length != 1) throw invalid("mapping");
            binding.put(field, values[0]);
        });
        try {
            binding.put("ordinal", Integer.valueOf((String) binding.get("ordinal")));
        } catch (NumberFormatException failed) {
            throw invalid("ordinal");
        }
        service.write(asset, track, "delete", SubtitleService.JSON.writeValueAsString(binding), null, actor(request));
    }

    @PutMapping(value = TRACKS + "/offset", consumes = "application/json")
    Object offset(@PathVariable UUID asset, HttpServletRequest request) throws IOException {
        return service.write(asset, null, "offset", json(request), null, actor(request));
    }

    @PutMapping(value = BASE + "/vietsub-review", consumes = "application/json")
    Object decide(@PathVariable UUID asset, HttpServletRequest request) throws IOException {
        return service.write(asset, null, "review", json(request), null, actor(request));
    }

    private String json(HttpServletRequest request) throws IOException {
        return CueParser.decode(SubtitleUpload.read(request, SubtitleUpload.LIMIT));
    }

    private Authentication actor(HttpServletRequest request) {
        return (Authentication) request.getUserPrincipal();
    }

    @GetMapping(TRACKS + "/preview/{revision}/{track}")
    void draft(@PathVariable UUID asset, @PathVariable String revision, @PathVariable UUID track,
               HttpServletResponse response) throws IOException {
        send(response, service.bytes(asset, revision, track, true));
    }

    @GetMapping("/api/v1/video-assets/{asset}/subtitles/{revision}/{track}")
    void viewer(@PathVariable UUID asset, @PathVariable String revision, @PathVariable UUID track,
                HttpServletResponse response) throws IOException {
        send(response, service.bytes(asset, revision, track, false));
    }

    private void send(HttpServletResponse response, byte[] bytes) throws IOException {
        response.setContentType("text/vtt;charset=UTF-8");
        response.setContentLength(bytes.length);
        response.getOutputStream().write(bytes);
    }
}
