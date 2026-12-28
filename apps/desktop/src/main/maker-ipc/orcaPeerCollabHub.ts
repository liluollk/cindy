import { randomUUID } from 'node:crypto';
import {
  isOrcaPeerDeliveryItem,
  isUncertainPeerSteerItem,
  type AgentInputQueuedMessage,
  type OrcaPeerMessageKind,
} from '../../shared/agentInputQueue.js';
import type {
  OrcaPeerCollabStore,
  OrcaTeamLinkDecisionSource,
  OrcaTeamLinkRecord,
  OrcaTeamMessageChannelKind,
  OrcaTeamMessageDeliveryMode,
  OrcaTeamMessageRecord,
} from '../localDb/orcaPeerCollabStore.js';
import {
  getActiveTeamByLead,
  getTeamById,
  getTeamByWorkerSession,
  listWorkersByTeamIncludingArchived,
} from '../localDb/orcaTeamStore.js';
import type { AgentInputCoordinator } from './agent-input-coordinator.js';
import type { DispatchOrcaInterAgentMessageResult } from './orcaInterAgentDispatcher.js';
import { isOrcaPeerCollabEnabled } from './orcaPeerCollabMode.js';
import {
  evaluateOrcaTurnAttribution,
  type ActiveTurnDeliveredSnapshot,
} from './orcaTurnAttribution.js';

export interface OrcaPeerTeamMemberContext {
  teamId: string;
  leadSessionId: string;
  role: 'lead' | 'worker';
  workerId?: string;
  workerLabel?: string;
  workerStatus?: string;
  isRemote?: boolean;
  supportsPeerCollab?: boolean;
}

export interface OrcaPeerTeamRosterWorker {
  workerId: string;
  sessionId: string;
  label: string;
  status: string;
  isRemote: boolean;
  supportsPeerCollab: boolean;
}

export interface OrcaPeerTeamRoster {
  teamId: string;
  leadSessionId: string;
  status: string;
  workers: OrcaPeerTeamRosterWorker[];
}

export interface OrcaPeerVoidNotice {
  teamId: string;
  messageId: string;
  senderSessionId: string;
  recipientSessionId: string;
  reasonCode: string;
  reasonMessage: string;
}

export interface OrcaPeerHostNoticeParams {
  targetSessionId: string;
  targetRole?: 'lead' | 'worker';
  clientId: string;
  rawContent: string;
  agentText: string;
  senderLabel: string;
  senderSessionId?: string;
  workerId?: string;
  context: string;
}

export interface OrcaPeerPendingReportReview {
  report: OrcaTeamMessageRecord;
  pendingCorrections: OrcaTeamMessageRecord[];
  resolvedByReportId: string | null;
}

export interface OrcaWorkerTurnPeerEvaluation {
  enabled: boolean;
  enteredLeadAssignmentIds: string[];
  resumedLeadAssignmentIds: string[];
  waitingLeadAssignmentIds: string[];
  uncertainLeadAssignmentIds: string[];
  suppressedReaskQuestionIds: string[];
  notifiedMissingReplyQuestionIds: string[];
  notifiedMutualWaitKeys: string[];
  isPurePeerTurn: boolean;
}

export interface OrcaPeerCollabStartupRecoveryResult {
  enabled: boolean;
  teamIds: string[];
  restoredSessions: string[];
  resumedSessions: string[];
  notifiedVoidMessageIds: string[];
  notifiedReviewKeys: string[];
  notifiedWaitKeys: string[];
  notifiedMutualWaitKeys: string[];
}

export interface OrcaPeerHotOffResult {
  voidedMessages: OrcaTeamMessageRecord[];
  notifiedWaitQuestionIds: string[];
}

export interface OrcaPeerOwnQueuedMessageView {
  messageId: string;
  requestId: string;
  position: number;
  status: string;
  revision: number;
  body: string;
  editable: boolean;
  cancellable: boolean;
  mergeable: boolean;
  consuming: boolean;
  uncertain: boolean;
}

export interface OrcaPeerCollabHubDeps {
  store: OrcaPeerCollabStore;
  isEnabled?: () => boolean;
  resolveTeamContext: (sessionId: string) => Promise<OrcaPeerTeamMemberContext | null>;
  resolveTeamById: (teamId: string) => Promise<OrcaPeerTeamRoster | null>;
  getCoordinator: () => AgentInputCoordinator | null;
  dispatchPeerMessage: (params: {
    targetSessionId: string;
    senderSessionId: string;
    senderWorkerId?: string;
    senderLabel: string;
    messageId: string;
    linkEpoch: number;
    messageKind: OrcaPeerMessageKind;
    expectsReply: boolean;
    replyToMessageIds?: string[];
    correctsMessageId?: string;
    assignmentId?: string | null;
    body: string;
    delivery: OrcaTeamMessageDeliveryMode;
  }) => Promise<DispatchOrcaInterAgentMessageResult>;
  awaitQueuePersistence?: (sessionId: string) => Promise<void>;
  notifyVoidedMessages?: (notices: OrcaPeerVoidNotice[]) => void | Promise<void>;
  dispatchHostNotice?: (params: OrcaPeerHostNoticeParams) => Promise<DispatchOrcaInterAgentMessageResult>;
  isSessionWorking?: (sessionId: string) => boolean;
  resumeWorkerQueueForRecovery?: (sessionId: string) => boolean;
  now?: () => number;
}

export type OrcaPeerAuthVerdict =
  | { allowed: true }
  | { allowed: false; errorCode: 'NOT_AUTHORIZED'; message: string };

export interface OrcaPeerCollabHub {
  isEnabled(): boolean;
  setTeamLinks(params: {
    teamId: string;
    actor: OrcaTeamLinkDecisionSource;
    changes: Array<{
      memberASessionId: string;
      memberBSessionId: string;
      action: 'connect' | 'disconnect';
    }>;
  }): Promise<
    | { ok: true; links: OrcaTeamLinkRecord[]; voidedMessages: OrcaTeamMessageRecord[] }
    | { ok: false; errorCode: string; message: string; lockedPair?: [string, string] }
  >;
  listTeamLinks(params: {
    teamId: string;
    memberSessionId?: string;
    activeOnly?: boolean;
  }): Promise<{ ok: true; links: OrcaTeamLinkRecord[] } | { ok: false; errorCode: string; message: string; links: [] }>;
  sendPeerMessage(params: {
    teamId?: string;
    senderSessionId: string;
    recipientSessionId: string;
    requestId: string;
    messageKind?: OrcaPeerMessageKind;
    expectsReply?: boolean;
    replyToMessageId?: string;
    replyToMessageIds?: string[];
    correctsMessageId?: string;
    assignmentId?: string | null;
    body: string;
    delivery?: OrcaTeamMessageDeliveryMode;
  }): Promise<
    | {
        ok: true;
        deduplicated: boolean;
        message: OrcaTeamMessageRecord;
        effectiveMessage: OrcaTeamMessageRecord;
        dispatchMode?: 'dispatched' | 'queued' | 'steered';
        steerFallbackReason?: string;
      }
    | {
        ok: false;
        deduplicated?: boolean;
        errorCode: string;
        message: string;
        record?: OrcaTeamMessageRecord;
        effectiveMessage?: OrcaTeamMessageRecord;
        existingMessage?: OrcaTeamMessageRecord;
      }
  >;
  recordLeadReportAdoption(params: {
    teamId: string;
    reporterSessionId: string;
    leadSessionId: string;
    reportId: string;
    adoptedMessageIds: string[];
    correctsMessageId?: string;
    summary?: string;
  }): Promise<
    | { ok: true; deduplicated: boolean; message: OrcaTeamMessageRecord }
    | { ok: false; errorCode: string; message: string; existingMessage?: OrcaTeamMessageRecord }
  >;
  getLeadReportAdoption(params: {
    teamId: string;
    reportId: string;
  }): Promise<{
    ok: boolean;
    errorCode?: string;
    report: OrcaTeamMessageRecord | null;
    adoptedMessages: OrcaTeamMessageRecord[];
    correctionsByAdoptedId: Record<string, OrcaTeamMessageRecord[]>;
  }>;
  getPeerQueueStatus(params: {
    callerSessionId: string;
    targetSessionId: string;
  }): Promise<
    | {
        ok: true;
        targetSessionId: string;
        totalQueuedCount: number;
        ownQueuedCount: number;
        otherQueuedCount: number;
        ownMessages: OrcaPeerOwnQueuedMessageView[];
      }
    | { ok: false; errorCode: string; message: string }
  >;
  editPeerQueuedMessage(params: {
    callerSessionId: string;
    targetSessionId: string;
    messageId: string;
    body: string;
    expectedRevision?: number;
  }): Promise<
    | { ok: true; message: OrcaTeamMessageRecord }
    | { ok: false; errorCode: string; message: string; record?: OrcaTeamMessageRecord }
  >;
  cancelPeerQueuedMessage(params: {
    callerSessionId: string;
    targetSessionId: string;
    messageId: string;
  }): Promise<
    | { ok: true; message: OrcaTeamMessageRecord }
    | { ok: false; errorCode: string; message: string; record?: OrcaTeamMessageRecord }
  >;
  mergePeerQueuedMessages(params: {
    callerSessionId: string;
    targetSessionId: string;
    messageIds: string[];
    mergedBody: string;
  }): Promise<
    | { ok: true; survivor: OrcaTeamMessageRecord; absorbed: OrcaTeamMessageRecord[] }
    | { ok: false; errorCode: string; message: string }
  >;
  verifyRestoredPeerQueueItems(
    sessionId: string,
    items: readonly AgentInputQueuedMessage[],
  ): Promise<Map<string, { action: 'allow'; updatedText?: string } | { action: 'discard'; reason: string } | { action: 'keep' }>>;
  validatePeerDequeue(
    sessionId: string,
    item: AgentInputQueuedMessage,
    mode: 'turn' | 'steer',
  ): Promise<{ action: 'allow'; updatedText?: string } | { action: 'discard'; reason: string } | { action: 'defer'; reason: string }>;
  confirmPeerMessageDelivered(params: {
    sessionId: string;
    item: AgentInputQueuedMessage;
    mode: 'turn' | 'steer' | 'reconcile';
  }): Promise<void>;
  markPeerMessageUncertain(params: {
    sessionId: string;
    item: AgentInputQueuedMessage;
    errorCode?: string;
    errorMessage?: string;
  }): Promise<void>;
  reconcileUndispatchedPeerMessage(params: {
    sessionId: string;
    item: AgentInputQueuedMessage;
  }): Promise<void>;
  flushPendingVoidNotices(params?: {
    teamId?: string;
    limit?: number;
  }): Promise<{ notifiedMessageIds: string[] }>;
  handleWorkerArchivedOrRemoved(params: {
    teamId?: string;
    workerSessionId: string;
    reasonCode?: string;
    reasonMessage?: string;
  }): Promise<{ voidedMessages: OrcaTeamMessageRecord[] }>;
  listTeamMessages(params: {
    teamId: string;
    callerSessionId: string;
    channelKind?: OrcaTeamMessageChannelKind;
    limit?: number;
  }): Promise<
    | { ok: true; messages: OrcaTeamMessageRecord[] }
    | { ok: false; errorCode: string; message: string; messages: [] }
  >;
  listPendingReportReviews(params: {
    teamId: string;
    reportId?: string;
  }): Promise<{ ok: boolean; errorCode?: string; reviews: OrcaPeerPendingReportReview[] }>;
  flushPendingReviewNotices(params?: {
    teamId?: string;
  }): Promise<{ notifiedReviewKeys: string[] }>;
  evaluateWorkerTurnPeerState(params: {
    sessionId: string;
    deliveredTurn?: ActiveTurnDeliveredSnapshot | null;
    finalText: string;
    status: 'done' | 'error';
    turnKey?: string;
  }): Promise<OrcaWorkerTurnPeerEvaluation>;
  recoverPeerCollabOnStartup(params?: {
    teamId?: string;
  }): Promise<OrcaPeerCollabStartupRecoveryResult>;
  handlePeerCollabHotDisabled(params: {
    teamId: string;
  }): Promise<OrcaPeerHotOffResult>;
  authorizeSessionQueueRead(targetSessionId: string, callerSessionId?: string): Promise<OrcaPeerAuthVerdict>;
  authorizeOrdinarySessionSend(targetSessionId: string, callerSessionId?: string): Promise<OrcaPeerAuthVerdict>;
}

function isWorkerActiveStatus(status: string | undefined): boolean {
  return status !== 'archived' && status !== 'closed' && status !== 'deleted';
}

function normalizeReplyIds(single?: string, list?: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of [...(single ? [single] : []), ...(list ?? [])]) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function peerMessageIdOf(item: AgentInputQueuedMessage): string {
  return item.orcaPeerDelivery?.teamMessageId ?? item.clientId;
}

function peerRawBodyOf(item: AgentInputQueuedMessage): string {
  if (item.origin?.kind === 'orca' && typeof item.origin.displayText === 'string') {
    return item.origin.displayText;
  }
  return item.text;
}

