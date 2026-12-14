
package com.vodplatform.catalog.service;

import java.util.UUID;

/** Returns the viewer's tracking status, or null when the viewer has no entry. */
public interface TitleLibraryState {
    String status(UUID userId, UUID titleId);
}
