# Share landing page Jenkins static deployment

## Goals

The Share landing page is built and published as its own nginx static image, never shared with the phone remote-control `/remote` image or
Deployment. The Jenkins Job picks the build-time injected Spark API/OAuth endpoint via `SPARK_ENV=test|production`;
the page entries are `/cn/share` (Chinese) or `/share` (English).

## Release chain

```text
Jenkins checkout z-code
  -> pnpm / Dockerfile.web-share
  -> Vite build:web-share (base=/cn/share/)
  -> nginx static image
  -> Docker registry push
  -> kubectl set image share Deployment
  -> rollout status
```

Jenkins never puts API tokens or Docker passwords into Docker ARGs, image tags, the build context or logs.
The Share build installs only `@spark/web-share`'s light dependencies, using the repo lockfile for reproducible render dependencies;
the filtered install never pulls the full Web/Remote CUA dependencies into the closure and needs no CUA Git token. The runtime image holds only
nginx and the static artifacts, with material-icons copied along from `packages/web/public`.

## Jenkins configuration

`Jenkinsfile.web-share` uses the Kubernetes Pod template `default` like the existing remote Job, requiring
the template to include `buildkit` and `kubectl` containers. The Pipeline's default config targets staging:

- registry：`openwebui-hk-registry-vpc.cn-hongkong.cr.aliyuncs.com/glm-chat`
- Image: `staging-forge-conversation-share`
- Deployment and container: `staging-forge-conversation-share`
- namespace/context：`forge` / `openwebui`
- `SPARK_ENV=test`, build endpoint `https://forge.z.ai`

Pipeline parameters can switch to `production` and override the image, Deployment and container names. The Git repo
credential follows the remote Pipeline's value; Share needs no CUA credential. The share-specific image and
Deployment naming need the infrastructure maintainer's confirmation.

Jenkins needs Pipeline script from SCM enabled, with the script path set to `Jenkinsfile.web-share`.
The Pipeline shallow-clones `BRANCH_TO_BUILD`, generates an immutable tag as `<clean-branch>-<first 8 of commit sha>`,
builds and pushes `Dockerfile.web-share` with BuildKit, then runs:

```text
kubectl set image deployment/<DEPLOYMENT_NAME>
  <CONTAINER_NAME>=<REGISTRY>/<IMAGE_NAME>:<tag> -n spark --context openwebui
kubectl rollout status deployment/<DEPLOYMENT_NAME> -n spark --context openwebui --timeout=4m
```

## Acceptance path

Once the image starts, it must satisfy:

- `/cn/share`, `/cn/share/callback`, `/share`, `/share/callback` return 200;
- `/cn/share/` redirects to `/cn/share`, `/share/` redirects to `/share`;
- both entries reach the SPA, mock fixtures and assets; the build artifacts use the `/cn/share/assets/` prefix by default;
- `/remote/v4` is not served by the share image.

The full smoke test of the local build and nginx routing can still use `scripts/test-web-share-build.sh`; it needs only
Docker, no CUA Git credentials.
