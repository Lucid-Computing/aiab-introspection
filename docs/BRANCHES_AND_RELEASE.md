# Branches, agreements and releases

How a change travels from the agreement UI to the running box, and which branch holds what.

## Branches

A change travels `dev` → `master` → `production`.

| Branch | Holds | Changed by | A push starts |
| --- | --- | --- | --- |
| `dev` | the default branch, where work lands | pull requests | `release.yml` for the dev box when `static/**` or `.dockerignore` changes; `build-ui-image.yml` for the dev UI on Render when `ui/**` (or box code the UI bundles) changes; `build-logger-image.yml` when `logger/**` changes |
| `master` | `dev` once a change is confirmed | a merge of `dev` ("Merge dev into master: ...") | nothing is deployed from `master` |
| `production` | what the live box and the production UI are built from: `static/` and `trust.json` | a merge of `master`, or a keys pull request (below) | `release.yml` when `static/**` or `.dockerignore` changes; `build-ui-image.yml` when `ui/**` changes |

The workflows also name a `staging` branch; it does not exist at present.

`production` only moves in three ways:

1. **Agreement drafts** (`agreements/<name>/`): they live on the UI server's disk only and are git-ignored; nothing reaches GitHub. Several people edit them in the same UI, and a save made from an older version is refused rather than overwriting a newer one. (Decided 24 Oct 2026; `AIAB_PUSH_DRAFTS=1` still pushes drafts to the checkout's branch for anyone who wants that backup.) A signed agreement is run from the Runs screen: the run sends the folder, signatures included, to the box with the records. No plan is ever baked or merged (decided 1 Nov 2026).
2. **A party's root key** (`static/aiab/baked/trust.json`): when a party submits a new root public key on the Sign screen, the UI opens a pull request `keys/<party>-…` against `production` that changes only that file. `approve-keys.yml` checks it is well-formed and that nothing else changed, merges it and starts `release.yml`: the root reaches the box only inside a new measured image, because the box verifies every run's certificates against the roots built into it. The keys that sign plans are not in the file: a party certifies a signing key with its root (`sign_digest.py certify`) and the certificate travels with each signature, so a new signing key, including a new browser key, needs no pull request and no release (since 9 Nov 2026). A root changes rarely: when it is lost or exposed, or to revoke every key it certified. Decided 24 Oct 2026 by Teddy: no human merge for now; when a real auditor is on board, require the other party's review of that file.
3. **Box code** (`static/`): merged from `master` when a change is confirmed, like cutting a release.

## From a merge on `production` to the live box

```
static/ or trust.json change --> production --push or approve-keys dispatch--> release.yml
                                   |  runs static/deploy/tinfoil/audit/release.py --execute:
                                   |    build-image.yml on production (image to ghcr.io, reproduced twice), config repo tagged and measured,
                                   |    Tinfoil told to run the new tag, the live box asked for its identity and health
                                   +--> commits the new release pins and the matching config/trust/manifest back to production [skip ci]
```

The box never fetches anything at run time. The trust roots and the model binding are inside the image, so the hardware attestation covers them; the plan arrives signed with each run, with each party's certificate, and is verified against those roots. Clients (the UI's Runs page, `python -m auditor.baked`) read the release pins from the repository and refuse a box that does not match.

## What the release job needs, once

Repository secrets:

| Secret | What it is | Who has it |
| --- | --- | --- |
| `TINFOIL_API_KEY` | Lucid's Tinfoil control-plane key (the `api_key` in `~/.tinfoil/config.json`) | the box operator |
| `RELEASE_GH_TOKEN` | a GitHub token that may run workflows and download runs here, and push commits and tags and download releases in `lucid-computing-labs/aiab-signed-audit-enclave` (the config repository, still in the old organisation) | repository admin |
| `AUDIT_LAB_TOKEN` | the lab API token for the live verification step | the box operator |
| `AUDIT_LOGGER_KEY` | the demo logger private key; no longer used by the release, kept for now | the box operator |

A merge into `production` starts the release by itself: a human push triggers it directly, and the check workflows, whose merges GitHub does not count as pushes, start it by dispatch right after merging. The Actions tab button is only for re-runs and dry runs. No GitHub environment or reviewer is used.

Tags are `vMAJOR.MINOR.PATCH`; unless one is given, the job takes the patch after the highest tag the config repository already has (tags are never reused). The same `release.py` works from an operator's laptop as before.

## What the release checks, and what it no longer checks

Before the deploy, the job checks that the build comes from the production commit being released. Nothing about plans: the image holds none.

After Tinfoil reports the new tag running, the job asks the box for its attestation and health through the same client the UI uses. That is the proof that the live box is the image just measured. The pins (`release.json` and the config, trust, manifest and policy-digest files) are then committed back, also when that last check failed, so the repository always says what the box runs.

Removed on 25 Oct 2026 at Teddy's decision: the comparison of the live Tinfoil container with the last recorded release, and the comparison of the config repository's head with the recorded config commit and files. Both were guards against the box or the config repository being changed outside this procedure, by the same people who hold the keys to change them. They cannot stop such a person, who can also switch the guards off, and they blocked every release after a run that deployed but did not finish. The parties' real protection is elsewhere: clients verify the box's hardware attestation against the public, measured config, and refuse a box that does not match.

The release `repo` is the exact, case-sensitive GitHub repository identity used by Sigstore verification. `control_plane_repo` is the old organisation alias that Tinfoil still stores; it is kept in `release.json` for reference only.
