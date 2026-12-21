import type { Issue, IssueSeenOutcome, StateStore } from '../../../packages/stores/src/index.ts';
import type { IssueSeenJob, IndexedStatus } from '../../ingest-worker/src/handler.ts';
import { dispatch, issueAlert } from './alerts.ts';
import type { AlertDeps } from './alerts.ts';

export interface IssueIndexWriter { set(projectId: string, fingerprint: string, status: IndexedStatus): Promise<void> }

export interface IssueJobDeps extends AlertDeps {
  state: StateStore;
  index: IssueIndexWriter;
  dashboardUrl: string;
  // Called for new and regressed issues when the org has AI enabled (AI triage runs elsewhere).
  onTriage?: (issue: Issue) => Promise<void>;
}

export const indexStatus = (s: Issue['status']): IndexedStatus => (s === 'unresolved' ? 'open' : s);

export async function handleIssueSeen(job: IssueSeenJob, deps: IssueJobDeps): Promise<{ issue: Issue; outcome: IssueSeenOutcome }> {
  const res = await deps.state.issueSeen({
    orgId: job.orgId, projectId: job.projectId, fingerprint: job.fingerprint, type: job.itemType, title: job.title,
    culprit: job.culprit, level: job.level, platform: job.platform, release: job.release, ts: job.ts
  });
  await deps.index.set(job.projectId, job.fingerprint, indexStatus(res.issue.status));
  if (res.outcome === 'created' || res.outcome === 'regressed') {
    await dispatch(issueAlert(res.outcome === 'created' ? 'new_issue' : 'regression', res.issue, deps.dashboardUrl), deps);
    if (deps.onTriage) {
      const settings = await deps.state.getOrgSettings(job.orgId);
      if (settings.aiEnabled) {
        try { await deps.onTriage(res.issue); } catch (e) { deps.log?.('triage failed', { issue: res.issue.id, error: String(e) }); }
      }
    }
  }
  return res;
}
