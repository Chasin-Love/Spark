# CI build artifact Feishu Card 2.0 notification

## Scope

This spec covers the tests before notify, the CUA Helper, the public desktop build, remote resources and the remote-control frontend, and the CLI
packaging process, plus the `notify:feishu:<platform>:<arch>` platform result notification. The official release notification
`release:notify:feishu` keeps its original flow. Sandbox/test tags still skip notification; a notification failure does not change the original job result.

## Process notifications and platform convergence

- `notifyCiResult` is the shared card and send entry point; it accepts a process name, a success/failure result, a summary and action links;
  it handles people, text escaping, card size, recipients, timeouts and bounded retries in one place. Desktop, process and CLI notifications share this entry point.
- Tests, Helper, the public desktop build, remote resources and the remote-control frontend are called from the original job's `after_script`,
  and send a failure notification only when the Runner provides `CI_JOB_STATUS=failed`; success sends nothing, to avoid flooding before the main package is produced.
  Main-package platform builds still send success/failure results; the CLI success notification is still sent by the separate entry point after upload.
  Cancellation, timeouts that never reach after_script,
  Runner crashes and source fetch failures are not guaranteed to notify; a job that did not run is never treated as success. No new process notification job is added.
  Exception: the ten shards of the full Windows E2E send no job cards; the child pipeline's summary job merges them and sends at most one failure card
  (`notify-feishu-ci.mjs --e2e-shards`); if the summary job itself fails, it still uses the generic `after_script` card.
  Exception: the failure card of a single-job desktop E2E (MR incremental Windows/macOS, full macOS) also carries the E2E result,
  see [E2E single-job failure card](testing/conversation-session-automatic-e2e-ci.md#e2e-单-job-失败卡片).
- after_script uses a separate shell; macOS reloads Node; Windows uses the PowerShell Node
  init entry, and Linux uses the runner's Node. It does not depend on variables the main script exported temporarily.
- The notify stage has only six actual jobs (macOS/Windows/Linux × ARM64/x64); each platform handles both
  success and failure; the separate `notify:feishu:failure:*` jobs are deleted. When the shared platform rules do not set when explicitly,
  build uses the default on_success, notify uses always, and unselected platforms stay non-blocking manual.
- Each notify job still depends only on its own platform build and does not wait for other platforms. It uses the GitLab
  Jobs API of the same pipeline to query the build's final status and URL; it handles pagination and takes only the latest attempt. It sends only for success/failed;
  manual/skipped/canceled/running and similar states are skipped and never inferred as success. API queries have a timeout.
- When querying the build Job, the platform variable is mapped to a Job name: `darwin → macos`, `win → windows`,
  `linux → linux`, and the architecture uses the original `ARCH`. The mapping is used only for Job matching; the original platform variable and artifact address are kept.
  An unknown platform logs a warning and is skipped, with no Job name inferred from the raw value; adding a platform requires updating both the mapping and the CI pairing check.
- Upstream failures are covered by the upstream's own process notification; when a platform is skipped, no duplicate platform failure message is sent.
- The CLI keeps the download and Job buttons on success; failures are sent by the original CLI job's after_script calling the shared entry point,
  and success does not notify twice.
- Automatic retry resends only the same immutable result; an explicit job rerun counts as a new attempt, and no second state file is kept.
  If a network response is lost the server may already have delivered it; the existing service has no idempotency contract, so exactly-once notification cannot be promised.

```text
前置 job script → Runner 结果 → after_script → 仅 failed → notifyCiResult → 飞书通知服务
平台 build     → 对应 notify（always）→ Jobs API 最终结果 ──────┘
CLI build/upload → 成功时 notifyCiResult；失败时 after_script ──┘
```

Implementation order: first cover the generic card, result selection, pagination/retry and CI orchestration regressions, then implement the shared entry point and job wiring,
and finally run types, lint, architecture, the affected unit tests and local HTTP fake-service verification; the real runner and Feishu delivery are listed separately as a verification boundary.

## Message contract

The notification is assembled by CI scripts as a Feishu Card 2.0 and sent through forge-internal's generic Feishu notification service:

```
POST <SPARK_FEISHU_NOTIFY_BASE_URL>/api/v1/feishu/messages
Authorization: Bearer $SPARK_FEISHU_NOTIFY_TOKEN
```

The service delivers through the Spark Infra app, and the CI side no longer holds Feishu app credentials. `scene` is
`ci.build.completed` / `ci.build.failed`; the recipient prefers CI's own `FEISHU_RECEIVE_ID`
(passed to the service explicitly), and falls back to the server's scene default recipient when it is not configured. The fields used by the original Template stay unchanged:

- Title: `构建完成 · 测试/生产 · <平台架构> · <分支名>` (Build completed · test/production · <platform arch> · <branch name>)
- Branch: `CI_COMMIT_REF_NAME` (shown only in the title)
- Committer: `CI_COMMIT_AUTHOR`
- Commit message: `CI_COMMIT_MESSAGE`

Relevant people: the person who triggered the build is @-mentioned first. The console gets the Feishu identity from the server login session (the task queue from the saved task's owning user),
the `open_id`, and passes it through the pipeline variable `SPARK_BUILD_TRIGGER_OPEN_ID`; it cannot be specified by the browser request body.
When the variable, after trimming whitespace, matches `^ou_[A-Za-z0-9_-]+$`, `<at id=ou_xxx></at>` is generated directly,
and the commit author is no longer @-mentioned automatically; when the variable is missing, empty or malformed, the `{{mention:<CI_COMMIT_AUTHOR>}}`
placeholder is kept, and the notification service resolves it with the unified "People Config" (人员配置) directory. The committer and commit message are still shown as
`CI_COMMIT_AUTHOR` and `CI_COMMIT_MESSAGE` respectively, and are not replaced by the trigger person.

`FEISHU_MENTION_OPEN_IDS` (comma-separated Feishu `open_id`s) is still used to @-mention extra people, and after deduplication against the trigger person
they are inlined directly. If the author placeholder does not match, it still degrades to plain text, with no fake @. The rule applies to both success and failure notifications.
Old callers that pass no trigger variable keep the original logic; the packaged branch must contain the new notification script to support this priority.

```text
服务端会话 / 已保存的任务用户 → SPARK_BUILD_TRIGGER_OPEN_ID → 优先 @触发人
                                                          └─ 无有效值：@commit 作者
CI_COMMIT_AUTHOR / CI_COMMIT_MESSAGE → 提交人 / 提交信息（保持原值）
```

The success card does not show the artifact URL in the body; instead it provides a "Download artifacts" (下载产物) button at the bottom of the body. The failure card shows no artifact URL and
provides a "View failed Job" (查看失败 Job) button at the bottom of the body, which jumps to the `web_url` of the matching failed build Job in the same pipeline; that address is obtained by
`notify-feishu-ci.mjs` querying GitLab Pipeline Jobs with the CI variable `GITLAB_ACCESS_TOKEN` (or the compatible `GITLAB_PRIVATE_TOKEN`). When the URL is missing, no button is rendered; when the query fails, it prints the reason and skips the notification without changing the pipeline status. Success platform notifications also need this query credential.
Both buttons use the `default` outline style and `default` adaptive width.

Environment, architecture, trigger person and branch are handled only in the title or internal variables, and are no longer shown as separate body fields. The card uses Card 2.0
`schema: "2.0"`, a blue header and light-colored info blocks; buttons only open the artifact or Job address, and no external callback is added
or other business interaction. Long text must be safely escaped in the card JSON, with a size check set to
match the Feishu request limit; the committer and commit message are treated as untrusted input, with Markdown/HTML special characters escaped uniformly and their length limited.

When a build fails, a failure notification is added for the matching platform: the title replaces "Build completed" (构建完成) with "Build failed" (构建失败), the body shows the committer and
commit message and provides a GitLab Job address button; the failure card shows no artifact download address. Trigger person and branch are not shown as separate body fields.
The success card uses a blue Header with the `success_colorful` icon, and the failure card uses a red Header with the
`fail_colorful` icon, so the two states can be told apart quickly in the notification list.

After `FEISHU_HEADER_ICON_IMAGE_KEY` is configured, the Header uses the Feishu `custom_icon` to show the Spark
Logo; the key must be obtained by the same Feishu app, after it has the `im:resource:upload` or `im:resource` permission, by
uploading `public/icon_512@2x.png`. When it is not configured, the standard success/failure icons above are used as the fallback.

## Configuration and tests

A new GitLab CI/CD variable `SPARK_FEISHU_NOTIFY_TOKEN` is needed (same value as the server), plus the optional
`SPARK_FEISHU_NOTIFY_BASE_URL` (default `http://intranet.example.invalid:3011`). The production recipient is still provided by
GitLab's `FEISHU_RECEIVE_ID`. Build notification unit tests and later manual verification all use the temporary test group
`oc_5725795450da6920872fdb25412848bf`, and this test group must not be written into the production CI defaults.

The build notification has only this one send path: the CI side holds no Feishu app credentials, and `FEISHU_APP_ID` /
`FEISHU_APP_SECRET` are unrelated to this script. When `SPARK_FEISHU_NOTIFY_TOKEN` is missing, it logs a configuration error and skips delivery,
and never silently falls back to another sender identity, otherwise bots other than Spark Infra would show up in the group.

## Failure boundary

When the notification service call fails it is retried once; if both attempts fail it returns a failed result and prints the reason.
The shared send entry point catches the final error and logs a warning; the wrapper exits with zero. Query credential, API, card and send errors
must never change the build, release or later pipeline status.

## Regression requirements

- Success/failure cards, summaries, multiple links, text escaping and compatibility with the existing Preview/CLI identities.
- Each platform has only one result job; the platform selection and matching build dependency are kept, and Preview still has only ARM64.
- Real job status selection, pagination, and the latest result after retries; non-final states are not sent.
- Cover the Job name mapping for the three platforms and two architectures; Windows success/failure results are verified for delivery through the real Node entry and
  the local Jobs/notification service, so that verifying only the CI needs pairing does not miss runtime name matching.
- After expanding the YAML of the main pipeline and Preview, call the production Job selection function with the actual `TARGET_OS/ARCH`,
  and check that the build Job it matches is consistent with the `needs` declaration; an unknown platform must not deliver and must log a warning.
  `build:desktop:app` runs the notification regression in the public gate after dependency preparation, and pairing drift must block later packaging.
- after_script covers the preceding processes and keeps the main script's exit code; notification errors do not fail the original job.
- For preceding processes, success/canceled/running do not send and failed sends; main-package success/failure and CLI success notifications are kept.
- Sending is verified against a local HTTP fake service for requests, retries and failure boundaries, and no test messages are delivered to a real Feishu group.
