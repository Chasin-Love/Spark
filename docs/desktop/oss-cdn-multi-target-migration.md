# OSS/CDN Multi-Target Migration

## Background

The current repo version is already `3.1.2`, so the CDN/OSS migration bridge version starts at `3.1.3`. An already-installed old version reads the generic stable feed written into the in-package `app-update.yml` fixedly, so the old CDN's stable feed cannot go offline before the bridge version.

## CI variable model

The migration switch happens only through CI environment variables:

```bash
CDN_DOMAIN=cdn-zcode.z.ai,cdn.zcode-ai.com,cdn.codegeex.cn
OSS_BUCKET=new-bucket,old-bucket-a,old-bucket-b
OSS_PATH_PREFIX=zcode/electron/releases
OSS_CONFIG_FILE=/etc/ossutil/new,/etc/ossutil/old-a,/etc/ossutil/old-b
```

- `CDN_DOMAIN` supports a comma-separated list; the first item is the primary domain packaged into the client and used by the release API.
- `OSS_BUCKET` supports a comma-separated list; it must be a single value or match the count of `CDN_DOMAIN`.
- `OSS_PATH_PREFIX` supports single-value reuse; if multiple values are configured, they must also match the count of `CDN_DOMAIN`.
- `OSS_CONFIG_FILE` is optional, supporting single-value reuse or matching the count of `CDN_DOMAIN`; when configured, each OSS upload group uses the corresponding ossutil config file, so old and new OSS can use different AK/SK and regions.
- On a count mismatch CI must fail, so the wrong bucket or path is never written.

## Version flow

### 3.1.2

Already released, never modified again. The old CDN/OSS keeps the stable feed, installers, blockmap, `manifest-*.json` and `components/**`.

R3 Source Server versions add no new legacy manifest/components; this retention rule exists only for existing client compatibility, and the regular new-version pipeline must not delete historical objects.

### 3.1.3 bridge version

Configure three target groups:

```bash
CDN_DOMAIN=cdn-zcode.z.ai,cdn.zcode-ai.com,cdn.codegeex.cn
OSS_BUCKET=new-bucket,old-bucket-a,old-bucket-b
OSS_CONFIG_FILE=/etc/ossutil/new,/etc/ossutil/old-a,/etc/ossutil/old-b
```

CI uploads `3.1.3`'s complete artifacts to all three OSS/CDN groups, and after publish succeeds overwrites all three stable feeds. The old `3.1.2` client keeps upgrading from the old feed to `3.1.3`; the upgraded `3.1.3` client has the primary domain `cdn-zcode.z.ai` built in and uses the new CDN from then on.

### 3.1.4 cutover

Configure a single target group:

```bash
CDN_DOMAIN=cdn-zcode.z.ai
OSS_BUCKET=new-bucket
OSS_CONFIG_FILE=/etc/ossutil/new
```

From `3.1.4` on, only the new OSS/CDN is uploaded. The old CDN keeps the `3.1.3` stable feed for a while, as a fallback for `3.1.2` users who have not launched for a long time.

## Upload content per target

Each `{domain, bucket, pathPrefix}` group must carry the complete artifacts:

```text
oss://<bucket>/<pathPrefix>/<version>/
  Spark-...
  latest.yml
  manifest-*.json

oss://<bucket>/<pathPrefix>/components/**

oss://<bucket>/<pathPrefix>/update/<platform>/<arch>/
  updater package
  *.blockmap
```

The update manifest inside the versioned platform directories is uniformly named `latest.yml`, with multilingual notes in `releaseNotesByLocale`; the current release chain no longer overwrites the old stable feed. `manifest-*.json` must go into the version directory.

## Verification

- A `ci*` branch first verifies the three-target upload, prewarm and publish.
- Manually verify the `3.1.2 -> 3.1.3` upgrade from the old feed.
- Manually verify the `3.1.3 -> 3.1.4` upgrade from the new feed.
- Verify the remote runtime can pull `manifest-*.json` and `components/**` from all three CDN groups.
