package com.vodplatform.common.drafts;

import static com.vodplatform.common.drafts.EditorDraftPayload.invalid;

import com.vodplatform.catalog.service.CatalogVersions;
import com.vodplatform.common.drafts.EditorDraftService.State;
import com.vodplatform.shared.error.ApiException;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1/admin/editor-drafts")
@PreAuthorize("hasRole('ADMIN')")
class EditorDraftController {
    private static final int MAX_BYTES = 1024 * 1024;
    private final EditorDraftService service;
    private final ObjectMapper mapper;

    EditorDraftController(EditorDraftService service, ObjectMapper mapper) {
        this.service = service;
        this.mapper = mapper;
    }

    @GetMapping
    public State load(Authentication actor, HttpServletRequest request) {
        return service.load(actor, slot(request, false));
    }

    @PutMapping(consumes = "application/json")
    public State save(Authentication actor, HttpServletRequest request) throws IOException {
        String key = slot(request, false);
        byte[] bytes = request.getInputStream().readNBytes(MAX_BYTES + 1);
        if (bytes.length > MAX_BYTES) {
            throw new ApiException(HttpStatus.valueOf(413), "PAYLOAD_TOO_LARGE", "Draft is too large");
        }
        JsonNode body;
        try {
            body = mapper.reader().with(tools.jackson.databind.DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                    .with(tools.jackson.databind.DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY).readTree(bytes);
        } catch (JacksonException malformed) {
            throw invalid("payload");
        }
        if (body == null || !body.isObject() || body.size() != 2 || !body.has("payload")
                || !body.path("expectedVersion").isString()) {
            throw invalid("payload");
        }
        long expected = CatalogVersions.parse(body.get("expectedVersion").asString(), "expectedVersion");
        return service.write(actor, key, expected, body.get("payload"));
    }

    @DeleteMapping
    public State discard(Authentication actor, HttpServletRequest request) {
        String key = slot(request, true);
        String version = CatalogVersions.query(request, "expectedVersion", true);
        return service.write(actor, key, Long.parseLong(version), null);
    }

    private static String slot(HttpServletRequest request, boolean deleting) {
        var fields = deleting ? Set.of("slot", "expectedVersion") : Set.of("slot");
        if (!fields.equals(request.getParameterMap().keySet()) || request.getParameterValues("slot").length != 1
                || request.getParameter("slot").length() > 128) {
            throw invalid("slot");
        }
        return request.getParameter("slot");
    }
}
