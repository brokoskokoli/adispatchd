import { beforeEach, describe, expect, it } from 'vitest';
import { FakeClock, MemoryLogger, SecretRedactor, commentMarker, type SourceItem } from '../../core/index.js';
import { GitHubAppCredentialProvider } from '../../identities/index.js';
import { DEPENDENCY_FIELDS, GitHubSourceAdapter, githubSourceFactory, pushdownQuery } from './index.js';
import { FakeGitHub, createFakeGitHubSource, staticCredentials } from './testing/index.js';

const REPO = 'example/project-a';
const OTHER = 'example/project-b';

let clock: FakeClock;
let github: FakeGitHub;
let adapter: GitHubSourceAdapter;

beforeEach(() => {
  clock = new FakeClock('2026-10-16T12:00:00Z');
  github = new FakeGitHub({ clock });
  adapter = createFakeGitHubSource(github, { clock });
});

async function item(n: number): Promise<SourceItem> {
  const it = await adapter.getItem(String(n));
  if (!it) throw new Error(`item ${n} missing`);
  return it;
}

describe('listCandidates / getItem', () => {
  it('maps issues and PRs with cheap fields and the core item key', async () => {
    github.createIssue(REPO, { title: 'Bug', labels: ['ready-for-coding', 'bug'], assignees: ['alice'], author: 'bob' });
    clock.advance(1000);
    github.createIssue(REPO, { title: 'PR', isPullRequest: true });
    github.createIssue(REPO, { title: 'Closed', state: 'closed' });

    const items = await adapter.listCandidates();
    expect(items.map((i) => i.itemId)).toEqual(['1', '2']);
    const [issue, pr] = items as [SourceItem, SourceItem];
    expect(issue).toMatchObject({
      sourceId: 'project_a',
      itemId: '1',
      key: 'project_a:1',
      type: 'issue',
      url: 'https://github.com/example/project-a/issues/1',
      createdAt: '2026-10-16T12:00:00.000Z',
    });
    expect(issue.fields).toEqual({
      number: 1,
      title: 'Bug',
      state: 'open',
      labels: ['ready-for-coding', 'bug'],
      assignees: ['alice'],
      author: 'bob',
      is_pull_request: false,
      created_at: '2026-10-16T12:00:00.000Z',
      updated_at: '2026-10-16T12:00:00.000Z',
      url: 'https://github.com/example/project-a/issues/1',
      repository: 'example/project-a',
      state_reason: null,
      milestone: null,
      issue_type: null,
      // From issue_dependencies_summary of the list (WI-42).
      'dependencies.blocked_by_total': 0,
      'dependencies.blocked_by_open': 0,
      'dependencies.blocked': false,
      'dependencies.status': 'ok',
    });
    expect(pr).toMatchObject({ type: 'pull_request', url: 'https://github.com/example/project-a/pull/2' });
    expect(pr.fields.is_pull_request).toBe(true);
  });

  it('pushes label contains and state into query parameters', async () => {
    github.createIssue(REPO, { labels: ['ready-for-coding'] });
    github.createIssue(REPO, { labels: ['other'] });
    const items = await adapter.listCandidates({
      filter: {
        all: [
          { field: 'labels', operator: 'contains', value: 'ready-for-coding' },
          { field: 'dependencies.blocked_by_open', operator: 'equals', value: 0 },
        ],
      },
    });
    expect(items.map((i) => i.itemId)).toEqual(['1']);
    const req = github.requests.at(-1);
    expect(req?.query).toMatchObject({ state: 'open', labels: 'ready-for-coding', per_page: '100' });

    expect(pushdownQuery({ field: 'state', operator: 'equals', value: 'closed' }).state).toBe('closed');
    expect(pushdownQuery({ field: 'state', operator: 'in', value: ['open', 'closed'] }).state).toBe('all');
    // Disjunctions and negations are never pushed down.
    expect(pushdownQuery({ any: [{ field: 'labels', operator: 'contains', value: 'a' }] })).toEqual({ state: 'open', labels: [] });
    expect(pushdownQuery({ not: { field: 'labels', operator: 'contains', value: 'a' } })).toEqual({ state: 'open', labels: [] });
    expect(pushdownQuery({ field: 'labels', operator: 'contains', value: 'a,b' }).labels).toEqual([]);
  });

  it('maps state_reason, milestone and issue type', async () => {
    github.createIssue(REPO, { state: 'closed', stateReason: 'not_planned', milestone: 'v1.0', issueType: 'Bug' });
    const it1 = await item(1);
    expect(it1.fields).toMatchObject({ state_reason: 'not_planned', milestone: 'v1.0', issue_type: 'Bug' });
    for (const name of ['state_reason', 'milestone', 'issue_type']) {
      const def = adapter.fieldDefinitions().find((d) => d.name === name);
      expect(def).toMatchObject({ type: 'string', operators: ['equals', 'not_equals', 'contains', 'in'] });
      expect(def?.expensive).toBeUndefined();
      expect(def?.pushdown).toBeUndefined();
    }
  });

  it('getItem returns null for missing items and invalid ids', async () => {
    github.createIssue(REPO);
    expect(await adapter.getItem('1')).not.toBeNull();
    expect(await adapter.getItem('99')).toBeNull();
    expect(await adapter.getItem('../x')).toBeNull();
  });

  it('parses item references', () => {
    expect(adapter.parseItemRef('123')).toBe('123');
    expect(adapter.parseItemRef('#7')).toBe('7');
    expect(adapter.parseItemRef('https://github.com/example/project-a/issues/123')).toBe('123');
    expect(adapter.parseItemRef('https://github.com/Example/Project-A/pull/45/files#diff')).toBe('45');
    expect(adapter.parseItemRef('example/project-a#9')).toBe('9');
    expect(adapter.parseItemRef('https://github.com/example/project-b/issues/1')).toBeNull();
    expect(adapter.parseItemRef('https://evil.example/example/project-a/issues/1')).toBeNull();
    expect(adapter.parseItemRef('https://github.com/example/project-a/discussions/1')).toBeNull();
    expect(adapter.parseItemRef('0')).toBeNull();
    expect(adapter.parseItemRef('abc')).toBeNull();
  });

  it('is created through the factory', () => {
    const a = githubSourceFactory.create(
      'project_b',
      { owner: 'example', repository: 'project-b', identity: 'maintainer' },
      { credentials: staticCredentials(), logger: new MemoryLogger(), clock },
    );
    expect(a).toMatchObject({ type: 'github', sourceId: 'project_b', repository: 'example/project-b' });
    expect(a.fieldDefinitions().find((f) => f.name === 'dependencies.blocked_by_open')?.expensive).toBe(true);
  });
});

