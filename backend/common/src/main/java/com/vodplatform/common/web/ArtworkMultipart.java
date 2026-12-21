package com.vodplatform.common.web;

import com.vodplatform.shared.error.ApiException;
import com.vodplatform.upload.exception.UploadTooLargeException;
import jakarta.servlet.MultipartConfigElement;
import jakarta.servlet.http.HttpServletRequest;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestOutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Collections;
import java.util.Set;
import org.apache.tomcat.util.http.fileupload.FileUpload;
import org.apache.tomcat.util.http.fileupload.MultipartStream;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;

/** One bounded Tomcat multipart stream, including bytes consumed ahead of the terminal delimiter. */
final class ArtworkMultipart {
    static final int FILE = 8 * 1024 * 1024;
    static final int ENVELOPE = 64 * 1024;
    static final int REQUEST = FILE + ENVELOPE;
    private static final Set<String> TYPES = Set.of("image/jpeg", "image/png", "image/webp");

    record File(Path path, int length, byte[] digest, String type) {}

    static MultipartConfigElement config(MultipartConfigElement video) {
        return new MultipartConfigElement(video.getLocation(), FILE, REQUEST, 0);
    }

    static byte[] boundary(HttpServletRequest request) {
        if (request.getContentLengthLong() > REQUEST) throw new UploadTooLargeException();
        if (Collections.list(request.getHeaders("Content-Type")).size() != 1) throw malformed();
        try {
            var type = MediaType.parseMediaType(request.getContentType());
            if (!MediaType.MULTIPART_FORM_DATA.equalsTypeAndSubtype(type)) throw unsupported();
            String value = type.getParameter("boundary");
            if (value == null) throw malformed();
            if (value.startsWith("\"") && value.endsWith("\"") && value.length() > 1) {
                value = value.substring(1, value.length() - 1);
            }
            if (!value.matches("[a-zA-Z0-9'()+_,./:=?-]{1,70}")) throw malformed();
            return value.getBytes(StandardCharsets.US_ASCII);
        } catch (IllegalArgumentException invalid) {
            throw malformed();
        }
    }

    static File parse(HttpServletRequest request, byte[] boundary, Path spool) throws IOException {
        var input = new LimitedBody(request.getInputStream());
        var parser = new MultipartStream(input, boundary, 8192, null);
        parser.setPartHeaderSizeMax(4096);
        parser.setHeaderEncoding(StandardCharsets.UTF_8.name());
        try {
            if (!parser.skipPreamble()) throw malformed();
            var headers = new FileUpload().getParsedHeaders(parser.readHeaders());
            String disposition = headers.getHeader("Content-Disposition");
            if (disposition == null || duplicate(headers, "Content-Disposition") || duplicate(headers, "Content-Type")
                    || headers.getHeader("Content-Transfer-Encoding") != null) throw malformed();
            var part = ContentDisposition.parse(disposition);
            if (!part.isFormData() || !"file".equals(part.getName()) || part.getFilename() == null
                    || part.getFilename().isBlank()) throw malformed();
            String type = headers.getHeader("Content-Type");
            if (type == null || !TYPES.contains(type)) throw unsupported();
            var digest = MessageDigest.getInstance("SHA-256");
            int length = 0;
            try (var output = new DigestOutputStream(Files.newOutputStream(spool), digest)) {
                var stream = parser.newInputStream();
                byte[] buffer = new byte[8192];
                int count;
                while ((count = stream.read(buffer)) != -1) {
                    length += count;
                    if (length > FILE) throw new UploadTooLargeException();
                    output.write(buffer, 0, count);
                }
            }
            if (length == 0 || parser.readBoundary()) throw malformed();
            byte[] remainder = new byte[8192];
            while (input.read(remainder) != -1) {
                if (input.count - length > ENVELOPE) throw new UploadTooLargeException();
            }
            if (input.count - length > ENVELOPE) throw new UploadTooLargeException();
            return new File(spool, length, digest.digest(), type);
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        } catch (IllegalArgumentException | MultipartStream.MalformedStreamException invalid) {
            throw malformed();
        }
    }

    private static boolean duplicate(org.apache.tomcat.util.http.fileupload.FileItemHeaders headers, String name) {
        var entries = headers.getHeaders(name);
        if (!entries.hasNext()) return false;
        entries.next();
        return entries.hasNext();
    }

    static ApiException malformed() {
        return new ApiException(HttpStatus.BAD_REQUEST, "MALFORMED_REQUEST", "Invalid artwork upload");
    }

    private static ApiException unsupported() {
        return new ApiException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_MEDIA_TYPE", "Unsupported artwork");
    }

    private static final class LimitedBody extends FilterInputStream {
        private int count;

        LimitedBody(InputStream input) {
            super(input);
        }

        @Override
        public int read() throws IOException {
            int value = super.read();
            if (value >= 0 && ++count > REQUEST) throw new UploadTooLargeException();
            return value;
        }

        @Override
        public int read(byte[] bytes, int offset, int length) throws IOException {
            int amount = super.read(bytes, offset, Math.min(length, REQUEST + 1 - count));
            if (amount > 0) count += amount;
            if (count > REQUEST) throw new UploadTooLargeException();
            return amount;
        }
    }
}
