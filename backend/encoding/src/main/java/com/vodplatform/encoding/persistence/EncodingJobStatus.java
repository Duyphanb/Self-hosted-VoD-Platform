package com.vodplatform.encoding.persistence;

/** Job lifecycle values through V31; jobs never have an UPLOADED state. */
public enum EncodingJobStatus {
    QUEUED, PROCESSING, READY, FAILED, CANCELLED
}
