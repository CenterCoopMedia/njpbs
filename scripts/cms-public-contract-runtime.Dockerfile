FROM eclipse-temurin:25-jre@sha256:4ed132f6832e9804b123e89a849a7b4502756ae64a4ee08ebab939d9d5d0a9fa AS java
FROM node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9
COPY --from=java /opt/java/openjdk /opt/java/openjdk
ADD --chmod=0444 --checksum=sha256:9b6498b7f62714d67f48f59b3818883cd682dbcd46b9f59511de81c97bb5166c https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.22.0.jar /opt/cms-runtime/cloud-firestore-emulator-v1.22.0.jar
RUN chmod 0755 /opt/cms-runtime
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH=/opt/java/openjdk/bin:/usr/local/bin:/usr/bin:/bin
ENV FIREBASE_EMULATORS_PATH=/opt/cms-runtime
USER 65534:65534
WORKDIR /tmp
ENTRYPOINT ["node", "/inputs/trusted/scripts/check-cms-public-contract.mjs", "inside"]
