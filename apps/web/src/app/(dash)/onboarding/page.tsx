import { pageContext, sp1, type SearchParams } from '@/lib/server/page.ts';
import { getDeps } from '@/lib/server/deps.ts';
import { appUrl, env } from '@/lib/server/env.ts';
import { Onboarding } from './Onboarding.tsx';

export const metadata = { title: 'Add a project' };

export default async function OnboardingPage({ searchParams }: { searchParams: SearchParams }) {
  const ctx = await pageContext();
  const d = await getDeps();
  const projects = await d.state.listProjects(ctx.orgId);
  const want = sp1((await searchParams).project);
  const project = projects.find((p) => p.id === want) ?? null;
  const key = project ? (await d.state.listKeys(ctx.orgId, project.id)).find((k) => k.active) ?? null : null;
  const ingest = d.inline ? appUrl() : env.ingestUrl || 'https://in.ingest.nazar.dev';
  return (
    <Onboarding isAdmin={ctx.isAdmin} ingestUrl={ingest} local={d.mode === 'local'}
      projects={projects.map((p) => ({ id: p.id, name: p.name, platform: p.platform }))}
      project={project ? { id: project.id, name: project.name, platform: project.platform } : null}
      publicKey={key?.publicKey ?? null} />
  );
}