const BLOCKED_BY = 'GET /repos/{o}/{r}/issues/{n}/dependencies/blocked_by';
const ISSUE_GET = 'GET /repos/{o}/{r}/issues/{n}';

/** Values of all dependency fields as `resolveFields` returns them. */
function known(total: number, open: number): Record<string, { known: true; value: number | boolean | string }> {
  return {
    'dependencies.blocked_by_total': { known: true, value: total },
    'dependencies.blocked_by_open': { known: true, value: open },
    'dependencies.blocked': { known: true, value: open > 0 },
    'dependencies.status': { known: true, value: 'ok' },
  };
}

describe('dependencies from issue_dependencies_summary (WI-42)', () => {
  /** Item `n` from the list, its dependency fields and what `resolveFields` returns – without extra calls. */
  async function listed(n: number): Promise<{ fields: Record<string, unknown>; resolved: Record<string, unknown> }> {
    const item = (await adapter.listCandidates()).find((i) => i.itemId === String(n));
    if (!item) throw new Error(`item ${n} not listed`);
    const resolved = await adapter.resolveFields(item, [...DEPENDENCY_FIELDS]);
    const fields = Object.fromEntries(DEPENDENCY_FIELDS.map((f) => [f, item.fields[f]]));
    expect(github.requestCount(BLOCKED_BY)).toBe(0);
    expect(github.requestCount(ISSUE_GET)).toBe(0);
    return { fields, resolved };
  }

  it('no blockers', async () => {
    github.createIssue(REPO);
    const { fields, resolved } = await listed(1);
    expect(fields).toEqual({
      'dependencies.blocked_by_total': 0,
      'dependencies.blocked_by_open': 0,
      'dependencies.blocked': false,
      'dependencies.status': 'ok',
    });
    expect(resolved).toEqual(known(0, 0));
  });

  it('only closed blockers (blocked_by 0, total 2)', async () => {
    github.createIssue(REPO);
    for (const n of [2, 3]) {
      github.createIssue(REPO, { number: n, state: 'closed' });
      github.addBlockedBy(REPO, 1, REPO, n);
    }
    expect((await listed(1)).resolved).toEqual(known(2, 0));
  });

  it('open and closed blockers mixed', async () => {
    github.createIssue(REPO);
    github.createIssue(REPO, { number: 2 });
    github.createIssue(REPO, { number: 3, state: 'closed' });
    github.createIssue(REPO, { number: 4 });
    for (const n of [2, 3, 4]) github.addBlockedBy(REPO, 1, REPO, n);
    expect((await listed(1)).resolved).toEqual(known(3, 2));
  });

  it('cross-repo blockers; closing one is seen by the next listing', async () => {
    github.createIssue(REPO);
    github.createIssue(OTHER, { title: 'Blocker' });
    github.createIssue(OTHER, { title: 'Done blocker', state: 'closed' });
    github.addBlockedBy(REPO, 1, OTHER, 1);
    github.addBlockedBy(REPO, 1, OTHER, 2);
    expect((await listed(1)).resolved).toEqual(known(2, 1));
    github.closeIssue(OTHER, 1);
    expect((await listed(1)).resolved).toEqual(known(2, 0));
  });

  it('a blocker in a repository without access is counted: known, not unknown (behaviour change)', async () => {
    github.createIssue(REPO);
    github.createIssue(OTHER);
    github.addBlockedBy(REPO, 1, OTHER, 1);
    github.restrictRepo(OTHER);
    expect((await listed(1)).resolved).toEqual(known(1, 1));
  });

  it('getItem (single fetch) uses the summary of the fetched issue', async () => {
    github.createIssue(REPO);
    github.createIssue(OTHER);
    github.addBlockedBy(REPO, 1, OTHER, 1);
    const it1 = await item(1);
    expect(it1.fields['dependencies.blocked_by_open']).toBe(1);
    expect(await adapter.resolveFields(it1, ['dependencies.blocked', 'dependencies.status'])).toEqual({
      'dependencies.blocked': { known: true, value: true },
      'dependencies.status': { known: true, value: 'ok' },
    });
    expect(github.requestCount(ISSUE_GET)).toBe(1);
    expect(github.requestCount(BLOCKED_BY)).toBe(0);
  });

  it('a missing or implausible summary leaves the fields expensive and uses the REST fallback', async () => {
    github.createIssue(REPO);
    github.createIssue(OTHER);
    github.addBlockedBy(REPO, 1, OTHER, 1);
    const invalid: unknown[] = [
      null,
      {},
      { blocked_by: 2, total_blocked_by: 1 },
      { blocked_by: -1, total_blocked_by: 1 },
      { blocked_by: 0.5, total_blocked_by: 1 },
      { blocked_by: '1', total_blocked_by: 1 },
    ];
    for (const summary of invalid) {
      // The fresh read in the fallback still sees the real total (as GitHub would).
      github.setDependencySummary(REPO, 1, (computed: { total_blocked_by: number }) =>
        summary === null || typeof summary !== 'object' ? summary : { total_blocked_by: computed.total_blocked_by, ...summary },
      );
      const [listedItem] = await adapter.listCandidates();
      for (const f of DEPENDENCY_FIELDS) expect(listedItem?.fields, JSON.stringify(summary)).not.toHaveProperty(f);
      const before = github.requestCounts();
      const res = await adapter.resolveFields(listedItem as SourceItem, [...DEPENDENCY_FIELDS]);
      const after = github.requestCounts();
      expect((after[BLOCKED_BY] ?? 0) - (before[BLOCKED_BY] ?? 0), JSON.stringify(summary)).toBe(1);
      expect((after[ISSUE_GET] ?? 0) - (before[ISSUE_GET] ?? 0), JSON.stringify(summary)).toBe(1);
      // Without any summary the fresh read cannot verify completeness either: fail closed as before.
      if (summary === null) expect(res['dependencies.status']).toEqual({ known: true, value: 'unknown' });
      else expect(res).toEqual(known(1, 1));
    }
  });
});

