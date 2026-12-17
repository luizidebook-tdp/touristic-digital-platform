# Morro Engineering Fabric V2

V2 moves coordination state out of chat memory and into versioned repository contracts.

## Core controls

1. Native PR by default for base-eligible work; persisted ChangeSets under `.morro/changesets/` only for remaining protected Fabric work.
2. Exact-HEAD proof bundles with source and tree identity.
3. Required evidence cannot be satisfied by skipped or missing checks.
4. Semantic ownership includes contracts in addition to paths.
5. External gates cannot be marked VERIFIED without evidence.
6. Hard ChangeSet size limits force decomposition before review debt accumulates.
7. Integrators must re-prove both current main and expected PR HEAD immediately before merge.
8. Auto-merge is an integration action and must only be enabled after MERGE_READY.
9. Shadow-main/speculative composition may anticipate tests but never authorize release.
10. Publication remains exact-SHA, fail-closed and release-manager owned.

## Evidence lifecycle

Evidence is valid only when:

- PR identity matches; registered work also matches its ChangeSet;
- HEAD SHA matches;
- tree SHA matches when reuse is claimed;
- every required check reports success.

A skipped required check is failure, not success.

## State machine

IMPLEMENTING → LOCAL_PROVEN → REMOTE_PROVEN → COMPOSITION_PROVEN → POLICY_SATISFIED → MERGE_READY → MERGED → POST_MERGE_PROVEN → RELEASE_CANDIDATE → STAGING_PROVEN → CERTIFIED → RELEASED → PRODUCTION_VERIFIED.

## Parallelism

Parallelize only independent ownership. Path independence is necessary but not sufficient: shared contracts, events, DB tables, routes and auth capabilities also create semantic collisions.

## External gates

Effects not provable by repository automation stay PREPARED or AWAITING_OPERATOR. Documentation never upgrades an external effect to VERIFIED.

## PR size policy

Soft warning: more than 15 files or 800 changed lines.
Hard stop: more than 30 files or 1500 changed lines unless the work is explicitly classified as generated/mechanical and reviewed as such.

## Recommended pipeline

Local proof → Draft fast proof → Ready full required matrix → shadow/integration candidate → adversarial QA → exact-SHA release certification → promotion.

## Lean Governance V2: risk and exclusivity

The existing Control Plane V3.2 remains the single architecture. Native eligibility is computed from current-main risk and ownership policy. Risk continues to select quality, integration and review; it does not automatically create an exclusive reservation. Ordinary application work and eligible Business/Commerce engineering use native PRs. Auth, money, secrets, migrations, governance, release and production keep reinforced controls. Unknown ownership or risk fails closed.

`native-pr-gate.mjs` reconciles the existing immutable Fabric collector with proven native scope. It captures complete paginated file lists, rename origins, repository, main, branch, HEAD and statistics, then checks terminal identities. Registered branches retain Fabric authority even when expired. The scheduler, plan, reconciliation and integration consumers use this shared classification. The immutable scheduler and trust workflows are unchanged.

Derived native coordination descriptors reuse the scheduler data contract without creating files, claims or worker/release grants. Native fronts count in existing WIP/PR limits and path/contract collision checks. Active canonical reservations are respected even without a PR, by base-bound manifest/path/contract checks in the hook, ADMISSION and coordination. The native coordination descriptor uses the current policy base. Real sourceMergeBaseSha/sourceBehindBy and nativeRebaseRequired are recorded separately: a stale peer retains its WIP and collision footprint without becoming a global invalid protected-work blocker. Its own integration still requires exact current main and rebasing. Integration is serial against current main. Missing/invalid protected evidence remains blocking; CLAIM_MISSING is never ignored as a generic exception.

A CI proof fix may be native only through a frozen base-controlled before/after Git-blob pair and regular file modes. The first audited delta reuses PR #263's strict-CSP Node polling correction. Its predicates, assertions, triggers, permissions, secrets and deployment controls are preserved by exact blob identity. High native engineering otherwise requires a positive exact-HEAD independent APPROVED review by an authorized non-author, with provider readback after capture. Missing approval, dismissal, outstanding changes requested or stale approval fails closed; the derived requiredEvidence list is not proof. The frozen CI pair carries the base-reviewed exact-blob authorization instead. Any additional edit requires a newly reviewed canonical policy decision; candidate policy edits cannot authorize themselves.

For eligible work the lifecycle is branch → implementation → relevant tests → Draft PR → independent review → exact-head remote proof → integration → readback. Acquisition, reanchor, administrative certification and retirement disappear from that lifecycle. Protected work retains existing official transitions and evidence; expiry never restarts or extends authority automatically. Existing claims and historical events are preserved until independently reconciled retirement.

Validation includes native/Fabric coexistence, disjoint native fronts, files/ownership/contracts, WIP, renames, forks, stale identity, incomplete snapshots, statistics, policy self-modification, exact CI deltas and expired-claim refusal. Release still requires runtime, security, rollback and identical-artifact promotion. Staging and production remain separate.

Rollback is a reviewed revert under the then-current base policy. Reverting this transition restores the former classifier/consumers; it never revives a retired/expired claim or cancels production authorization gates. Preserved map candidates remain separate from the governance release, and are reused only after renewed base and evidence validation.

## Event-driven continuity (read-only first increment)

The Morro Event Continuity workflow receives main pushes, trusted pull_request_target lifecycle events and completions of explicitly named existing gates. Manual replay is restricted to main. It executes only the trusted default-branch checkout with read-only repository permissions, no candidate checkout or dependency installation. The event adapter uses repository-scoped GitHub REST GET, bounded pagination and no redirect forwarding. It reuses the live reconciler and its scheduler/integration projection; no new queue, ledger, claim source or worker executor is introduced.

Events are hints, not authority. The runner verifies the repository, current main, exact PR head/base/tree, producer workflow path/ID, run ID/attempt and current completion. It rejects forks, ambiguous associations and superseded observations, repeats identity readback after reconciliation, and emits deterministic event IDs and a compact derived report. Unsafe projection or failed workflow suppresses transition candidates. Duplicate delivery can only repeat a read-only reconciliation; no durable execution receipt or automatic mutation is implied. Repository-wide concurrency serializes reconciliation, not merges.

This increment deliberately does not grant write permissions, auto-merge, dispatch a worker, activate a remote device, or publish a release. Derived candidates still require an authorized coordinator and existing exact-head proof. Connecting an authorized durable executor and machine-verifiable per-transition authorization remains a separate requirement before unattended execution is enabled. A workflow signal or success report is never an independent proof of a new authority. Roll back by reviewed revert or disabling this new workflow; existing gates remain unchanged.
