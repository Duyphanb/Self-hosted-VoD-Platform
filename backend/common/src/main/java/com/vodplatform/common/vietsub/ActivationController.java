package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.Activation.*;
import static com.vodplatform.common.vietsub.CueParser.invalid;

import com.vodplatform.shared.web.RequestIds;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.UUID;
import org.slf4j.LoggerFactory;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin/video-assets/{videoAssetId}/activation")
class ActivationController {
    private final ActivationService service;

    ActivationController(ActivationService service) {
        this.service = service;
    }

    @GetMapping
    Plan plan(@PathVariable UUID videoAssetId, HttpServletRequest request) {
        var values = request.getParameterValues("timeline");
        if (request.getParameterMap().size() != 1 || values == null || values.length != 1) throw invalid("timeline");
        Timeline timeline = switch (values[0]) {
            case "SAME" -> Timeline.SAME;
            case "NEW" -> Timeline.NEW;
            default -> throw invalid("timeline");
        };
        return service.plan(videoAssetId, timeline);
    }

    @PostMapping(consumes = "application/json")
    Result activate(@PathVariable UUID videoAssetId, HttpServletRequest request,
                    Authentication principal) throws IOException {
        if (!request.getParameterMap().isEmpty()) throw invalid("activation");
        var input = confirmation(request, Request.class);
        input.validate(videoAssetId);
        UUID actor = UUID.fromString(principal.getName());
        var result = service.activate(videoAssetId, input, principal);
        LoggerFactory.getLogger(ActivationController.class).info(
                "Activation adminId={} episodeId={} previous={} selected={} timeline={} generation={} requestId={}",
                actor, result.episodeId(), input.active() == null ? null : input.active().videoAssetId(),
                videoAssetId, input.timeline(), result.activationGeneration(), RequestIds.current().orElse(null));
        return result;
    }

    // Exact round trip rejects missing nullable fields, unknown fields and scalar coercions.
    static <T> T confirmation(HttpServletRequest request, Class<T> type) throws IOException {
        var mapper = SubtitleService.JSON;
        try {
            var tree = mapper.readTree(CueParser.decode(SubtitleUpload.read(request, SubtitleUpload.LIMIT)));
            if (!tree.isObject()) throw invalid("confirmation");
            T value = mapper.treeToValue(tree, type);
            if (!tree.equals(mapper.valueToTree(value))) throw invalid("confirmation");
            return value;
        } catch (tools.jackson.core.JacksonException malformed) {
            throw invalid("confirmation");
        }
    }
}
