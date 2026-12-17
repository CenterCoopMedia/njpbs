FROM mirror.gcr.io/library/eclipse-temurin:25-jre@sha256:daac5882d913911e9e6a8636545b89fa774963a97a2f18f57825d288246ff15a AS java
FROM mirror.gcr.io/library/node:26.15.1-bookworm-slim@sha256:f0998f07e1c8e9b5a537a36d4ca451c4a396716763543034a03d417f437af702
COPY --from=java /opt/java/openjdk /opt/java/openjdk
ADD --chmod=0444 --checksum=sha256:9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.22.0.jar /opt/cms-runtime/cloud-firestore-emulator-v1.22.0.jar
RUN chmod 0755 /opt/cms-runtime
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH=/opt/java/openjdk/bin:/usr/local/bin:/usr/bin:/bin
ENV FIREBASE_EMULATORS_PATH=/opt/cms-runtime
USER 65534:65534
WORKDIR /tmp
ENTRYPOINT ["node", "/inputs/trusted/scripts/check-cms-public-contract.mjs", "inside"]
