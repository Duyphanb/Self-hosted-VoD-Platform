package com.vodplatform.common.vietsub;

import static com.vodplatform.common.vietsub.CueParser.invalid;
import static com.vodplatform.common.vietsub.SubtitleService.conflict;

import com.vodplatform.shared.web.CanonicalUuid;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import com.vodplatform.shared.validation.UnicodeText;
import java.math.BigDecimal;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;

final class Evidence {
    private static final Set<String> FIELDS = Set.of("decision", "mode", "reason", "rightsReference",
            "cutIdentity", "qaScope", "checks", "scope", "rightsRootIds", "samples", "sourceMethods", "flagDispositions", "aiAttested", "hardsubConfirmed");

    // These bodies are decoded as maps, so Jackson's typed String validation does not run.
    static void validateStringFields(Map<String, Object> fields) {
        for (String key : List.of("titleId", "episodeId", "attempt", "setRevision", "reviewRevision",
                "language", "sourceFormat", "label", "rightsNote", "decision", "mode", "reason",
                "rightsReference", "cutIdentity", "qaScope")) {
            checkString(key, fields.get(key));
        }
        for (String key : List.of("sourceMethods", "flagDispositions")) {
            if (fields.get(key) instanceof List<?> entries) {
                for (int i = 0; i < entries.size(); i++) checkString(key + "[" + i + "]", entries.get(i));
            }
        }
        if (fields.get("samples") instanceof List<?> samples) {
            for (int i = 0; i < samples.size(); i++) {
                if (samples.get(i) instanceof Map<?, ?> sample) {
                    checkString("samples[" + i + "].disposition", sample.get("disposition"));
                }
            }
        }
    }

