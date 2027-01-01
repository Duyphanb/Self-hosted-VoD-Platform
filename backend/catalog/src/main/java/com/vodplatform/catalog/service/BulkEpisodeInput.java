package com.vodplatform.catalog.service;

import com.vodplatform.catalog.dto.BulkEpisodeCreateRequest;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.text.TextNormalizer;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.http.HttpStatus;

record BulkEpisodeInput(String displayLabel, String name) {
    private static final int MAX_BATCH = 200;

    static List<BulkEpisodeInput> validate(BulkEpisodeCreateRequest request) {
        var errors = new ArrayList<ApiFieldError>();
        if (request.hasUnsupportedFields()) {
            errors.add(new ApiFieldError("episodes", "only episodes and expectedOrderVersion may be supplied"));
        }
        var rows = request.episodes;
        if (rows == null || rows.isEmpty() || rows.size() > MAX_BATCH) {
            errors.add(new ApiFieldError("episodes", TextFields.size(1, MAX_BATCH)));
            throw new CatalogValidationException(errors);
        }
        var batch = new ArrayList<BulkEpisodeInput>();
        var labels = new HashSet<String>();
        for (int i = 0; i < rows.size(); i++) {
            var row = rows.get(i);
            String path = "episodes[" + i + "]";
            if (row == null) {
                errors.add(new ApiFieldError(path, TextFields.NOT_NULL));
                continue;
            }
            if (row.hasUnsupportedFields()) {
                errors.add(new ApiFieldError(path, "only displayLabel and name may be supplied"));
            }
            String label = TextFields.required(errors, path + ".displayLabel", row.displayLabel, 50,
                    TextNormalizer::normalizeSingleLine);
            String name = row.name == null ? null : TextFields.required(errors, path + ".name", row.name, 255,
                    TextNormalizer::normalizeSingleLine);
            if (label != null && !labels.add(label)) {
                errors.add(new ApiFieldError(path + ".displayLabel", "duplicate label in batch"));
            }
            batch.add(new BulkEpisodeInput(label, name));
        }
        if (!errors.isEmpty()) {
            throw new CatalogValidationException(errors);
        }
        return batch;
    }

    static void checkConflicts(List<BulkEpisodeInput> batch, Set<String> taken) {
        var conflicts = new ArrayList<ApiFieldError>();
        for (int i = 0; i < batch.size(); i++) {
            if (taken.contains(batch.get(i).displayLabel())) {
                conflicts.add(new ApiFieldError("episodes[" + i + "].displayLabel", "label already in use"));
            }
        }
        if (!conflicts.isEmpty()) {
            throw new ApiException(HttpStatus.CONFLICT, "EPISODE_LABEL_CONFLICT",
                    "Episode labels already in use.", conflicts);
        }
    }
}
