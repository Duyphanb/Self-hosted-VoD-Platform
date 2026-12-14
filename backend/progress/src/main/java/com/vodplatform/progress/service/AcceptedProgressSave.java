
package com.vodplatform.progress.service;

import java.time.Instant;
import java.util.UUID;

/** A step invoked inside the save transaction, after an accepted playback update records history. */
public interface AcceptedProgressSave {
    void afterSave(UUID userId, UUID titleId, Instant savedAt);
}
