package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.CueParser.invalid;
import static com.vodplatform.common.vietsub.PublicationService.*;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.UUID;
import org.springframework.security.core.Authentication;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin/titles/{titleId}")
class PublicationController {
    private final PublicationService service;

    PublicationController(PublicationService service) {
        this.service = service;
    }

    @GetMapping("/publication")
    Plan plan(@PathVariable UUID titleId, @RequestParam Scope scope,
              @RequestParam(required = false) UUID episodeId, HttpServletRequest request) {
        if (request.getParameterMap().size() != (episodeId == null ? 1 : 2)
                || request.getParameterMap().values().stream().anyMatch(values -> values.length != 1)) {
            throw invalid("scope");
        }
        return service.plan(titleId, scope, episodeId);
    }

    @PostMapping(value = "/publish", consumes = "application/json")
    Published publish(@PathVariable UUID titleId, HttpServletRequest request, Authentication actor) throws IOException {
        if (!request.getParameterMap().isEmpty()) throw invalid("publication");
        return service.publish(titleId, ActivationController.confirmation(request, Confirmation.class), actor);
    }

    @PostMapping(value = "/convert-to-movie", consumes = "application/json")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void convert(@PathVariable UUID titleId, HttpServletRequest request, Authentication actor) throws IOException {
        if (!request.getParameterMap().isEmpty()) throw invalid("conversion");
        service.convert(titleId, ActivationController.confirmation(request, Conversion.class), actor);
    }
}
