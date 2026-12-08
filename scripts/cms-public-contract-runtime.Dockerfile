FROM eclipse-temurin:25-jre@sha256:9d77fb5aea608a432ba5d27f56955e785b8f7f2f646672f702d1c662d4de556c AS java
FROM node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
COPY --from=java /opt/java/openjdk /opt/java/openjdk
ADD --chmod=0444 --checksum=sha256:9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.22.0.jar /opt/cms-runtime/cloud-firestore-emulator-v1.22.0.jar
RUN chmod 0755 /opt/cms-runtime
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH=/opt/java/openjdk/bin:/usr/local/bin:/usr/bin:/bin
ENV FIREBASE_EMULATORS_PATH=/opt/cms-runtime
USER 65534:65534
WORKDIR /tmp
ENTRYPOINT ["node", "/inputs/trusted/scripts/check-cms-public-contract.mjs", "inside"]