export function createOrcaPeerCollabHub(deps: OrcaPeerCollabHubDeps): OrcaPeerCollabHub {
  const checkEnabled = (): boolean => (deps.isEnabled ?? isOrcaPeerCollabEnabled)();
  const now = (): number => (deps.now ?? Date.now)();
  const pendingDeliveryConfirmations = new Map<
    string,
    { messageId: string; mergedMessageIds?: string[]; confirmedAt: number }
  >();
  const inFlightPeerDispatches = new Set<string>();
  const inFlightVoidNoticeIds = new Set<string>();
  const inFlightHostNotices = new Map<string, Promise<HostNoticeDeliveryResult>>();
  const deliveredHostNoticeKeys = new Set<string>();
  const notifiedMissingReplyIds = new Set<string>();

  type HostNoticeDeliveryResult =
    | { ok: true; deduplicated: boolean; skippedInactive?: boolean; mode?: 'dispatched' | 'queued' | 'steered' }
    | { ok: false; errorCode: string; deliveryUnknown?: boolean };

  type OutgoingPeerWaitState =
    | 'none'
    | 'closed'
    | 'request_uncertain'
    | 'reply_uncertain'
    | 'answered_accepted'
    | 'reply_queued'
    | 'awaiting_reply';

  function pairKey(a: string, b: string): string {
    return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
  }

  function isSessionCurrentlyWorking(sessionId: string, excludingSessionId?: string): boolean {
    if (excludingSessionId && sessionId === excludingSessionId) return false;
    if (deps.isSessionWorking?.(sessionId)) return true;
    const coordinator = deps.getCoordinator();
    return coordinator ? Boolean(coordinator.getProjection(sessionId).turnInProgress) : false;
  }

  function sessionHasActionableQueuedWork(sessionId: string): boolean {
    const coordinator = deps.getCoordinator();
    if (!coordinator) return false;
    if (coordinator.isQueuePaused(sessionId)) return false;
    return coordinator.hasQueuedItemWhere(
      sessionId,
      (item) => !item.held && !isUncertainPeerSteerItem(item),
    );
  }

  function sessionHasAnyPendingWork(sessionId: string, excludingSessionId?: string): boolean {
    if (isSessionCurrentlyWorking(sessionId, excludingSessionId)) return true;
    const coordinator = deps.getCoordinator();
    if (!coordinator) return false;
    return coordinator.hasQueuedItemWhere(
      sessionId,
      (item) => !isUncertainPeerSteerItem(item),
    );
  }

  async function hasHostNoticeAlreadyDelivered(targetSessionId: string, clientId: string): Promise<boolean> {
    const dedupeKey = `${targetSessionId}::${clientId}`;
    if (deliveredHostNoticeKeys.has(dedupeKey)) return true;
    const coordinator = deps.getCoordinator();
    if (!coordinator) return false;
    try {
      await coordinator.ensureQueueRestored(targetSessionId);
    } catch {
      return false;
    }
    if (
      coordinator.hasQueuedItemWhere(targetSessionId, (item) => item.clientId === clientId)
      || coordinator.getActiveInputClientIds(targetSessionId).includes(clientId)
    ) {
      deliveredHostNoticeKeys.add(dedupeKey);
      return true;
    }
    const receipt = await coordinator.checkPeerDeliveryReceipt(targetSessionId, clientId);
    if (receipt === 'accepted' || receipt === 'merged') {
      deliveredHostNoticeKeys.add(dedupeKey);
      return true;
    }
    return false;
  }

  async function deliverHostNoticeOnce(params: OrcaPeerHostNoticeParams): Promise<HostNoticeDeliveryResult> {
    if (!deps.dispatchHostNotice) {
      return { ok: false, errorCode: 'HOST_NOTICE_DISPATCH_UNCONFIGURED' };
    }
    const dedupeKey = `${params.targetSessionId}::${params.clientId}`;
    const existing = inFlightHostNotices.get(dedupeKey);
    if (existing) return existing;

    const run = (async (): Promise<HostNoticeDeliveryResult> => {
      const targetCtx = await deps.resolveTeamContext(params.targetSessionId).catch(() => null);
      if (targetCtx?.role === 'worker' && !isWorkerActiveStatus(targetCtx.workerStatus)) {
        return { ok: true, deduplicated: false, skippedInactive: true };
      }
      const resolvedTargetRole = params.targetRole ?? targetCtx?.role;
      let resolvedSenderSessionId = params.senderSessionId;
      if (!resolvedSenderSessionId && targetCtx) {
        if (targetCtx.role === 'worker') {
          resolvedSenderSessionId = targetCtx.leadSessionId;
        } else if (targetCtx.role === 'lead') {
          const roster = await deps.resolveTeamById(targetCtx.teamId).catch(() => null);
          resolvedSenderSessionId = roster?.workers.find((w) => isWorkerActiveStatus(w.status))?.sessionId;
        }
      }

      const coordinator = deps.getCoordinator();
      if (coordinator) {
        try {
          await coordinator.ensureQueueRestored(params.targetSessionId);
        } catch {
          return { ok: false, errorCode: 'RESTORE_FAILED' };
        }
        const alreadyQueuedOrActive =
          coordinator.hasQueuedItemWhere(params.targetSessionId, (item) => item.clientId === params.clientId)
          || coordinator.getActiveInputClientIds(params.targetSessionId).includes(params.clientId);
        if (alreadyQueuedOrActive) {
          deliveredHostNoticeKeys.add(dedupeKey);
          return { ok: true, deduplicated: true, mode: 'queued' };
        }
        const receipt = await coordinator.checkPeerDeliveryReceipt(params.targetSessionId, params.clientId);
        if (receipt === 'accepted' || receipt === 'merged') {
          deliveredHostNoticeKeys.add(dedupeKey);
          return { ok: true, deduplicated: true, mode: 'dispatched' };
        }
        if (receipt === 'read-error') {
          return { ok: false, errorCode: 'RECEIPT_UNAVAILABLE' };
        }
      }

      if (deliveredHostNoticeKeys.has(dedupeKey)) {
        return { ok: true, deduplicated: true };
      }

      let res: DispatchOrcaInterAgentMessageResult;
      try {
        res = await deps.dispatchHostNotice!({
          ...params,
          ...(resolvedTargetRole ? { targetRole: resolvedTargetRole } : {}),
          ...(resolvedSenderSessionId ? { senderSessionId: resolvedSenderSessionId } : {}),
        });
      } catch {
        return { ok: false, errorCode: 'DISPATCH_FAILED' };
      }

      if (res.ok) {
        if (res.mode === 'queued') {
          try {
            await deps.awaitQueuePersistence?.(params.targetSessionId);
          } catch {
            return { ok: false, errorCode: 'PERSIST_FAILED' };
          }
        }
        deliveredHostNoticeKeys.add(dedupeKey);
        return { ok: true, deduplicated: false, mode: res.mode };
      }

      const outcomeCode =
        'code' in res.dispatchOutcome
          ? res.dispatchOutcome.code
          : res.dispatchOutcome.reason;
      if (outcomeCode === 'DELIVERY_UNKNOWN') {
        return { ok: false, errorCode: 'DELIVERY_UNKNOWN', deliveryUnknown: true };
      }
      return { ok: false, errorCode: outcomeCode };
    })();

    inFlightHostNotices.set(dedupeKey, run);
    try {
      return await run;
    } finally {
      if (inFlightHostNotices.get(dedupeKey) === run) {
        inFlightHostNotices.delete(dedupeKey);
      }
    }
  }

  function analyzeTeamPeerGraph(
    links: readonly OrcaTeamLinkRecord[],
    messages: readonly OrcaTeamMessageRecord[],
  ) {
    const activeLinkEpochByPair = new Map<string, number>();
    for (const link of links) {
      if (link.status === 'active') {
        activeLinkEpochByPair.set(pairKey(link.memberASessionId, link.memberBSessionId), link.linkEpoch);
      }
    }
    const messagesById = new Map<string, OrcaTeamMessageRecord>();
    const indexById = new Map<string, number>();
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i]!;
      messagesById.set(msg.id, msg);
      indexById.set(msg.id, i);
    }

    const canonicalId = (id: string): string => {
      let cur = id;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const rec = messagesById.get(cur);
        if (!rec?.mergedIntoMessageId) break;
        cur = rec.mergedIntoMessageId;
      }
      return cur;
    };

    const repliesByQuestionId = new Map<string, OrcaTeamMessageRecord[]>();
    for (const msg of messages) {
      if (msg.channelKind !== 'peer' || msg.replyToMessageIds.length === 0) continue;
      for (const rawTargetId of msg.replyToMessageIds) {
        const canon = canonicalId(rawTargetId);
        const list = repliesByQuestionId.get(canon) ?? [];
        if (!list.includes(msg)) {
          list.push(msg);
          repliesByQuestionId.set(canon, list);
        }
      }
    }

    const classifyOutgoingWait = (
      q: OrcaTeamMessageRecord,
      deliveredReplyIds?: ReadonlySet<string>,
    ): OutgoingPeerWaitState => {
      if (q.channelKind !== 'peer' || !q.expectsReply) return 'none';
      if (
        q.deliveryStatus === 'cancelled'
        || q.deliveryStatus === 'rejected'
        || q.deliveryStatus === 'voided_disconnected'
        || q.deliveryStatus === 'merged'
      ) {
        return 'closed';
      }
      if (q.deliveryStatus === 'uncertain') return 'request_uncertain';
      const replies = (repliesByQuestionId.get(q.id) ?? []).filter(
        (r) => r.senderSessionId === q.recipientSessionId && r.recipientSessionId === q.senderSessionId,
      );
      if (
        replies.some(
          (r) =>
            r.deliveryStatus === 'accepted'
            || r.deliveryStatus === 'delivered'
            || Boolean(deliveredReplyIds && (deliveredReplyIds.has(r.id) || deliveredReplyIds.has(canonicalId(r.id)))),
        )
      ) {
        return 'answered_accepted';
      }
      if (replies.some((r) => r.deliveryStatus === 'queued')) {
        return 'reply_queued';
      }
      if (replies.some((r) => r.deliveryStatus === 'uncertain')) {
        return 'reply_uncertain';
      }
      return 'awaiting_reply';
    };

    const correctionAncestors = (msg: OrcaTeamMessageRecord): Set<string> => {
      const ancestors = new Set<string>();
      let cur: OrcaTeamMessageRecord | undefined = msg;
      const visited = new Set<string>();
      while (cur?.correctsMessageId && !visited.has(cur.correctsMessageId)) {
        const targetId = cur.correctsMessageId;
        visited.add(targetId);
        ancestors.add(targetId);
        ancestors.add(canonicalId(targetId));
        cur = messagesById.get(targetId);
      }
      return ancestors;
    };

    const computePendingReportReviews = (reportIdFilter?: string): OrcaPeerPendingReportReview[] => {
      const leadReports = messages.filter((msg) => msg.channelKind === 'lead_report');
      const validCorrections = messages.filter(
        (msg) =>
          msg.channelKind === 'peer'
          && msg.messageKind === 'correction'
          && Boolean(msg.correctsMessageId)
          && (
            msg.deliveryStatus === 'queued'
            || msg.deliveryStatus === 'accepted'
            || msg.deliveryStatus === 'delivered'
          ),
      );
      const results: OrcaPeerPendingReportReview[] = [];
      for (const report of leadReports) {
        if (reportIdFilter && report.requestId !== reportIdFilter && report.id !== reportIdFilter) {
          continue;
        }
        if (report.adoptedMessageIds.length === 0) continue;
        const adoptedSet = new Set<string>();
        for (const id of report.adoptedMessageIds) {
          adoptedSet.add(id);
          adoptedSet.add(canonicalId(id));
        }
        const supersedingReports = leadReports.filter(
          (candidate) =>
            candidate.id !== report.id
            && candidate.senderSessionId === report.senderSessionId
            && (candidate.correctsMessageId === report.id || candidate.correctsMessageId === report.requestId),
        );
        const matchingCorrections: OrcaTeamMessageRecord[] = [];
        for (const corr of validCorrections) {
          const ancestors = correctionAncestors(corr);
          let affects = false;
          for (const anc of ancestors) {
            if (adoptedSet.has(anc)) {
              affects = true;
              break;
            }
          }
          if (!affects) continue;
          const corrIdx = indexById.get(corr.id) ?? -1;
          const coveredByRevision = supersedingReports.some((rev) => {
            const revIdx = indexById.get(rev.id) ?? -1;
            const afterCorr = rev.createdAt > corr.createdAt || (rev.createdAt === corr.createdAt && revIdx > corrIdx);
            if (!afterCorr) return false;
            if (rev.adoptedMessageIds.length === 0) return true;
            const revAdopted = new Set<string>();
            for (const id of rev.adoptedMessageIds) {
              revAdopted.add(id);
              revAdopted.add(canonicalId(id));
            }
            if (revAdopted.has(corr.id) || revAdopted.has(canonicalId(corr.id))) {
              return true;
            }
            for (const adoptedId of revAdopted) {
              const adoptedRec = messagesById.get(adoptedId);
              if (adoptedRec && correctionAncestors(adoptedRec).has(corr.id)) {
                return true;
              }
            }
            for (const anc of ancestors) {
              if (revAdopted.has(anc)) {
                return false;
              }
            }
            return true;
          });
          if (!coveredByRevision) {
            matchingCorrections.push(corr);
          }
        }
        const latestSuperseding = supersedingReports.at(-1) ?? null;
        results.push({
          report,
          pendingCorrections: matchingCorrections,
          resolvedByReportId: matchingCorrections.length === 0 && latestSuperseding ? latestSuperseding.id : null,
        });
      }
      return results;
    };

    const detectIdleMutualWaitCycles = (
      roster: OrcaPeerTeamRoster | null,
      excludingWorkingSessionId?: string,
    ): Array<{ members: string[]; questions: OrcaTeamMessageRecord[] }> => {
      const activeWorkerSessions = new Set<string>(
        (roster?.workers ?? [])
          .filter((w) => isWorkerActiveStatus(w.status) && !w.isRemote)
          .map((w) => w.sessionId),
      );
      const edgesBySender = new Map<string, OrcaTeamMessageRecord[]>();
      for (const msg of messages) {
        if (msg.channelKind !== 'peer' || !msg.expectsReply) continue;
        if (msg.deliveryStatus !== 'accepted' && msg.deliveryStatus !== 'delivered') continue;
        if (!activeWorkerSessions.has(msg.senderSessionId) || !activeWorkerSessions.has(msg.recipientSessionId)) {
          continue;
        }
        const activeEpoch = activeLinkEpochByPair.get(pairKey(msg.senderSessionId, msg.recipientSessionId));
        if (activeEpoch === undefined || msg.linkEpoch !== activeEpoch) continue;
        if (classifyOutgoingWait(msg) !== 'awaiting_reply') continue;
        const list = edgesBySender.get(msg.senderSessionId) ?? [];
        list.push(msg);
        edgesBySender.set(msg.senderSessionId, list);
      }

      const seenCycles = new Set<string>();
      const cycles: Array<{ members: string[]; questions: OrcaTeamMessageRecord[] }> = [];
      const nodes = [...edgesBySender.keys()].sort();
      for (const start of nodes) {
        const stack: Array<{ node: string; pathNodes: string[]; pathQuestions: OrcaTeamMessageRecord[] }> = [
          { node: start, pathNodes: [start], pathQuestions: [] },
        ];
        while (stack.length > 0) {
          const current = stack.pop()!;
          const outgoing = edgesBySender.get(current.node) ?? [];
          for (const edge of outgoing) {
            const next = edge.recipientSessionId;
            const cycleIdx = current.pathNodes.indexOf(next);
            if (cycleIdx >= 0) {
              const cycleMembers = current.pathNodes.slice(cycleIdx);
              const cycleQuestions = [...current.pathQuestions.slice(cycleIdx), edge];
              const allIdleWithoutWork = cycleMembers.every(
                (sid) =>
                  !isSessionCurrentlyWorking(sid, excludingWorkingSessionId)
                  && !sessionHasActionableQueuedWork(sid),
              );
              if (!allIdleWithoutWork) continue;
              const cycleKey = cycleQuestions.map((q) => q.id).sort().join(',');
              if (seenCycles.has(cycleKey)) continue;
              seenCycles.add(cycleKey);
              cycles.push({
                members: [...cycleMembers].sort(),
                questions: cycleQuestions.sort((a, b) => a.id.localeCompare(b.id)),
              });
            } else if (!current.pathNodes.includes(next)) {
              stack.push({
                node: next,
                pathNodes: [...current.pathNodes, next],
                pathQuestions: [...current.pathQuestions, edge],
              });
            }
          }
        }
      }
      return cycles;
    };

    return {
      activeLinkEpochByPair,
      messagesById,
      canonicalId,
      repliesByQuestionId,
      classifyOutgoingWait,
      computePendingReportReviews,
      detectIdleMutualWaitCycles,
    };
  }

  async function collectDisconnectQueueEvidence(sessionIds: Iterable<string>): Promise<{
    excludeMessageIds: string[];
    confirmedQueuedMessageIds: string[];
  }> {
    const uniqueSessions = [...new Set(sessionIds)].filter((sid) => typeof sid === 'string' && sid.length > 0);
    if (deps.awaitQueuePersistence) {
      for (const sid of uniqueSessions) {
        await deps.awaitQueuePersistence(sid).catch(() => undefined);
      }
    }
    const exclude = new Set<string>([...pendingDeliveryConfirmations.keys(), ...inFlightPeerDispatches]);
    const confirmedQueued = new Set<string>();
    const coordinator = deps.getCoordinator();
    if (coordinator) {
      for (const sid of uniqueSessions) {
        for (const id of coordinator.getInFlightPeerDeliveryClientIds(sid)) {
          exclude.add(id);
        }
        const plain = coordinator.getPlainQueuedPeerDeliveryClientIds(sid);
        if (plain) {
          for (const id of plain) confirmedQueued.add(id);
        }
      }
    }
    for (const id of exclude) confirmedQueued.delete(id);
    return {
      excludeMessageIds: [...exclude],
      confirmedQueuedMessageIds: [...confirmedQueued],
    };
  }

  async function flushPendingDeliveryConfirmations(): Promise<void> {
    if (pendingDeliveryConfirmations.size === 0) return;
    const entries = [...pendingDeliveryConfirmations.values()];
    for (const entry of entries) {
      try {
        const res = await deps.store.finalizeDelivery({
          id: entry.messageId,
          nextStatus: 'accepted',
          allowFromVoidedOrUncertain: true,
          ...(entry.mergedMessageIds?.length ? { mergedMessageIds: entry.mergedMessageIds } : {}),
          now: entry.confirmedAt,
        });
        if (res.ok && pendingDeliveryConfirmations.get(entry.messageId) === entry) {
          pendingDeliveryConfirmations.delete(entry.messageId);
        }
      } catch {
      }
    }
  }

  async function confirmPeerMessageDelivered(params: {
    sessionId: string;
    item: AgentInputQueuedMessage;
    mode: 'turn' | 'steer' | 'reconcile';
  }): Promise<void> {
    if (!isOrcaPeerDeliveryItem(params.item)) return;
    const messageId = peerMessageIdOf(params.item);
    const mergedMessageIds = params.item.mergedDeliveryClientIds?.length
      ? [...params.item.mergedDeliveryClientIds]
      : undefined;
    pendingDeliveryConfirmations.set(messageId, {
      messageId,
      ...(mergedMessageIds ? { mergedMessageIds } : {}),
      confirmedAt: now(),
    });
    await flushPendingDeliveryConfirmations();
  }

  async function markPeerMessageUncertain(params: {
    sessionId: string;
    item: AgentInputQueuedMessage;
    errorCode?: string;
    errorMessage?: string;
  }): Promise<void> {
    if (!isOrcaPeerDeliveryItem(params.item)) return;
    const messageId = peerMessageIdOf(params.item);
    try {
      await deps.store.finalizeDelivery({
        id: messageId,
        nextStatus: 'uncertain',
        errorCode: params.errorCode ?? 'DELIVERY_UNKNOWN',
        errorMessage: params.errorMessage ?? 'Peer steer outcome unknown',
        now: now(),
      });
    } catch {
    }
  }

  async function reconcileUndispatchedPeerMessage(params: {
    sessionId: string;
    item: AgentInputQueuedMessage;
  }): Promise<void> {
    if (!checkEnabled() || !isOrcaPeerDeliveryItem(params.item)) return;
    const candidateIds = new Set<string>([peerMessageIdOf(params.item)]);
    for (const absorbedId of params.item.mergedDeliveryClientIds ?? []) {
      if (absorbedId) candidateIds.add(absorbedId);
    }
    const voidedMessages: OrcaTeamMessageRecord[] = [];
    for (const id of candidateIds) {
      if (pendingDeliveryConfirmations.has(id) || inFlightPeerDispatches.has(id)) continue;
      try {
        const voided = await deps.store.voidIfLinkStale({ messageId: id, now: now() });
        if (voided) voidedMessages.push(voided);
      } catch {
      }
    }
    if (voidedMessages.length > 0) {
      discardFromCoordinator(params.sessionId, params.item.clientId);
      await emitVoidNoticesOnce(voidedMessages);
    }
  }

  async function emitVoidNoticesOnce(records: OrcaTeamMessageRecord[]): Promise<string[]> {
    if (!deps.notifyVoidedMessages && !deps.dispatchHostNotice) return [];
    const candidates = records.filter(
      (rec) =>
        rec.deliveryStatus === 'voided_disconnected'
        && rec.voidNotifiedAt === null
        && !inFlightVoidNoticeIds.has(rec.id)
        && !pendingDeliveryConfirmations.has(rec.id),
    );
    if (candidates.length === 0) return [];
    const candidateIds = [...new Set(candidates.map((rec) => rec.id))];
    for (const id of candidateIds) inFlightVoidNoticeIds.add(id);
    try {
      const fresh = await deps.store.inspectPeerQueueItems({
        messageIds: candidateIds,
        voidStale: false,
        now: now(),
      });
      const verified = fresh
        .map((entry) => entry.message)
        .filter(
          (rec): rec is OrcaTeamMessageRecord =>
            rec !== null
            && rec.deliveryStatus === 'voided_disconnected'
            && rec.voidNotifiedAt === null
            && !pendingDeliveryConfirmations.has(rec.id),
        );
      if (verified.length === 0) return [];

      const deliveredRecords: OrcaTeamMessageRecord[] = [];
      if (deps.dispatchHostNotice) {
        for (const rec of verified) {
          const reasonCode = rec.errorCode ?? 'LINK_DISCONNECTED';
          const reasonMessage = rec.errorMessage ?? 'Peer link was disconnected';
          const rawContent =
            `Peer message ${rec.id} to ${rec.recipientSessionId} was voided (${reasonCode}): ${reasonMessage}`;
          const agentText =
            `[Orca Host Notice (kind: voided_peer_message, message_id: ${rec.id}, recipient: ${rec.recipientSessionId}, reason: ${reasonCode}` +
            `${rec.assignmentId ? `, assignment_id: ${rec.assignmentId}` : ''})]\n` +
            `${rawContent}`;
          const res = await deliverHostNoticeOnce({
            targetSessionId: rec.senderSessionId,
            clientId: `orca-peer-void:${rec.id}`,
            rawContent,
            agentText,
            senderLabel: 'Orca Host',
            context: `peer_void_notice/${rec.id}`,
          });
          if (res.ok) {
            deliveredRecords.push(rec);
          }
        }
      } else {
        deliveredRecords.push(...verified);
      }

      if (deliveredRecords.length === 0) return [];

      if (deps.notifyVoidedMessages) {
        await deps.notifyVoidedMessages(
          deliveredRecords.map((rec) => ({
            teamId: rec.teamId,
            messageId: rec.id,
            senderSessionId: rec.senderSessionId,
            recipientSessionId: rec.recipientSessionId,
            reasonCode: rec.errorCode ?? 'LINK_DISCONNECTED',
            reasonMessage: rec.errorMessage ?? 'Peer link was disconnected',
          })),
        );
      }

      const verifiedIds = deliveredRecords.map((rec) => rec.id);
      await deps.store.markVoidNotified({
        messageIds: verifiedIds,
        now: now(),
      });
      return verifiedIds;
    } catch {
      return [];
    } finally {
      for (const id of candidateIds) inFlightVoidNoticeIds.delete(id);
    }
  }

  async function flushPendingVoidNotices(params?: {
    teamId?: string;
    limit?: number;
  }): Promise<{ notifiedMessageIds: string[] }> {
    if (!checkEnabled() || (!deps.notifyVoidedMessages && !deps.dispatchHostNotice)) {
      return { notifiedMessageIds: [] };
    }
    await flushPendingDeliveryConfirmations();
    const pending = await deps.store.listPendingVoidNotices(params);
    const notifiedMessageIds = await emitVoidNoticesOnce(pending);
    return { notifiedMessageIds };
  }

  async function emitPendingReviewNoticesForTeam(
    teamId: string,
    onlyCorrectionId?: string,
  ): Promise<string[]> {
    if (!deps.dispatchHostNotice) return [];
    const graphData = await deps.store.listTeamPeerGraph({ teamId });
    const graph = analyzeTeamPeerGraph(graphData.links, graphData.messages);
    const reviews = graph.computePendingReportReviews();
    const notifiedKeys: string[] = [];
    for (const review of reviews) {
      for (const corr of review.pendingCorrections) {
        if (onlyCorrectionId && corr.id !== onlyCorrectionId) continue;
        const reviewKey = `${review.report.id}:${corr.id}`;
        const rawContent =
          `Report ${review.report.requestId} needs review: adopted message ${corr.correctsMessageId ?? ''} ` +
          `was corrected by ${corr.id} (${corr.body}).`;
        const leadAgentText =
          `[Orca Host Notice (kind: report_review_needed, report_id: ${review.report.requestId}, ` +
          `report_message_id: ${review.report.id}, correction_id: ${corr.id}, ` +
          `corrects_message_id: ${corr.correctsMessageId ?? ''})]\n${rawContent}`;
        const reporterAgentText =
          `[Orca Host Notice (kind: report_review_needed, report_id: ${review.report.requestId}, ` +
          `report_message_id: ${review.report.id}, correction_id: ${corr.id}, ` +
          `corrects_message_id: ${corr.correctsMessageId ?? ''})]\n` +
          `${rawContent} Please review and submit an updated report correcting ${review.report.id}.`;

        const leadRes = await deliverHostNoticeOnce({
          targetSessionId: review.report.recipientSessionId,
          clientId: `orca-peer-review:${reviewKey}:lead`,
          rawContent,
          agentText: leadAgentText,
          senderLabel: 'Orca Host',
          context: `peer_report_review/${reviewKey}/lead`,
        });
        const reporterRes = await deliverHostNoticeOnce({
          targetSessionId: review.report.senderSessionId,
          clientId: `orca-peer-review:${reviewKey}:reporter`,
          rawContent,
          agentText: reporterAgentText,
          senderLabel: 'Orca Host',
          context: `peer_report_review/${reviewKey}/reporter`,
        });
        if (leadRes.ok || reporterRes.ok) {
          notifiedKeys.push(reviewKey);
        }
      }
    }
    return notifiedKeys;
  }

  function discardFromCoordinator(sessionId: string, clientId: string): void {
    const coordinator = deps.getCoordinator();
    if (!coordinator) return;
    if (coordinator.hasPendingQueueItem(sessionId, clientId)) {
      coordinator.remove(sessionId, clientId);
    }
  }

  async function setTeamLinks(params: {
    teamId: string;
    actor: OrcaTeamLinkDecisionSource;
    changes: Array<{
      memberASessionId: string;
      memberBSessionId: string;
      action: 'connect' | 'disconnect';
    }>;
  }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled' };
    }
    const roster = await deps.resolveTeamById(params.teamId);
    if (!roster || roster.status !== 'active') {
      return { ok: false as const, errorCode: 'TEAM_NOT_ACTIVE', message: 'Orca team is not active' };
    }
    const workerBySession = new Map(roster.workers.map((w) => [w.sessionId, w]));
    for (const change of params.changes) {
      if (change.memberASessionId === change.memberBSessionId) {
        return { ok: false as const, errorCode: 'INVALID_PAIR', message: 'Cannot link a worker to itself' };
      }
      const wA = workerBySession.get(change.memberASessionId);
      const wB = workerBySession.get(change.memberBSessionId);
      if (!wA || !wB || !isWorkerActiveStatus(wA.status) || !isWorkerActiveStatus(wB.status)) {
        return { ok: false as const, errorCode: 'INVALID_MEMBER', message: 'Both endpoints must be active workers in this team' };
      }
      if (change.action === 'connect') {
        if (wA.isRemote || wB.isRemote) {
          return {
            ok: false as const,
            errorCode: 'CROSS_DEVICE_UNSUPPORTED',
            message: 'Cross-device peer collaboration links are not enabled in this phase',
          };
        }
        if (!wA.supportsPeerCollab || !wB.supportsPeerCollab) {
          return {
            ok: false as const,
            errorCode: 'UNSUPPORTED_CAPABILITY',
            message: 'One or more workers do not support peer collaboration',
          };
        }
      }
    }
    await flushPendingDeliveryConfirmations();
    const disconnectedSessions = new Set<string>();
    for (const change of params.changes) {
      if (change.action === 'disconnect') {
        disconnectedSessions.add(change.memberASessionId);
        disconnectedSessions.add(change.memberBSessionId);
      }
    }
    const disconnectEvidence = disconnectedSessions.size > 0
      ? await collectDisconnectQueueEvidence(disconnectedSessions)
      : { excludeMessageIds: [...pendingDeliveryConfirmations.keys(), ...inFlightPeerDispatches], confirmedQueuedMessageIds: [] };
    const res = await deps.store.setLinksBatch({
      teamId: params.teamId,
      actor: params.actor,
      changes: params.changes,
      ...(disconnectEvidence.excludeMessageIds.length > 0
        ? { excludeMessageIds: disconnectEvidence.excludeMessageIds }
        : {}),
      ...(disconnectEvidence.confirmedQueuedMessageIds.length > 0
        ? { confirmedQueuedMessageIds: disconnectEvidence.confirmedQueuedMessageIds }
        : {}),
      now: now(),
    });
    if (!res.ok) {
      return {
        ok: false as const,
        errorCode: res.errorCode,
        message: res.message,
        ...(res.lockedPair ? { lockedPair: res.lockedPair } : {}),
      };
    }
    const voidedMessages = res.voidedMessages ?? [];
    for (const msg of voidedMessages) {
      discardFromCoordinator(msg.recipientSessionId, msg.id);
    }
    await emitVoidNoticesOnce(voidedMessages);
    return {
      ok: true as const,
      links: res.links ?? [],
      voidedMessages,
    };
  }

  async function listTeamLinks(params: {
    teamId: string;
    memberSessionId?: string;
    activeOnly?: boolean;
  }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled', links: [] as [] };
    }
    const links = await deps.store.listLinks(params);
    return { ok: true as const, links };
  }

  async function sendPeerMessage(params: {
    teamId?: string;
    senderSessionId: string;
    recipientSessionId: string;
    requestId: string;
    messageKind?: OrcaPeerMessageKind;
    expectsReply?: boolean;
    replyToMessageId?: string;
    replyToMessageIds?: string[];
    correctsMessageId?: string;
    assignmentId?: string | null;
    body: string;
    delivery?: OrcaTeamMessageDeliveryMode;
  }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled' };
    }
    await flushPendingDeliveryConfirmations();
    const body = params.body.trim();
    if (!body) {
      return { ok: false as const, errorCode: 'EMPTY_MESSAGE', message: 'Peer message body cannot be empty' };
    }
    const [senderCtx, recipientCtx] = await Promise.all([
      deps.resolveTeamContext(params.senderSessionId),
      deps.resolveTeamContext(params.recipientSessionId),
    ]);
    if (
      !senderCtx
      || !recipientCtx
      || senderCtx.role !== 'worker'
      || recipientCtx.role !== 'worker'
      || senderCtx.teamId !== recipientCtx.teamId
      || (params.teamId && senderCtx.teamId !== params.teamId)
    ) {
      return { ok: false as const, errorCode: 'NOT_AUTHORIZED', message: 'Sender and recipient must be active workers in the same team' };
    }
    if (!isWorkerActiveStatus(senderCtx.workerStatus) || !isWorkerActiveStatus(recipientCtx.workerStatus)) {
      return { ok: false as const, errorCode: 'MEMBER_INACTIVE', message: 'Sender or recipient worker is inactive' };
    }
    if (senderCtx.isRemote || recipientCtx.isRemote) {
      return { ok: false as const, errorCode: 'CROSS_DEVICE_UNSUPPORTED', message: 'Cross-device peer messaging is unsupported' };
    }
    if (senderCtx.supportsPeerCollab === false || recipientCtx.supportsPeerCollab === false) {
      return { ok: false as const, errorCode: 'UNSUPPORTED_CAPABILITY', message: 'Peer runtime does not support peer collaboration' };
    }

    const replyToMessageIds = normalizeReplyIds(params.replyToMessageId, params.replyToMessageIds);
    const messageKind: OrcaPeerMessageKind =
      params.messageKind
      ?? (params.correctsMessageId
        ? 'correction'
        : replyToMessageIds.length > 0
          ? 'reply'
          : 'request');
    const expectsReply =
      params.expectsReply
      ?? (messageKind === 'request');
    const delivery: OrcaTeamMessageDeliveryMode = params.delivery ?? 'queue';

    const reserved = await deps.store.reservePeerMessage({
      teamId: senderCtx.teamId,
      senderSessionId: params.senderSessionId,
      recipientSessionId: params.recipientSessionId,
      requestId: params.requestId,
      messageKind,
      expectsReply,
      ...(replyToMessageIds.length ? { replyToMessageIds } : {}),
      ...(params.correctsMessageId ? { correctsMessageId: params.correctsMessageId } : {}),
      ...(params.assignmentId !== undefined ? { assignmentId: params.assignmentId } : {}),
      body,
      deliveryMode: delivery,
      now: now(),
    });
    if (!reserved.ok) {
      return {
        ok: false as const,
        errorCode: reserved.errorCode,
        message: reserved.message,
        ...(reserved.existingMessage ? { existingMessage: reserved.existingMessage } : {}),
      };
    }
    const reservedMsg = reserved.message!;
    const effectiveMsg = reserved.effectiveMessage ?? reservedMsg;
    const terminalNonSuccessResult = (
      effective: OrcaTeamMessageRecord,
      deduplicated: boolean,
    ) => {
      if (
        effective.deliveryStatus !== 'rejected'
        && effective.deliveryStatus !== 'uncertain'
        && effective.deliveryStatus !== 'voided_disconnected'
        && effective.deliveryStatus !== 'cancelled'
      ) {
        return null;
      }
      const fallbackCode =
        effective.deliveryStatus === 'uncertain'
          ? 'DELIVERY_UNKNOWN'
          : effective.deliveryStatus === 'voided_disconnected'
            ? 'LINK_DISCONNECTED'
            : effective.deliveryStatus === 'cancelled'
              ? 'CANCELLED'
              : 'DELIVERY_REJECTED';
      const fallbackMessage =
        effective.deliveryStatus === 'voided_disconnected'
          ? 'Original peer message was voided after disconnect'
          : effective.deliveryStatus === 'cancelled'
            ? 'Original peer message was cancelled'
            : 'Original peer delivery did not succeed';
      return {
        ok: false as const,
        deduplicated,
        errorCode: effective.errorCode ?? fallbackCode,
        message: effective.errorMessage ?? fallbackMessage,
        record: effective,
        effectiveMessage: effective,
        existingMessage: reservedMsg,
      };
    };
    if (reserved.deduplicated) {
      const nonSuccess = terminalNonSuccessResult(effectiveMsg, true);
      if (nonSuccess) return nonSuccess;
      return {
        ok: true as const,
        deduplicated: true,
        message: reservedMsg,
        effectiveMessage: effectiveMsg,
      };
    }

    inFlightPeerDispatches.add(reservedMsg.id);
    let dispatchResult: Awaited<ReturnType<OrcaPeerCollabHubDeps['dispatchPeerMessage']>>;
    try {
      dispatchResult = await deps.dispatchPeerMessage({
        targetSessionId: params.recipientSessionId,
        senderSessionId: params.senderSessionId,
        senderWorkerId: senderCtx.workerId,
        senderLabel: senderCtx.workerLabel ?? params.senderSessionId,
        messageId: reservedMsg.id,
        linkEpoch: reservedMsg.linkEpoch!,
        messageKind,
        expectsReply,
        ...(replyToMessageIds.length ? { replyToMessageIds } : {}),
        ...(params.correctsMessageId ? { correctsMessageId: params.correctsMessageId } : {}),
        ...(params.assignmentId !== undefined ? { assignmentId: params.assignmentId } : {}),
        body,
        delivery,
      });
    } finally {
      inFlightPeerDispatches.delete(reservedMsg.id);
    }

    if (dispatchResult.ok) {
      const nextStatus =
        dispatchResult.mode === 'steered' || dispatchResult.mode === 'dispatched'
          ? 'accepted'
          : dispatchResult.steerFallbackReason === 'STEER_UNCERTAIN'
            ? 'uncertain'
            : 'queued';
      const confirmedAt = now();
      let pendingConfirmEntry: { messageId: string; confirmedAt: number } | undefined;
      if (nextStatus === 'accepted') {
        pendingConfirmEntry = { messageId: reservedMsg.id, confirmedAt };
        pendingDeliveryConfirmations.set(reservedMsg.id, pendingConfirmEntry);
      }
      let finalMsg = reservedMsg;
      try {
        const finalized = await deps.store.finalizeDelivery({
          id: reservedMsg.id,
          nextStatus,
          ...(nextStatus === 'accepted' ? { allowFromVoidedOrUncertain: true } : {}),
          ...(nextStatus === 'uncertain' ? { errorCode: 'DELIVERY_UNKNOWN', errorMessage: 'Peer steer outcome unknown' } : {}),
          now: confirmedAt,
        });
        if (finalized.ok && finalized.message) {
          finalMsg = finalized.message;
        }
        if (
          pendingConfirmEntry
          && finalized.ok
          && pendingDeliveryConfirmations.get(reservedMsg.id) === pendingConfirmEntry
        ) {
          pendingDeliveryConfirmations.delete(reservedMsg.id);
        }
      } catch (err) {
        if (nextStatus !== 'accepted') throw err;
        finalMsg = { ...reservedMsg, deliveryStatus: 'accepted', updatedAt: confirmedAt };
      }
      if (nextStatus === 'queued' && finalMsg.deliveryStatus === 'queued') {
        const staleVoided = await deps.store.voidIfLinkStale({
          messageId: reservedMsg.id,
          now: now(),
        }).catch(() => null);
        if (staleVoided) {
          discardFromCoordinator(params.recipientSessionId, reservedMsg.id);
          await emitVoidNoticesOnce([staleVoided]);
          return {
            ok: false as const,
            errorCode: staleVoided.errorCode ?? 'LINK_DISCONNECTED',
            message: staleVoided.errorMessage ?? 'Peer link was disconnected',
            record: staleVoided,
            effectiveMessage: staleVoided,
            existingMessage: reservedMsg,
          };
        }
      }
      const nonSuccessFinal = terminalNonSuccessResult(finalMsg, false);
      if (nonSuccessFinal) return nonSuccessFinal;
      if (nextStatus === 'uncertain') {
        return {
          ok: false as const,
          errorCode: 'DELIVERY_UNKNOWN',
          message: 'Peer steer outcome unknown',
          record: finalMsg,
          effectiveMessage: finalMsg,
          existingMessage: reservedMsg,
        };
      }
      if (
        messageKind === 'correction'
        && params.correctsMessageId
        && (finalMsg.deliveryStatus === 'accepted' || finalMsg.deliveryStatus === 'queued')
      ) {
        await emitPendingReviewNoticesForTeam(senderCtx.teamId, finalMsg.id).catch(() => undefined);
      }
      return {
        ok: true as const,
        deduplicated: false,
        message: finalMsg,
        effectiveMessage: finalMsg,
        dispatchMode: dispatchResult.mode,
        ...(dispatchResult.steerFallbackReason ? { steerFallbackReason: dispatchResult.steerFallbackReason } : {}),
      };
    }

    const outcomeCode =
      'code' in dispatchResult.dispatchOutcome
        ? dispatchResult.dispatchOutcome.code
        : dispatchResult.dispatchOutcome.reason;
    const isUncertain =
      dispatchResult.steerFallbackReason === 'STEER_UNCERTAIN'
      || outcomeCode === 'DELIVERY_UNKNOWN';
    const finalized = await deps.store.finalizeDelivery({
      id: reservedMsg.id,
      nextStatus: isUncertain ? 'uncertain' : 'rejected',
      errorCode: outcomeCode,
      errorMessage: dispatchResult.dispatchOutcome.message,
      now: now(),
    });
    const finalMsg = finalized.ok && finalized.message ? finalized.message : reservedMsg;
    return {
      ok: false as const,
      errorCode: isUncertain ? 'DELIVERY_UNKNOWN' : outcomeCode,
      message: dispatchResult.dispatchOutcome.message,
      record: finalMsg,
    };
  }

  async function recordLeadReportAdoption(params: {
    teamId: string;
    reporterSessionId: string;
    leadSessionId: string;
    reportId: string;
    adoptedMessageIds: string[];
    correctsMessageId?: string;
    summary?: string;
  }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled' };
    }
    const res = await deps.store.recordLeadReportAdoption({
      teamId: params.teamId,
      reporterSessionId: params.reporterSessionId,
      leadSessionId: params.leadSessionId,
      reportId: params.reportId,
      adoptedMessageIds: params.adoptedMessageIds,
      ...(params.correctsMessageId ? { correctsMessageId: params.correctsMessageId } : {}),
      ...(params.summary !== undefined ? { summary: params.summary } : {}),
      now: now(),
    });
    if (!res.ok) {
      return {
        ok: false as const,
        errorCode: res.errorCode,
        message: res.message,
        ...(res.existingMessage ? { existingMessage: res.existingMessage } : {}),
      };
    }
    return {
      ok: true as const,
      deduplicated: Boolean(res.deduplicated),
      message: res.message!,
    };
  }

  async function getLeadReportAdoption(params: { teamId: string; reportId: string }) {
    if (!checkEnabled()) {
      return {
        ok: false,
        errorCode: 'PEER_COLLAB_DISABLED',
        report: null,
        adoptedMessages: [],
        correctionsByAdoptedId: {},
      };
    }
    const res = await deps.store.getLeadReportByReportId(params);
    return { ok: true, ...res };
  }

  async function getPeerQueueStatus(params: { callerSessionId: string; targetSessionId: string }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled' };
    }
    const [callerCtx, targetCtx] = await Promise.all([
      deps.resolveTeamContext(params.callerSessionId),
      deps.resolveTeamContext(params.targetSessionId),
    ]);
    if (!callerCtx || !targetCtx || callerCtx.teamId !== targetCtx.teamId || targetCtx.role !== 'worker') {
      return { ok: false as const, errorCode: 'NOT_AUTHORIZED', message: 'Caller cannot inspect target worker queue status' };
    }
    if (callerCtx.role === 'worker' && params.callerSessionId !== params.targetSessionId) {
      const link = await deps.store.getLink({
        teamId: callerCtx.teamId,
        memberASessionId: params.callerSessionId,
        memberBSessionId: params.targetSessionId,
      });
      if (!link || link.status !== 'active') {
        return { ok: false as const, errorCode: 'LINK_NOT_ACTIVE', message: 'Active peer link required to inspect queue status' };
      }
    }

    const coordinator = deps.getCoordinator();
    if (!coordinator) {
      return { ok: false as const, errorCode: 'HOST_NOT_READY', message: 'Input coordinator is unavailable' };
    }
    await flushPendingDeliveryConfirmations();
    await coordinator.ensureQueueRestored(params.targetSessionId).catch(() => undefined);
    const snapshot = coordinator.getQueueControlSnapshot(params.targetSessionId);
    const inspection = coordinator.getQueueInspection(params.targetSessionId);
    const consumingIds = new Set(inspection.filter((e) => e.consuming).map((e) => e.queuedMessageId));
    const peerItems = snapshot.pendingQueue.filter(isOrcaPeerDeliveryItem);
    const regularPeerIds = peerItems.filter((item) => !isUncertainPeerSteerItem(item)).map(peerMessageIdOf);
    const uncertainPeerIds = peerItems.filter(isUncertainPeerSteerItem).map(peerMessageIdOf);

    const inspectedMap = new Map<
      string,
      { state: 'actionable' | 'voided' | 'settled' | 'uncertain' | 'missing'; message: OrcaTeamMessageRecord | null }
    >();
    if (regularPeerIds.length > 0 || uncertainPeerIds.length > 0) {
      try {
        const voidedToNotify: OrcaTeamMessageRecord[] = [];
        if (regularPeerIds.length > 0) {
          const inspected = await deps.store.inspectPeerQueueItems({
            messageIds: regularPeerIds,
            voidStale: true,
            now: now(),
          });
          for (const entry of inspected) {
            inspectedMap.set(entry.id, { state: entry.state, message: entry.message });
            if (entry.state === 'voided') {
              discardFromCoordinator(params.targetSessionId, entry.id);
              if (entry.message) voidedToNotify.push(entry.message);
            }
          }
        }
        if (uncertainPeerIds.length > 0) {
          const uncertainInspected = await deps.store.inspectPeerQueueItems({
            messageIds: uncertainPeerIds,
            voidStale: false,
            now: now(),
          });
          for (const entry of uncertainInspected) {
            inspectedMap.set(entry.id, {
              state: entry.state === 'missing' ? 'uncertain' : entry.state === 'voided' ? 'uncertain' : entry.state,
              message: entry.message,
            });
          }
        }
        await emitVoidNoticesOnce(voidedToNotify);
      } catch {
        return {
          ok: false as const,
          errorCode: 'STORAGE_UNAVAILABLE',
          message: 'Peer message storage temporarily unavailable; queued items preserved',
        };
      }
    }

    let totalQueuedCount = 0;
    let ownQueuedCount = 0;
    const ownMessages: OrcaPeerOwnQueuedMessageView[] = [];
    for (const item of snapshot.pendingQueue) {
      const isPeer = isOrcaPeerDeliveryItem(item);
      const msgId = peerMessageIdOf(item);
      const inspected = isPeer ? inspectedMap.get(msgId) : undefined;
      if (isPeer && inspected && inspected.state !== 'actionable' && inspected.state !== 'uncertain') {
        continue;
      }
      totalQueuedCount += 1;
      const isOwn = isPeer && item.origin?.kind === 'orca' && item.origin.senderSessionId === params.callerSessionId;
      if (isOwn) {
        ownQueuedCount += 1;
        const consuming = consumingIds.has(item.clientId);
        const uncertain = isUncertainPeerSteerItem(item);
        const record = inspected?.message;
        const isSpecial =
          item.orcaPeerDelivery?.messageKind === 'reply'
          || item.orcaPeerDelivery?.messageKind === 'correction'
          || Boolean(item.orcaPeerDelivery?.replyToMessageId)
          || Boolean(item.orcaPeerDelivery?.replyToMessageIds?.length)
          || Boolean(item.orcaPeerDelivery?.correctsMessageId)
          || Boolean(item.orcaPeerDelivery?.assignmentId);
        ownMessages.push({
          messageId: msgId,
          requestId: record?.requestId ?? '',
          position: totalQueuedCount,
          status: record?.deliveryStatus ?? (uncertain ? 'uncertain' : 'queued'),
          revision: record?.revision ?? item.orcaPeerDelivery?.teamMessageRevision ?? 1,
          body: record?.body ?? peerRawBodyOf(item),
          editable: !consuming && !uncertain && !item.held,
          cancellable: !consuming && !uncertain && !item.held,
          mergeable: !consuming && !uncertain && !item.held && !isSpecial,
          consuming,
          uncertain,
        });
      }
    }

    return {
      ok: true as const,
      targetSessionId: params.targetSessionId,
      totalQueuedCount,
      ownQueuedCount,
      otherQueuedCount: totalQueuedCount - ownQueuedCount,
      ownMessages,
    };
  }

  async function editPeerQueuedMessage(params: {
    callerSessionId: string;
    targetSessionId: string;
    messageId: string;
    body: string;
    expectedRevision?: number;
  }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled' };
    }
    await flushPendingDeliveryConfirmations();
    const callerCtx = await deps.resolveTeamContext(params.callerSessionId);
    const targetCtx = await deps.resolveTeamContext(params.targetSessionId);
    if (!callerCtx || !targetCtx || callerCtx.teamId !== targetCtx.teamId) {
      return { ok: false as const, errorCode: 'NOT_AUTHORIZED', message: 'Caller is not in target team' };
    }
    const coordinator = deps.getCoordinator();
    if (!coordinator) {
      return { ok: false as const, errorCode: 'HOST_NOT_READY', message: 'Input coordinator is unavailable' };
    }
    await coordinator.ensureQueueRestored(params.targetSessionId).catch(() => undefined);
    const editLockId = `peer_edit_${randomUUID().replace(/-/g, '')}`;
    try {
      coordinator.setEditLock(params.targetSessionId, params.messageId, true, { editLockId });
    } catch {
      const existing = await deps.store.getMessageById({
        teamId: callerCtx.teamId,
        messageId: params.messageId,
        callerSessionId: params.callerSessionId,
        callerRole: callerCtx.role,
      });
      const rec = existing.ok ? (existing.message ?? undefined) : undefined;
      const code =
        rec?.deliveryStatus === 'accepted' || rec?.deliveryStatus === 'delivered'
          ? 'ALREADY_DELIVERED'
          : rec?.deliveryStatus === 'uncertain'
            ? 'UNCERTAIN_LOCKED'
            : 'NOT_QUEUED';
      return { ok: false as const, errorCode: code, message: 'Queued peer message is no longer editable', ...(rec ? { record: rec } : {}) };
    }
    try {
      const res = await deps.store.editMessage({
        teamId: callerCtx.teamId,
        messageId: params.messageId,
        callerSessionId: params.callerSessionId,
        body: params.body,
        ...(params.expectedRevision !== undefined ? { expectedRevision: params.expectedRevision } : {}),
        now: now(),
      });
      if (!res.ok) {
        return {
          ok: false as const,
          errorCode: res.errorCode,
          message: res.message,
          ...(res.record ? { record: res.record } : {}),
        };
      }
      const updated = res.message!;
      coordinator.updatePeerQueuedMessageText(params.targetSessionId, params.messageId, updated.body, updated.revision);
      await coordinator.awaitLatestSnapshotPersistence(params.targetSessionId);
      await deps.awaitQueuePersistence?.(params.targetSessionId);
      return { ok: true as const, message: updated };
    } finally {
      try {
        coordinator.setEditLock(params.targetSessionId, params.messageId, false, { editLockId });
      } catch {}
    }
  }

  async function cancelPeerQueuedMessage(params: {
    callerSessionId: string;
    targetSessionId: string;
    messageId: string;
  }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled' };
    }
    await flushPendingDeliveryConfirmations();
    const callerCtx = await deps.resolveTeamContext(params.callerSessionId);
    const targetCtx = await deps.resolveTeamContext(params.targetSessionId);
    if (!callerCtx || !targetCtx || callerCtx.teamId !== targetCtx.teamId) {
      return { ok: false as const, errorCode: 'NOT_AUTHORIZED', message: 'Caller is not in target team' };
    }
    const coordinator = deps.getCoordinator();
    if (!coordinator) {
      return { ok: false as const, errorCode: 'HOST_NOT_READY', message: 'Input coordinator is unavailable' };
    }
    await coordinator.ensureQueueRestored(params.targetSessionId).catch(() => undefined);
    const editLockId = `peer_cancel_${randomUUID().replace(/-/g, '')}`;
    try {
      coordinator.setEditLock(params.targetSessionId, params.messageId, true, { editLockId });
    } catch {
      const existing = await deps.store.getMessageById({
        teamId: callerCtx.teamId,
        messageId: params.messageId,
        callerSessionId: params.callerSessionId,
        callerRole: callerCtx.role,
      });
      const rec = existing.ok ? (existing.message ?? undefined) : undefined;
      const code =
        rec?.deliveryStatus === 'accepted' || rec?.deliveryStatus === 'delivered'
          ? 'ALREADY_DELIVERED'
          : rec?.deliveryStatus === 'uncertain'
            ? 'UNCERTAIN_LOCKED'
            : 'NOT_QUEUED';
      return { ok: false as const, errorCode: code, message: 'Queued peer message is no longer cancellable', ...(rec ? { record: rec } : {}) };
    }
    try {
      const res = await deps.store.cancelMessage({
        teamId: callerCtx.teamId,
        messageId: params.messageId,
        callerSessionId: params.callerSessionId,
        now: now(),
      });
      if (!res.ok) {
        return {
          ok: false as const,
          errorCode: res.errorCode,
          message: res.message,
          ...(res.record ? { record: res.record } : {}),
        };
      }
      coordinator.remove(params.targetSessionId, params.messageId);
      await coordinator.awaitLatestSnapshotPersistence(params.targetSessionId);
      await deps.awaitQueuePersistence?.(params.targetSessionId);
      return { ok: true as const, message: res.message! };
    } finally {
      try {
        coordinator.setEditLock(params.targetSessionId, params.messageId, false, { editLockId });
      } catch {}
    }
  }

  async function mergePeerQueuedMessages(params: {
    callerSessionId: string;
    targetSessionId: string;
    messageIds: string[];
    mergedBody: string;
  }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled' };
    }
    await flushPendingDeliveryConfirmations();
    const callerCtx = await deps.resolveTeamContext(params.callerSessionId);
    const targetCtx = await deps.resolveTeamContext(params.targetSessionId);
    if (!callerCtx || !targetCtx || callerCtx.teamId !== targetCtx.teamId) {
      return { ok: false as const, errorCode: 'NOT_AUTHORIZED', message: 'Caller is not in target team' };
    }
    const link = await deps.store.getLink({
      teamId: callerCtx.teamId,
      memberASessionId: params.callerSessionId,
      memberBSessionId: params.targetSessionId,
    });
    if (!link || link.status !== 'active') {
      return { ok: false as const, errorCode: 'LINK_DISCONNECTED', message: 'Peer link is not active' };
    }
    const coordinator = deps.getCoordinator();
    if (!coordinator) {
      return { ok: false as const, errorCode: 'HOST_NOT_READY', message: 'Input coordinator is unavailable' };
    }
    await coordinator.ensureQueueRestored(params.targetSessionId).catch(() => undefined);
    const lockId = `peer_merge_${randomUUID().replace(/-/g, '')}`;
    const merged = coordinator.mergePeerQueuedMessages(params.targetSessionId, {
      callerSessionId: params.callerSessionId,
      clientIds: params.messageIds,
      message: params.mergedBody,
      expectedLinkEpoch: link.linkEpoch,
      lockSurvivorEditLockId: lockId,
    });
    if (!merged.ok) {
      return { ok: false as const, errorCode: merged.reason, message: `Peer merge rejected: ${merged.reason}` };
    }
    try {
      await coordinator.awaitLatestSnapshotPersistence(params.targetSessionId);
      await deps.awaitQueuePersistence?.(params.targetSessionId);
    } catch {
      merged.rollback?.();
      return {
        ok: false as const,
        errorCode: 'SNAPSHOT_PERSIST_FAILED',
        message: 'Failed to persist merged queue snapshot; original queued messages preserved',
      };
    }

    let dbMerged: Awaited<ReturnType<OrcaPeerCollabStore['mergeMessages']>>;
    try {
      dbMerged = await deps.store.mergeMessages({
        teamId: callerCtx.teamId,
        survivorMessageId: merged.survivorClientId,
        absorbedMessageIds: merged.mergedClientIds,
        callerSessionId: params.callerSessionId,
        mergedBody: params.mergedBody,
        now: now(),
      });
    } catch {
      try {
        coordinator.setEditLock(params.targetSessionId, merged.survivorClientId, false, { editLockId: lockId });
      } catch {}
      return {
        ok: false as const,
        errorCode: 'MERGE_PERSIST_FAILED',
        message: 'Failed to record merge destination in message center',
      };
    }
    if (!dbMerged.ok) {
      try {
        coordinator.setEditLock(params.targetSessionId, merged.survivorClientId, false, { editLockId: lockId });
      } catch {}
      return {
        ok: false as const,
        errorCode: dbMerged.errorCode,
        message: dbMerged.message,
      };
    }
    coordinator.updatePeerQueuedMessageText(
      params.targetSessionId,
      dbMerged.survivor!.id,
      dbMerged.survivor!.body,
      dbMerged.survivor!.revision,
    );
    await deps.awaitQueuePersistence?.(params.targetSessionId).catch(() => undefined);
    try {
      coordinator.setEditLock(params.targetSessionId, merged.survivorClientId, false, { editLockId: lockId });
    } catch {}
    return {
      ok: true as const,
      survivor: dbMerged.survivor!,
      absorbed: dbMerged.absorbed ?? [],
    };
  }

  async function verifyRestoredPeerQueueItems(
    _sessionId: string,
    items: readonly AgentInputQueuedMessage[],
  ) {
    const verdicts = new Map<
      string,
      { action: 'allow'; updatedText?: string } | { action: 'discard'; reason: string } | { action: 'keep' }
    >();
    const peerItems = items.filter(isOrcaPeerDeliveryItem);
    if (peerItems.length === 0) return verdicts;
    if (!checkEnabled()) {
      for (const item of peerItems) {
        if (isUncertainPeerSteerItem(item)) {
          verdicts.set(item.clientId, { action: 'keep' });
        } else {
          verdicts.set(item.clientId, { action: 'discard', reason: 'PEER_COLLAB_DISABLED' });
        }
      }
      return verdicts;
    }

    const regularItems: AgentInputQueuedMessage[] = [];
    for (const item of peerItems) {
      if (isUncertainPeerSteerItem(item)) {
        verdicts.set(item.clientId, { action: 'keep' });
      } else {
        regularItems.push(item);
      }
    }
    if (regularItems.length === 0) return verdicts;

    try {
      await flushPendingDeliveryConfirmations();
      for (const item of regularItems) {
        if (item.mergedDeliveryClientIds?.length && item.origin?.kind === 'orca' && item.origin.senderSessionId) {
          const senderCtx = await deps.resolveTeamContext(item.origin.senderSessionId);
          if (senderCtx) {
            await deps.store.mergeMessages({
              teamId: senderCtx.teamId,
              survivorMessageId: peerMessageIdOf(item),
              absorbedMessageIds: [...item.mergedDeliveryClientIds],
              callerSessionId: item.origin.senderSessionId,
              mergedBody: peerRawBodyOf(item),
              allowAlreadyMerged: true,
              now: now(),
            });
          }
        }
      }
      const inspected = await deps.store.inspectPeerQueueItems({
        messageIds: regularItems.map(peerMessageIdOf),
        voidStale: true,
        now: now(),
      });
      const byId = new Map(inspected.map((entry) => [entry.id, entry]));
      const voidedToNotify: OrcaTeamMessageRecord[] = [];
      for (const item of regularItems) {
        const entry = byId.get(peerMessageIdOf(item));
        if (!entry) {
          verdicts.set(item.clientId, { action: 'discard', reason: 'NOT_FOUND' });
          continue;
        }
        if (entry.state === 'actionable') {
          verdicts.set(item.clientId, {
            action: 'allow',
            ...(entry.message ? { updatedText: entry.message.body } : {}),
          });
        } else if (entry.state === 'uncertain') {
          verdicts.set(item.clientId, { action: 'keep' });
        } else if (entry.state === 'voided') {
          if (entry.message) voidedToNotify.push(entry.message);
          verdicts.set(item.clientId, { action: 'discard', reason: 'LINK_DISCONNECTED' });
        } else {
          verdicts.set(item.clientId, { action: 'discard', reason: 'ALREADY_SETTLED' });
        }
      }
      await emitVoidNoticesOnce(voidedToNotify);
      return verdicts;
    } catch {
      for (const item of regularItems) {
        verdicts.set(item.clientId, { action: 'keep' });
      }
      return verdicts;
    }
  }

  async function validatePeerDequeue(
    _sessionId: string,
    item: AgentInputQueuedMessage,
    _mode: 'turn' | 'steer',
  ): Promise<{ action: 'allow'; updatedText?: string } | { action: 'discard'; reason: string } | { action: 'defer'; reason: string }> {
    if (!isOrcaPeerDeliveryItem(item)) return { action: 'allow' };
    if (!checkEnabled()) {
      return { action: 'discard', reason: 'PEER_COLLAB_DISABLED' };
    }
    const messageId = peerMessageIdOf(item);
    try {
      await flushPendingDeliveryConfirmations();
      const hasMerged = Boolean(item.mergedDeliveryClientIds?.length);
      const res = await deps.store.claimForDequeue({
        messageId,
        ...(hasMerged ? { mergedMessageIds: [...item.mergedDeliveryClientIds!], mergedBody: peerRawBodyOf(item) } : {}),
        ...(item.orcaPeerDelivery?.linkEpoch !== undefined ? { expectedLinkEpoch: item.orcaPeerDelivery.linkEpoch } : {}),
        markAccepted: false,
        now: now(),
      });
      if (res.ok) {
        return {
          action: 'allow',
          ...(res.message ? { updatedText: res.message.body } : {}),
        };
      }
      if (res.record && res.record.deliveryStatus === 'voided_disconnected') {
        await emitVoidNoticesOnce([res.record]).catch(() => undefined);
      }
      return { action: 'discard', reason: res.errorCode };
    } catch {
      return { action: 'defer', reason: 'STORAGE_UNAVAILABLE' };
    }
  }

  async function handleWorkerArchivedOrRemoved(params: {
    teamId?: string;
    workerSessionId: string;
    reasonCode?: string;
    reasonMessage?: string;
  }) {
    if (!checkEnabled()) return { voidedMessages: [] };
    await flushPendingDeliveryConfirmations();
    const teamId = params.teamId ?? (await deps.resolveTeamContext(params.workerSessionId))?.teamId;
    if (!teamId) return { voidedMessages: [] };
    const roster = await deps.resolveTeamById(teamId).catch(() => null);
    const affectedSessions = new Set<string>([params.workerSessionId]);
    if (roster) {
      for (const worker of roster.workers) affectedSessions.add(worker.sessionId);
    }
    const evidence = await collectDisconnectQueueEvidence(affectedSessions);
    const voidedMessages = await deps.store.voidPendingForMember({
      teamId,
      memberSessionId: params.workerSessionId,
      reasonCode: params.reasonCode ?? 'MEMBER_ARCHIVED',
      reasonMessage: params.reasonMessage ?? 'Peer worker was archived or removed',
      ...(evidence.excludeMessageIds.length > 0 ? { excludeMessageIds: evidence.excludeMessageIds } : {}),
      ...(evidence.confirmedQueuedMessageIds.length > 0
        ? { confirmedQueuedMessageIds: evidence.confirmedQueuedMessageIds }
        : {}),
      now: now(),
    });
    for (const msg of voidedMessages) {
      discardFromCoordinator(msg.recipientSessionId, msg.id);
    }
    await emitVoidNoticesOnce(voidedMessages);
    if (deps.dispatchHostNotice) {
      const graphData = await deps.store.listTeamPeerGraph({ teamId }).catch(() => null);
      if (graphData) {
        const graph = analyzeTeamPeerGraph(graphData.links, graphData.messages);
        for (const msg of graphData.messages) {
          if (
            msg.channelKind !== 'peer'
            || !msg.expectsReply
            || msg.recipientSessionId !== params.workerSessionId
            || (msg.deliveryStatus !== 'accepted' && msg.deliveryStatus !== 'delivered')
          ) {
            continue;
          }
          if (graph.classifyOutgoingWait(msg) !== 'awaiting_reply') continue;
          const rawContent =
            `Peer worker ${params.workerSessionId} was archived before replying to ${msg.id}.`;
          const agentText =
            `[Orca Host Notice (kind: peer_archived_unanswered, message_id: ${msg.id}, recipient: ${params.workerSessionId}` +
            `${msg.assignmentId ? `, assignment_id: ${msg.assignmentId}` : ''})]\n${rawContent}`;
          await deliverHostNoticeOnce({
            targetSessionId: msg.senderSessionId,
            clientId: `orca-peer-archived:${msg.id}`,
            rawContent,
            agentText,
            senderLabel: 'Orca Host',
            context: `peer_archived_unanswered/${msg.id}`,
          }).catch(() => undefined);
        }
      }
    }
    return { voidedMessages };
  }

  async function listPendingReportReviews(params: {
    teamId: string;
    reportId?: string;
  }): Promise<{ ok: boolean; errorCode?: string; reviews: OrcaPeerPendingReportReview[] }> {
    if (!checkEnabled()) {
      return { ok: false, errorCode: 'PEER_COLLAB_DISABLED', reviews: [] };
    }
    await flushPendingDeliveryConfirmations();
    const graphData = await deps.store.listTeamPeerGraph({ teamId: params.teamId });
    const graph = analyzeTeamPeerGraph(graphData.links, graphData.messages);
    return {
      ok: true,
      reviews: graph.computePendingReportReviews(params.reportId),
    };
  }

  async function flushPendingReviewNotices(params?: {
    teamId?: string;
  }): Promise<{ notifiedReviewKeys: string[] }> {
    if (!checkEnabled() || !deps.dispatchHostNotice) {
      return { notifiedReviewKeys: [] };
    }
    await flushPendingDeliveryConfirmations();
    const teamIds = params?.teamId
      ? [params.teamId]
      : await deps.store.listActivePeerCollabTeams();
    const notifiedReviewKeys: string[] = [];
    for (const teamId of teamIds) {
      const keys = await emitPendingReviewNoticesForTeam(teamId).catch(() => []);
      notifiedReviewKeys.push(...keys);
    }
    return { notifiedReviewKeys };
  }

  async function emitMutualWaitNotices(
    roster: OrcaPeerTeamRoster,
    cycles: Array<{ members: string[]; questions: OrcaTeamMessageRecord[] }>,
  ): Promise<string[]> {
    if (!deps.dispatchHostNotice || cycles.length === 0) return [];
    const notifiedKeys: string[] = [];
    for (const cycle of cycles) {
      const qIds = cycle.questions.map((q) => q.id).sort();
      const cycleKey = qIds.join(',');
      const rawContent =
        `Mutual wait detected with no runnable follow-up between ${cycle.members.join(' <-> ')} on messages [${cycleKey}].`;
      const leadAgentText =
        `[Orca Host Notice (kind: peer_mutual_wait, message_ids: ${cycleKey}, members: ${cycle.members.join(',')})]\n${rawContent}`;
      const leadRes = await deliverHostNoticeOnce({
        targetSessionId: roster.leadSessionId,
        clientId: `orca-peer-mutual:${cycleKey}:lead`,
        rawContent,
        agentText: leadAgentText,
        senderLabel: 'Orca Host',
        context: `peer_mutual_wait/${cycleKey}/lead`,
      });
      let anyDelivered = leadRes.ok;
      for (const memberSid of cycle.members) {
        const memberAgentText =
          `[Orca Host Notice (kind: peer_mutual_wait, message_ids: ${cycleKey}, members: ${cycle.members.join(',')})]\n` +
          `${rawContent} Decide how to proceed or escalate to Lead.`;
        const memberRes = await deliverHostNoticeOnce({
          targetSessionId: memberSid,
          clientId: `orca-peer-mutual:${cycleKey}:${memberSid}`,
          rawContent,
          agentText: memberAgentText,
          senderLabel: 'Orca Host',
          context: `peer_mutual_wait/${cycleKey}/${memberSid}`,
        });
        if (memberRes.ok) anyDelivered = true;
      }
      if (anyDelivered) notifiedKeys.push(cycleKey);
    }
    return notifiedKeys;
  }

  async function evaluateWorkerTurnPeerState(params: {
    sessionId: string;
    deliveredTurn?: ActiveTurnDeliveredSnapshot | null;
    finalText: string;
    status: 'done' | 'error';
    turnKey?: string;
  }): Promise<OrcaWorkerTurnPeerEvaluation> {
    if (!checkEnabled()) {
      return {
        enabled: false,
        enteredLeadAssignmentIds: [],
        resumedLeadAssignmentIds: [],
        waitingLeadAssignmentIds: [],
        uncertainLeadAssignmentIds: [],
        suppressedReaskQuestionIds: [],
        notifiedMissingReplyQuestionIds: [],
        notifiedMutualWaitKeys: [],
        isPurePeerTurn: false,
      };
    }
    await flushPendingDeliveryConfirmations();
    const ctx = await deps.resolveTeamContext(params.sessionId);
    if (!ctx || ctx.role !== 'worker') {
      return {
        enabled: false,
        enteredLeadAssignmentIds: [],
        resumedLeadAssignmentIds: [],
        waitingLeadAssignmentIds: [],
        uncertainLeadAssignmentIds: [],
        suppressedReaskQuestionIds: [],
        notifiedMissingReplyQuestionIds: [],
        notifiedMutualWaitKeys: [],
        isPurePeerTurn: false,
      };
    }
    const [roster, graphData] = await Promise.all([
      deps.resolveTeamById(ctx.teamId),
      deps.store.listTeamPeerGraph({ teamId: ctx.teamId }),
    ]);
    const graph = analyzeTeamPeerGraph(graphData.links, graphData.messages);
    const workerBySession = new Map((roster?.workers ?? []).map((w) => [w.sessionId, w]));

    const enteredLeadSet = new Set<string>();
    const resumedLeadSet = new Set<string>();
    const deliveredInputPeerIds = new Set<string>();
    const deliveredNoticeQuestionIds = new Set<string>();

    for (const entry of params.deliveredTurn?.inputs ?? []) {
      if (entry.sourceKind === 'orca-lead') {
        enteredLeadSet.add(entry.orcaPeer?.assignmentId ?? entry.clientId);
      } else if (entry.sourceKind === 'orca-peer') {
        const canonicalEntryId = graph.canonicalId(entry.orcaPeer?.teamMessageId ?? entry.clientId);
        deliveredInputPeerIds.add(canonicalEntryId);
        for (const alias of entry.mergedClientIds ?? []) {
          deliveredInputPeerIds.add(graph.canonicalId(alias));
        }
        const msgRec = graph.messagesById.get(canonicalEntryId);
        const replyTargets = [
          ...(entry.orcaPeer?.replyToMessageIds ?? []),
          ...(entry.orcaPeer?.replyToMessageId ? [entry.orcaPeer.replyToMessageId] : []),
          ...(msgRec?.replyToMessageIds ?? []),
        ];
        for (const rawTarget of replyTargets) {
          const q = graph.messagesById.get(graph.canonicalId(rawTarget)) ?? graph.messagesById.get(rawTarget);
          if (q && q.senderSessionId === params.sessionId && q.assignmentId) {
            resumedLeadSet.add(q.assignmentId);
          }
        }
      } else {
        const noticePrefixes = [
          'orca-peer-void:',
          'orca-peer-noreply:',
          'orca-peer-archived:',
          'orca-peer-hotoff:',
          'orca-peer-mutual:',
        ];
        for (const prefix of noticePrefixes) {
          if (!entry.clientId.startsWith(prefix)) continue;
          const rest = entry.clientId.slice(prefix.length).split(':')[0] ?? '';
          for (const qId of rest.split(',').filter(Boolean)) {
            deliveredNoticeQuestionIds.add(qId);
            const q = graph.messagesById.get(graph.canonicalId(qId)) ?? graph.messagesById.get(qId);
            if (q && q.senderSessionId === params.sessionId && q.assignmentId) {
              resumedLeadSet.add(q.assignmentId);
            }
          }
        }
      }
    }

    const mutualCycles = graph.detectIdleMutualWaitCycles(roster, params.sessionId);
    const mutualQuestionIds = new Set<string>();
    for (const cycle of mutualCycles) {
      for (const q of cycle.questions) mutualQuestionIds.add(q.id);
    }
    const notifiedMutualWaitKeys = roster
      ? await emitMutualWaitNotices(roster, mutualCycles).catch(() => [])
      : [];

    const waitingLeadSet = new Set<string>();
    const uncertainLeadSet = new Set<string>();
    const suppressedReaskSet = new Set<string>();

    const outgoingRequests = graphData.messages.filter(
      (msg) =>
        msg.channelKind === 'peer'
        && msg.expectsReply
        && msg.senderSessionId === params.sessionId,
    );
    const hasActiveDownstreamWait = (excludePeerSessionId?: string): boolean => {
      for (const q of outgoingRequests) {
        if (excludePeerSessionId && q.recipientSessionId === excludePeerSessionId) continue;
        const wait = graph.classifyOutgoingWait(q, deliveredInputPeerIds);
        if (wait === 'reply_queued' || wait === 'request_uncertain' || wait === 'reply_uncertain') {
          return true;
        }
        if (wait === 'awaiting_reply') {
          const recipient = workerBySession.get(q.recipientSessionId);
          const activeEpoch = graph.activeLinkEpochByPair.get(pairKey(q.senderSessionId, q.recipientSessionId));
          if (
            recipient
            && isWorkerActiveStatus(recipient.status)
            && activeEpoch !== undefined
            && q.linkEpoch === activeEpoch
            && !mutualQuestionIds.has(q.id)
            && (q.deliveryStatus === 'queued' || sessionHasAnyPendingWork(q.recipientSessionId, params.sessionId))
          ) {
            return true;
          }
        }
      }
      return false;
    };

    for (const q of outgoingRequests) {
      const wait = graph.classifyOutgoingWait(q, deliveredInputPeerIds);
      const bucket = q.assignmentId ?? '__default__';
      if (wait === 'reply_queued') {
        suppressedReaskSet.add(q.id);
        waitingLeadSet.add(bucket);
      } else if (wait === 'request_uncertain' || wait === 'reply_uncertain') {
        uncertainLeadSet.add(bucket);
        waitingLeadSet.add(bucket);
      } else if (wait === 'awaiting_reply') {
        if (deliveredNoticeQuestionIds.has(q.id)) continue;
        const recipient = workerBySession.get(q.recipientSessionId);
        const activeEpoch = graph.activeLinkEpochByPair.get(pairKey(q.senderSessionId, q.recipientSessionId));
        const linkValid = Boolean(
          recipient
          && isWorkerActiveStatus(recipient.status)
          && activeEpoch !== undefined
          && q.linkEpoch === activeEpoch,
        );
        if (!linkValid) continue;
        if (mutualQuestionIds.has(q.id)) {
          waitingLeadSet.add(bucket);
          continue;
        }
        const recipientCanStillReply =
          q.deliveryStatus === 'queued'
          || sessionHasAnyPendingWork(q.recipientSessionId, params.sessionId)
          || graphData.messages.some(
            (downstream) =>
              downstream.channelKind === 'peer'
              && downstream.expectsReply
              && downstream.senderSessionId === q.recipientSessionId
              && (
                graph.classifyOutgoingWait(downstream) === 'awaiting_reply'
                || graph.classifyOutgoingWait(downstream) === 'reply_queued'
              ),
          );
        if (recipientCanStillReply) {
          waitingLeadSet.add(bucket);
        }
      }
    }

    const notifiedMissingReplyQuestionIds: string[] = [];
    const hasOwnRunnableQueue = sessionHasActionableQueuedWork(params.sessionId);
    const incomingAcceptedOpen = graphData.messages.filter((msg) => {
      if (
        msg.channelKind !== 'peer'
        || !msg.expectsReply
        || msg.recipientSessionId !== params.sessionId
        || (msg.deliveryStatus !== 'accepted' && msg.deliveryStatus !== 'delivered')
      ) {
        return false;
      }
      return graph.classifyOutgoingWait(msg) === 'awaiting_reply';
    });

    if (incomingAcceptedOpen.length > 0 && !hasOwnRunnableQueue && deps.dispatchHostNotice) {
      const groupedBySender = new Map<string, OrcaTeamMessageRecord[]>();
      for (const q of incomingAcceptedOpen) {
        if (mutualQuestionIds.has(q.id)) continue;
        if (notifiedMissingReplyIds.has(q.id)) continue;
        const activeEpoch = graph.activeLinkEpochByPair.get(pairKey(q.senderSessionId, q.recipientSessionId));
        if (activeEpoch === undefined || q.linkEpoch !== activeEpoch) continue;
        const senderWorker = workerBySession.get(q.senderSessionId);
        if (!senderWorker || !isWorkerActiveStatus(senderWorker.status)) continue;
        if (hasActiveDownstreamWait(undefined)) continue;
        if (await hasHostNoticeAlreadyDelivered(q.senderSessionId, `orca-peer-noreply:${q.id}`)) {
          notifiedMissingReplyIds.add(q.id);
          continue;
        }
        const list = groupedBySender.get(q.senderSessionId) ?? [];
        list.push(q);
        groupedBySender.set(q.senderSessionId, list);
      }

      const attribution = params.deliveredTurn
        ? evaluateOrcaTurnAttribution({
            snapshot: params.deliveredTurn,
            explicitReplies: [],
            hasExecutableFollowUp: false,
            hasExplicitLeadReport: false,
          })
        : null;

      for (const [senderSessionId, missingQs] of groupedBySender.entries()) {
        const sortedIds = missingQs.map((q) => q.id).sort();
        const includeFinalText = Boolean(
          attribution?.canAutoForwardFinalTextToPeer
          && attribution.purePeerSenderSessionId === senderSessionId
          && params.status === 'done'
          && params.finalText.trim().length > 0,
        );
        const senderLabel = ctx.workerLabel ?? params.sessionId;
        const clientId =
          sortedIds.length === 1
            ? `orca-peer-noreply:${sortedIds[0]}`
            : `orca-peer-noreply:${sortedIds.join(',')}`;
        const rawContent = includeFinalText
          ? `[Host fallback: ${senderLabel} ended its turn without explicit send_to_peer for ${sortedIds.join(', ')}]\n\n${params.finalText.trim()}`
          : `Worker ${senderLabel} ended its turn with no follow-up and did not reply to ${sortedIds.join(', ')}.`;
        const agentText =
          `[Orca Host Notice (kind: peer_missing_reply, from_worker: ${senderLabel}, ` +
          `missing_message_ids: ${sortedIds.join(',')}, includes_final_text: ${includeFinalText})]\n${rawContent}`;
        const noticeRes = await deliverHostNoticeOnce({
          targetSessionId: senderSessionId,
          clientId,
          rawContent,
          agentText,
          senderLabel: 'Orca Host',
          context: `peer_missing_reply/${sortedIds.join(',')}`,
        });
        if (noticeRes.ok) {
          for (const id of sortedIds) notifiedMissingReplyIds.add(id);
          notifiedMissingReplyQuestionIds.push(...sortedIds);
        }
      }
    }

    const isPurePeerTurn =
      enteredLeadSet.size === 0
      && resumedLeadSet.size === 0
      && Boolean(
        params.deliveredTurn?.inputs.length
        && params.deliveredTurn.inputs.every((entry) => entry.sourceKind === 'orca-peer'),
      );

    return {
      enabled: true,
      enteredLeadAssignmentIds: [...enteredLeadSet],
      resumedLeadAssignmentIds: [...resumedLeadSet],
      waitingLeadAssignmentIds: [...waitingLeadSet],
      uncertainLeadAssignmentIds: [...uncertainLeadSet],
      suppressedReaskQuestionIds: [...suppressedReaskSet],
      notifiedMissingReplyQuestionIds,
      notifiedMutualWaitKeys,
      isPurePeerTurn,
    };
  }

  async function recoverPeerCollabOnStartup(params?: {
    teamId?: string;
  }): Promise<OrcaPeerCollabStartupRecoveryResult> {
    if (!checkEnabled()) {
      return {
        enabled: false,
        teamIds: [],
        restoredSessions: [],
        resumedSessions: [],
        notifiedVoidMessageIds: [],
        notifiedReviewKeys: [],
        notifiedWaitKeys: [],
        notifiedMutualWaitKeys: [],
      };
    }
    await flushPendingDeliveryConfirmations();
    const teamIds = params?.teamId
      ? [params.teamId]
      : await deps.store.listActivePeerCollabTeams();
    const coordinator = deps.getCoordinator();
    const restoredSessions: string[] = [];
    const resumedSessions: string[] = [];
    const notifiedVoidMessageIds: string[] = [];
    const notifiedReviewKeys: string[] = [];
    const notifiedWaitKeys: string[] = [];
    const notifiedMutualWaitKeys: string[] = [];

    for (const teamId of teamIds) {
      const roster = await deps.resolveTeamById(teamId).catch(() => null);
      if (!roster || roster.status !== 'active') continue;
      const localWorkers = roster.workers.filter((w) => isWorkerActiveStatus(w.status) && !w.isRemote);
      const sessionIds = [roster.leadSessionId, ...localWorkers.map((w) => w.sessionId)];

      if (coordinator) {
        for (const sid of sessionIds) {
          try {
            await coordinator.ensureQueueRestored(sid);
            restoredSessions.push(sid);
          } catch {
          }
        }
      }

      const voidRes = await flushPendingVoidNotices({ teamId }).catch(() => ({ notifiedMessageIds: [] }));
      notifiedVoidMessageIds.push(...voidRes.notifiedMessageIds);

      if (coordinator) {
        for (const worker of localWorkers) {
          const sid = worker.sessionId;
          const hasRunnableItems = coordinator.hasQueuedItemWhere(
            sid,
            (item) => !item.held && !isUncertainPeerSteerItem(item),
          );
          if (!isSessionCurrentlyWorking(sid) && hasRunnableItems) {
            const resumed = deps.resumeWorkerQueueForRecovery
              ? deps.resumeWorkerQueueForRecovery(sid)
              : coordinator.resumeRestoredQueueForStartup(sid);
            if (resumed) resumedSessions.push(sid);
          }
        }
      }

      const graphData = await deps.store.listTeamPeerGraph({ teamId });
      const graph = analyzeTeamPeerGraph(graphData.links, graphData.messages);
      const cycles = graph.detectIdleMutualWaitCycles(roster);
      const mutualKeys = await emitMutualWaitNotices(roster, cycles).catch(() => []);
      notifiedMutualWaitKeys.push(...mutualKeys);
      const mutualQIds = new Set<string>(cycles.flatMap((c) => c.questions.map((q) => q.id)));

      if (deps.dispatchHostNotice) {
        const workerBySession = new Map(roster.workers.map((w) => [w.sessionId, w]));
        for (const msg of graphData.messages) {
          if (
            msg.channelKind !== 'peer'
            || !msg.expectsReply
            || (msg.deliveryStatus !== 'accepted' && msg.deliveryStatus !== 'delivered')
          ) {
            continue;
          }
          if (mutualQIds.has(msg.id)) continue;
          if (graph.classifyOutgoingWait(msg) !== 'awaiting_reply') continue;
          const recipient = workerBySession.get(msg.recipientSessionId);
          const activeEpoch = graph.activeLinkEpochByPair.get(pairKey(msg.senderSessionId, msg.recipientSessionId));
          const recipientGoneOrDisconnected =
            !recipient
            || !isWorkerActiveStatus(recipient.status)
            || activeEpoch === undefined
            || msg.linkEpoch !== activeEpoch;
          const recipientIdleNoFollowUp =
            !recipientGoneOrDisconnected
            && !sessionHasAnyPendingWork(msg.recipientSessionId)
            && !graphData.messages.some(
              (down) =>
                down.channelKind === 'peer'
                && down.expectsReply
                && down.senderSessionId === msg.recipientSessionId
                && (
                  graph.classifyOutgoingWait(down) === 'awaiting_reply'
                  || graph.classifyOutgoingWait(down) === 'reply_queued'
                ),
            );
          if (!recipientGoneOrDisconnected && !recipientIdleNoFollowUp) continue;
          const kind = recipientGoneOrDisconnected ? 'peer_unavailable_unanswered' : 'peer_missing_reply';
          const clientId = recipientGoneOrDisconnected
            ? `orca-peer-archived:${msg.id}`
            : `orca-peer-noreply:${msg.id}`;
          const rawContent = recipientGoneOrDisconnected
            ? `Peer ${msg.recipientSessionId} is no longer connected/active to reply to ${msg.id}.`
            : `Peer ${msg.recipientSessionId} recovered idle with no follow-up and did not reply to ${msg.id}.`;
          const agentText =
            `[Orca Host Notice (kind: ${kind}, message_id: ${msg.id}, recipient: ${msg.recipientSessionId}` +
            `${msg.assignmentId ? `, assignment_id: ${msg.assignmentId}` : ''})]\n${rawContent}`;
          const noticeRes = await deliverHostNoticeOnce({
            targetSessionId: msg.senderSessionId,
            clientId,
            rawContent,
            agentText,
            senderLabel: 'Orca Host',
            context: `peer_recovery_wait/${msg.id}`,
          });
          if (noticeRes.ok) notifiedWaitKeys.push(msg.id);
        }
      }

      const reviewKeys = await emitPendingReviewNoticesForTeam(teamId).catch(() => []);
      notifiedReviewKeys.push(...reviewKeys);
    }

    return {
      enabled: true,
      teamIds,
      restoredSessions,
      resumedSessions,
      notifiedVoidMessageIds,
      notifiedReviewKeys,
      notifiedWaitKeys,
      notifiedMutualWaitKeys,
    };
  }

  async function handlePeerCollabHotDisabled(params: {
    teamId: string;
  }): Promise<OrcaPeerHotOffResult> {
    await flushPendingDeliveryConfirmations();
    const roster = await deps.resolveTeamById(params.teamId).catch(() => null);
    const affectedSessions = new Set<string>((roster?.workers ?? []).map((w) => w.sessionId));
    const evidence = await collectDisconnectQueueEvidence(affectedSessions);
    const voidedMessages = await deps.store.voidPendingForTeam({
      teamId: params.teamId,
      reasonCode: 'PEER_COLLAB_DISABLED',
      reasonMessage: 'Orca peer collaboration was disabled',
      ...(evidence.excludeMessageIds.length > 0 ? { excludeMessageIds: evidence.excludeMessageIds } : {}),
      ...(evidence.confirmedQueuedMessageIds.length > 0
        ? { confirmedQueuedMessageIds: evidence.confirmedQueuedMessageIds }
        : {}),
      now: now(),
    });
    for (const msg of voidedMessages) {
      discardFromCoordinator(msg.recipientSessionId, msg.id);
    }
    await emitVoidNoticesOnce(voidedMessages);

    const notifiedWaitQuestionIds: string[] = [];
    if (deps.dispatchHostNotice) {
      const graphData = await deps.store.listTeamPeerGraph({ teamId: params.teamId }).catch(() => null);
      if (graphData) {
        const graph = analyzeTeamPeerGraph(graphData.links, graphData.messages);
        for (const msg of graphData.messages) {
          if (
            msg.channelKind !== 'peer'
            || !msg.expectsReply
            || (msg.deliveryStatus !== 'accepted' && msg.deliveryStatus !== 'delivered')
          ) {
            continue;
          }
          if (graph.classifyOutgoingWait(msg) !== 'awaiting_reply') continue;
          const rawContent = `Orca peer collaboration was disabled while waiting for reply to ${msg.id}.`;
          const agentText =
            `[Orca Host Notice (kind: peer_collab_disabled, message_id: ${msg.id}, recipient: ${msg.recipientSessionId}` +
            `${msg.assignmentId ? `, assignment_id: ${msg.assignmentId}` : ''})]\n${rawContent}`;
          const res = await deliverHostNoticeOnce({
            targetSessionId: msg.senderSessionId,
            clientId: `orca-peer-hotoff:${msg.id}`,
            rawContent,
            agentText,
            senderLabel: 'Orca Host',
            context: `peer_hotoff_wait/${msg.id}`,
          });
          if (res.ok) notifiedWaitQuestionIds.push(msg.id);
        }
      }
    }
    return { voidedMessages, notifiedWaitQuestionIds };
  }

  async function listTeamMessages(params: {
    teamId: string;
    callerSessionId: string;
    channelKind?: OrcaTeamMessageChannelKind;
    limit?: number;
  }) {
    if (!checkEnabled()) {
      return { ok: false as const, errorCode: 'PEER_COLLAB_DISABLED', message: 'Orca peer collaboration is disabled', messages: [] as [] };
    }
    await flushPendingDeliveryConfirmations();
    const callerCtx = await deps.resolveTeamContext(params.callerSessionId);
    if (!callerCtx || callerCtx.teamId !== params.teamId) {
      return { ok: false as const, errorCode: 'NOT_AUTHORIZED', message: 'Caller does not belong to this team', messages: [] as [] };
    }
    const messages = await deps.store.listMessages({
      teamId: params.teamId,
      callerSessionId: params.callerSessionId,
      callerRole: callerCtx.role,
      ...(params.channelKind ? { channelKind: params.channelKind } : {}),
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
    });
    return { ok: true as const, messages };
  }

  async function authorizeSessionQueueRead(
    targetSessionId: string,
    callerSessionId?: string,
  ): Promise<OrcaPeerAuthVerdict> {
    if (!checkEnabled()) return { allowed: true };
    if (!callerSessionId || callerSessionId === targetSessionId) return { allowed: true };
    const [targetCtx, callerCtx] = await Promise.all([
      deps.resolveTeamContext(targetSessionId),
      deps.resolveTeamContext(callerSessionId),
    ]);
    if (!targetCtx) return { allowed: true };
    if (!callerCtx || callerCtx.teamId !== targetCtx.teamId) {
      return {
        allowed: false,
        errorCode: 'NOT_AUTHORIZED',
        message: 'Cross-team or external direct queue inspection is not authorized for Orca team members',
      };
    }
    if (callerCtx.role === 'lead') return { allowed: true };
    return {
      allowed: false,
      errorCode: 'NOT_AUTHORIZED',
      message: 'Orca workers cannot directly inspect another team member raw session queue',
    };
  }

  async function authorizeOrdinarySessionSend(
    targetSessionId: string,
    callerSessionId?: string,
  ): Promise<OrcaPeerAuthVerdict> {
    if (!checkEnabled()) return { allowed: true };
    if (!callerSessionId || callerSessionId === targetSessionId) return { allowed: true };
    const [targetCtx, callerCtx] = await Promise.all([
      deps.resolveTeamContext(targetSessionId),
      deps.resolveTeamContext(callerSessionId),
    ]);
    if (callerCtx?.role === 'worker' && targetCtx) {
      return {
        allowed: false,
        errorCode: 'NOT_AUTHORIZED',
        message: 'Orca workers cannot bypass team links via ordinary session send',
      };
    }
    if (targetCtx?.role === 'worker' && callerCtx && callerCtx.teamId !== targetCtx.teamId) {
      return {
        allowed: false,
        errorCode: 'NOT_AUTHORIZED',
        message: 'Cross-team ordinary session send to an Orca worker is not authorized',
      };
    }
    return { allowed: true };
  }

  return {
    isEnabled: checkEnabled,
    setTeamLinks,
    listTeamLinks,
    sendPeerMessage,
    recordLeadReportAdoption,
    getLeadReportAdoption,
    getPeerQueueStatus,
    editPeerQueuedMessage,
    cancelPeerQueuedMessage,
    mergePeerQueuedMessages,
    verifyRestoredPeerQueueItems,
    validatePeerDequeue,
    confirmPeerMessageDelivered,
    markPeerMessageUncertain,
    reconcileUndispatchedPeerMessage,
    flushPendingVoidNotices,
    handleWorkerArchivedOrRemoved,
    listTeamMessages,
    listPendingReportReviews,
    flushPendingReviewNotices,
    evaluateWorkerTurnPeerState,
    recoverPeerCollabOnStartup,
    handlePeerCollabHotDisabled,
    authorizeSessionQueueRead,
    authorizeOrdinarySessionSend,
  };
}

