FROM maven:3.9.9-eclipse-temurin-21 AS inventory
COPY inventory.s /
RUN as --defsym "$(uname -m)=1" -o /inventory.o /inventory.s \
    && ld -shared -z noexecstack -z relro -z now -o /inventory.so /inventory.o

FROM maven:3.9.9-eclipse-temurin-21 AS build

WORKDIR /workspace

# #133: resolve dependencies and plugins from the POMs alone, so a source-only change reuses this layer
# and downloads nothing. The layer keeps its own copy of the artifacts: BuildKit may prune the cache
# mount at any time, so the mount only shortens the download after a POM change. go-offline skips the
# clean, install, deploy and site plugins, which package never runs. .mvn/maven.config gives Maven
# Central 429 and 503 answers a longer retry budget.
COPY .mvn/ .mvn/
COPY pom.xml ./
COPY queue/pom.xml queue/
COPY probe/pom.xml probe/
COPY transcode/pom.xml transcode/
COPY storage/pom.xml storage/
COPY status/pom.xml status/
COPY cleanup/pom.xml cleanup/
COPY test-support/pom.xml test-support/
RUN --mount=type=cache,id=vod-worker-maven,target=/maven-cache,sharing=locked \
    mvn -B -ntp -Dmaven.repo.local=/maven-cache/repository -pl queue -am dependency:go-offline \
        -DexcludeArtifactIds=maven-clean-plugin,maven-install-plugin,maven-deploy-plugin,maven-site-plugin \
    && mkdir -p /root/.m2 \
    && cp -a /maven-cache/repository /root/.m2/repository

COPY . .
RUN mvn -B -ntp -pl queue -am package -DskipTests

# ADR-010 D25: Debian trixie ffmpeg and OpenJDK 21 from trixie and trixie-security. The base is
# pinned by its multi-arch index digest; apt versions are deliberately not pinned (see D25).
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime-base

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg openjdk-21-jre-headless ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=inventory /inventory.so /opt/worker/inventory.so

ENV FFMPEG_PATH=ffmpeg
ENV FFPROBE_PATH=ffprobe

# Issue 5.8: the recorded ffmpeg version floor. Raise it when a Debian advisory requires it. Every build,
# the arm64 one included, fails below it; deploy/tests/worker-image-check.sh asserts it again in CI.
ARG FFMPEG_MIN_VERSION=7:7.1.6-0+deb13u1

RUN ffmpeg -version >/dev/null \
    && ffprobe -version >/dev/null \
    && java -version \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' ffmpeg)" ge "${FFMPEG_MIN_VERSION}" \
    && dpkg-query -W ffmpeg openjdk-21-jre-headless

# #123: FFmpeg-tagged tests run in this stage, on the runtime ffmpeg/ffprobe layer above.
# Callers mount the worker sources; this stage is never deployed.
FROM runtime-base AS ffmpeg-test

RUN apt-get update \
    && apt-get install -y --no-install-recommends openjdk-21-jdk-headless maven \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace

FROM runtime-base

WORKDIR /opt/worker

ENV WORKER_CONCURRENCY=1
ENV WORKER_TEMP_DIR=/tmp/vod-worker
ENV SERVER_PORT=8081

# Issue 5.8: a fixed non-root runtime identity without a login shell or home. Compose runs the container
# with a read-only root and mounts the disk-backed worker_temp volume on /tmp, which then holds both
# WORKER_TEMP_DIR and the JVM's java.io.tmpdir. A new volume copies this /tmp (mode 1777 and the owned
# temp root) on first use.
RUN groupadd --system --gid 10001 vodworker \
    && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent \
        --shell /usr/sbin/nologin vodworker \
    && mkdir -p "${WORKER_TEMP_DIR}" \
    && chown 10001:10001 "${WORKER_TEMP_DIR}" \
    && chmod 0700 "${WORKER_TEMP_DIR}"

COPY --from=build /workspace/queue/target/queue-0.1.0-SNAPSHOT.jar /opt/worker/worker.jar

USER 10001:10001

EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD bash -c ": > /dev/tcp/127.0.0.1/${SERVER_PORT}" || exit 1

CMD ["java", "-jar", "/opt/worker/worker.jar"]