describe('dependencies fallback without a valid summary (two REST calls, fail closed)', () => {
  /** The summary lacks `blocked_by` (implausible): the fields stay expensive, the fresh read still has the total. */
  function withoutOpenCount(n: number): void {
    github.setDependencySummary(REPO, n, (computed: { total_blocked_by: number }) => ({ total_blocked_by: computed.total_blocked_by }));
  }

  it('scenario 3: cross-repo open blocker → blocked_by_open=1; after closing → 0', async () => {
    github.createIssue(REPO, { labels: ['ready-for-coding'] });
    github.createIssue(OTHER, { title: 'Blocker' });
    github.createIssue(OTHER, { title: 'Done blocker', state: 'closed' });
    github.addBlockedBy(REPO, 1, OTHER, 1);
    github.addBlockedBy(REPO, 1, OTHER, 2);
    withoutOpenCount(1);

    const [candidate] = await adapter.listCandidates();
    const before = await adapter.resolveFields(candidate as SourceItem, [...DEPENDENCY_FIELDS]);
    expect(before).toEqual(known(2, 1));
    // One API round trip for all dependency fields.
    expect(github.requestCount(BLOCKED_BY)).toBe(1);
    expect(github.requestCount(ISSUE_GET)).toBe(1);

    github.closeIssue(OTHER, 1);
    const [next] = await adapter.listCandidates();
    const after = await adapter.resolveFields(next as SourceItem, ['dependencies.blocked_by_open', 'dependencies.blocked']);
    expect(after).toEqual({
      'dependencies.blocked_by_open': { known: true, value: 0 },
      'dependencies.blocked': { known: true, value: false },
    });
  });

  it('does not cache across calls', async () => {
    github.createIssue(REPO);
    github.createIssue(OTHER);
    withoutOpenCount(1);
    const it1 = await item(1);
    expect((await adapter.resolveFields(it1, ['dependencies.blocked_by_open']))['dependencies.blocked_by_open']).toEqual({
      known: true,
      value: 0,
    });
    github.addBlockedBy(REPO, 1, OTHER, 1);
    expect((await adapter.resolveFields(it1, ['dependencies.blocked_by_open']))['dependencies.blocked_by_open']).toEqual({
      known: true,
      value: 1,
    });
  });

  it('missing access (403) yields unknown, not 0', async () => {
    github.createIssue(REPO);
    withoutOpenCount(1);
    github.denyDependencies(REPO, 1);
    const res = await adapter.resolveFields(await item(1), [...DEPENDENCY_FIELDS]);
    expect(res['dependencies.blocked_by_open']).toMatchObject({ known: false });
    expect(res['dependencies.blocked_by_total']).toMatchObject({ known: false });
    expect(res['dependencies.blocked']).toMatchObject({ known: false });
    expect(res['dependencies.status']).toEqual({ known: true, value: 'unknown' });
    expect((res['dependencies.blocked_by_open'] as { reason: string }).reason).toContain('forbidden');
  });

  it('blockers in an inaccessible repository yield unknown (fail closed)', async () => {
    github.createIssue(REPO);
    github.createIssue(OTHER);
    github.addBlockedBy(REPO, 1, OTHER, 1);
    github.restrictRepo(OTHER);
    withoutOpenCount(1);
    const res = await adapter.resolveFields(await item(1), ['dependencies.blocked_by_open', 'dependencies.status']);
    expect(res['dependencies.blocked_by_open']).toMatchObject({ known: false, reason: expect.stringContaining('not visible') });
    expect(res['dependencies.status']).toEqual({ known: true, value: 'unknown' });
  });

  // Only without a valid summary: a copied item WITH a summary keeps the dependency values of its listing.
  it('stays fail-closed for copied items and blockers added after listing', async () => {
    github.createIssue(REPO);
    github.createIssue(OTHER);
    withoutOpenCount(1);
    const [listed] = await adapter.listCandidates();
    const copy = structuredClone(listed) as SourceItem; // e.g. rebuilt from persistence
    github.addBlockedBy(REPO, 1, OTHER, 1);
    github.restrictRepo(OTHER);
    for (const it of [copy, listed as SourceItem]) {
      const res = await adapter.resolveFields(it, ['dependencies.blocked_by_open', 'dependencies.status']);
      expect(res['dependencies.blocked_by_open']).toMatchObject({ known: false });
      expect(res['dependencies.status']).toEqual({ known: true, value: 'unknown' });
    }
  });

  it('missing issue_dependencies_summary yields unknown', async () => {
    github.createIssue(REPO);
    github.includeDependencySummary = false;
    const it1 = await item(1);
    for (const f of DEPENDENCY_FIELDS) expect(it1.fields).not.toHaveProperty(f);
    const res = await adapter.resolveFields(it1, ['dependencies.blocked_by_open', 'dependencies.status']);
    expect(res['dependencies.blocked_by_open']).toMatchObject({ known: false, reason: expect.stringContaining('summary') });
    expect(res['dependencies.status']).toEqual({ known: true, value: 'unknown' });
  });

  it('handles more than 100 blockers and yields unknown when a later page fails', async () => {
    github.createIssue(REPO);
    for (let i = 0; i < 120; i++) {
      const b = github.createIssue(OTHER, { state: i < 5 ? 'open' : 'closed' });
      github.addBlockedBy(REPO, 1, OTHER, b.number);
    }
    withoutOpenCount(1);
    const it1 = await item(1);
    expect(await adapter.resolveFields(it1, ['dependencies.blocked_by_total', 'dependencies.blocked_by_open'])).toEqual({
      'dependencies.blocked_by_total': { known: true, value: 120 },
      'dependencies.blocked_by_open': { known: true, value: 5 },
    });
    github.failNext({ path: /blocked_by$/, query: { page: '2' } }, { status: 502 });
    const res = await adapter.resolveFields(it1, ['dependencies.blocked_by_open', 'dependencies.status']);
    expect(res['dependencies.blocked_by_open']).toMatchObject({ known: false });
    expect(res['dependencies.status']).toEqual({ known: true, value: 'unknown' });
  });

  it('404 / 5xx / rate limit on the dependency endpoint yield unknown', async () => {
    github.createIssue(REPO);
    withoutOpenCount(1);
    const it1 = await item(1);
    for (const status of [404, 500, 429]) {
      github.failNext({ path: /blocked_by$/ }, { status, headers: status === 429 ? { 'retry-after': '1' } : {} });
      const res = await adapter.resolveFields(it1, ['dependencies.blocked_by_open']);
      expect(res['dependencies.blocked_by_open']).toMatchObject({ known: false });
    }
  });

  it('returns cheap fields, and unknown names as known:false', async () => {
    github.createIssue(REPO, { labels: ['a'] });
    const res = await adapter.resolveFields(await item(1), ['labels', 'nope']);
    expect(res.labels).toEqual({ known: true, value: ['a'] });
    expect(res.nope).toMatchObject({ known: false });
    expect(github.requestCount(BLOCKED_BY)).toBe(0);
  });
});

