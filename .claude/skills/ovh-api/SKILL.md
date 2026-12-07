---
name: ovh-api
description: Read and change the OVHcloud account behind production (Public Cloud project, Object Storage buckets, replication, lifecycle rules, S3 users and policies, the VPS) through the OVHcloud API. Use when a task needs something on the OVH side, or to find which API operation does it.
---

# The OVHcloud API

Production's buckets (`rawtisserie-photos`, `rawtisserie-backups`, GRA) and the VPS
are on OVHcloud. `ovh.mjs`, next to this file, finds operations in the API's published
OpenAPI specs and calls them. Run it with `node .claude/skills/ovh-api/ovh.mjs …` from
the repository root (no dependencies).

## Finding an operation

The API has two versions on `https://api.eu.ovhcloud.com`. Each lists its sections:

- **The developer hub's sections** (`…/v1|v2/__schemas/developer-hub-navigation.json`),
  each with an OpenAPI 3 spec, e.g. `public-cloud/storage/object-storage/replication`.
- **The version's root APIs** (`…/v1/` lists 69, `…/v2/` 20), e.g. `/cloud`. These cover
  what the hub leaves out. **v1's hub has almost nothing of Public Cloud**: buckets, S3
  users, their credentials and policies in v1 are only in `/cloud`.

```sh
node ovh.mjs sections v2 object-storage        # sections whose path has the text
node ovh.mjs ops v2 public-cloud/storage/object-storage/replication
node ovh.mjs find v1 s3Credentials             # every section's operations (path or summary)
node ovh.mjs describe v2 public-cloud/storage/object-storage/replication \
  PUT '/publicCloud/project/{projectId}/storage/object/bucket/{bucketName}/replication'
```

`describe` prints the parameters, the request body and the responses, with the
schemas' `$ref`s resolved. Read it before a call that sends a body: the enums are what
the API accepts. For example, replication's `destination.storageClass` takes
`DEEP_ARCHIVE`, which the replication guide doesn't mention. Specs are cached for a day
in `~/.cache/ovh-api` (a first `find` fetches every section's spec, about 50 MB for v1).

Where things are:

- **v2 `/publicCloud`:** `public-cloud/storage/object-storage` and its subsections:
  buckets (create, versioning, object lock, encryption), `lifecycle-management`,
  `replication` (rules, destinations, batch jobs), `object-management`.
- **v1 `/cloud`:** `/cloud/project`, which lists projects (its `serviceName` is v2's
  `projectId`), users (`/cloud/project/{serviceName}/user`), their S3 credentials
  (`…/user/{userId}/s3Credentials`), a user's role on a bucket (`POST
…/region/{regionName}/storage/{name}/policy/{userId}`, `readOnly`, `readWrite`,
  `admin` or `deny`), restores and object versions.
- When v1 and v2 both have an operation, prefer v2. v1 is where v2 has nothing yet.
- Production's project is `rawtisserie-prod` (`GET /v2/publicCloud/project` gives its
  id). In v2, a bucket's id is its region and name, `GRA_rawtisserie-photos`; v1 takes
  the region and the name separately. Object listings (with `withVersions=true`), sizes
  and the S3 users' bucket policies (`GET …/user/{userId}/policy`) are in v1.

## Calling

```sh
node ovh.mjs call GET /v2/publicCloud/project
node ovh.mjs call GET /v1/cloud/project
node ovh.mjs call PUT /v2/publicCloud/project/<id>/storage/object/bucket/<name>/replication \
  --data @rules.json --yes
```

The path starts with its version. The script sends `authorization: Bearer <token>`
and, to v2, `X-Schemas-Version: 2026-06`. Errors print the status, OVH's query id and
the body, and exit 1.

It signs in as the user's OVH service account. The account's id and secret are in
`~/.config/ovh/service-account.json` (`{ "clientId": "…", "clientSecret": "…" }`), or
in `OVH_CLIENT_ID`/`OVH_CLIENT_SECRET`. The script exchanges them for an hour's access
token (`https://www.ovh.com/auth/oauth2/token`), kept in
`~/.cache/ovh-api/token.json` (mode 600) and replaced when it expires or the API
refuses it. `OVH_TOKEN`, when set, is sent as it is instead. Never read, print or copy
these files or variables, write them into the repository, or pass them to anything but
this script. The script reads them itself.

- **No credentials, or `invalid_client`:** the user creates a service account in the
  Control Panel (Identity and Access Management → Identities → Service account) and
  writes that file. Ask; don't look for credentials elsewhere.
- **403 `Client::Forbidden`:** the account's IAM policy doesn't allow that action.
  The API console shows each call's "IAM actions". Tell the user which one is
  missing; don't work around it.

**Only GET is free.** Anything else changes the account that runs production, so the
script refuses it without `--yes`. Pass `--yes` only once the user has agreed to that
exact call: say the method, the path and the body. This applies even when the change
seems small or reversible: versioning can't be turned off once on, object lock can't
be added later, and deleting a bucket loses the photos. Try a change on a test bucket
first when one would do (as `docs/DISASTER-RECOVERY.md` plans), and read back what
changed with a GET.

S3 credentials (`…/s3Credentials/{access}/secret`) are secrets too: don't print them.
Write them straight where they belong (`deploy/.env` on the VPS, see the
production-vps memory) only when the user asks.

Record what you set up on OVH, in words (no secrets), in `docs/DISASTER-RECOVERY.md`
or `docs/DEPLOYMENT.md`: the repository is the only place that says how production is
configured.
