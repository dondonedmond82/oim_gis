package org.oimgis;

/** An expected failure with an HTTP status and a stable code the interface can translate. */
public class ApiException extends RuntimeException {
    public final int status;
    public final String code;

    public ApiException(int status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
