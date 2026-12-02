# Transcript audio

The optional image-based worker prepares bounded audio for a single transcription attempt. An empty image parameter leaves compute disabled. The template permits only the required input and receipt prefixes. Keep invocation, concurrency, expiry, and storage limits in place. Supply an immutable image digest and a verified media-tool digest before enabling it.

Run the adjacent focused tests before changing a template or worker. Deployment needs separate authorization and configured credentials.

## Refresh the image

Use these steps after a change to the Dockerfile base digests or `worker.py`. Run them in one Bash session with `set -euo pipefail`, from a clean checkout of the reviewed commit on an amd64 host with Docker. No CI job builds this image.

Set `AWS_PROFILE` to the profile authorized for this deployment. It needs ECR push and scan reads, CloudFormation change set actions, the Lambda reads and invoke in steps 5 and 6, and `s3:GetObject`, `s3:GetObjectVersion` and `s3:DeleteObjectVersion` under the `transcripts/inputs/audio/` prefix. CloudFormation also needs permission to update the worker function.

### 1. Read the current state

```bash
set -euo pipefail
export AWS_REGION=us-east-2
stack=njpbs-boardwalk-transcript-audio
repo=njpbs-boardwalk-transcript-audio
work=$(mktemp -d)
tag="git-$(git rev-parse HEAD)"
registry="$(aws sts get-caller-identity --query Account --output text).dkr.ecr.$AWS_REGION.amazonaws.com"
aws cloudformation describe-stacks --stack-name "$stack" \
  --query 'Stacks[0].[StackStatus,Parameters]' --output json
aws ecr describe-images --repository-name "$repo" \
  --query 'sort_by(imageDetails,&imagePushedAt)[].[imageDigest,imageTags,imagePushedAt]' --output json
old_digest=$(aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].Parameters[?ParameterKey=='ImageUri'].ParameterValue" --output text | cut -d@ -f2)
old_artifact=$(aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].Parameters[?ParameterKey=='FfmpegArtifactSha256'].ParameterValue" --output text)
aws ecr describe-image-scan-findings --repository-name "$repo" --image-id imageDigest="$old_digest" \
  --query 'imageScanFindings.[imageScanCompletedAt,findingSeverityCounts]' --output json
```

If `tag` is already in the registry, do not build or push. In step 2, run the `DOCKER_CONFIG`, `trap` and login lines first and `docker logout` after the pull, replace the build with `docker pull "$registry/$repo:$tag"` and `docker tag "$registry/$repo:$tag" "$repo:$tag"`, read the manifest, and continue with the comparison.

### 2. Build and push

```bash
infrastructure/boardwalk-transcript-audio/build-image.sh "$repo:$tag"
docker run --rm --entrypoint cat "$repo:$tag" /opt/bin/ffmpeg-manifest.json > "$work/ffmpeg-manifest.json"
new_artifact=$(jq -er .artifactSha256 "$work/ffmpeg-manifest.json")
DOCKER_CONFIG=$(mktemp -d -p /dev/shm)
export DOCKER_CONFIG
trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
docker tag "$repo:$tag" "$registry/$repo:$tag"
docker push "$registry/$repo:$tag"
docker logout "$registry"
```

Tags are immutable. A changed build needs a new commit.

The registry token stays in memory (`/dev/shm`), and the trap removes it when the session ends, also after a failure.

To build on a host without AWS credentials, run `build-image.sh` there, move the image with `docker save` and `docker load`, and do the remaining commands on the host that has the profile. Do not copy credentials between hosts.

Compare `new_artifact` with `old_artifact`. If they differ, stop before step 4. The worker refuses an event whose `ffmpegArtifactSha256` does not match its own, and the Functions variable `CMS_MEDIA_TRANSCRIPT_AUDIO_ARTIFACT_SHA256` supplies that value. The stack update and the Functions release must then be planned together.

### 3. Scan

The repository scans on push. The waiter fails with `ScanNotFoundException` until the scan starts, so the loop repeats it for up to 15 minutes.

```bash
scan_deadline=$((SECONDS + 900))
new_digest=$(aws ecr describe-images --repository-name "$repo" --image-ids imageTag="$tag" \
  --query 'imageDetails[0].imageDigest' --output text)
until aws ecr wait image-scan-complete --repository-name "$repo" --image-id imageDigest="$new_digest"; do
  [ "$SECONDS" -lt "$scan_deadline" ] || exit 1
  sleep 20
done
aws ecr describe-image-scan-findings --repository-name "$repo" --image-id imageDigest="$new_digest" \
  --query 'imageScanFindings.[imageScanCompletedAt,findingSeverityCounts]' --output json
```