export function createDbOrcaTeamResolvers(options?: {
  supportsPeerCollab?: (worker: { sessionId: string; isRemote: boolean }) => boolean;
}): Pick<OrcaPeerCollabHubDeps, 'resolveTeamContext' | 'resolveTeamById'> {
  const checkSupport = options?.supportsPeerCollab ?? (({ isRemote }) => !isRemote);
  return {
    resolveTeamContext: async (sessionId: string): Promise<OrcaPeerTeamMemberContext | null> => {
      const workerTeam = await getTeamByWorkerSession(sessionId).catch(() => null);
      if (workerTeam) {
        const workers = await listWorkersByTeamIncludingArchived(workerTeam.id).catch(() => []);
        const worker = workers.find((w) => w.sessionId === sessionId);
        const isRemote = Boolean(worker?.executionDevice);
        return {
          teamId: workerTeam.id,
          leadSessionId: workerTeam.leadSessionId,
          role: 'worker',
          ...(worker ? { workerId: worker.id, workerLabel: worker.label ?? worker.role ?? worker.sessionId, workerStatus: worker.status } : {}),
          isRemote,
          supportsPeerCollab: checkSupport({ sessionId, isRemote }),
        };
      }
      const leadTeam = await getActiveTeamByLead(sessionId).catch(() => null);
      if (leadTeam) {
        return {
          teamId: leadTeam.id,
          leadSessionId: leadTeam.leadSessionId,
          role: 'lead',
          isRemote: false,
          supportsPeerCollab: true,
        };
      }
      return null;
    },
    resolveTeamById: async (teamId: string): Promise<OrcaPeerTeamRoster | null> => {
      const team = await getTeamById(teamId).catch(() => null);
      if (!team) return null;
      const workers = await listWorkersByTeamIncludingArchived(team.id).catch(() => []);
      return {
        teamId: team.id,
        leadSessionId: team.leadSessionId,
        status: team.status,
        workers: workers.map((worker) => {
          const isRemote = Boolean(worker.executionDevice);
          return {
            workerId: worker.id,
            sessionId: worker.sessionId,
            label: worker.label ?? worker.role ?? worker.sessionId,
            status: worker.status,
            isRemote,
            supportsPeerCollab: checkSupport({ sessionId: worker.sessionId, isRemote }),
          };
        }),
      };
    },
  };
}
