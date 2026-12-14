FROM maven:3.9.9-eclipse-temurin-21 AS build

WORKDIR /workspace

# #133: resolve dependencies and plugins from the POMs alone, so a source-only change reuses this layer
# and downloads nothing. The layer keeps its own copy of the artifacts: BuildKit may prune the cache
# mount at any time, so the mount only shortens the download after a POM change. go-offline skips the
# clean, install, deploy and site plugins, which package never runs. .mvn/maven.config gives Maven
# Central 429 and 503 answers a longer retry budget.
COPY .mvn/ .mvn/
COPY pom.xml ./
COPY shared/pom.xml shared/
COPY auth/pom.xml auth/
COPY user/pom.xml user/
COPY catalog/pom.xml catalog/
COPY upload/pom.xml upload/
COPY encoding/pom.xml encoding/
COPY playback/pom.xml playback/
COPY stream/pom.xml stream/
COPY progress/pom.xml progress/
COPY library/pom.xml library/
COPY search/pom.xml search/
COPY common/pom.xml common/
RUN --mount=type=cache,id=vod-backend-maven,target=/maven-cache,sharing=locked \
    mvn -B -ntp -Dmaven.repo.local=/maven-cache/repository -pl common -am dependency:go-offline \
        -DexcludeArtifactIds=maven-clean-plugin,maven-install-plugin,maven-deploy-plugin,maven-site-plugin \
    && mkdir -p /root/.m2 \
    && cp -a /maven-cache/repository /root/.m2/repository

COPY . .
# Extract the runtime libraries during the image build to avoid nested JAR loading on first use.
RUN mvn -B -ntp -pl common -am package -DskipTests \
    && cp common/target/common-0.1.0-SNAPSHOT.jar /tmp/backend.jar \
    && java -Djarmode=tools -jar /tmp/backend.jar extract --destination /workspace/backend-runtime \
    && rm /tmp/backend.jar

FROM eclipse-temurin:21-jre-jammy

WORKDIR /opt/app

COPY --from=build /workspace/backend-runtime/ /opt/app/

ENV SERVER_PORT=8080

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD bash -c ": > /dev/tcp/127.0.0.1/${SERVER_PORT}" || exit 1

CMD ["java", "-jar", "/opt/app/backend.jar"]
