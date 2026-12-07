/**
 * Shared domain types and component contracts (Spec §3, §6, §8, §9, §10, §13).
 *
 * Only types and tiny pure helpers live here. Implementations belong to the
 * owning components (sources, executors, identities, persistence, ...).
 */
import type { Clock } from './clock.js';
import type { ContainerExecution } from './container.js';
import { CONFIG_ID_PATTERN } from './ids.js';
import type { Logger } from './logger.js';
import type { WorkerContext, WorkerResult } from './worker-protocol.js';

/** Function that removes a previously registered listener. */
export type Unsubscribe = () => void;

/** Injectable HTTP client with the signature of the global `fetch`. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

// ---------------------------------------------------------------------------
// Run status model (Spec §8.1)
// ---------------------------------------------------------------------------

/** All technical run states, including the technical extension `recovery_pending`. */
export const TECHNICAL_STATUSES = [
  'reserved',
  'starting',
  'running',
  'cancelling',
  'finalizing',
  'completed',
  'crashed',
  'start_error',
  'timed_out',
  'cancelled',
  'recovery_pending',
] as const;

/** Technical run state (Spec §8.1). Independent of the {@link BusinessResult}. */
export type TechnicalStatus = (typeof TECHNICAL_STATUSES)[number];

/** Final technical states; a run in one of these never changes state again. */
export const TERMINAL_STATUSES = ['completed', 'crashed', 'start_error', 'timed_out', 'cancelled'] as const;

/** A final technical state. */
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

/**
 * Non-terminal states. A run in one of these holds its lock and counts
 * towards concurrency. `recovery_pending` keeps the lock to prevent double starts (Spec §14).
 */
export const ACTIVE_STATUSES = ['reserved', 'starting', 'running', 'cancelling', 'finalizing', 'recovery_pending'] as const;

/** A non-terminal state. */
export type ActiveStatus = (typeof ACTIVE_STATUSES)[number];

/**
 * Terminal states that count as technical failures for retry blocks
 * (Spec §8.1, §11). `cancelled` and business `failure` do not count.
 */
export const TECHNICAL_FAILURE_STATUSES = ['crashed', 'start_error', 'timed_out'] as const;