describe('applyUpdate', () => {
  it('is idempotent and preserves manually set foreign labels', async () => {
    github.createIssue(REPO, { labels: ['ready-for-coding', 'priority:high'] });
    const it1 = await item(1);
    // Manual change after the snapshot was taken.
    github.setLabels(REPO, 1, ['ready-for-coding', 'priority:high', 'manual-label']);

    const first = await adapter.applyUpdate(it1, { labels: { add: ['coding'], remove: ['ready-for-coding'] } }, 'coder');
    expect(first).toEqual({ changed: true, applied: { labelsAdded: ['coding'], labelsRemoved: ['ready-for-coding'] } });
    expect(github.labels(REPO, 1).sort()).toEqual(['coding', 'manual-label', 'priority:high']);

    const second = await adapter.applyUpdate(it1, { labels: { add: ['coding'], remove: ['ready-for-coding'] } }, 'coder');
    expect(second).toEqual({ changed: false });
    expect(github.labels(REPO, 1).sort()).toEqual(['coding', 'manual-label', 'priority:high']);
    const writes = github.requests.filter((r) => r.method !== 'GET');
    expect(writes).toHaveLength(2); // one POST + one DELETE in total
  });

  it('URL-encodes label names and compares case-insensitively', async () => {
    github.createIssue(REPO, { labels: ['Priority: High/Urgent', 'Coding'] });
    const it1 = await item(1);
    const res = await adapter.applyUpdate(it1, { labels: { add: ['coding'], remove: ['priority: high/urgent'] } }, 'coder');
    expect(res.applied).toEqual({ labelsAdded: [], labelsRemoved: ['Priority: High/Urgent'] });
    const del = github.requests.find((r) => r.method === 'DELETE');
    expect(del?.path).toBe('/repos/example/project-a/issues/1/labels/Priority%3A%20High%2FUrgent');
    expect(github.labels(REPO, 1)).toEqual(['Coding']);
  });

  it('treats a concurrently removed label as done', async () => {
    github.createIssue(REPO, { labels: ['x'] });
    const it1 = await item(1);
    github.failNext({ method: 'DELETE' }, { status: 404, body: { message: 'Label does not exist' } });
    await expect(adapter.applyUpdate(it1, { labels: { remove: ['x'] } }, 'coder')).resolves.toEqual({ changed: false });
  });

  it('uses the given identity for writes', async () => {
    github.createIssue(REPO);
    const creds = staticCredentials();
    const a = createFakeGitHubSource(github, { clock, credentials: creds });
    await a.applyUpdate((await a.getItem('1')) as SourceItem, { labels: { add: ['l'] } }, 'coder');
    expect(creds.calls).toEqual(['maintainer', 'coder', 'coder']);
  });
});

