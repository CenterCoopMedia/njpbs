FROM public.ecr.aws/amazonlinux/amazonlinux:2023@sha256:9e9af0f7601231ecd771b27e649d6a6e857f3b527d269950c648cc5eaf4cfa1f AS build

ARG FFMPEG_VERSION=9.0.2
ARG FFMPEG_SOURCE_SHA256=8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e

RUN dnf install -y gcc make tar xz diffutils && dnf clean all
WORKDIR /build
RUN curl --fail --location --proto '=https' --tlsv1.2 \
      "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
      --output ffmpeg.tar.xz \
    && echo "${FFMPEG_SOURCE_SHA256}  ffmpeg.tar.xz" | sha256sum --check --strict \
    && mkdir source \
    && tar --extract --file ffmpeg.tar.xz --directory source --strip-components=1
WORKDIR /build/source
RUN ./configure \
      --prefix=/build/install \
      --disable-everything \
      --disable-autodetect \
      --disable-doc \
      --disable-debug \
      --disable-x86asm \
      --disable-shared \
      --enable-static \
      --enable-ffmpeg \
      --enable-ffprobe \
      --enable-protocol=file \
      --enable-protocol=pipe \
      --enable-protocol=http \
      --enable-protocol=tcp \
      --enable-demuxer=mov \
      --enable-muxer=mov \
      --enable-muxer=null \
      --enable-parser=h264 \
      --enable-parser=aac \
      --enable-decoder=h264 \
      --enable-decoder=prores \
      --enable-decoder=aac \
      --enable-decoder=pcm_s16le \
      --enable-decoder=pcm_s24le \
      --enable-encoder=wrapped_avframe \
    && make -j4 \
    && make install
RUN ffmpeg_sha="$(sha256sum /build/install/bin/ffmpeg | cut -d' ' -f1)" \
    && ffprobe_sha="$(sha256sum /build/install/bin/ffprobe | cut -d' ' -f1)" \
    && artifact_sha="$(printf '%s\n%s\n' "$ffmpeg_sha" "$ffprobe_sha" | sha256sum | cut -d' ' -f1)" \
    && printf '{"schemaVersion":1,"ffmpegVersion":"%s","sourceSha256":"%s","ffmpegSha256":"%s","ffprobeSha256":"%s","artifactSha256":"%s"}\n' \
      "$FFMPEG_VERSION" "$FFMPEG_SOURCE_SHA256" "$ffmpeg_sha" "$ffprobe_sha" "$artifact_sha" \
      > /build/install/bin/ffmpeg-manifest.json

FROM public.ecr.aws/lambda/python:3.15@sha256:cb07232b2c06ad9e488d0f14b1837fc4c86151e5d5b6f215c7c0eecfa58c4811

# Repository release 2023.12.20261219 has the fixed glibc, gpgme, krb5-libs, libyaml, sqlite-libs and rpm packages.
# The worker never runs pip. Its vendored msgpack, setuptools and urllib3 carry HIGH findings.
RUN dnf upgrade -y --releasever=2023.12.20261219 && dnf clean all \
    && python3 -m pip uninstall --yes pip

COPY --from=build /build/install/bin/ffmpeg /opt/bin/ffmpeg
COPY --from=build /build/install/bin/ffprobe /opt/bin/ffprobe
COPY --from=build /build/install/bin/ffmpeg-manifest.json /opt/bin/ffmpeg-manifest.json
RUN mkdir -m 0755 /opt/worker && mkdir -m 1777 /work
COPY --chmod=0444 worker.py limit_exec.py /opt/worker/
ENV OUTPUT_DIR=/work PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
ENTRYPOINT ["/var/lang/bin/python3", "/opt/worker/worker.py"]