/** True if `status` is terminal. */
export function isTerminalStatus(status: TechnicalStatus): status is TerminalStatus {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** True if `status` counts as a technical failure (Spec §11). */
export function isTechnicalFailure(status: TechnicalStatus): boolean {
  return (TECHNICAL_FAILURE_STATUSES as readonly string[]).includes(status);
}

/**
 * Reference state machine for run transitions. Persistence (WI-03) enforces
 * it; any transition not listed is invalid.
 *
 * **Every terminal status is reached only via `finalizing` — no exceptions.**
 *
 * Normal path: `reserved → starting → running → finalizing → <terminal>`.
 *
 * Finalization protocol (WI-03/WI-08):
 * 1. `X → finalizing` persists the {@link FinalizationTarget} (columns
 *    `runs.final_status`, `runs.business_result`, `runs.final_reason`) and, for
 *    technical failures that reach the limit, the retry block — all in ONE
 *    transaction (Spec §11 "important order").
 * 2. The completion hook ({@link hookForOutcome}) runs while `finalizing`.
 *    After a controller crash, recovery resumes the hook chain of runs still
 *    in `finalizing` from the persisted target.
 * 3. `finalizing → target.status` (must equal the persisted target, see
 *    {@link canTransition}); the lock is released in the same transaction.
 *
 * Special cases (also via `finalizing`):
 * - Cancel before the worker started (`reserved`/`starting` → `cancelling`
 *   or directly → `finalizing` with target `cancelled`): a uniform path keeps
 *   the journal and recovery logic simple; WI-08 decides whether `on_cancel`
 *   runs when `on_start` never ran.
 * - `on_start` chain failed: `starting → finalizing` with target `start_error`.
 * - Recovery: `recovery_pending → finalizing` with target `crashed` (or
 *   `cancelled`) once the process is confirmed gone.
 *
 * `cancelling` is entered on a cancel request; `recovery_pending` marks runs
 * whose process could not be identified or stopped during recovery (keeps the lock).
 */
export const RUN_STATUS_TRANSITIONS: Readonly<Record<TechnicalStatus, readonly TechnicalStatus[]>> = {
  reserved: ['starting', 'cancelling', 'finalizing', 'recovery_pending'],
  starting: ['running', 'cancelling', 'finalizing', 'recovery_pending'],
  running: ['cancelling', 'finalizing', 'recovery_pending'],
  cancelling: ['finalizing', 'recovery_pending'],
  finalizing: ['completed', 'crashed', 'start_error', 'timed_out', 'cancelled'],
  recovery_pending: ['finalizing'],
  completed: [],
  crashed: [],
  start_error: [],
  timed_out: [],
  cancelled: [],
};

/**
 * True if the reference state machine allows `from → to`. For
 * `finalizing → <terminal>`, pass the persisted `target`; the transition is
 * then only valid if `to === target.status`.
 */
export function canTransition(from: TechnicalStatus, to: TechnicalStatus, target?: FinalizationTarget): boolean {
  if (!RUN_STATUS_TRANSITIONS[from].includes(to)) return false;
  if (from === 'finalizing' && target !== undefined) return to === target.status;
  return true;
}

/**
 * Business result reported by the worker via the result file (Spec §8.2).
 * `null` for every technically failed or cancelled run.
 */
export type BusinessResult = 'success' | 'failure' | null;

/**
 * Final outcome decided when a run enters `finalizing`. Persisted with that
 * transition (`runs.final_status`, `runs.business_result`, `runs.final_reason`)
 * so that hooks and recovery work from it; the run later moves to exactly
 * `status`. `businessResult` is non-null only for `completed`.
 */
export interface FinalizationTarget {
  status: TerminalStatus;
  businessResult: BusinessResult;
  /** Short explanation, e.g. `exit code 1`, `cancelled by user`, `on_start failed`. */
  reason: string;
}

/**
 * How a run was triggered. `unblock` (WI-30): lifecycle run created when a
 * retry block is removed; no worker, no workspace, only `on_retry_unblock`.
 * `reply` (WI-39): lifecycle run of a reply in a chat thread; no worker, no
 * workspace, only `reply_check` + `on_reply`.
 */
export type TriggerType = 'source' | 'schedule' | 'manual' | 'unblock' | 'reply';

/** All trigger types (API filters, UI). */
export const TRIGGER_TYPES = ['source', 'schedule', 'manual', 'unblock', 'reply'] as const satisfies readonly TriggerType[];

/**
 * Lifecycle runs (WI-30 `unblock`, WI-39 `reply`): no worker, no workspace,
 * not cancellable, not counted towards `max_concurrent` and not part of `run.last_*`.
 */
export const LIFECYCLE_TRIGGERS = ['unblock', 'reply'] as const satisfies readonly TriggerType[];

/** True for the triggers of lifecycle runs (see {@link LIFECYCLE_TRIGGERS}). */
export function isLifecycleTrigger(trigger: string): trigger is (typeof LIFECYCLE_TRIGGERS)[number] {
  return (LIFECYCLE_TRIGGERS as readonly string[]).includes(trigger);
}

/**
 * Lifecycle hooks configured as action lists, in declaration order (Spec §10;
 * `on_error` since WI-17; `on_retry_block`/`on_retry_unblock` since WI-30;
 * `on_reply` since WI-39).
 * Named-outcome hooks (`on_result.<outcome>`) are configured as a map and are
 * not part of this list.
 */
export const HOOK_NAMES = [
  'on_start',
  'on_success',
  'on_failure',
  'on_crash',
  'on_start_error',
  'on_cancel',
  'on_timeout',
  'on_error',
  'on_retry_block',
  'on_retry_unblock',
  'on_reply',
] as const;

/**
 * Retry-block hooks (WI-30): `on_retry_block` runs in the run whose failure
 * created a retry block (after its completion hook), `on_retry_unblock` in
 * the lifecycle run created when the block is removed. Never completion hooks.
 */
export const RETRY_BLOCK_HOOKS = ['on_retry_block', 'on_retry_unblock'] as const satisfies readonly (typeof HOOK_NAMES)[number][];

/** A retry-block hook (see {@link RETRY_BLOCK_HOOKS}). */
export type RetryBlockHookName = (typeof RETRY_BLOCK_HOOKS)[number];

/** True for `on_retry_block` / `on_retry_unblock`. */
export function isRetryBlockHook(hook: string): hook is RetryBlockHookName {
  return (RETRY_BLOCK_HOOKS as readonly string[]).includes(hook);
}

/** Name of a hook configured as an action list (see {@link HOOK_NAMES}). */
export type ListHookName = (typeof HOOK_NAMES)[number];

/** Prefix of named-outcome hooks: `on_result.<outcome>` (WI-17). */
export const RESULT_HOOK_PREFIX = 'on_result.';

/** Name of a named-outcome hook, e.g. `on_result.approved` (WI-17). */
export type ResultHookName = `on_result.${string}`;

/**
 * Name of a hook chain as journaled (`run_actions.hook`) and persisted as the
 * run's completion hook: a list hook or a named-outcome hook.
 */
export type HookName = ListHookName | ResultHookName;

/** Technical outcomes and their specific hook (WI-17: falls back to `on_error` if not defined). */
export const TECHNICAL_OUTCOME_HOOKS = {
  crashed: 'on_crash',
  start_error: 'on_start_error',
  timed_out: 'on_timeout',
  cancelled: 'on_cancel',
} as const satisfies Record<Exclude<TerminalStatus, 'completed'>, ListHookName>;

/** Hook name of the named outcome `outcome` (`on_result.<outcome>`). */
export function resultHookName(outcome: string): ResultHookName {
  return `${RESULT_HOOK_PREFIX}${outcome}`;
}

/** Outcome of a named-outcome hook name, or `null` for other hooks. */
export function outcomeOfHook(hook: string): string | null {
  return hook.startsWith(RESULT_HOOK_PREFIX) ? hook.slice(RESULT_HOOK_PREFIX.length) : null;
}

/** True if `value` is a valid journal hook name (list hook or `on_result.<config-id>`). */
export function isHookName(value: string): value is HookName {
  if ((HOOK_NAMES as readonly string[]).includes(value)) return true;
  const outcome = outcomeOfHook(value);
  return outcome !== null && CONFIG_ID_PATTERN.test(outcome);
}

/**
 * The default completion hook for a final outcome (Spec §8.2 rule 7):
 * `completed`+`success` → `on_success`, `completed`+`failure` → `on_failure`,
 * `crashed` → `on_crash`, `start_error` → `on_start_error`,
 * `timed_out` → `on_timeout`, `cancelled` → `on_cancel`.
 * {@link selectCompletionHook} applies `on_result`/`on_error` on top.
 */
export function hookForOutcome(status: TerminalStatus, businessResult: BusinessResult): ListHookName {
  if (status === 'completed') return businessResult === 'failure' ? 'on_failure' : 'on_success';
  return TECHNICAL_OUTCOME_HOOKS[status];
}

/**
 * Hooks of a workflow as far as hook selection is concerned: a hook is
 * *defined* if its key is present (an empty list counts as defined).
 */
export type DefinedHooks = Readonly<Partial<Record<string, readonly unknown[]>>>;

/**
 * The completion hook that runs for a final outcome (WI-17):
 * - `completed` with a named `outcome` and a defined `on_result.<outcome>`
 *   → that hook (instead of `on_success`/`on_failure`); otherwise the default.
 * - technical outcomes → the specific hook (`on_crash`, `on_start_error`,
 *   `on_timeout`, `on_cancel`) if defined, else `on_error` if defined, else
 *   the specific hook (which then has no actions). Never both.
 */
export function selectCompletionHook(
  hooks: DefinedHooks,
  status: TerminalStatus,
  businessResult: BusinessResult,
  outcome: string | null = null,
): HookName {
  if (status === 'completed') {
    if (outcome !== null && hooks[resultHookName(outcome)] !== undefined) return resultHookName(outcome);
    return hookForOutcome(status, businessResult);
  }
  const specific = TECHNICAL_OUTCOME_HOOKS[status];
  if (hooks[specific] !== undefined) return specific;
  return hooks.on_error !== undefined ? 'on_error' : specific;
}

/** Lifecycle action types (Spec §10; `notify` since WI-39). */
export const ACTION_TYPES = ['source.update', 'source.comment', 'shell', 'notify'] as const;

/**
 * Internal journal action type (WI-39): the configured `reply_check` of a
 * workflow, journaled as the first action of `on_reply`. Not configurable as
 * a list action.
 */
export const REPLY_CHECK_ACTION_TYPE = 'reply_check';

/** A lifecycle action type. */
export type ActionType = (typeof ACTION_TYPES)[number];

/** Persisted state of one journaled lifecycle action (Spec §10). */
export type ActionStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';

/**
 * Aggregate lifecycle state of a run (`runs.lifecycle_status`):
 * `failed` when a hook chain stopped at a failed action (Spec §21: "lifecycle failed").
 */
export type LifecycleStatus = 'pending' | 'running' | 'succeeded' | 'failed';

/**
 * Orchestrator events that can trigger central notifications (Spec §18;
 * `retry_block_cleared` since WI-30).
 */
export const NOTIFICATION_EVENT_TYPES = ['retry_block_created', 'lifecycle_action_failed', 'recovery_failed', 'retry_block_cleared'] as const;

/**
 * Default of `notifications.on`: the events enabled when nothing is
 * configured. `retry_block_cleared` (WI-30) is opt-in so that existing
 * configurations do not get more messages.
 */
export const DEFAULT_NOTIFICATION_EVENTS = ['retry_block_created', 'lifecycle_action_failed', 'recovery_failed'] as const satisfies readonly (typeof NOTIFICATION_EVENT_TYPES)[number][];

/** A notification event type. */
export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

/**
 * Notifications created explicitly (WI-39) and delivered to exactly one
 * channel; never filtered by `notifications.on` or a channel's `on`:
 * `workflow_notify` (lifecycle action `notify`), `workflow_reminder`
 * (`remind_after`) and `reply_feedback` (answer in the thread when a reply
 * was rejected or failed).
 */
export const EXPLICIT_NOTIFICATION_TYPES = ['workflow_notify', 'workflow_reminder', 'reply_feedback'] as const;

/** Type of a persisted notification: an orchestrator event or an explicit message. */
export type NotificationType = NotificationEventType | (typeof EXPLICIT_NOTIFICATION_TYPES)[number];

/**
 * Sink for critical orchestrator events. Implementations persist and deliver
 * asynchronously; `notify` must never block or throw into orchestration.
 */
export interface Notifier {
  notify(type: NotificationEventType, payload: Record<string, unknown>): void;
}

/** The part of a recorded chat reply the chat side needs (WI-39). */
export interface ChatReplyRef {
  id: number;
  channelId: string;
  chatChannel: string;
  ts: string;
  threadId: number | null;
  workflowId: string;
  itemKey: string;
  userId: string;
}

/** Final outcome of a reply (WI-39). */
export type ReplyOutcome = 'done' | 'rejected' | 'failed';

/**
 * Chat side of reply runs (WI-39), implemented by the notifications
 * component: author details when the run starts and the feedback when it
 * ends (reactions, a short answer in the thread). Best effort, never throws.
 */
export interface ChatReplyFeedback {
  /** Display name (`users.info`) and permalink of the reply; `null` where unknown. */
  describe(reply: ChatReplyRef): Promise<{ userName: string | null; permalink: string | null }>;
  /** The reply was processed (✅) or rejected/failed (❌ plus a short answer without internals). */
  finished(reply: ChatReplyRef, outcome: ReplyOutcome, detail: string | null, runId: string | null): void;
}

/** A message of the lifecycle action `notify` (WI-39), see {@link ChatNotifier}. */
export interface WorkflowMessage {
  /** Idempotency key (run + journaled action): the same key never creates a second message. */
  dedupeKey: string;
  /** Configured channel ID (`notifications.channels[].id`, type `slack`). */
  channelId: string;
  workflowId: string;
  workflowName: string;
  runId: string;
  /** Item of the run; `null` = top-level message without thread (workflows without item). */
  item: { sourceId: string; key: string; url: string | null; title: string | null } | null;
  /** Rendered text (plain text; the channel escapes it). */
  text: string;
  /** `item` = thread of (workflow, item), `new` = a new thread. */
  thread: 'item' | 'new';
  /** One reminder in the thread after `afterMs` if `filter` (expanded) then matches; `null` filter = always. */
  reminder?: { afterMs: number; filter: FilterNode | null } | null;
}

/**
 * Records explicit chat messages (WI-39, lifecycle action `notify`).
 * Synchronous (SQLite only, never network I/O); delivery is asynchronous.
 */
export interface ChatNotifier {
  /**
   * Record the message and its delivery. Idempotent per `dedupeKey`
   * (`created: false` returns the existing notification).
   *
   * @throws OrchestratorError `notify_channel_unknown` / `notify_channel_type` (permanent)
   */
  enqueueMessage(message: WorkflowMessage): { notificationId: number; created: boolean };
}

// ---------------------------------------------------------------------------
// Filters and fields (Spec §6, §17)
// ---------------------------------------------------------------------------

/** Three-valued logic result (Spec §6). `unknown` is never startable. */
export type TriValue = true | false | 'unknown';

/** Declarative filter operators (Spec §6). */
export const FILTER_OPERATORS = ['equals', 'not_equals', 'contains', 'in', 'greater_than', 'less_than'] as const;

/** A declarative filter operator. */
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

/** Literal value in a filter predicate. */
export type FilterValue = string | number | boolean | null | readonly (string | number | boolean)[];

/** Leaf of the filter AST: `{ field, operator, value }`. */
export interface FilterPredicate {
  field: string;
  operator: FilterOperator;
  value: FilterValue;
}

/** Conjunction: true iff all children are true (Kleene logic with `unknown`). */
export interface FilterAll {
  all: FilterNode[];
}

/** Disjunction: true iff any child is true (Kleene logic with `unknown`). */
export interface FilterAny {
  any: FilterNode[];
}

/** Negation; `not unknown` is `unknown`. */
export interface FilterNot {
  not: FilterNode;
}

/** Declarative filter AST shared by workflows, item priorities and views (Spec §6). */
export type FilterNode = FilterAll | FilterAny | FilterNot | FilterPredicate;

/** Type guard for {@link FilterAll}. */
export function isFilterAll(node: FilterNode): node is FilterAll {
  return 'all' in node;
}

/** Type guard for {@link FilterAny}. */
export function isFilterAny(node: FilterNode): node is FilterAny {
  return 'any' in node;
}

/** Type guard for {@link FilterNot}. */
export function isFilterNot(node: FilterNode): node is FilterNot {
  return 'not' in node;
}

/** Type guard for {@link FilterPredicate}. */
export function isFilterPredicate(node: FilterNode): node is FilterPredicate {
  return 'field' in node && 'operator' in node;
}

/**
 * Field value types. `date` values are ISO-8601 strings. `object[]` fields
 * (e.g. GitHub `closing_prs`) carry lists of flat objects; they are shown in
 * views and worker contexts but cannot be used in filters (no operators).
 */
export type FieldType = 'string' | 'number' | 'boolean' | 'date' | 'string[]' | 'object[]';

/** One element of an `object[]` field value: a flat record of scalars. */
export type FieldObject = Readonly<Record<string, string | number | boolean | null>>;

/** Runtime value of a field. `date` fields carry ISO-8601 strings; absent values are `null`. */
export type FieldValue = string | number | boolean | null | readonly string[] | readonly FieldObject[];

/** Field declared by a source adapter (Spec §17). */
export interface FieldDefinition {
  /** Full field name, possibly dotted, e.g. `labels`, `dependencies.blocked_by_open`. */
  name: string;
  type: FieldType;
  /** Short human-readable description (for docs / config validation messages). */
  description?: string;
  /** Name of another field holding a URL to link this field to in views (e.g. `url`). */
  link?: string;
  /** Operators that are meaningful for this field. */
  operators: readonly FilterOperator[];
  /**
   * Expensive field: usually not contained in {@link SourceItem.fields} from
   * `listCandidates`, must be resolved lazily via {@link SourceAdapter.resolveFields}
   * (e.g. GitHub linked branches; Spec §7 step 5). If an adapter can fill it
   * cheaply for some items (GitHub `dependencies.*` from the issue list, WI-42),
   * the value in `fields` counts as cheap for that item.
   */
  expensive?: boolean;
  /**
   * Operators the adapter can push down into the external query
   * (`listCandidates({ filter })`). Must be a subset of `operators`.
   */
  pushdown?: readonly FilterOperator[];
  /**
   * String values compare without regard to case (e.g. GitHub label names,
   * which GitHub itself treats case-insensitively).
   */
  caseInsensitive?: boolean;
  /**
   * Hint appended to the validation error when the field is used in a filter
   * although it has no operators (e.g. `object[]` fields: which field to use instead).
   */
  filterHint?: string;
}

/**
 * Expensive item fields describing the work branch / pull request of an item
 * (WI-21, GitHub adapter). They are resolved together (one query) and are the
 * source of the placeholders `{item.work_branch}` / `{item.work_pr}`.
 * `work_pr_url` is the link target of `work_pr` in views.
 */
export const LINKED_ITEM_FIELDS = ['linked_branches', 'closing_prs', 'work_branch', 'work_pr', 'work_pr_url'] as const;

/**
 * Operators that are meaningful per field type; config validation accepts
 * exactly these. (`equals` on lists is not expressible: list values are only
 * allowed for `in`.)
 */
export const OPERATORS_BY_TYPE: Readonly<Record<FieldType, readonly FilterOperator[]>> = {
  string: ['equals', 'not_equals', 'contains', 'in'],
  number: ['equals', 'not_equals', 'in', 'greater_than', 'less_than'],
  boolean: ['equals', 'not_equals'],
  date: ['equals', 'not_equals', 'greater_than', 'less_than'],
  'string[]': ['contains', 'in'],
  'object[]': [],
};

/**
 * Internal run fields available to views (per global item key, latest run by
 * creation). Not available in workflow filters.
 */
export const VIEW_RUN_FIELDS: readonly FieldDefinition[] = Object.freeze([
  { name: 'run.last_id', type: 'string', description: 'ID of the latest run', operators: OPERATORS_BY_TYPE.string },
  { name: 'run.last_workflow', type: 'string', description: 'Workflow of the latest run', operators: OPERATORS_BY_TYPE.string },
  { name: 'run.last_status', type: 'string', description: 'Technical status of the latest run', operators: OPERATORS_BY_TYPE.string },
  { name: 'run.last_result', type: 'string', description: 'Business result (success/failure) of the latest run', operators: OPERATORS_BY_TYPE.string },
  { name: 'run.last_result.message', type: 'string', description: 'Result message of the latest run', operators: OPERATORS_BY_TYPE.string },
  { name: 'run.last_outcome', type: 'string', description: 'Named outcome (result file `outcome`) of the latest run', operators: OPERATORS_BY_TYPE.string },
  { name: 'run.last_status_message', type: 'string', description: 'Last worker status message', operators: OPERATORS_BY_TYPE.string },
  { name: 'run.last_started_at', type: 'date', description: 'Start of the latest run', operators: OPERATORS_BY_TYPE.date },
  { name: 'run.last_finished_at', type: 'date', description: 'End of the latest run', operators: OPERATORS_BY_TYPE.date },
] satisfies FieldDefinition[]);

/**
 * View-only item field `history` (WI-33): link to the item history page of
 * the web UI (`#/items/<source>/<id>`). A column only: not usable in filters
 * and not as a sort key.
 */
export const VIEW_HISTORY_FIELD = 'history';

/** Definition of {@link VIEW_HISTORY_FIELD} (part of the view field context, no operators). */
export const VIEW_ITEM_FIELDS: readonly FieldDefinition[] = Object.freeze([
  {
    name: VIEW_HISTORY_FIELD,
    type: 'string',
    description: 'Link to the item history page of the web UI',
    operators: [],
    filterHint: 'it is a link column for views (fields) only, not a value to filter or sort by',
  },
] satisfies FieldDefinition[]);

/** UI route of the item history (WI-33). */
export function itemHistoryRoute(sourceId: string, itemId: string): string {
  return `#/items/${encodeURIComponent(sourceId)}/${encodeURIComponent(itemId)}`;
}

/**
 * Result of resolving a field. `known: false` means the value could not be
 * determined (e.g. missing API permission) and MUST evaluate to `unknown` —
 * never to 0/empty (Spec §6, §20.7).
 */
export type FieldResolution = { known: true; value: FieldValue } | { known: false; reason: string };

// ---------------------------------------------------------------------------
// Sources and identities (Spec §5.2, §5.3, §10)
// ---------------------------------------------------------------------------

/** One external work item (e.g. GitHub issue/PR) as seen by the orchestrator. */
export interface SourceItem {
  /** Configured source ID (e.g. `project_a`). */
  sourceId: string;
  /** Adapter-defined item ID, stable within the source (GitHub: issue/PR number as string). */
  itemId: string;
  /** Global key `sourceItemKey(sourceId, itemId)`, used for locks/blocks/history. */
  key: string;
  /** Canonical web URL of the item. */
  url: string;
  /** Adapter-defined item kind, e.g. `issue` or `pull_request`. */
  type: string;
  /** Creation time (ISO-8601), used as deterministic scheduling tie-breaker (Spec §7). */
  createdAt?: string;
  /**
   * Cheap field values keyed by the full field name (see {@link FieldDefinition.name}).
   * Expensive fields are absent; they are resolved via {@link SourceAdapter.resolveFields}
   * and callers never write resolved values back into this record.
   */
  fields: Record<string, FieldValue>;
  /**
   * Cheap fields the adapter could not determine for this item, with the
   * reason (e.g. GitHub `project.*` fields when the project lookup failed).
   * They are absent from {@link fields} and evaluate to `unknown` (fail
   * closed), never to an empty value.
   */
  unknownFields?: Record<string, string>;
}

/** Identity ID as declared in `identities.yaml` (e.g. `coder`). */
export type IdentityRef = string;

/** Short-lived credential. Never persist or log `token`. */
export interface AccessToken {
  token: string;
  expiresAt: Date;
}

/**
 * Provides short-lived credentials per identity (Spec §5.3), e.g. GitHub App
 * installation tokens. Implementations cache and refresh internally and
 * register issued tokens with the secret redactor.
 */
export interface CredentialProvider {
  /**
   * Return a valid token for `identity`. Throws `SourceError`: kind `auth`
   * for configuration/credential problems (not retryable), but also
   * `transient` / `rate_limited` for temporary failures of the token
   * exchange — consumers decide on retries via `SourceError.retryable`.
   */
  getToken(identity: IdentityRef, options?: TokenRequestOptions): Promise<AccessToken>;
  /** Drop a cached token (e.g. after a 401) so the next call fetches a fresh one. */
  invalidate?(identity: IdentityRef): void;
  /**
   * Non-secret public facts about an identity (e.g. the GitHub App ID), used
   * by adapters to recognise their own writes (comment authorship for
   * idempotency markers). `undefined` for unknown identities.
   */
  describe?(identity: IdentityRef): IdentityDescription | undefined;
}

/** Options of {@link CredentialProvider.getToken}. */
export interface TokenRequestOptions {
  signal?: AbortSignal;
  /**
   * The returned token must stay valid at least this long (ms). Providers
   * with cached, expiring tokens fetch a fresh one if the cached token
   * expires earlier (used to renew token files ahead of expiry, WI-18).
   * Providers without expiry ignore it.
   */
  minValidityMs?: number;
}

/** Public, non-secret description of an identity (see {@link CredentialProvider.describe}). */
export interface IdentityDescription {
  /** Kind of identity (`identities.yaml` `type`), e.g. `github_app` or `github_token`. */
  kind?: string;
  /** GitHub App ID for `github_app` identities. */
  appId?: string;
}

/** Desired value of a project field in a {@link SourceUpdate}: option name, text, number, `YYYY-MM-DD`, iteration title; `null` clears. */
export type ProjectFieldUpdateValue = string | number | null;

/** Source type `git_files` (WI-40): items are Markdown files with YAML frontmatter in a git repository. */
export const GIT_FILES_SOURCE_TYPE = 'git_files';

/** Desired value of a frontmatter field of a `git_files` item (WI-40); `null` removes the key. */
export type FieldUpdateValue = string | number | boolean | null | readonly string[];

/** Declarative change to an item (`source.update`, Spec §10). Labels are applied first, then project fields. */
export interface SourceUpdate {
  labels?: {
    add?: readonly string[];
    remove?: readonly string[];
  };
  /** Project fields (WI-16): declared field name (without `project.`) → desired value. */
  project?: Readonly<Record<string, ProjectFieldUpdateValue>>;
  /** Frontmatter fields of a `git_files` item (WI-40): key → desired value, `null` removes the key. */
  fields?: Readonly<Record<string, FieldUpdateValue>>;
}

/** What {@link SourceAdapter.applyUpdate} actually changed (action journal). */
export interface SourceUpdateApplied {
  labelsAdded?: string[];
  labelsRemoved?: string[];
  /** Project fields that were changed: declared name → new value (`null` = cleared). */
  projectFields?: Record<string, ProjectFieldUpdateValue>;
  /** True if the item had to be added to the project first. */
  projectItemAdded?: boolean;
  /**
   * Values of the changed project fields before the change (WI-33, item
   * history): declared name → old value (`null` = was empty). Present for every
   * name in `projectFields` whose old value was read.
   */
  projectFieldsPrevious?: Record<string, ProjectFieldUpdateValue>;
  /** Frontmatter fields that were changed (`git_files`, WI-40): key → new value (`null` = removed). */
  fields?: Record<string, FieldUpdateValue>;
  /** Values of the changed frontmatter fields before the change (`null` = absent). */
  fieldsPrevious?: Record<string, FieldUpdateValue>;
}

/**
 * Structured effect of a journaled lifecycle action (WI-33, `run_actions.effect_json`,
 * schema v6): what the action changed, for the item history. Never contains
 * secrets or comment texts.
 */
export interface ActionEffect {
  /** `source.update`: labels added / removed. */
  labelsAdded?: string[];
  labelsRemoved?: string[];
  /** `source.update`: changed project fields; `from` absent = old value unknown. */
  projectFields?: Array<{ name: string; from?: ProjectFieldUpdateValue; to: ProjectFieldUpdateValue }>;
  /** `source.update`: changed frontmatter fields (`git_files`, WI-40); `from` absent = old value unknown. */
  fields?: Array<{ name: string; from?: FieldUpdateValue; to: FieldUpdateValue }>;
  /** `source.update`: the item was added to the project first. */
  projectItemAdded?: boolean;
  /** `source.update`: the item already had the desired state. */
  unchanged?: boolean;
  /** `source.comment`: the comment written (or found again by its marker). */
  comment?: { id: string | null; url: string | null; reconciled?: boolean };
  /** `shell`: exit status (`null` when terminated by a signal / not started). */
  exitCode?: number | null;
  signal?: string | null;
  /** `notify` (WI-39): the notification created for the channel (delivered asynchronously). */
  notification?: { id: number; channel: string };
  /** `reply_check` (WI-39): the reply was rejected (nothing else ran). */
  rejected?: boolean;
}

/** Outcome of {@link SourceAdapter.applyUpdate}. */
export interface SourceUpdateResult {
  /** False if the item already was in the desired state (idempotent no-op). */
  changed: boolean;
  /** What was actually changed, for the action journal. */
  applied?: SourceUpdateApplied;
}

/** Reference to a posted comment. */
export interface CommentRef {
  /** Adapter-specific comment ID (persisted as action `external_key`). */
  id: string;
  url?: string;
}

/** Options for {@link SourceAdapter.listCandidates}. */
export interface ListCandidatesOptions {
  /**
   * Filter the adapter MAY push into the external query. Adapters may ignore
   * any part of it; the result may therefore be a superset and callers always
   * re-evaluate the full filter locally.
   */
  filter?: FilterNode;
  signal?: AbortSignal;
}

/**
 * Adapter for one configured source instance (Spec §1.4, §5.2). Created per
 * entry in `sources.yaml` by a {@link SourceAdapterFactory}.
 *
 * Reads use the source's default identity; writes take an explicit identity
 * (action → workflow → source fallback is resolved by the caller).
 * Failures are reported as `SourceError`.
 */
export interface SourceAdapter {
  /** Adapter type, e.g. `github`. */
  readonly type: string;
  /** Configured source ID, e.g. `project_a`. */
  readonly sourceId: string;
  /** Human-readable location for `{source.repository}` (GitHub: `owner/name`). */
  readonly repository?: string;

  /** Fields this adapter can provide, including expensive ones. */
  fieldDefinitions(): readonly FieldDefinition[];

  /** List candidate items (default: open items) with cheap fields populated. */
  listCandidates(options?: ListCandidatesOptions): Promise<SourceItem[]>;

  /** Fetch a single item freshly; `null` if it does not exist / is not visible. */
  getItem(itemId: string, options?: { signal?: AbortSignal }): Promise<SourceItem | null>;

  /**
   * Parse a user-supplied reference (URL like `https://github.com/o/r/issues/1`
   * or a bare ID like `1`) into an `itemId` of THIS source; `null` if the
   * reference is malformed or belongs to another source.
   */
  parseItemRef(ref: string): string | null;

  /**
   * Resolve (typically expensive) fields of one item lazily, as a batch.
   *
   * Contract:
   * - Returns an entry for EVERY requested name; unknown field names and
   *   permission/availability problems yield `{ known: false }` instead of
   *   throwing, so filters evaluate to `unknown` (fail-closed, Spec §20.7).
   *   Only unexpected failures (e.g. aborted signal) may reject.
   * - Adapters keep NO cache across calls: every call reflects the external
   *   state at call time. Exception: values the adapter already put into
   *   {@link SourceItem.fields} when building the item (e.g. GitHub
   *   `dependencies.*` from the issue list, WI-42) reflect that read; whoever
   *   needs fresh values re-reads the item (`getItem`). Related fields (e.g.
   *   all `dependencies.*`) should be computed from one API round trip within
   *   a call.
   * - Callers request all expensive fields they need for an item in one call
   *   (once the first one is needed), hold the result only for the current
   *   planning step / view request, and never write it back into
   *   {@link SourceItem.fields}.
   */
  resolveFields(
    item: SourceItem,
    fields: readonly string[],
    options?: { signal?: AbortSignal },
  ): Promise<Record<string, FieldResolution>>;

  /**
   * Apply a declarative update idempotently: re-read the item first, change
   * only what differs, preserve unrelated manual changes (Spec §10).
   */
  applyUpdate(item: SourceItem, update: SourceUpdate, identity: IdentityRef, options?: SourceUpdateOptions): Promise<SourceUpdateResult>;

  /**
   * Post a conversation comment (not a review) containing `marker` in an
   * unobtrusive, adapter-specific way (GitHub: `<!-- marker -->`).
   */
  postComment(item: SourceItem, body: string, marker: string, identity: IdentityRef): Promise<CommentRef>;

  /** Find a previously posted comment carrying `marker` (idempotency before retry). */
  findCommentByMarker(item: SourceItem, marker: string, identity: IdentityRef): Promise<CommentRef | null>;

  /**
   * Post a comment written by a user in the web UI (WI-27): no marker, sent
   * exactly once (never retried automatically, to avoid double posts).
   * Optional: adapters without it do not support UI actions.
   */
  postUserComment?(item: SourceItem, body: string, identity: IdentityRef): Promise<CommentRef>;

  /** Declared project fields with their selectable options/iterations (WI-27 item panel); `[]` without a project. */
  projectFieldOptions?(options?: { signal?: AbortSignal }): Promise<ProjectFieldOption[]>;

  /** Labels defined in the repository (WI-27 item panel, suggestions only). */
  listLabels?(options?: { signal?: AbortSignal }): Promise<string[]>;

  /**
   * Branch or tag names of the repository (WI-31, options of manual-start
   * parameters), read with the source identity. Branches: default branch
   * first, then alphabetical; tags: in the order of the API (newest first).
   * At most `limit` names.
   */
  listRefs?(kind: SourceRefKind, options: ListRefsOptions): Promise<string[]>;

  /**
   * Events of the item's timeline (WI-33, item history: label changes, close/
   * reopen, assignment, rename, cross references), oldest first, at most
   * `limit`, read with the source identity. `own` marks events performed by
   * one of `ownIdentities` (GitHub: app ID via `performed_via_github_app`, or
   * the login of a token identity).
   */
  listItemEvents?(item: SourceItem, options: ListItemEventsOptions): Promise<ItemEventsPage>;
}

/** Options of {@link SourceAdapter.listItemEvents}. */
export interface ListItemEventsOptions {
  limit: number;
  /** Identities whose events count as "own" (orchestrator / UI actions). */
  ownIdentities: readonly IdentityRef[];
  signal?: AbortSignal;
}

/** Kind of an external item event (WI-33). */
export type ItemEventKind =
  | 'labeled'
  | 'unlabeled'
  | 'closed'
  | 'reopened'
  | 'assigned'
  | 'unassigned'
  | 'renamed'
  | 'cross-referenced'
  | 'connected'
  | 'disconnected'
  | 'referenced'
  | 'merged';

/** One event of an item's external timeline (WI-33). */
export interface ItemEvent {
  /** Adapter-specific event ID (stable), if any. */
  id: string | null;
  kind: ItemEventKind;
  /** ISO time. */
  at: string;
  /** Login of the actor, if known. */
  actor: string | null;
  /** Performed by one of the own identities (see {@link ListItemEventsOptions.ownIdentities}). */
  own: boolean;
  /** `labeled` / `unlabeled`. */
  label?: string;
  /** `assigned` / `unassigned`. */
  assignee?: string;
  /** `renamed`. */
  from?: string;
  to?: string;
  /** `closed`: state reason (e.g. `completed`, `not_planned`). */
  stateReason?: string | null;
  /** Cross references / connected items: `owner/repo#n`, title, URL, PR flag. */
  ref?: { name: string; title: string | null; url: string | null; isPullRequest: boolean } | null;
  /** `referenced` / `merged`: commit SHA (short). */
  commit?: string | null;
}

/** Result of {@link SourceAdapter.listItemEvents}. */
export interface ItemEventsPage {
  events: ItemEvent[];
  /** More events exist than `limit`. */
  truncated: boolean;
}

/** Kind of repository refs for {@link SourceAdapter.listRefs}. */
export type SourceRefKind = 'branches' | 'tags';

/** Options of {@link SourceAdapter.listRefs}. */
export interface ListRefsOptions {
  limit: number;
  signal?: AbortSignal;
  /** Longest rate-limit wait before giving up (interactive callers keep it short). */
  maxRetryWaitMs?: number;
}

/** Options of {@link SourceAdapter.applyUpdate}. */
export interface SourceUpdateOptions {
  /**
   * Where the change comes from (WI-40, `git_files`: commit message
   * trailers): the run and the action ID. Absent for UI actions.
   */
  origin?: { runId?: string; actionId?: string };
  /**
   * Write everything with exactly `identity` (WI-27 UI actions): an explicit
   * project write identity of the source (`project.identity`) is NOT used.
   */
  exactIdentity?: boolean;
}

/** A declared project field and what can be selected for it (WI-27). */
export interface ProjectFieldOption {
  /** Declared name (as in `project.<name>`). */
  name: string;
  /** Declared kind (`single_select`, `text`, `number`, `date`, `iteration`). */
  kind: string;
  /** Option names (single_select) or iteration titles (iteration, current and completed); empty otherwise. */
  choices: string[];
  /** Problem resolving the field in the project (not found, wrong type), `null` if fine. */
  problem: string | null;
}

/** Dependencies handed to adapter factories. */
export interface SourceAdapterDeps {
  credentials: CredentialProvider;
  logger: Logger;
  clock: Clock;
  fetch?: FetchLike;
}

/** Creates {@link SourceAdapter} instances for one adapter type. */
export interface SourceAdapterFactory<TConfig = unknown> {
  readonly type: string;
  /** Build an adapter for one source; `config` is the validated source entry. */
  create(sourceId: string, config: TConfig, deps: SourceAdapterDeps): SourceAdapter;
}

// ---------------------------------------------------------------------------
// Executor (Spec §8.2, §8.3, §9, §13)
// ---------------------------------------------------------------------------

/**
 * Platform-specific identity of a started process (Spec §13). PID alone is
 * not sufficient: `token` captures e.g. Linux boot-id + start time or the
 * macOS `lstart`. Persisted as JSON in `runs.process_start_identity`.
 */
export interface ProcessStartIdentity {
  pid: number;
  /** Process group ID signalled on cancel/timeout (usually equals `pid`). */
  pgid: number;
  /** Opaque, platform-prefixed start identity, e.g. `linux:<boot-id>:<starttime>`. */
  token: string;
}

/** Files used by one execution (see `dataPaths().run()`). */
export interface ExecutionFiles {
  contextFile: string;
  resultFile: string;
  stdoutLog: string;
  stderrLog: string;
}

/** Everything an executor needs to start the main worker of a run. */
export interface ExecutionSpec {
  runId: string;
  workflowId: string;
  /** Executable (absolute path or resolvable via PATH of the minimal env). */
  command: string;
  /** Arguments passed as a list (no shell interpolation, Spec §20.6). */
  args: readonly string[];
  /** Absolute workspace directory (already rendered and checked with `resolveWithin`). */
  workingDirectory: string;
  /** Create `workingDirectory` if missing. */
  createDirectory: boolean;
  /** Explicitly declared environment variables (not secrets). */
  env: Readonly<Record<string, string>>;
  /** Resolved secret values by env var name; never persisted, redacted from logs. */
  secrets: Readonly<Record<string, string>>;
  /**
   * Further secret values that are not part of the environment but must be
   * redacted from logs, events, context and result (e.g. tokens delivered as
   * files, WI-18). The set may grow while the process runs (renewed tokens);
   * new values are registered before they are handed to the worker.
   */
  redactSecrets?: SecretValues;
  /**
   * Context written to `files.contextFile` (contains no secrets). The main
   * worker gets a {@link WorkerContext}; other executions (e.g. lifecycle
   * `shell` actions, WI-07) may pass their own JSON object (e.g. run + result).
   * `ADISPATCH_SOURCE_*` variables are derived from a `source` block shaped like
   * {@link WorkerContext.source} if present.
   */
  context: WorkerContext | Readonly<Record<string, unknown>>;
  files: ExecutionFiles;
  timeouts: {
    /** Total runtime limit; `undefined` = off. */
    maxDurationMs?: number;
    /** Limit since last stdout/stderr output or event; `undefined` = off. */
    idleTimeoutMs?: number;
  };
  /** Grace period between SIGTERM and SIGKILL. */
  cancelGraceMs: number;
  /**
   * Max bytes persisted per run, shared by stdout and stderr (Spec §5.1
   * `max_log_size_per_run`); beyond that a truncation diagnostic naming the stream is emitted.
   */
  maxLogBytes?: number;
  /**
   * Token files (`delivery: file`, WI-18) written for this execution: their
   * directory and the `<NAME>_FILE` variables (host paths, also part of `env`).
   * The container executor mounts the directory and rewrites the variables.
   */
  tokenFiles?: { dir: string; env: Readonly<Record<string, string>> };
  /** Container execution (WI-19); set only for `execute.type: container`. */
  container?: ContainerExecution;
}

/** A growing set of secret values to redact (see {@link ExecutionSpec.redactSecrets}). */
export interface SecretValues {
  /** All values registered so far. */
  values(): readonly string[];
  /** Subscribe to values registered later; called synchronously on registration. */
  onAdd(listener: (value: string) => void): Unsubscribe;
}

/** A chunk of raw worker output. */
export interface OutputChunk {
  stream: 'stdout' | 'stderr';
  /** UTF-8 decoded text as received (may contain partial lines). */
  data: string;
  at: Date;
}

/** Structured worker event from a `@@ADISPATCH_EVENT {...}` line (Spec §9.3). Informative only. */
export interface WorkerEvent {
  /** Event type, e.g. `status`, `progress`, `question`. */
  type: string;
  at: Date;
  stream: 'stdout' | 'stderr';
  /** Full parsed JSON object, including `type`. */
  data: Record<string, unknown>;
}

/**
 * Orchestrator-side diagnostics of an execution that must be persisted as
 * events (Spec §9.3, §12): log truncation, log write errors, unparsable
 * event lines.
 */
export interface ExecutorDiagnostic {
  type: 'log_truncated' | 'log_write_error' | 'event_parse_warning' | 'kill_failed';
  at: Date;
  stream?: 'stdout' | 'stderr';
  message: string;
  details?: Record<string, unknown>;
}

/** State of the result file after the worker exited (Spec §8.2). */
export type ResultFileStatus =
  | { state: 'missing' }
  /** `warnings`: non-fatal problems, e.g. an ignored invalid `outcome` (WI-17). */
  | { state: 'valid'; result: WorkerResult; warnings?: string[] }
  | { state: 'invalid'; error: string };

/** Raw facts about how an execution ended; classified by `classifyOutcome` (WI-05). */
export interface ExecutionOutcome {
  /** Exit code, or `null` if killed by a signal or never started. */
  exitCode: number | null;
  /** Terminating signal name, or `null`. */
  signal: NodeJS.Signals | null;
  /** Set when the process (or its workspace/context) could not be started. */
  spawnError?: { code?: string; message: string };
  /** Which timeout fired, if any. */
  timedOut: false | 'max_duration' | 'idle';
  /** True if the process was stopped through {@link RunningProcess.cancel}. */
  cancelled: boolean;
  resultFile: ResultFileStatus;
  startedAt: Date;
  finishedAt: Date;
  /** Bytes persisted per stream and whether limits truncated them. */
  logs: { stdoutBytes: number; stderrBytes: number; truncated: boolean };
}

/** Classified final outcome of a run (Spec §8.2 table). */
export interface OutcomeClassification extends FinalizationTarget {
  /** The valid worker result, only when `status === 'completed'` and a file was present. */
  result: WorkerResult | null;
}

/** Handle of a started worker process. */
export interface RunningProcess {
  /** OS process ID; `undefined` if spawning failed. */
  readonly pid: number | undefined;
  /** Start identity captured right after spawn; `undefined` if unavailable. */
  readonly startIdentity: ProcessStartIdentity | undefined;
  /**
   * Subscribe to raw output. Listeners are called asynchronously and must not
   * block log capture. Register before yielding to the event loop to avoid
   * missing early output.
   */
  onOutput(listener: (chunk: OutputChunk) => void): Unsubscribe;
  /** Subscribe to valid structured worker events. */
  onEvent(listener: (event: WorkerEvent) => void): Unsubscribe;
  /** Subscribe to orchestrator-side diagnostics (truncation, write errors, parse warnings). */
  onDiagnostic(listener: (diagnostic: ExecutorDiagnostic) => void): Unsubscribe;
  /** Resolves once the process (group) has ended and the result file was inspected. Never rejects. */
  wait(): Promise<ExecutionOutcome>;
  /**
   * Controlled stop: SIGTERM to the process group, SIGKILL after `graceMs`
   * (default: spec's `cancelGraceMs`). Resolves once termination is
   * confirmed; rejects if the group could not be terminated — the run must
   * then NOT be marked finished (Spec §13).
   */
  cancel(graceMs?: number): Promise<void>;
}

/** Starts worker processes (V1: shell executor). */
export interface Executor {
  readonly type: string;
  /**
   * Prepare workspace/context and spawn the worker. Never rejects for runtime
   * failures (spawn error, unwritable workspace): those surface as
   * `ExecutionOutcome.spawnError` from `wait()`.
   */
  start(spec: ExecutionSpec): Promise<RunningProcess>;
  /**
   * The exact command line `start` would spawn for `spec` (persisted as the
   * run's command; never contains secret values). Default: `command` + `args`.
   */
  describe?(spec: ExecutionSpec): { command: string; args: string[] };
}
