package com.vodplatform.common.vietsub;

import com.vodplatform.shared.error.ApiException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Locale;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;

final class CueParser {
    record Track(byte[] bytes, long end) {}
    private static final Pattern TIME = Pattern.compile("[0-9]{2}:[0-5][0-9]:[0-5][0-9]\\.[0-9]{3}");
    private final long deadline = System.nanoTime() + 1_000_000_000L;
    private int cue;

    static ApiException invalid(String field) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_SUBTITLE", field);
    }

    static ApiException large() {
        return new ApiException(HttpStatus.valueOf(413), "SUBTITLE_TOO_LARGE", "file");
    }

    static String decode(byte[] raw) {
        try {
            return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(raw)).toString();
        } catch (CharacterCodingException bad) {
            throw invalid("file");
        }
    }

    static boolean forbidden(int c) {
        return Character.isISOControl(c) || c == 0xfeff || c >= 0x202a && c <= 0x202e
                || c >= 0x2066 && c <= 0x2069 || c >= 0xd800 && c <= 0xdfff;
    }

    Track parse(byte[] raw, boolean srt, boolean canonical, long limit, long delta) {
        cue = 1;
        if (raw.length > (canonical ? 2097152 : 1048576)) throw large();
        String input = decode(raw).replace("\r\n", "\n");
        if (input.startsWith("\ufeff")) input = input.substring(1);
        String[] lines = input.split("\n", -1);
        int n = lines.length;
        if (n > 0 && lines[n - 1].isEmpty()) n--;
        if (n > 0 && lines[n - 1].isEmpty()) n--;
        if (!srt && (n < 3 || !lines[0].equals("WEBVTT") || !lines[1].isEmpty())) throw bad();
        StringBuilder out = new StringBuilder("WEBVTT\n\n");
        long end = 0;
        int size = 8;
        int i = srt ? 0 : 2;
        while (i < n) {
            check();
            if (cue > 5000 || srt && !lines[i++].equals(Integer.toString(cue))) throw bad();
            if (i >= n || lines[i].length() != 29 || !lines[i].startsWith(" --> ", 12)) throw bad();
            long start = time(lines[i].substring(0, 12), srt);
            long finish = time(lines[i++].substring(17), srt);
            if (finish <= start || finish - start > 30000 || delta < -start
                    || delta > Math.min(43200000L, limit) - finish || start + delta < end) throw bad();
            end = finish + delta;
            out.append(clock(start + delta)).append(" --> ").append(clock(end)).append('\n');
            size += 31;
            int count = 0;
            while (i < n && !lines[i].isEmpty()) {
                if (++count > 2) throw bad();
                String line = tokenize(lines[i++], canonical);
                int length = line.getBytes(StandardCharsets.UTF_8).length;
                size += length + 1;
                if (length > 5120 || size > 2097152) throw large();
                out.append(line).append('\n');
            }
            if (count == 0 || i == n - 1) throw bad();
            out.append('\n');
            i++;
            cue++;
        }
        if (cue == 1) throw bad();
        check();
        return new Track(out.toString().getBytes(StandardCharsets.UTF_8), end);
    }

    private String tokenize(String line, boolean canonical) {
        if (line.getBytes(StandardCharsets.UTF_8).length > (canonical ? 5120 : 1024)) throw large();
        var stack = new ArrayDeque<Character>();
        var opens = new ArrayDeque<Integer>();
        StringBuilder out = new StringBuilder();
        int visible = 0, chars = 0, tags = 0;
        for (int i = 0; i < line.length();) {
            int c = line.codePointAt(i);
            if (c == '<') {
                boolean close = line.startsWith("</", i);
                i += close ? 2 : 1;
                if (++tags > 32 || i + 1 >= line.length() || line.charAt(i + 1) != '>') throw bad();
                char tag = line.charAt(i);
                if ("ibu".indexOf(tag) < 0) throw bad();
                if (close) {
                    if (stack.isEmpty() || stack.pop() != tag || opens.pop() == visible) throw bad();
                    out.append("</");
                } else {
                    if (stack.contains(tag)) throw bad();
                    stack.push(tag);
                    opens.push(visible);
                    out.append('<');
                }
                out.append(tag).append('>');
                i += 2;
                continue;
            }
            if (++chars > 80 || forbidden(c) || c == '>' || line.startsWith("{\\", i)) throw bad();
            if (!Character.isWhitespace(c) && !Character.isSpaceChar(c)) visible++;
            i += Character.charCount(c);
            if (c == '&') {
                if (line.startsWith("amp;", i)) i += 4;
                else if (canonical || i < line.length() && (line.charAt(i) == '#'
                        || line.charAt(i) < 128 && Character.isLetterOrDigit(line.charAt(i)))) throw bad();
                out.append("&amp;");
            } else out.appendCodePoint(c);
        }
        if (visible == 0 || !stack.isEmpty()) throw bad();
        return out.toString();
    }

    private long time(String value, boolean srt) {
        if (value.charAt(8) != (srt ? ',' : '.') || !TIME.matcher(value.replace(',', '.')).matches()) throw bad();
        return Integer.parseInt(value, 0, 2, 10) * 3600000L + Integer.parseInt(value, 3, 5, 10) * 60000L
                + Integer.parseInt(value, 6, 8, 10) * 1000L + Integer.parseInt(value, 9, 12, 10);
    }

    private static String clock(long ms) {
        return String.format(Locale.ROOT, "%02d:%02d:%02d.%03d", ms / 3600000, ms / 60000 % 60,
                ms / 1000 % 60, ms % 1000);
    }

    private void check() {
        if (System.nanoTime() - deadline >= 0) throw bad();
    }

    private ApiException bad() {
        return invalid("file.cue." + cue);
    }
}
