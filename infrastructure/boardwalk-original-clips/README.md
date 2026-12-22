# Original clips

The bounded worker reads an exact source object version and writes a verified copy and receipt. It runs within explicit memory, CPU, time, and disk limits. Its fixture job and receipt use synthetic identifiers. The runtime template keeps resource access scoped to the configured bucket and key prefixes.

Run the adjacent focused tests before changing a template or worker. Deployment needs separate authorization and configured credentials.

## Refresh the image

Follow "Refresh the image" in the [transcript audio README](../boardwalk-transcript-audio/README.md), with these differences.

**Names.** The task is part of the video preview stack:

```bash
stack=njpbs-boardwalk-video-previews
repo=$(aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].Parameters[?ParameterKey=='OriginalCopyImageUri'].ParameterValue" --output text |
  sed -E 's#^[^/]+/([^@]+)@.*#\1#')
```

The parameters are `OriginalCopyImageUri` and `OriginalCopyArtifactSha256`. The build script is `infrastructure/boardwalk-original-clips/build-image.sh`. If the artifact hash changes, stop before the change set.

**Scan (step 3).** This repository does not scan on push. Start the scan before the wait loop:

```bash
aws ecr start-image-scan --repository-name "$repo" --image-id imageDigest="$new_digest"
```

**Change set (step 4).** Expect exactly three changes:

| Resource | Change |
| --- | --- |
| `OriginalCopyTask` | The image. Replacement is `True`, because a task definition cannot be edited |
| `PreviewWorkflowRole` | The task definition address in the `ecs:RunTask` statement |
| `PreviewWorkflow` | The task definition address in the state "Copy original range" |

The second line is an IAM change, so the approval must name it. Every image change causes it, because the template refers to one exact task definition. Save the role policy and the workflow definition before step 5, and compare them after it. Each must differ only in that address.

**Execute (step 5).** The update removes the old task definition, so a clip job that is running can fail. Check directly before the update that no job runs:

```bash
workflow=$(aws cloudformation describe-stack-resource --stack-name "$stack" \
  --logical-resource-id PreviewWorkflow --query StackResourceDetail.PhysicalResourceId --output text)
aws stepfunctions list-executions --state-machine-arn "$workflow" --status-filter RUNNING \
  --query 'length(executions)' --output text
```

Then read the image of the new `OriginalCopyTask` instead of the Lambda function. It must end in `new_digest`.

**Check one clip (step 6).** Get approval for the test video first. Request one short clip of it with the format `original_copy`. Boardwalk has no control for this format, so send it to `cmsRequestVideoClip` as a signed-in staff account. The workflow run must end as `SUCCEEDED`. The workflow result does not keep the container details, so read them from the history of that run (`execution` is its ARN):

```bash
aws stepfunctions get-execution-history --execution-arn "$execution" --output json |
  jq -r '.events[] | select(.type == "TaskSucceeded") | .taskSucceededEventDetails.output' |
  jq -c 'select(.TaskDefinitionArn?) | .Containers[] | [.ImageDigest, .ExitCode]'
```

It must print `new_digest` and exit code 0. The clip expires after 7 days.
