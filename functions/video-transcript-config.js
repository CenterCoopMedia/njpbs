"use strict";

/**
 * The runtime settings of video transcription. Functions that only need the settings load this module, not
 * video-transcripts.js, so a change to transcription code does not update them in a release.
 */

const { defineString } = require("firebase-functions/params");
const { runtimeAwsConfig, runtimeRegistry } = require("./source-media");

const LOCAL_ENABLED = defineString("CMS_MEDIA_TRANSCRIPT_LOCAL_ENABLED", { default: "false" });
const FALLBACK_ENABLED = defineString("CMS_MEDIA_TRANSCRIPT_FALLBACK_ENABLED", { default: "false" });
const ALIGNMENT_ENABLED = defineString("CMS_MEDIA_TRANSCRIPT_ALIGNMENT_ENABLED", { default: "false" });
const ALIGNMENT_MODEL_REPOSITORY = defineString("CMS_MEDIA_TRANSCRIPT_ALIGNMENT_MODEL_REPOSITORY", { default: "" });
const ALIGNMENT_MODEL_REVISION = defineString("CMS_MEDIA_TRANSCRIPT_ALIGNMENT_MODEL_REVISION", { default: "" });
const ALIGNMENT_CACHE_SHA256 = defineString("CMS_MEDIA_TRANSCRIPT_ALIGNMENT_CACHE_SHA256", { default: "" });
const ENABLED = defineString("CMS_MEDIA_TRANSCRIPT_PROCESSING_ENABLED", { default: "false" });
const CONTROL_ROLE = defineString("CMS_MEDIA_TRANSCRIPT_CONTROL_ROLE_ARN", { default: "" });
const DATA_ROLE = defineString("CMS_MEDIA_TRANSCRIPT_DATA_ROLE_ARN", { default: "" });
const AUDIO_ENABLED = defineString("CMS_MEDIA_TRANSCRIPT_AUDIO_ENABLED", { default: "false" });
const AUDIO_FUNCTION = defineString("CMS_MEDIA_TRANSCRIPT_AUDIO_FUNCTION_ARN", { default: "" });
const AUDIO_ARTIFACT = defineString("CMS_MEDIA_TRANSCRIPT_AUDIO_ARTIFACT_SHA256", { default: "" });

function transcriptConfig() {
  const aws = runtimeAwsConfig();
  return {
    ...aws,
    enabled: ENABLED.value() === "true",
    localEnabled: LOCAL_ENABLED.value() === "true",
    fallbackEnabled: FALLBACK_ENABLED.value() === "true",
    bucket: aws.renditionBucket,
    audioEnabled: AUDIO_ENABLED.value() === "true",
    audioFunctionArn: AUDIO_FUNCTION.value(),
    audioArtifactSha256: AUDIO_ARTIFACT.value(),
    alignmentEnabled: ALIGNMENT_ENABLED.value() === "true",
    alignmentModelRepository: ALIGNMENT_MODEL_REPOSITORY.value(),
    alignmentModelRevision: ALIGNMENT_MODEL_REVISION.value(),
    alignmentCacheSha256: ALIGNMENT_CACHE_SHA256.value(),
    accountId: aws.renditionExpectedBucketOwner,
    source: runtimeRegistry().get("video-library"),
    controlRoleArn: CONTROL_ROLE.value(),
    dataRoleArn: DATA_ROLE.value(),
  };
}

module.exports = { transcriptConfig };
