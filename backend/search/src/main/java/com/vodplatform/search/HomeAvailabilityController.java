package com.vodplatform.search;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HomeAvailabilityController {
    private final HomeAvailabilityService availability;

    public HomeAvailabilityController(HomeAvailabilityService availability) {
        this.availability = availability;
    }

    @GetMapping("/api/v1/home/availability")
    public ResponseEntity<HomeAvailabilityResponse> get(
            @RequestParam(name = "tab", required = false)
            @NotNull @Pattern(regexp = "added|episodes") String tab,
            @RequestParam(name = "size", required = false)
            @Pattern(regexp = "0*([1-9]|1[0-9]|20)", message = "Size must be between 1 and 20") String size
    ) {
        var response = availability.find(tab, size == null ? 12 : Integer.parseInt(size));
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(response);
    }
}
