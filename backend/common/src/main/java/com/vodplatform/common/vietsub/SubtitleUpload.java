package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.CueParser.invalid;
import static com.vodplatform.common.vietsub.CueParser.large;

import com.vodplatform.shared.error.ApiException;
import jakarta.servlet.http.HttpServletRequest;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;

/** Bounded wire bytes only. Never invoke servlet part or parameter resolution. */
record SubtitleUpload(String filename, byte[] file, String metadata) {
    private static final Pattern TYPE = Pattern.compile(
            "(?i)multipart/form-data;\\s*boundary=(\"?)([a-zA-Z0-9'()+_,./:=?-]{1,70})\\1");
    private static final Pattern PART = Pattern.compile("(?i)content-disposition:[ \\t]*form-data[ \\t]*");
    private static final Pattern PARAMETER = Pattern.compile(
            "(?i);[ \\t]*(name|filename)[ \\t]*=[ \\t]*(?:\"([^\"/\\\\:\\r\\n]+)\"|([a-z0-9!#$%&'*+.^_`|~-]+))[ \\t]*");
    private static final Pattern CONTENT_TYPE = Pattern.compile("(?i)content-type:[ \\t]*+[!-~][ -~\\t]*");
    static final int LIMIT = 1114112;

    static byte[] read(HttpServletRequest request, int cap) throws IOException {
        if (request.getContentLengthLong() > cap) throw large();
        long deadline = System.nanoTime() + 15_000_000_000L;
        var in = request.getInputStream();
        var out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        while (true) {
            int n = in.read(buffer, 0, Math.min(buffer.length, cap + 1 - out.size()));
            if (System.nanoTime() >= deadline) throw invalid("body");
            if (n < 0) return out.toByteArray();
            if (out.size() + n > cap) throw large();
            out.write(buffer, 0, n);
        }
    }

    static SubtitleUpload parse(String contentType, byte[] raw) {
        var parser = new Multipart(contentType);
        parser.accept(raw, raw.length);
        return parser.finish();
    }

    /** One scan over the wire. A possible delimiter prefix counts as data only once disproved. */
    static final class Multipart {
        private final StringBuilder wire = new StringBuilder();
        private final HashSet<String> seen = new HashSet<>();
        private final String boundary;
        private int start;
        private int cursor;
        private String part;
        private String name;
        private String metadata;
        private byte[] file;
        private boolean complete;
        private boolean expectBoundary = true;

        Multipart(String contentType) {
            var type = TYPE.matcher(contentType);
            if (!type.matches()) throw new ApiException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "INVALID_FORMAT", "file");
            boundary = "--" + type.group(2);
        }

        int size() {
            return wire.length();
        }

        void accept(byte[] buffer, int count) {
            if (count > LIMIT - size()) throw large();
            wire.append(new String(buffer, 0, count, StandardCharsets.ISO_8859_1));
            scan(false);
        }

        private void scan(boolean eof) {
            while (!complete) {
                if (expectBoundary) {
                    if (size() - start < boundary.length() + 2) return;
                    if (wire.indexOf(boundary + "\r\n", start) != start) {
                        // Preserve envelope overflow precedence for malformed chunked uploads.
                        complete = true;
                        return;
                    }
                    expectBoundary = false;
                    start += boundary.length() + 2;
                    cursor = start;
                }
                if (part == null) {
                    int end = delimiter("\r\n\r\n", 4096, eof);
                    if (end < 0) return;
                    part = headers(wire.substring(start, end));
                    start = end + 4;
                    cursor = start;
                }
                int end = delimiter("\r\n" + boundary, part.equals("file") ? 1048576 : 8192, eof);
                if (end < 0) return;
                if (end == start) throw invalid("parts");
                byte[] data = wire.substring(start, end).getBytes(StandardCharsets.ISO_8859_1);
                if (part.equals("file")) file = data;
                else metadata = CueParser.decode(data);
                start = end + 2;
                cursor = start;
                part = null;
                expectBoundary = true;
                complete = seen.size() == 2;
            }
        }

        private int delimiter(String marker, int cap, boolean eof) {
            while (cursor < size()) {
                int matched = 0;
                while (matched < marker.length() && cursor + matched < size()
                        && wire.charAt(cursor + matched) == marker.charAt(matched)) {
                    matched++;
                }
                if (matched == marker.length()) return cursor;
                if (!eof && cursor + matched == size()) return -1;
                cursor++;
                if (cursor - start > cap) throw large();
            }
            return -1;
        }

        private String headers(String headers) {
            String part = null;
            boolean mime = false;
            for (String header : headers.split("\r\n")) {
                var match = PART.matcher(header);
                if (part == null && match.lookingAt()) {
                    String filename = null;
                    var parameter = PARAMETER.matcher(header);
                    int offset = match.end();
                    while (offset < header.length()) {
                        if (!parameter.region(offset, header.length()).lookingAt()) throw invalid("headers");
                        String value = parameter.group(2) == null ? parameter.group(3) : parameter.group(2);
                        if ("name".equalsIgnoreCase(parameter.group(1))) {
                            if (part != null || !("file".equals(value) || "metadata".equals(value))) {
                                throw invalid("parts");
                            }
                            part = value;
                        } else {
                            if (filename != null) throw invalid("headers");
                            filename = value;
                        }
                        offset = parameter.end();
                    }
                    if (part == null || !seen.add(part) || part.equals("file") != (filename != null)) {
                        throw invalid("parts");
                    }
                    if (filename != null) {
                        name = CueParser.decode(filename.getBytes(StandardCharsets.ISO_8859_1));
                        if (name.codePoints().anyMatch(CueParser::forbidden)) throw invalid("file");
                    }
                } else if (!mime && CONTENT_TYPE.matcher(header).matches()) {
                    mime = true;
                } else {
                    throw invalid("headers");
                }
            }
            if (part == null) throw invalid("headers");
            return part;
        }

        SubtitleUpload finish() {
            scan(true);
            String tail = wire.substring(start);
            if (file == null || metadata == null || !(tail.equals(boundary + "--")
                    || tail.equals(boundary + "--\r\n"))) throw invalid("parts");
            return new SubtitleUpload(name, file, metadata);
        }
    }
}
