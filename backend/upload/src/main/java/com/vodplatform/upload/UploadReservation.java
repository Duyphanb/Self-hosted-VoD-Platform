package com.vodplatform.upload;

import java.util.UUID;

/** One synchronous request, reserved by the post-authorization filter before Tomcat can spool. */
public interface UploadReservation {

    void spooled(UUID assetId, long bytes);

    void stored(long bytes);

    void beforeDelete();

    void beforeSpoolCleanup();

    void storageEnded();
}
