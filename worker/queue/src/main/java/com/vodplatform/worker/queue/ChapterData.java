package com.vodplatform.worker.queue;

import com.vodplatform.worker.probe.ChapterProbe;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import tools.jackson.core.JacksonException;
import tools.jackson.core.StreamReadConstraints;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.core.json.JsonFactory;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** D8 only interprets bounded demux metadata. It knows no storage coordinates or upload paths. */
record ChapterData(String status, List<Point> points, List<Anchor> anchors) {
    static final int OUTPUT_LIMIT = 128 * 1024;
    static final JsonMapper JSON = JsonMapper.builder(JsonFactory.builder().streamReadConstraints(
                    StreamReadConstraints.builder().maxNestingDepth(8).maxStringLength(1024)
                            .maxNumberLength(24).maxNameLength(64).build()).build())
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    record Point(long timeMs, String label) {}
    record Anchor(int index, long startUs, boolean key) {}

    static ChapterData absent(String status) {
        return new ChapterData(status, List.of(), List.of());
    }

    static byte[] process(byte[] input) {
        if (input.length > ChapterProbe.INPUT_LIMIT) return JSON.writeValueAsBytes(absent("LIMIT"));
        try {
            var body = parse(JSON.readTree(input));
            var output = JSON.writeValueAsBytes(body);
            if (output.length <= OUTPUT_LIMIT) return output;
            return JSON.writeValueAsBytes(absent("LIMIT"));
        } catch (JacksonException | IllegalArgumentException | ArithmeticException malformed) {
            return JSON.writeValueAsBytes(absent("INVALID"));
        }
    }

    private static ChapterData parse(JsonNode root) {
        var chapters = root.path("chapters");
        require(chapters.isArray());
        if (chapters.isEmpty()) return absent("NONE");
        if (chapters.size() > 200) return absent("LIMIT");
        var points = new ArrayList<Point>();
        var ids = new HashSet<Long>();
        long previous = -1;
        for (var chapter : chapters) {
            require(ids.add(integer(chapter.path("id"))));
            long start = integer(chapter.path("start"));
            long end = integer(chapter.path("end"));
            require(start >= 0 && end > start);
            long ms = units(chapter, start, 1000);
            units(chapter, end, 1000);
            JsonNode text = chapter.path("tags").path("title");
            require(text.isString() && ms > previous && validLabel(text.asString()));
            points.add(new Point(ms, text.asString()));
            previous = ms;
        }
        var streams = root.path("streams");
        var packets = root.path("packets");
        require(streams.isArray() && packets.isArray());
        if (streams.size() > 32 || packets.size() > 64) return absent("LIMIT");
        var anchors = new ArrayList<Anchor>();
        for (int i = 0; i < streams.size(); i++) {
            JsonNode stream = streams.get(i);
            require(integer(stream.path("index")) == i);
            for (var packet : packets) {
                if (integer(packet.path("stream_index")) != i) continue;
                JsonNode flags = packet.path("flags");
                require(flags.isString());
                if (flags.asString().contains("D")) continue;
                if (!packet.has("pts")) break;
                long us = units(stream, integer(packet.path("pts")), 1_000_000);
                if (stream.has("start_pts")) {
                    long start = units(stream, integer(stream.path("start_pts")), 1_000_000);
                    if (Math.absExact(Math.subtractExact(start, us)) > 1000) break;
                }
                anchors.add(new Anchor(i, us, flags.asString().startsWith("K")));
                break;
            }
        }
        return new ChapterData("FOUND", List.copyOf(points), List.copyOf(anchors));
    }

    private static long integer(JsonNode field) {
        require(field.isIntegralNumber() && field.canConvertToLong());
        return field.longValue();
    }

    private static long units(JsonNode node, long ticks, int scale) {
        var base = node.path("time_base");
        require(base.isString() && base.asString().matches("[1-9][0-9]{0,9}/[1-9][0-9]{0,9}"));
        String[] parts = base.asString().split("/");
        return BigInteger.valueOf(ticks).multiply(new BigInteger(parts[0])).multiply(BigInteger.valueOf(scale))
                .divide(new BigInteger(parts[1])).longValueExact();
    }

    private static boolean validLabel(String label) {
        return label != null && label.codePointCount(0, label.length()) <= 100
                && !label.codePoints().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c))
                && label.codePoints().noneMatch(c -> c == '<' || c == '>' || Character.isISOControl(c)
                    || c == 0xfeff || c >= 0x202a && c <= 0x202e || c >= 0x2066 && c <= 0x2069
                    || c >= 0xd800 && c <= 0xdfff);
    }

    private static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException("Invalid chapter metadata");
    }

    /** Treat even a success reply from the exchange as untrusted. */
    static ChapterData collect(byte[] output) {
        try {
            require(output.length <= OUTPUT_LIMIT);
            var data = JSON.readValue(output, ChapterData.class);
            require(data != null && data.status != null && data.points != null && data.anchors != null);
            require(java.util.Arrays.equals(output, JSON.writeValueAsBytes(data)));
            if (!data.status.equals("FOUND")) {
                require(data.points.isEmpty() && data.anchors.isEmpty());
                require(List.of("NONE", "LIMIT", "INVALID").contains(data.status));
                return absent(data.status);
            }
            require(!data.points.isEmpty() && data.points.size() <= 200 && data.anchors.size() <= 32);
            long prior = -1;
            for (Point point : data.points) {
                require(point != null && point.timeMs > prior && validLabel(point.label));
                prior = point.timeMs;
            }
            prior = -1;
            for (Anchor anchor : data.anchors) {
                require(anchor != null && anchor.index > prior && anchor.index < 32);
                prior = anchor.index;
            }
            return data;
        } catch (JacksonException | IllegalArgumentException invalid) {
            return absent("INVALID");
        }
    }
}