describe('comments with marker', () => {
  it('appends the marker as HTML comment and finds it again instead of duplicating', async () => {
    github.createIssue(REPO);
    const it1 = await item(1);
    const marker = commentMarker('run-20261016T120000000Z-3fa2c91b', 'a2');
    expect(await adapter.findCommentByMarker(it1, marker, 'coder')).toBeNull();

    // First attempt: the comment is created but the response is lost (outcome unknown).
    github.failNext({ method: 'POST', path: /comments$/ }, { network: true, afterApply: true });
    const err = await adapter.postComment(it1, 'Coder started.', marker, 'coder').catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'transient', outcomeUnknown: true });

    // Retry path (WI-07): reconcile via marker → existing comment found, no duplicate.
    const found = await adapter.findCommentByMarker(it1, marker, 'coder');
    expect(found).not.toBeNull();
    const comments = github.comments(REPO, 1);
    expect(comments).toHaveLength(1);
    expect(comments[0]?.body).toBe(`Coder started.\n\n<!-- ${marker} -->`);
    expect(found).toEqual({ id: String(comments[0]?.id), url: expect.stringContaining('#issuecomment-') });
  });

  it('returns a reference for posted comments and ignores other markers / quoted markers', async () => {
    github.createIssue(REPO);
    const it1 = await item(1);
    const marker = commentMarker('run-1', 'a1');
    github.addComment(REPO, 1, `> quoted\n> <!-- ${marker} -->`, 'human');
    github.addComment(REPO, 1, `<!-- ${commentMarker('run-1', 'a10')} -->`, 'bot');
    expect(await adapter.findCommentByMarker(it1, marker, 'coder')).toBeNull();
    const ref = await adapter.postComment(it1, 'hello', marker, 'coder');
    expect(await adapter.findCommentByMarker(it1, marker, 'coder')).toEqual(ref);
  });

  it('only accepts the appended marker (last line), not marker text inside an own comment body', async () => {
    github.createIssue(REPO);
    const it1 = await item(1);
    const first = commentMarker('run-1', '1');
    const second = commentMarker('run-1', '2');
    // untrusted text (e.g. a worker result message) carries the marker of another action
    const ref = await adapter.postComment(it1, `Done: <!-- ${second} -->\n<!-- ${second} -->\nmore`, first, 'coder');
    expect(await adapter.findCommentByMarker(it1, second, 'coder')).toBeNull();
    expect(await adapter.findCommentByMarker(it1, first, 'coder')).toEqual(ref);
  });

  it('searches all comment pages', async () => {
    github.createIssue(REPO);
    for (let i = 0; i < 230; i++) github.addComment(REPO, 1, `comment ${i}`);
    const marker = commentMarker('run-x', '1');
    github.addComment(REPO, 1, `late\n<!-- ${marker} -->`, 'test-bot[bot]', { type: 'Bot' });
    expect(await adapter.findCommentByMarker(await item(1), marker, 'coder')).not.toBeNull();
  });

  it('ignores markers posted by other users (also inside code blocks)', async () => {
    github.createIssue(REPO);
    const it1 = await item(1);
    const marker = commentMarker('run-1', 'a1');
    github.addComment(REPO, 1, `<!-- ${marker} -->`, 'mallory');
    github.addComment(REPO, 1, `\`\`\`\n<!-- ${marker} -->\n\`\`\``, 'mallory');
    expect(await adapter.findCommentByMarker(it1, marker, 'coder')).toBeNull();
  });

  it('treats a 2xx comment response without id as outcome unknown', async () => {
    github.createIssue(REPO);
    const it1 = await item(1);
    github.failNext({ method: 'POST', path: /comments$/ }, { status: 201, body: {} });
    await expect(adapter.postComment(it1, 'x', commentMarker('run-1', 'a1'), 'coder')).rejects.toMatchObject({
      kind: 'transient',
      outcomeUnknown: true,
    });
  });

  it('rejects markers that could break out of the HTML comment', async () => {
    github.createIssue(REPO);
    await expect(adapter.postComment(await item(1), 'x', 'adispatchd:a --> <b>', 'coder')).rejects.toMatchObject({ kind: 'invalid' });
  });
});