    private static void checkString(String field, Object value) {
        if (value instanceof Number || value instanceof Boolean) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST", "Request body is missing or malformed");
        }
        if (value instanceof String text && UnicodeText.containsUnpairedSurrogate(text)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "Request validation failed",
                    List.of(new ApiFieldError(field, UnicodeText.UNPAIRED_SURROGATE)));
        }
    }

    static long number(Object value) {
        if (value instanceof Integer i) return i;
        if (value instanceof Long l) return l;
        throw invalid("milliseconds");
    }

    private static String text(Object value) {
        if (!(value instanceof String s) || s.codePoints().allMatch(c -> Character.isWhitespace(c)
                || Character.isSpaceChar(c)) || s.codePoints().anyMatch(CueParser::forbidden)) throw invalid("text");
        return s.strip();
    }

    static void metadata(Map<String,Object> fields, String filename) {
        if (fields.size() != 6 || !"vi".equals(fields.get("language"))
                || !(fields.get("forced") instanceof Boolean forced)
                || !(fields.get("default") instanceof Boolean primary) || forced && primary) throw invalid("metadata");
        String format = text(fields.get("sourceFormat"));
        if (!format.equals(fields.get("sourceFormat")) || !(format.equals("SRT") || format.equals("VTT"))
                || !filename.toUpperCase(Locale.ROOT).endsWith("." + format)) {
            throw new ApiException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "INVALID_FORMAT", "file");
        }
        for (String key : List.of("label", "rightsNote")) {
            String s = text(fields.get(key));
            if (s.contains("<") || s.contains(">") || s.codePointCount(0, s.length()) > (key.equals("label") ? 64 : 512))
                throw invalid(key);
            fields.put(key, s);
        }
    }

    static void validate(Map<String,Object> fields, long end) {
        if (!FIELDS.containsAll(fields.keySet()) || fields.containsValue(null)) throw invalid("review");
        for (String key : List.of("aiAttested", "hardsubConfirmed")) {
            if (fields.containsKey(key) && !(fields.get(key) instanceof Boolean)) throw invalid(key);
        }
        boolean revoke = "REVOKE".equals(fields.get("decision"));
        if (!revoke && !"APPROVE".equals(fields.get("decision"))) throw invalid("decision");
        if (revoke) {
            sharedRoots(fields);
            if (fields.containsKey("checks")) throw invalid("checks");
        } else if (fields.containsKey("scope") || fields.containsKey("rightsRootIds")) {
            throw invalid("scope");
        }
        if (revoke || fields.containsKey("reason")) text(fields.get("reason"));
        for (String key : List.of("rightsReference", "cutIdentity", "qaScope")) {
            if (!revoke || fields.containsKey(key)) text(fields.get(key));
        }
        boolean hard = "HARD".equals(fields.get("mode"));
        if (fields.containsKey("mode") && !hard && !"SIDECAR".equals(fields.get("mode"))) throw invalid("mode");
        if (!revoke && (!fields.containsKey("mode") || hard != Boolean.TRUE.equals(fields.get("hardsubConfirmed")))) {
            throw invalid("mode");
        }
        if (!revoke || fields.containsKey("sourceMethods")) {
            if (!(fields.get("sourceMethods") instanceof List<?> methods) || methods.isEmpty()
                    || methods.contains(null) || new HashSet<>(methods).size() != methods.size()
                    || !Set.of("EXISTING", "HUMAN", "AI", "ASR", "UNKNOWN").containsAll(methods)) {
                throw invalid("sourceMethods");
            }
            if (!revoke && (methods.contains("AI") || methods.contains("ASR"))
                    && !Boolean.TRUE.equals(fields.get("aiAttested"))) throw invalid("aiAttested");
        }
        if (!revoke || fields.containsKey("flagDispositions")) {
            if (!(fields.get("flagDispositions") instanceof List<?> flags)) throw invalid("flagDispositions");
            flags.forEach(Evidence::text);
        }
        // Revocation accepts optional QA fields but never requires a new approval or a playlist read.
        if (revoke && !fields.containsKey("samples")) return;
        if (!(fields.get("samples") instanceof List<?> samples) || samples.isEmpty()) throw invalid("samples");
        for (Object sample : samples) {
            if (!(sample instanceof Map<?,?> range) || range.size() != 3) throw invalid("samples");
            text(range.get("disposition"));
            long start = number(range.get("startMs"));
            long finish = number(range.get("endMs"));
            if (start < 0 || start >= finish || finish > end) throw invalid("samples");
        }
        if (!revoke) validateChecks(fields.get("checks"), samples, end);
    }

    private static void validateChecks(Object value, List<?> samples, long end) {
        if (!(value instanceof List<?> checks) || checks.size() != 5) throw invalid("checks");
        var points = List.of("START", "MIDDLE", "END", "AFTER_OP", "AFTER_ED");
        var seen = new HashSet<String>();
        var thirds = new HashSet<Integer>();
        for (Object item : checks) {
            if (!(item instanceof Map<?, ?> check) || !(check.get("point") instanceof String point)
                    || !seen.add(point) || !points.contains(point)) throw invalid("checks");
            int third = points.indexOf(point);
            if (third > 2 && check.keySet().equals(Set.of("point", "notApplicableReason"))) {
                checkString("notApplicableReason", check.get("notApplicableReason"));
                text(check.get("notApplicableReason"));
                continue;
            }
            if (!(check.get("sampleIndex") instanceof Integer index) || index < 0 || index >= samples.size()) {
                throw invalid("sampleIndex");
            }
            long start = number(((Map<?, ?>) samples.get(index)).get("startMs"));
            if (third > 2) {
                // OP/ED markers are QA evidence, never changes to catalog timing.
                long boundary = number(check.get("boundaryMs"));
                if (check.size() != 3 || boundary < 0 || start < boundary) throw invalid("boundaryMs");
            } else {
                if (check.size() != 2 || !thirds.add(index)) throw invalid("checks");
                if (end != Long.MAX_VALUE && (start < (third * end + 2) / 3
                        || start >= ((third + 1) * end + 2) / 3)) throw invalid("sampleIndex");
            }
        }
    }

    static List<java.util.UUID> sharedRoots(Map<String,Object> input) {
        if ("ASSET".equals(input.get("scope")) && !input.containsKey("rightsRootIds")) return List.of();
        if (!"SHARED_RIGHTS".equals(input.get("scope"))
                || !(input.get("rightsRootIds") instanceof List<?> ids) || ids.isEmpty() || ids.size() > 2) {
            throw invalid("scope");
        }
        var roots = new java.util.ArrayList<java.util.UUID>();
        for (Object id : ids) {
            if (!(id instanceof String value)) throw invalid("rightsRootIds");
            try {
                var root = CanonicalUuid.parse(value);
                if (roots.contains(root)) throw invalid("rightsRootIds");
                roots.add(root);
            } catch (IllegalArgumentException malformed) {
                throw invalid("rightsRootIds");
            }
        }
        return List.copyOf(roots);
    }

    static long end(byte[] bytes, int seconds) {
        if (bytes.length > 1048576) throw conflict();
        String[] lines = new String(bytes, java.nio.charset.StandardCharsets.US_ASCII).split("\\r?\\n");
        if (!java.util.Arrays.asList(lines).contains("#EXT-X-PLAYLIST-TYPE:VOD")
                || lines.length < 4 || !"#EXTM3U".equals(lines[0])
                || !"#EXT-X-ENDLIST".equals(lines[lines.length - 1])) throw conflict();
        BigDecimal sum = BigDecimal.ZERO;
        Set<String> segments = new HashSet<>();
        BigDecimal pending = null;
        for (int i = 1; i < lines.length - 1; i++) {
            String line = lines[i].strip();
            if (line.isEmpty()) continue;
            if (line.matches("#EXT-X-(VERSION|TARGETDURATION):[0-9]+") || line.equals("#EXT-X-MEDIA-SEQUENCE:0")
                    || line.equals("#EXT-X-PLAYLIST-TYPE:VOD") || line.equals("#EXT-X-INDEPENDENT-SEGMENTS")) continue;
            if (line.startsWith("#EXTINF:")) {
                if (pending != null) throw conflict();
                // HlsOutputValidator takes the duration before the optional comma and title.
                int comma = line.indexOf(',');
                String value = line.substring(8, comma < 0 ? line.length() : comma);
                if (!value.matches("[0-9]{1,9}(\\.[0-9]{1,9})?")) throw conflict();
                pending = new BigDecimal(value);
                if (pending.signum() <= 0) throw conflict();
            } else {
                if (pending == null || !line.matches("segments/[A-Za-z0-9._-]+\\.ts") || !segments.add(line)) {
                    throw conflict();
                }
                sum = sum.add(pending);
                pending = null;
            }
        }
        if (pending != null || segments.isEmpty() || sum.compareTo(BigDecimal.valueOf(seconds + 1L)) > 0
                || sum.compareTo(BigDecimal.valueOf(seconds - 2L)) < 0) throw conflict();
        long end = sum.movePointRight(3).longValue();
        if (end <= 0) throw conflict();
        return end;
    }
}
