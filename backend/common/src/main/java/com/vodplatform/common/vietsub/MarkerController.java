package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.MarkerTimes.invalid;
import static com.vodplatform.common.vietsub.Markers.*;
import static com.vodplatform.common.vietsub.SubtitleService.JSON;

import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.web.RequestIds;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.UUID;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin/video-assets/{videoAssetId}/markers")
class MarkerController {
    private static final int LIMIT = 256 * 1024;
    private final MarkerService service;

    MarkerController(MarkerService service) {
        this.service = service;
    }

    @GetMapping
    State read(@PathVariable UUID videoAssetId, Authentication actor) {
        return audit(actor, Action.READ, videoAssetId, service.edit(videoAssetId, Action.READ, null, null, actor));
    }

    @PutMapping(consumes = "application/json")
    State save(@PathVariable UUID videoAssetId, HttpServletRequest request, Authentication actor) throws IOException {
        Draft draft = body(request, Draft.class);
        draft.binding().validate();
        return audit(actor, Action.SAVE, videoAssetId,
                service.edit(videoAssetId, Action.SAVE, draft.binding(), draft.times(), actor));
    }

    @PostMapping(value = "/{action:confirm|discard}", consumes = "application/json")
    State change(@PathVariable UUID videoAssetId, @PathVariable String action, HttpServletRequest request,
                 Authentication actor) throws IOException {
        Binding expected = body(request, Binding.class);
        expected.validate();
        Action operation = action.equals("confirm") ? Action.CONFIRM : Action.DISCARD;
        return audit(actor, operation, videoAssetId, service.edit(videoAssetId, operation, expected, null, actor));
    }

    @PostMapping(value = "/{action:copy|copy-plan}", consumes = "application/json")
    Object copy(@PathVariable UUID videoAssetId, @PathVariable String action, HttpServletRequest request,
                Authentication actor) throws IOException {
        Copy expected = body(request, Copy.class);
        expected.validate(videoAssetId);
        boolean preview = action.equals("copy-plan");
        return audit(actor, preview ? Action.PLAN : Action.COPY, videoAssetId, service.copy(expected, preview, actor));
    }

    private static <T> T audit(Authentication actor, Action action, UUID id, T result) {
        String revision = result instanceof State state ? state.revision() : ((Draft) result).revision();
        LoggerFactory.getLogger(MarkerController.class).info(
                "Markers adminId={} action={} assetId={} revision={} requestId={}",
                UUID.fromString(actor.getName()), action, id, revision, RequestIds.current().orElse(null));
        return result;
    }

    private static <T> T body(HttpServletRequest request, Class<T> type) throws IOException {
        if (!request.getParameterMap().isEmpty()) throw invalid("query");
        if (request.getContentLengthLong() > LIMIT) throw large();
        byte[] bytes = request.getInputStream().readNBytes(LIMIT + 1);
        if (bytes.length > LIMIT) throw large();
        try {
            var tree = JSON.readTree(CueParser.decode(bytes));
            if (tree.isObject()) {
                T value = JSON.treeToValue(tree, type);
                // Parse both representations to compare int64 values independently of node storage width.
                if (tree.equals(JSON.readTree(JSON.writeValueAsBytes(value)))) return value;
            }
        } catch (tools.jackson.core.JacksonException | ApiException malformed) {
            throw invalid("body");
        }
        throw invalid("body");
    }

    private static ApiException large() {
        return new ApiException(HttpStatus.valueOf(413), "PAYLOAD_TOO_LARGE", "body");
    }
}