describe('with GitHub App credentials', () => {
  it('works end-to-end, refreshes after 401 and never logs tokens or keys', async () => {
    const coder = github.createApp({ login: 'coder-bot[bot]' });
    const maintainer = github.createApp({ login: 'maintainer-bot[bot]' });
    const redactor = new SecretRedactor();
    const logger = new MemoryLogger(redactor.asRedactor);
    const env = { CODER_KEY: coder.privateKeyPem, MAINT_KEY: maintainer.privateKeyPem.replace(/\n/g, '\\n') };
    const credentials = new GitHubAppCredentialProvider(
      {
        coder: { appId: coder.appId, installationId: coder.installationId, privateKeyEnv: 'CODER_KEY' },
        maintainer: { appId: maintainer.appId, installationId: maintainer.installationId, privateKeyEnv: 'MAINT_KEY' },
      },
      { clock, fetch: github.fetch, env, redactor, logger },
    );
    const a = createFakeGitHubSource(github, { clock, credentials, logger });
    github.createIssue(REPO, { labels: ['ready-for-coding'] });
    github.createIssue(OTHER);
    github.addBlockedBy(REPO, 1, OTHER, 1);

    let [it1] = await a.listCandidates();
    const deps = await a.resolveFields(it1 as SourceItem, ['dependencies.blocked_by_open']);
    expect(deps['dependencies.blocked_by_open']).toEqual({ known: true, value: 1 });
    const marker = commentMarker('run-1', 'a1');
    // Another bot (the maintainer app) posting the coder's marker does not count.
    github.addComment(REPO, 1, `<!-- ${marker} -->`, maintainer.login, { viaAppId: maintainer.appId });
    expect(await a.findCommentByMarker(it1 as SourceItem, marker, 'coder')).toBeNull();
    const ref = await a.postComment(it1 as SourceItem, 'hi', marker, 'coder');
    expect(github.comments(REPO, 1)[1]?.author).toBe('coder-bot[bot]');
    expect(await a.findCommentByMarker(it1 as SourceItem, marker, 'coder')).toEqual(ref);

    // Token revoked server-side → 401 → invalidate + one retry with a fresh token.
    const issuedBefore = github.tokenRequestCount();
    github.failNext({ method: 'POST', path: /\/labels$/ }, { status: 401, body: { message: 'Bad credentials' } });
    await a.applyUpdate(it1 as SourceItem, { labels: { add: ['coding'] } }, 'coder');
    expect(github.tokenRequestCount()).toBe(issuedBefore + 1);
    expect(github.labels(REPO, 1)).toContain('coding');

    // Force failures that end up in warn logs / errors (dependency fallback without a valid summary).
    github.setDependencySummary(REPO, 1, { total_blocked_by: 1 });
    [it1] = await a.listCandidates();
    github.denyDependencies(REPO);
    await a.resolveFields(it1 as SourceItem, ['dependencies.status']);
    github.failNext({ path: /comments$/ }, { status: 500 });
    const err = await a.postComment(it1 as SourceItem, 'x', commentMarker('run-1', 'a2'), 'coder').catch((e: unknown) => e);

    const tokens = github.requests.map((r) => r.token).filter((t): t is string => typeof t === 'string');
    const haystack = `${JSON.stringify(logger.records)}\n${String(err)}\n${JSON.stringify(err)}`;
    for (const token of new Set(tokens)) expect(haystack).not.toContain(token);
    expect(haystack).not.toContain('PRIVATE KEY');
    expect(haystack).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
  });
});
