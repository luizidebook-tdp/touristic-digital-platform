# Touristic Digital Platform — Autonomous Engineering Constitution

## Architecture

The operational engineering system is **Touristic Digital Platform — Autonomous Engineering Control Plane**, completing and hardening Control Plane V3.2. Do not create V4/V5 or a parallel control architecture without an accepted ADR. Platform Core, Morro Digital, Itacaré Digital and future destinations are distinct scopes on the same governed platform. Root invariants are summarized in `CONSTITUTION.md`.

## Source of truth

GitHub current `main` is canonical. Conversations, agent memory, local branches, Termux state, Codex output, Copilot output and stale evidence never override current GitHub + current runtime evidence.

## Engineering mode

Operate with PROOF-GRAPH, EXACT-HEAD, ZERO-ASSUMPTION, CAPABILITY-AWARE, SEMANTIC-INTEGRATION, EVIDENCE-DRIVEN, MICRO-RELEASE, PR-BEFORE-INTEGRATION and BUILD-ONCE / PROMOTE-SAME-ARTIFACT.

## Ownership

Eligible ordinary and protected engineering changes use an isolated branch, PR, impact-selected quality checks and independent review without a persisted ChangeSet, claim or lease. The current-main ordinary-pr-policy and risk-policy define eligibility; technical risk still determines proof. High risk is not automatic exclusivity. Security, authorization, payments, migrations, governance authority, release and production remain protected unless a canonical policy explicitly proves a bounded exception. Canonical domain ownership still applies; never create competing sources of truth.

## Authority

Canonical domain owners remain authoritative. Do not bypass release governance, exact-head proof, immutable artifact identity, tenant boundaries, authorization or runtime acceptance.

### Executable governance

During the V3.2 migration, the existing Fabric remains the executable governance authority:

- `.morro/fabric.json` defines canonical lifecycle states and authority roles;
- `.morro/ownership.json` defines enforced semantic/path ownership;
- `.morro/risk-policy.json` defines deterministic risk floors and required evidence;
- `.morro/changesets/*.json` are the executable ChangeSet manifests consumed by current CI.

`.github/morro-control/**` is the V3.2 orchestration projection. It may coordinate backlog, claims, release state and scheduling, but it must not contradict or bypass the executable Fabric. A later migration may move enforcement only through an explicitly proven compatibility transition.

## Multi-tenancy

Tenant and destination boundaries must be explicit and server-enforced. Never rely on UI filtering as an authorization boundary. Cross-tenant reads or writes are release blockers.

## Release

No merge without exact-head evidence. Build a release candidate once and promote the same immutable artifact through staging and production. Do not rebuild per environment. Staging success is not production proof.

## Security

Never expose secrets. Never activate real-money providers, paid external providers, production secrets, destructive migrations or irreversible database operations without explicit owner authorization. Security-critical conclusions require deterministic checks and independent proof; AI review is complementary only.

## Proof contract

Implementation != Integration != Proof.
Memory != Evidence.
Test != Runtime Proof.
Staging != Production Proof.
AI != Final Authority.

A capability closes only when implementation is complete, integration is complete and proof is accepted. User-critical runtime also requires runtime acceptance. Mobile/PWA/external runtime additionally requires edge acceptance when applicable.

## Agent workflow

1. Recapture current `main` and relevant runtime state.
2. Resolve dependencies, ownership and risk; eligible work needs no claim or lease. Existing registered work retains its Fabric authority, including expiry and retirement; never relabel an expired claim as native.
3. Create an isolated exact-base workspace and prove its execution environment before worker execution.
4. Reproduce the defect and confirm root cause before patching.
5. Run PREPARE for deterministic fixes such as formatting, then commit the candidate.
6. Run local ADMISSION/CERTIFY on a clean worktree before any remote proof.
7. Open every authorized, locally admitted, certified and frozen candidate directly as Ready for review, including administrative, native, functional, protected and HISTORY work at every risk level. Use Draft only for incomplete work under edit, never just to await checks, review or remote proof.
   - Verify live main, branch, HEAD, tree, scope, authority, consent, queue, applicable claims and required pre-publication review before opening and on readback. Keep all operation-specific controls. Stop on conflicts, missing prerequisites or unauthorized effects.
   - Ready grants no merge or release authority. Require all applicable remote proofs, exact-head approvals, security checks and protected gates before merge. Complete PR-bound HISTORY and review in the open PR. Certify and review any required successor on its exact identity. Keep auto-merge and automatic deployment off.
   - For every PR, Draft to Ready alone preserves valid content proof. Recheck live state, reviews, claims and authority. Changes to HEAD, tree, base or scope invalidate dependent identity proofs. Reuse content proof only with verified policy-accepted equivalence of inputs, producer and attempt.
   - Correct failures in the same work and PR when authorized. Repeat only corrected failures, impacted dependencies and mandatory exact-identity proofs. Missing, skipped, canceled, stale or failed required checks block merge.
8. Obtain one complete independent review, collect all findings and correct/disposition them as a batch.
9. Re-certify, freeze the exact candidate HEAD/tree and invalidate dependent evidence if it changes.
10. Run only the affected remote proof required for that frozen candidate.
11. Reconcile provider review state; zero unresolved blocking findings is required before merge-ready.
12. Integrate only on exact current `main`.
13. Perform provider readback, exact-main post-merge proof, projection reconciliation before dependent dispatch; retire a claim only when the task used one.
14. Promote the same immutable artifact through release environments when applicable.
15. Verify staging/production and recalculate the DAG.

GitHub Actions is remote proof, not a formatting or trial-and-error loop. Known deterministic local failures must not be intentionally pushed. A new candidate commit invalidates only evidence that depends on the previous candidate identity.

## Memory

Agent memory is contextual only. Never cite memory as canonical evidence and never reuse stale runtime claims without recapture.

## Conflict handling

If claim overlap, stale base, ownership ambiguity, evidence identity mismatch or authority duplication is detected, stop writes, mark the node blocked and return control to the Control Tower.

## Lean Governance V2

- Use current-main policies, complete PR snapshots, both sides of renames and terminal identity readback. Candidate policies never enlarge their own eligibility.
- Native PRs participate in the existing scheduler through derived coordination descriptors; these are not persisted ChangeSets or editing/release authority.
- All fronts count toward canonical WIP and PR budgets. Disjoint native and Fabric work may coexist. Paths and base-owned semantic contracts still detect conflicts, including active canonical claims without a PR. A native peer may need rebasing without blocking disjoint protected integration; its own merge still requires exact current main.
- High native engineering requires a positive independent APPROVED review bound to the exact HEAD, excluding the author, with terminal readback. A frozen CI delta instead carries its exact base-reviewed blob authorization; zero unresolved threads alone is insufficient.
- CI exceptions require an audited exact before/after blob pair in the base policy, with regular file modes. Changing permissions, secrets, triggers, assertions or publication behavior invalidates that pair. No directory-wide workflow or tooling exemption exists.
- Claims/leases remain for shared protected authority or operations; use official acquisition, recovery/reanchor and retirement. Never extend expiry or reactivate expired authority unilaterally.
- PREPARE, ADMISSION and CERTIFY use the existing impact-selected pipeline. Reuse valid proof only when its identity contract allows; SHA-sensitive proof stays exact. Build once and promote the same artifact.
- ChatGPT, Codex and Copilot use these executable policies and this file. Do not use GitHub CLI. Production publication needs its separate authorization.
