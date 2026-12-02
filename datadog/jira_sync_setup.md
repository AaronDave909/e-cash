# Jira setup for `gcc-jira-sync`

`gcc-jira-sync` creates a GCCOPS Bug when a Datadog work item opens and assigns it to the team that owns the dependency (see [Team owners](#team-owners)). When a servers-team work item closes, it comments the root cause from `gcc_known_error_cache` and transitions the bug. The workflow only posts a transition id. It cannot create the status.

The first occurrence of a fingerprint moves to **Done**. A later occurrence moves to **Duplicate** only when both are true:

- `gcc_known_error_cache` already has that fingerprint and `cached_rca` is non-empty.
- An older GCCOPS bug carries the same dependency and error labels.

Until the status below exists, a known-repeat close fails at the transition step instead of landing in Done.

## Status and transition

1. On the GCCOPS Bug workflow, add a status named exactly `Duplicate`.
2. Add a transition into `Duplicate` from every status a new bug can sit in when the work item closes. A global transition is the reliable version. Give it no required screen, so the workflow can post `{ "transition": { "id" } }` with no fields.
3. On the GCCOPS board, map `Duplicate` to its own column, or into the done column. The issue status reads Duplicate either way. The column is what the board groups by.

## Team owners

`Prepare` picks the assignee from the work item's `dependency` tag. Correlation opens one work item per dependency, so
one work item always has one owner.

| Dependency | Team label | Assignee | When the work item closes |
| --- | --- | --- | --- |
| `partner-gateway` | `servers` | the servers account in `Prepare` | Root-cause comment, then Done or Duplicate |
| `auth-service` | `security` | `JIRA_ACCOUNT_SECURITY` | One comment. The bug stays open until a person closes it |
| anything else | `no-team` | none | Comment, then Done |

1. Set `JIRA_ACCOUNT_SECURITY` to the security user's Jira accountId in `.env` (for `npm run workflows`) and in the
   GitHub Actions variables (for deploy). To find it, open the user's Jira profile: the accountId is the last part of
   the URL. `scripts/workflows.mjs` fills in the `${JIRA_ACCOUNT_SECURITY}` token on push and refuses to push without
   it.
2. Give that user **Assignable User** and **Browse Projects** on GCCOPS. Otherwise `Create_issue` fails with
   `User ... cannot be assigned issues`.
3. To add a team, add a line to `OWNERS` in `Prepare`. If the new dependency has no playbook, set `auto_close: false`.

## Link type

Keep Jira’s built-in issue link type named `Duplicate` (`duplicates` / `is duplicated by`). On a known repeat, the workflow links the new bug so that it duplicates the original.
