package com.vodplatform.catalog.editorial.viewer;

import com.vodplatform.catalog.editorial.EditorialPage;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Chip;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Detail;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Page;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Pin;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Slide;
import com.vodplatform.catalog.editorial.viewer.EditorialResponses.Summary;
import java.util.List;
import java.util.UUID;
import org.springframework.security.core.Authentication;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ViewerEditorialController {
    private final ViewerEditorialReader reader;

    public ViewerEditorialController(ViewerEditorialReader reader) {
        this.reader = reader;
    }

    @GetMapping("/api/v1/collections")
    public Page<Summary> directory(@RequestParam MultiValueMap<String, String> query) {
        return reader.directory(EditorialPage.parse(query));
    }

    @GetMapping("/api/v1/collections/{id}")
    public Detail detail(@PathVariable UUID id, @RequestParam MultiValueMap<String, String> query) {
        return reader.detail(id, EditorialPage.parse(query));
    }

    @GetMapping("/api/v1/titles/{titleId}/collections")
    public Page<Chip> chips(@PathVariable UUID titleId, @RequestParam MultiValueMap<String, String> query) {
        return reader.chips(titleId, EditorialPage.parse(query));
    }

    @GetMapping("/api/v1/home/collections")
    public List<Pin> pins() {
        return reader.pins();
    }

    @GetMapping("/api/v1/home/hero")
    public List<Slide> hero(Authentication authentication) {
        return reader.hero(UUID.fromString(authentication.getName()));
    }
}
