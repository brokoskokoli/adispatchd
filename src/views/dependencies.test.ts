/**
 * WI-42: a view column `dependencies.*` comes from `issue_dependencies_summary`
 * of the issue list – no per-item dependency or issue calls.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO_A, REPO_B, startAppEnv, type AppEnv } from '../api/testing/helpers.js';

const VIEW = `
id: queue
title: Queue
sources: [repo_a]
fields:
  - { field: number, label: Issue }
  - { field: dependencies.blocked_by_open, label: Open blockers }
  - { field: dependencies.status, label: Dependencies }
sort: { field: number, direction: asc }
`;

let env: AppEnv;

beforeAll(async () => {
  env = await startAppEnv({ views: { queue: VIEW } }, (e) => {
    e.github.createIssue(REPO_B, { number: 1, title: 'Open blocker' });
    e.github.createIssue(REPO_B, { number: 2, title: 'Closed blocker', state: 'closed' });
    for (const n of [11, 12, 13]) e.github.createIssue(REPO_A, { number: n });
    e.github.addBlockedBy(REPO_A, 12, REPO_B, 1);
    e.github.addBlockedBy(REPO_A, 12, REPO_B, 2);
    e.github.addBlockedBy(REPO_A, 13, REPO_B, 2);
  });
});

afterAll(async () => {
  await env.cleanup();
});

describe('view with a dependencies column (WI-42)', () => {
  it('shows the values from the list without dependency or single-issue calls', async () => {
    const before = env.github.requestCounts();
    const res = await env.request('GET', '/api/v1/views/queue/items?refresh=true');
    const after = env.github.requestCounts();
    const calls = (endpoint: string): number => (after[endpoint] ?? 0) - (before[endpoint] ?? 0);

    expect(res.status).toBe(200);
    const col = (name: string) => res.json.columns.findIndex((c: { field: string }) => c.field === name);
    const rows = res.json.rows.filter((r: { key: string }) => ['repo_a:11', 'repo_a:12', 'repo_a:13'].includes(r.key));
    expect(rows.map((r: { cells: Array<{ value: unknown; known: boolean }> }) => [r.cells[col('dependencies.blocked_by_open')], r.cells[col('dependencies.status')]?.value])).toEqual([
      [expect.objectContaining({ value: 0, known: true }), 'ok'],
      [expect.objectContaining({ value: 1, known: true }), 'ok'],
      [expect.objectContaining({ value: 0, known: true }), 'ok'],
    ]);
    expect(calls('GET /repos/{o}/{r}/issues')).toBeGreaterThan(0);
    expect(calls('GET /repos/{o}/{r}/issues/{n}/dependencies/blocked_by')).toBe(0);
    expect(calls('GET /repos/{o}/{r}/issues/{n}')).toBe(0);
  });
});