Compare the HIGH count with step 1. Continue only if it is lower or zero.

### 4. Create the change set, then stop for review

`--use-previous-template` keeps the change to the image. Template changes need their own change set. Pass `UsePreviousValue` only for parameters that the deployed stack has (step 1 prints them). The deployed template can be older than `template-v1.json`.

```bash
aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].Parameters' --output json |
  jq --arg image "$registry/$repo@$new_digest" --arg artifact "$new_artifact" '
    map(if .ParameterKey == "ImageUri" then {ParameterKey, ParameterValue: $image}
      elif .ParameterKey == "FfmpegArtifactSha256" then {ParameterKey, ParameterValue: $artifact}
      else {ParameterKey, UsePreviousValue: true} end)' > "$work/parameters.json"
change="image-$(git rev-parse --short=12 HEAD)-$(date -u +%Y%m%d%H%M%S)"
aws cloudformation create-change-set --stack-name "$stack" --change-set-name "$change" \
  --change-set-type UPDATE --use-previous-template --capabilities CAPABILITY_NAMED_IAM \
  --parameters "file://$work/parameters.json"
aws cloudformation wait change-set-create-complete --stack-name "$stack" --change-set-name "$change"
aws cloudformation describe-change-set --stack-name "$stack" --change-set-name "$change" \
  --query 'Changes[].ResourceChange.[Action,LogicalResourceId,Replacement]' --output json
```

Expect `Modify` on `TranscriptAudioFunction` with replacement `False`. Dependent resources can also be listed. Any `Add`, `Remove` or replacement needs an explanation before approval. Send the summary, both digests and both scan counts to the reviewer.

### 5. Execute after approval and read back

```bash
aws cloudformation execute-change-set --stack-name "$stack" --change-set-name "$change"
aws cloudformation wait stack-update-complete --stack-name "$stack"
aws lambda get-function --function-name "$stack-worker" \
  --query '[Code.ImageUri,Configuration.State,Configuration.LastUpdateStatus,Configuration.Environment.Variables.FFMPEG_ARTIFACT_SHA256]' \
  --output json
```

The image must end in `new_digest`, the state must be `Active`, and the last update must be `Successful`.

### 6. Check one preparation job

This check calls no transcription provider. It writes one audio object and one receipt to the rendition bucket. Get approval for the clip first. Choose a ready video-library asset that has an AAC audio track; a clip without audio returns `audio_track_missing`.

Create `$work/manifest.json` with `job`, `bucket` (the rendition bucket) and `ffmpegArtifactSha256` (`new_artifact`). `inputIdentity` in `functions/lib/video-transcript-audio-input.js` lists the required `job` fields.

```bash
canary=scripts/transcript-audio-canary-event.mjs
node "$canary" prepare "$work/manifest.json" > "$work/event.json"
aws lambda invoke --function-name "$stack-worker" --invocation-type Event \
  --cli-binary-format raw-in-base64-out --payload "file://$work/event.json" "$work/invoke.json"
bucket=$(jq -er .output.bucket "$work/event.json")
receipt_key=$(jq -er .output.receiptKey "$work/event.json")
```

Invoke once and keep `$work`. The event can wait in the queue for 15 minutes and then run for 15 minutes, so allow 30 minutes for the receipt. Scheduled transcript work can hold the single concurrent execution. A missing receipt does not permit a second invocation. After 30 minutes, read the worker log and the failure queue. A receipt that appears late uses the same commands below, including the delete.

```bash
aws s3api get-object --bucket "$bucket" --key "$receipt_key" "$work/receipt.json"
node "$canary" validate "$work/manifest.json" "$work/event.json" "$work/receipt.json"
```

`validate` must print the output identity. Then delete only that exact audio version and keep the receipt:

```bash
aws s3api delete-object --bucket "$bucket" --key "$(jq -er .output.objectKey "$work/receipt.json")" \
  --version-id "$(jq -er .output.objectVersionId "$work/receipt.json")"
```

`scripts/transcript-audio-provider-canary.mjs` starts paid provider jobs. It is not part of an image refresh.
