package com.vodplatform.catalog.web;

import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest;
import com.vodplatform.catalog.dto.TitleAlias;
import com.vodplatform.catalog.service.TitleAliasService;
import java.util.List;
import java.util.UUID;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/admin/titles/{titleId}/aliases")
@PreAuthorize("hasRole('ADMIN')")
public class TitleAliasAdminController {
    private final TitleAliasService aliases;

    public TitleAliasAdminController(TitleAliasService aliases) {
        this.aliases = aliases;
    }

    @GetMapping
    public List<TitleAlias> list(@PathVariable UUID titleId) {
        return aliases.list(titleId);
    }

    @PutMapping
    public List<TitleAlias> replace(@PathVariable UUID titleId, @RequestBody ReplaceTitleAliasesRequest request) {
        return aliases.replace(titleId, request);
    }
}
