export { resumePendingWebQueueItems } from "./callback-queue-recovery.js";
import { isHeldEngine } from "../sessions/held/flags.js";
import { retryFailedChecks } from "../sessions/held/version-gate.js";
import { awaitHandover, handoverBegun, hookIsFromCurrentProcess, toolsServed } from "../sessions/held/handover.js";
import { isHeldSession } from "../sessions/held/held-sessions.js";
import { heldEvents } from "../sessions/held/events.js";
import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { calendarOn } from "../shared/calendar-config.js";
import { memoryOn } from "../shared/memory-config.js";
import { copyPinnedTodo } from "../memory/pin.js";
import { memoryAfterCompaction } from "../memory/told.js";
import { handleMemoryApi, refuseUnverifiedMemoryCaller } from "../memory/routes.js";
import { notesOn } from "../shared/notes-config.js";
import { appReader } from "../notes/human/access.js";
import { agentNotesFor, liveNotesOf, notesAnswer } from "../notes/human/api.js";
import { mayCopyToOwn } from "../notes/human/offered.js";
import { answerTakeOnRoute, takeOnRoute } from "../notes/human/take-on-routes.js";
import { createForAgent, isPeoplePath, listForAgent, meansPeople, PEOPLE_HINT, peopleWords, readForAgent, searchForAgent, updateForAgent } from "../notes/human/agent.js";
import { handleWorkGrantsApi, NO_HOSTS } from "../work-grants/api.js";
import { workGrantsOn } from "../work-grants/config.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import type { ChatBlockEnvelope, DelegatedActivity, Employee, Engine, HundredfoldConfig, JsonObject, Session } from "../shared/types.js";
import { isBoundaryInterruptibleEngine, isInterruptibleEngine, isSteerableEngine, reportsTurnProgress } from "../shared/types.js";
import { APP_MESSAGE_KIND, fullMessageMeta, readFullMessageMeta } from "../shared/full-message.js";
export { compactEmployeeRole } from "../shared/employee-role.js";
import {
  getModelRegistry,
  syncInstalledEngines,
  invalidateModelRegistry,
  refreshAntigravityModels,
  refreshClaudeModels,
  refreshCodexModels,
  refreshGrokModels,
  refreshHermesModels,
  refreshPiModels,
  refreshOpencodeModels,
  refreshMusecodeModels,
} from "../shared/models.js";
import { withEngineHealth } from "../shared/engine-health.js";
import { enginesOnRemoteHosts } from "../shared/engine-logins.js";
import { withInternalFallback } from "../engines/opencode-internal-fallback.js";
import { validateNewSessionSelection, validateSessionPatch } from "../sessions/session-patch.js";
import { chargeAccountStart, metaWithAccountPick } from "../sessions/account-pin.js";
import { metaWithoutPickForModel, transportMetaWithoutPickNumbers } from "../sessions/account-pick-meta.js";
import { fallbackPreviewFor, fallbackViewFor, parseFallbackModeParam, parseFallbackModePatch, withFallbackView } from "./session-fallback-api.js";
import { childFallbackMode } from "../sessions/session-fallback.js";
import { childFallbackTarget } from "../sessions/fallback-target.js";
import { applyFallbackTargetPatch } from "./session-fallback-api.js";
import { planSessionCascade } from "./session-fallback-cascade.js";
import { buildDelegatedActivityIndex } from "../sessions/delegated-activity.js";
import { effectiveSessionStatus, isBackgroundWorkLive, runtimeTransportRunning, serializeRuntimeActivity, type RuntimeActivityInfo } from "../sessions/background-work.js";
import { readTodoSessionTree } from "../sessions/session-tree.js";
import { sessionTreeActivity } from "./session-tree-activity.js";
import { maybeRevertEngineOverride, type SessionManager } from "../sessions/manager.js";
import { reroutedSessionMeta } from "../sessions/engine-override-window.js";
import { stripControlChars, hasControlBytes } from "../shared/sanitize.js";
import { CONNECTOR_ID_REQUIREMENTS, isValidConnectorId } from "../shared/connector-id.js";
import { initDb } from "../shared/db.js";
import { countPendingQueueItemsByKey, pendingTurnMessageIds, runningQueuePromptsForSession } from "../sessions/queue-item-registry.js";
import { withdrawPendingSwitchOfDelivery } from "../sessions/pending-switch.js";
import {
  listSessions,
  listChatPins,
  pinChat,
  unpinChat,
  countSessions,
  coercePortalEmployee,
  getMessageContext,
  getCostReport,
  MESSAGE_CONTEXT_MAX_RADIUS,
  listChildSessions,
  listSessionsByWorkItem,
  getSession,
  getEngineSessionRef,
  createSession,
  updateSession,
  archiveSession,
  unarchiveSession,
  recordEngineSessionId,
  clearEngineSessionRefs,
  UpdateSessionFields,
  deleteSession,
  deleteSessions,
  duplicateSession,
  insertMessage,
  applyBlockEnvelope,
  getMessages,
  getMessagePage,
  enqueueQueueItem,
  movePendingQueueItemToHead,
  markRunningQueueItemsCompletedForSession,
  shouldHoldParentCompletionQueueDispatch,
  listReleasableParentCompletionQueuesForSource,
  getSessionDelivery,
  deadLetterSessionDelivery,
  releaseSelfCompactionOfDelivery,
  listDeadLetterSessionDeliveries,
  requeueDeadLetterSessionDelivery,
  acceptSessionDelivery,
  getSessionBySessionKey,
  recordChildReportedToParent,
  RESTART_ACK_META_KEY,
} from "../sessions/registry.js";
import { incomingKindOf, recordMessageEvent } from "../sessions/message-events.js";
import { isScheduledReplay } from "../sessions/message-events-schema.js";
import { claimIncomingTurn, IDEMPOTENCY_KEY_WINDOW_MS, isDuplicateSend, lateralSendDedupeKey, lateralSendKeyedDedupeKey } from "../sessions/incoming-turn.js";
import { sendReceipt, supersedeRequestError, type SupersedeOutcome } from "../sessions/queued-send-supersede.js";
import { blockFallbackText, validateBlockEnvelope } from "../shared/blocks.js";
import { SESSION_RESET_INTERRUPTION_REASON, USER_MESSAGE_INTERRUPTION_REASON } from "../sessions/interruption-reasons.js";
import { LOST_CONVERSATION_META_KEY, UNHEARD_CONVERSATION_META_KEY } from "../sessions/sync-markers.js";
import { readGatewayInfo } from "./gateway-info.js";
import { isHomeGatewayRunning } from "./home-gateway.js";
import { endStopOnDeliberateSend, isStoppedByUser, refuseStoppedSession, STOPPED_SESSION_NOT_DELIVERED, stopReply, stopSession } from "./session-stop.js";
import { LEGACY_PORTAL_NAME, PRODUCT_NAME } from "../shared/brand.js";
import { interruptSessionTurn, killSessionEngines } from "./session-interrupt.js";
export { interruptSessionTurn };
export {
  foldPartialText,
  normalizeBlockDeltaForTurn,
} from "../sessions/partial-stream.js";
import { getLiveStreamBlock } from "../sessions/partial-stream.js";
import { forkEngineSession } from "../sessions/fork.js";
import { spawnCwd } from "../sessions/session-cwd.js";
import { sessionScopeDepartment } from "../sessions/session-scope.js";
import { resumableConversationId } from "./claude-conversation-id.js";
import { claudeProfileForSession, findTranscriptOfSession } from "./session-claude-profile.js";
import { parseProfileField, patchSessionTarget } from "./session-target-patch.js";
import { cleanUpDeletedSession } from "./session-cleanup.js";
import { endSessionAllowance } from "../work-grants/end-session.js";
import { sessionHookReply } from "../work-grants/claude-hook.js";
import { ptySnapshotStore } from "../engines/pty-snapshot.js";
import { ConfigRefusal, configDocumentForApi, mergeConfigUpdate } from "./config-payload.js";
export { isSensitiveConfigKey, sanitizeConfigForApi } from "./config-payload.js";
import {
  CONFIG_UNLOADABLE_BODY,
  configConflictBody,
  configRevisionOf,
  readConfigSnapshot,
  setConfigRevisionHeaders,
  currentConfigRevision,
  isStaleConfigRevision,
} from "./config-revision.js";
import {
  CONFIG_PATH,
  ORG_DIR,
  FILES_DIR,
  resolveHomeIdentity,
} from "../shared/paths.js";
import { CONFIG_TOP_LEVEL_KEYS, saveConfigAtomic, gatewayEnvOverrides, validateConfigShape } from "../shared/config.js";
import { parseConfigYaml } from "../shared/config-yaml.js";
import { messageBodyError } from "../shared/message-body.js";
import { logger } from "../shared/logger.js";
import { registryStatus, reportRegistryFault } from "../shared/registry-fault.js";
import { redactText } from "../shared/redact.js";
import { CODEX_HOMES_DIR, HUNDREDFOLD_HOME } from "../shared/paths.js";
import { handleEngineLimitsApi } from "./engine-limits-api.js";
import { supersedeRunningTurn } from "../sessions/turn/superseded.js";
import { dispatchWebSessionRun, resolveAttachmentPaths } from "./web-session-dispatch.js";
import { spawnSession } from "./spawn-session.js";
export { deliverConnectorReply } from "./connector-reply.js";
export {
  formatEngineErrorAssistantMessage,
  shouldPersistFinalAssistantMessage,
} from "../sessions/turn/text.js";
import { getPackageVersion } from "../shared/version.js";
import { badRequest, isClientAbort, json, matchRoute, notFound, serverError, type ResWithEncoding } from "./route-helpers.js";
import { handleSessionQueueRoute } from "./queue-routes.js";
export { matchRoute } from "./route-helpers.js";
import { handleCronApi } from "./cron-api.js";
import { handleOrgApi } from "./org-api.js";
import { handleFallbackChainsApi } from "./fallback-chains-api.js";
import { handleUsageAnalyticsApi } from "./usage-analytics-api.js";
import { unchangedDuplicates } from "../shared/fallback-chain-load.js";
import { handleSkillsApi } from "./skills-api.js";
import { handleLogsApi } from "./logs-api.js";
import { handleSearchApi, type NeedsAttentionTarget } from "./search-api.js";
import { operatorOnlyControlPlaneRoute } from "./control-plane-routes.js";
import { handleTodoDoneArchiveApi } from "./todo-done-archive-api.js";
import { todoArchiveEnv } from "./todo-done-archive.js";
import { deletePendingArchive } from "../sessions/todo-archive-pending.js";
import { refuseRemoteMcpRoute, remoteMcpHasOperatorStanding } from "./remote-mcp/rules.js";
import { handleScopedCaller, type ScopedGateDeps } from "./department-scope/gate.js";
import { refuseNoteCreate, refuseNoteUpdate } from "./department-scope/open-note-writes.js";
import { handlePrivateTodos } from "./private-todo-gate.js";
import { claimedDeliveryInto, deliveryIdOf, deliveryRefusal, stopRefusedHeartbeat } from "./own-delivery.js";
import { closedToItsSender, hidePrivateSession, mayDeleteInBulk, mayMessageSession, mayNameSession, messageClosedToSender } from "./private-session-gate.js";
import { filterPrivateReplies } from "./private-read-filter.js";
import { recordReceived } from "./private-mark-recorder.js";
import { handOver } from "./hand-over.js";
import { copyMarks, recordMarks } from "../calendar/privacy/marks.js";
import { sessionReader } from "../calendar/privacy/session-access.js";
import { FileAccess } from "../calendar/privacy/file-access.js";
import { recordFilesGiven } from "../sessions/file-chats.js";
import { endMemberChatsOf } from "./member-chat-ends.js";
import { memberChats, noteOwnerStopOfChat } from "./member-chats.js";
import { handleNoticesApi } from "./notices-api.js";
import { handleAppsApi } from "./apps-api.js";
import QRCode from "qrcode";
import { WhatsAppConnector } from "../connectors/whatsapp/index.js";
import { handleFilesRequest, fileIdsToMedia, rehomeAttachmentsToSession, mimeFromFilename, MultipartUploadError, readLocalFileForIngestion, readMultipartFile, sanitizeUploadFilename } from "./files.js";
import { handleSessionFileRoutes } from "./session-file-read.js";
import { serveAttachmentBytes } from "./attachment-serve.js";
import { readJsonBody } from "./http-helpers.js";
import { applyLabelChange, parseLabelChange } from "./work-item-label-change.js";
import { resolveMessageAudiences, speechContextApplies } from "./speech-context.js";
import { isJsonMediaType } from "./media-type.js";
import { recoverPendingSessionDeliveries } from "../sessions/callbacks.js";
import { clearDelegationCompletionContract, DELEGATION_COMPLETION_TRACKED_META_KEY } from "../sessions/delegation-completion-contract.js";
import { callerMayActOnSession, coordinatorSessionId, isAboveSession, sessionIsWithinReach } from "./session-reach-guard.js";
import { handleAccountsApi } from "../accounts/routes.js";
import { buildAuthState } from "../accounts/state.js";
import { accountEmailOf, requestPerson, requestUserId } from "../accounts/request-account.js";
import { PUBLIC_ACCOUNT_POST_PATHS } from "../accounts/public-paths.js";
import { signOutUserSession } from "../accounts/logout.js";
import type { AccountsRuntime } from "../accounts/runtime.js";
import { clipSessionMessage, sessionCommGuards, prepareLateralSend, resolveCallerIdentity, describeUnidentifiedTool, headerString, type CallerIdentity } from "./session-comm-guards.js";
import { originMatchesAuthority, parseRequestAuthority, requestHeaderValues, singleRequestHeader, type RequestAuthority } from "./request-authority.js";
import {
  ACTIVITY_OPERATION_HEADER,
  ACTIVITY_TOOL_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  UNIDENTIFIED_TOOL_CALL_ERROR,
  verifySessionCapability,
} from "../mcp/identity.js";
import {
  persistAndEmitActivityBlock,
  todoActivityBlock,
  type ActivityOperation,
  type ChatActivityContext,
} from "./chat-activity.js";
import {
  appendWorkItemEvent,
  createWorkItem,
  getWorkItem,
  getWorkItems,
  getWorkItemTree,
  getWorkItemTrees,
  linkSession,
  listWorkItemEventsForItems,
  resolveTodoDepartments,
  STICKY_STATUSES,
  updateWorkItemConditional,
  WorkItemIdempotencyConflictError,
  WorkItemVersionConflictError,
  type CreateWorkItemInput,
  type UpdateWorkItemInput,
  type WorkItem,
  type WorkItemSource,
  type WorkItemStatus,
} from "../work-items/store.js";
import { resolveDelegationLinkRole, WORK_ITEM_LINK_ROLES, type WorkItemLinkRole } from "../work-items/link-role.js";
import { retiredTodoFieldError } from "../work-items/retired-fields.js";
import { OPERATOR_ASSIGNEE, UNASSIGNED_FILTER } from "../work-items/operator-assignee.js";
import { resolveTodoEditAuthority, todoEditRefusal } from "./todo-edit-authority.js";
import { ownershipEditProblem } from "../accounts/todo-person.js";
import { PersonalBoardPersonError, personalOwnerOfBoard } from "../work-items/board-person.js";
import { announceTreeBelow } from "../work-items/tree-announce.js";
import { isTodoId, resolveTodoIdPrefix } from "../work-items/id.js";
import {
  addComment,
  editComment,
  getComment,
  listComments,
  tombstoneComment,
  WorkItemCommentError,
  COMMENT_PAGE_DEFAULT_LIMIT,
  COMMENT_PAGE_MAX_LIMIT,
} from "../work-items/comments.js";
import {
  addRelation,
  removeRelation,
  WorkItemRelationError,
  type RelationKind,
} from "../work-items/relations.js";
import {
  createLabel,
  listLabels,
  setWorkItemLabels,
  TODO_LABELS_MAX,
  type Label,
} from "../work-items/labels.js";
import {
  addAttachment,
  ATTACHMENT_MAX_BYTES,
  getAttachment,
  listAttachments,
  removeAttachment,
  stageAttachmentBuffer,
  WorkItemAttachmentError,
  type AttachmentActor,
} from "../work-items/attachments.js";
import { NAMES, currentInstanceName } from "../shared/codename.js";
import { isToolCallMarker, readHookSessionId, wireHeader } from "../shared/wire-names.js";
import { readWriteOrigin, writeDetail, WRITE_ORIGIN_HEADER, type WriteOrigin } from "../work-items/origin.js";
import { workItemActor, workItemActorEmployee, type WorkItemCaller } from "./work-item-arming.js";
import { DISPATCH_PRESSED_BY_META_KEY, authorizeAssignOverSubTasks, authorizeWorkItemDelegation, authorizeWorkItemOwnerManagerOrRoot, isSpentDispatcher, SPENT_DISPATCHER_MESSAGE_REFUSAL } from "./work-item-authority.js";
import { writtenWorkItem, replayedWorkItem, fullWorkItemPayload, openWorkItemPayloads, outwardCommentPage, workItemTreePayload, workItemTreesPayload } from "./work-item-payload.js";
import { memberIdentity, outwardComment } from "../work-items/member-identity.js";
import { departmentBefore } from "../work-items/board-of.js";
import { TodoDepartmentNotAllowedError } from "../shared/todo-departments-config.js";
import { canBeDepartment } from "../work-items/departments.js";
import { DepartmentArchivedError, isDepartmentArchived } from "../work-items/department-archive.js";
import { DepartmentBoundaryError, scopedDepartmentOf } from "../work-items/department-scope.js";
import { assertAgentlessMayTakeOn } from "../work-items/department-guard.js";
import { scopeDepartmentOfTodo } from "./department-scope/gate.js";
import { parseStatusUpdateFields } from "./work-item-status-fields.js";
import { cascadeOverrideRefusal, cascadeOverrideShapeError } from "./work-item-cascade-guard.js";
import { ancestorOwnerStanding, parentOwnerEventDetail, parentOwnerMoveOptions } from "./work-item-ancestor-close.js";
import { employeeCloseComment, hasOperatorLane, resolveStatusLane, WORK_ITEM_STATUSES } from "./work-item-status-lane.js";
import { BLOCKED_NEEDS_COMMENT, blockedNeedsTag, blockerCommentFor } from "../work-items/blocker-comment.js";
import { blockerAddressee } from "../work-items/blocker-addressee.js";
import { parseMentions } from "../work-items/mentions.js";
import { assignWorkItem, transition, TransitionError } from "../work-items/transitions.js";
import { checkAssignee } from "./todo-assignee.js";
import { reconcileWorkItem } from "../work-items/reconcile.js";
import { openWorkItemRun } from "../work-items/runs.js";
import { archiveWorkItem } from "../work-items/archive.js";
import { postReviewNote } from "../work-items/review-handoff.js";
import { recordHooks, UNRECORDED_WRITERS } from "../notes/human/authors.js";
import { keepRecord } from "../notes/human/notice.js";
import { resolveOrgRoot } from "./work-item-owner.js";
import { orgRegistry } from "./org-registry.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import { cachedRemoteFacts } from "../engines/remote-stage.js";
import { claimTodoForDelegation, TODO_ALREADY_EXECUTING } from "./todo-claim.js";
import type { DroppedSends } from "./stopped-sends.js";
import { claimBeforeReplacing, freshSessionRefusal, parseFreshSession, REPLACED_SESSION_META_KEY, replaceLiveSession } from "./delegation-fresh-session.js";
import { recordCopy, recordWriters } from "../calendar/privacy/people-writes.js";
import { behindSession, behindStart, joinNoteBehind, NOTE_UNRECORDED, recordNoteStarter, UNKNOWN_BEHIND, type Behind, type NoteBehind } from "../calendar/privacy/session-people.js";
import { noteBehindTodos, peopleBehindChat } from "../notes/human/chat-people.js";
import { behindCaller, behindRequestOf, noteBehindCaller, noteBehindRequest, starterOfCaller, writersOfCaller, writersOfRequest } from "./starter.js";
import { marksSessionOf, namedSessionOf, withNamedSession } from "./named-session.js";
import { startTodoDispatcher, stickyDispatchRefusal, TODO_NOT_DISPATCHABLE, todoDispatchVerdict } from "./todo-dispatch.js";
import { linkSelfStartedTodo } from "./todo-self-start.js";
import {
  hasSupportedTodoEditContentEncoding,
  readTodoEditPrecondition,
  todoEditContentLength,
  todoEditValidationError,
} from "./todo-edit-precondition.js";
import { createWorkItemIdempotent, WorkItemCreateIdempotencyConflictError } from "../work-items/create-idempotency.js";
import { resolveTodoDispatch, setTodoDispatchConfig } from "../work-items/dispatch-config.js";
import { writeAutoStartRow } from "../work-items/auto-start.js";
import { TodoDateOrderError } from "../work-items/start-date.js";
import {
  readDateOnlyFlags,
  readStartAtField,
  readStoredDate,
  readCleanSearchParam,
  readWorkItemQueryParams,
  SEARCH_QUERY_ROUTE_CHAR_CAP,
} from "./work-item-query.js";
import { announceDelegation, claimHeldBy, DELEGATOR_NOT_LISTENING_NOTICE, handOnDelegation, landInLiveSession, reusedDelegationBody, reusedDelegationReceipt, delegationLoopError, delegationReplayBody, SPAWNER_NOT_LISTENING_NOTICE, withNotListeningNotice, type Briefed } from "./delegation-handoff.js";
import { liveEmployeeSession } from "../work-items/employee-sessions.js";
import { executorOverConsult } from "../work-items/unlinked-executor.js";
import { recordNewDelegateSession, reportingParentSessionId } from "../work-items/employee-session-delegation.js";
import { noticeTargetSessionId } from "../sessions/turn-requester.js";
import { readsUnreadablePersona } from "./org-file-read.js";
import { personaReaderOfReader } from "../calendar/privacy/persona-reader.js";
import { NOTE_FILE_MAX_BYTES, createNote, listNotes, readKnowledgeFile, readNote, searchKnowledge, updateNote, type NoteStoreResult } from "../notes/store.js";
import { loadInstances, saveInstances, type Instance, type InstanceInput } from "../instances/directory.js";
import { createInstance, type CreateInstanceInput, type CreateInstanceResult } from "../instances/create.js";
import { startInstance, type StartInstanceInput, type StartInstanceResult } from "../instances/start.js";
import {
  readTailscaleServeMappings,
  resolveInstanceSwitchUrl,
  type TailscaleServeMapping,
} from "../instances/access.js";
import { isLoopback, validateHookPost } from "./hook-endpoint.js";
import { compactionHookOutput } from "../sessions/turn/compaction-reminder.js";
import {
  authenticateGatewayRequest,
  authCookieHeaders,
  requestArrivedOverHttps,
  clearAuthCookieHeaders,
  consumeLocalBootstrapGrant,
  consumePairingCode,
  createAuthSession,
  createFilePairingCodeStore,
  currentAuthDeviceId,
  hasGatewayBearerAuth,
  issuePairingCode,
  isLoopbackHost,
  LOCAL_BOOTSTRAP_GRANT_HEADER,
  listAuthSessions,
  revokeAuthSession,
  shouldRequireGatewayAuth,
  touchAuthSession,
  legacyAuthCookieMigration,
  verifyGatewayAuth,
} from "./auth.js";
import {
  consumePairingChallenge,
  issuePairingChallenge,
  PAIRING_CHALLENGE_TTL_MS,
} from "./pairing-challenge.js";
import { scheduleOnLoadTailSync } from "./external-turns.js";
import { loadRawTranscript, loadTranscriptMessages } from "./claude-transcript-loaders.js";
import { claudeProfileFromDir, type ClaudeProfile } from "../shared/claude-profile.js";
import { declaredAccountByKey } from "../shared/claude-accounts-config.js";
import { claudeAccountKey } from "../shared/engine-account.js";
import { handleTtsApi } from "./tts-api.js";
import { handleVoiceApi } from "./voice-api.js";
import { retiredSpeakingChoice } from "../shared/voice-config.js";
import { onboardingNeeded, addChosenTeam, applyEngineChoice, personalizeOperatingManual, starterTeamHome } from "./onboarding-policy.js";
import { starterTeamsIn } from "../teams/starter-teams.js";
import {
  CONTAINER_RESTART_UNSUPPORTED_MESSAGE,
  restartDetached,
  type RestartDetachedOptions,
} from "./lifecycle.js";
import { handleHeartbeatApi } from "./heartbeat-api.js";
import { handleDecisionApi } from "./decision-api.js";
import { armChildWatch } from "../heartbeats/child-watch.js";
import { blockingTodosForCreation, notifyParentRefusal, parseNotifyParent, refusalForBlockingTodos, refusalForDetachedLanding } from "./session-detach-api.js";
import { activeDetachment, detach as detachSession } from "../sessions/detachments.js";
import { handleSelfCompactionApi } from "./self-compaction-api.js";
import { handleSessionDetachApi } from "./session-detach-api.js";
import { handleScheduledMessagesApi } from "./scheduled-messages-api.js";
import { handleTodoSessionDetachApi } from "./todo-session-detach-api.js";
import { SessionDetachedFromTodoError } from "../work-items/todo-detachments-schema.js";
import { isDetachedCaller, refuseDetachedCaller } from "./detached-caller.js";
import { authorizeDispatch } from "./dispatch-standing.js";
import { cancelScheduledDispatch, itemForPress, judgeDispatchAt, readDispatchBody, scheduleDispatch, settleArmedPress } from "./dispatch-schedule-routes.js";
import { scheduledDispatchOf } from "../work-items/dispatch-schedule.js";
import { sessionTagRefusal } from "./todo-session-tags.js";
import { hasTodoDetachmentRow, openTodoDetachmentIndex, openTodoDetachmentOfSession, suppressTodoDetachedDelivery, TODO_DETACHED_DELIVERY_REASON, TODO_SESSION_TAG_DELIVERY_KIND, type TodoDetachment } from "../work-items/todo-detachments.js";
import { activeDetachmentIndex, DETACHED_DELIVERY_REASON, sessionDetachmentView, suppressDetachedDelivery, type DetachmentIndex } from "../sessions/detachments.js";
import { handleSessionContextApi } from "./session-context-api.js";
import { handleSessionInspectorApi } from "./session-inspector-api.js";
import { interruptsAtToolBoundary, messageDeliveryError, resolveMessageDelivery, runningTurnAction } from "./message-interrupt.js";
import { interruptForLateralSend, type LateralInterruptOutcome } from "./lateral-interrupt.js";
import { registerSteeredDelivery } from "../sessions/steered-deliveries.js";
import { mergePendingQueueItems } from "../sessions/queue-merge.js";
import { firstTurnDispatch } from "../sessions/queue-dispatch.js";
import { compactionInFlight } from "../sessions/compaction-in-flight.js";
import { isCompactCommand, isRawEngineCommand } from "../shared/skill-commands.js";
import { handleTerminalApi, type TerminalApiOptions } from "./terminal-api.js";
import { isTerminalSession, TERMINAL_HAS_NO_TURN, TERMINAL_REFUSES_MESSAGES } from "../terminals/session.js";
import { handleWorkItemKeptApi } from "./work-item-kept-api.js";
import { handleSprintsApi } from "./sprints-api.js";
import { handleReparentApi } from "./work-item-reparent-api.js";
import { handleDepartmentMoveApi } from "./work-item-department-move-api.js";
import { todoBoardMoveRefusal } from "./todo-board-move.js";
import { dispatchRefusal, mintRefusal, moveRefusal, personalMintBoard, reachRefusalFor } from "../calendar/privacy/dispatch-refusal.js";
import { privateNoticePrefix } from "../calendar/privacy/notice.js";
import { armPrivateNotice } from "./private-notice.js";
import { hideDepartmentNames } from "./hidden-department-names.js";
import { handleSessionsListApi } from "./sessions-list-api.js";
import { handleSessionWaitsApi } from "./session-waits-api.js";
import { handleToolDetailsApi } from "./tool-details-api.js";
import { handleSubagentTranscriptApi } from "./subagent-transcript-api.js";
import { resolveScopedCaller } from "./department-scope/caller.js";
import { choosesAccount, namesClaudeProfile, namesOwnLogin, resolvePrimaryEngine } from "../sessions/primary-profile.js";
import { handleDepartmentsApi } from "./departments-api.js";
import { handlePrivateBoardsApi } from "./private-boards-api.js";
import { handleProjectsApi } from "./projects-api.js";
import { projectBrief } from "./project-brief.js";
import { mayTellAs, projectName } from "./project-events.js";
import { applyRefToEdit, mayReadAs, PROJECT_CHANGE_REFUSAL, projectErrorAnswer, splitProjectRefs, writeProjectOf } from "./project-ref-request.js";
import { ownerPersonalBoard } from "./private-boards.js";
import { getWorkItemSprint } from "../work-items/sprints.js";
import { decisionReaderOfHeaders, workItemPageFor } from "./work-item-sprint-scope.js";
import { readCreateSprint } from "./work-item-create-sprint.js";
import { mayOrganiseTags, mayRetagTodo } from "./work-item-standing.js";
import { handleBoardWalkApi } from "./board-walk-api.js";
import { entryTimeZone, type CalendarCaller } from "../calendar/caller.js";
import { liveWorkOn } from "../calendar/series-live-work.js";
import { handleCalendarApi, type CalendarApiDeps } from "../calendar/routes.js";
import { cronSeries } from "../calendar/cron-series.js";
import { readerFor, starterOfReader, Visibility, type Reader } from "../calendar/privacy/readable.js";
import { recordRequester, requesterFromCaller } from "../calendar/privacy/requesters.js";
import type { CalendarNotices } from "../calendar/notices.js";
import { sessionCalendars } from "../calendar/privacy/session-calendars.js";
import { CalendarRepair } from "../calendar/repair-service.js";
import type { CalendarRuns } from "../calendar/runs/service.js";
import { forgetConfig } from "../calendar/runs/config.js";
import { calendarRunsOf, turnCalendarJobOn } from "./calendar-runs.js";
import { accountStandsForOperator } from "../calendar/operator-mode.js";
import { standsForNobody } from "../calendar/privacy/request-person.js";
import { instanceTimeZone, readCalendarOwner, updateOwnerSettings } from "../calendar/store.js";
import { forgetOwner } from "../calendar/google/disconnect.js";
import { GoogleAuth } from "../calendar/google/oauth.js";
import { GoogleSync } from "../calendar/google/sync.js";
import { readScheduleFields, scheduleOwnerOf } from "../calendar/todo-schedule.js";
import { handleBoardHooksApi } from "./board-hooks-api.js";
import { opencodeDiscoveryEnv } from "../engines/opencode-launch.js";
import { withDateOnly } from "../calendar/precision.js";

/** Max bytes accepted on /api/internal/hook. A tool hook carries the call's whole input and result (the
 *  chat card keeps up to 1M characters of it), which JSON-escaped and UTF-8 encoded can reach a few MB;
 *  a body over this loses the hook, and with it the call's completion. The relay posts over loopback. */
const HOOK_BODY_MAX_BYTES = 8 * 1024 * 1024;
/** Max bytes accepted by public auth helpers. Codes/tokens are tiny. */
const AUTH_BODY_MAX_BYTES = 16 * 1024;
/** Longest follow-up text carried whole on a dispatch block, well inside the block size cap. */
const DISPATCH_MESSAGE_MAX_CHARS = 6000;
/** The block cap counts JSON-escaped characters (a control character is six), so the text is dropped past this. */
const DISPATCH_BLOCK_BUDGET_CHARS = 30_000;

/** The `/api/engines` body. `onRemoteHost` marks an engine a remote host employees run on has, or may have. */
function enginesPayload(config: HundredfoldConfig): { default: string; engines: Record<string, unknown> } {
  syncInstalledEngines(config);
  const remote = enginesOnRemoteHosts(config, orgRegistry(config).values());
  const engines = withInternalFallback(withEngineHealth(getModelRegistry(config), config));
  return {
    default: config.engines.default,
    engines: Object.fromEntries(Object.entries(engines).map(([name, entry]) => [name, remote.has(name) ? { ...entry, onRemoteHost: true } : entry])),
  };
}

function clipDispatchMessage(text: string): string {
  if (text.length <= DISPATCH_MESSAGE_MAX_CHARS) return text;
  let cut = text.slice(0, DISPATCH_MESSAGE_MAX_CHARS);
  // Never end on half of a surrogate pair.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}
/** Operator Todo PATCH cap, measured as raw UTF-8 request bytes including JSON overhead. */
export const TODO_EDIT_BODY_MAX_BYTES = 64 * 1024;
const BACKGROUND_ACTIVITY_STALE_MS = 5 * 60 * 1000;
function headerValue(req: HttpRequest, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function parseMessageLimit(value: string | null, fallback: number): number {
  const parsed = Number.parseInt(value || "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(500, parsed);
}

export interface ApiContext {
  /** User accounts and board members; absent in a bare context, where none of those routes exist. */
  accounts?: AccountsRuntime;
  config: HundredfoldConfig;
  sessionManager: SessionManager;
  startTime: number;
  /** Opaque process-generation id used only in platform-context fingerprints. */
  gatewayBootId?: string;
  getConfig: () => HundredfoldConfig;
  emit: GatewayEmit;
  /** Starts, checks and records calendar scheduler runs; made at boot, or by the first calendar request. */
  calendarRuns?: CalendarRuns;
  /** People's notes that are open; made when one is first asked for. */
  humanNotes?: import("../notes/human/live-types.js").LiveNotes;
  /** Keeps each calendar placed; made at boot, or by the first calendar request. */
  calendarRepair?: CalendarRepair;
  /** Tells each owner of their blocks and their day; made at boot. */
  calendarNotices?: CalendarNotices;
  /** Google Calendar connections; made on first use, so one holds every connection being made. */
  googleAuth?: GoogleAuth;
  /** The two-way sync of those connections; made at boot, or by the first calendar request. */
  googleSync?: GoogleSync;
  /** Whether voice mode was set up at boot (the voice runtime exists); absent where voice is not wired. */
  voiceRunning?: () => boolean;
  /** Hang up a session's voice call after its goodbye (`end_voice_call`); absent where voice is not wired. */
  endVoiceCall?: (sessionId: string) => "ending" | "no-call";
  connectors: Map<string, import("../shared/types.js").Connector>;
  reloadConnectorInstances?: () => Promise<{ started: string[]; stopped: string[]; errors: string[] }>;
  /** Re-read config.yaml into memory immediately (same as the file-watcher does,
   *  but synchronous). Call after a handler writes config.yaml so getConfig()
   *  reflects the change without waiting on the debounced watcher (~1s). */
  reloadConfig?: () => void;
  hookRegistry?: import("./hook-registry.js").HookRegistry;
  hookSecret?: string;
  /** PTY-backed Claude engine used by CLI-mode message sends so the user sees the
   *  prompt + response stream into the live xterm. Distinct from the headless
   *  "claude" engine in sessionManager (which chat/cron/connectors use). */
  interactiveClaudeEngine?: import("../engines/claude-interactive.js").InteractiveClaudeEngine;
  /** PTY-capable engines keyed by engine name. Used by CLI-mode web sends. */
  ptyViewEngines?: Record<string, Engine & import("../engines/pty-view-engine.js").PtyViewEngine>;
  /** Operator shells behind terminal sessions. */
  terminalEngine?: import("../terminals/shell-engine.js").ShellTerminalEngine;
  /** Synchronously re-scan org/ into the gateway's in-memory employee registry
   *  (and drop warm PTYs). Called after an employee YAML write so the next session
   *  spawn sees the new persona/model immediately, rather than waiting ~800ms for
   *  the chokidar watcher. Wired in server.ts; same body as the watcher's onOrgChange. */
  reloadOrg?: () => void;
  /** In-memory (never persisted) post-settle background activity per session,
   *  maintained in server.ts from the interactive engine's onBackgroundActivity
   *  callback. lastActivityAt is epoch ms; serializeSession converts to ISO. */
  backgroundActivity?: Map<string, RuntimeActivityInfo>;
  /** Gateway auth token for seamless browser/CLI access when auth is required. */
  gatewayAuthToken?: string;
  /** Test-injectable Hundredfold home for auth device storage. Defaults to shared HUNDREDFOLD_HOME. */
  hundredfoldHome?: string;
  /** Test-injectable gateway restart primitive. Defaults to lifecycle.restartDetached(). */
  restartGateway?: (options: RestartDetachedOptions) => void;
  /** Immutable port actually bound by this gateway process, unaffected by config hot reload. */
  runtimePort?: number;
  /** The board walk, once server.ts has started it; the board-walk routes
   *  report through it and the manual tick runs through it. */
  boardWalk?: import("../board-walk/walk.js").BoardWalk;
  /** The work grant host loop, once server.ts has started it. */
  workGrants?: import("../work-grants/service.js").WorkGrantsService;
  /** Test seams for the host-level workspace directory and creation service. */
  loadWorkspaceInstances?: () => Instance[];
  saveWorkspaceInstances?: (instances: InstanceInput[]) => void;
  checkWorkspaceRunning?: (instance: Instance, current: boolean) => Promise<boolean>;
  readWorkspaceAccessMappings?: () => Promise<TailscaleServeMapping[]>;
  createWorkspaceInstance?: (input: CreateInstanceInput) => Promise<CreateInstanceResult>;
  startWorkspaceInstance?: (input: StartInstanceInput) => Promise<StartInstanceResult>;
  issueWorkspacePairingCode?: (home: string) => string;
}

/** Preserve a linked execution attempt as durable evidence when deletion is
 * requested. Unsettled work becomes explicitly interrupted; an existing
 * terminal receipt remains authoritative. The periodic reconciler is also a
 * crash-safe backstop if the process exits between these durable writes. */
function preserveLinkedAttempt(
  context: ApiContext,
  session: Session,
  reason: string,
): Session {
  killSessionEngines(context, session, reason);
  context.sessionManager.getQueue().clearQueue(session.sessionKey || session.sourceRef || session.id);
  const unresolved = !session.attemptOutcome || session.status === "running" || session.status === "waiting";
  const preserved = unresolved
    ? (updateSession(session.id, {
        status: "interrupted",
        attemptOutcome: "interrupted",
        lastActivity: new Date().toISOString(),
        lastError: reason,
      }) ?? session)
    : session;
  if (session.workItemId) reconcileWorkItem(session.workItemId);
  return preserved;
}

/** Find managed attachment IDs that have no registry row or readable file, or whose file is kept from the caller. */
function findUnresolvedAttachmentIds(fileIds: string[], access: FileAccess): string[] {
  return fileIds.filter((id) => {
    const meta = access.find(id);
    if (!meta) return true;
    const managedPath = path.join(FILES_DIR, meta.id, meta.filename);
    return !fs.existsSync(managedPath) && (!meta.path || !fs.existsSync(meta.path));
  });
}

function noteStoreFailureResponse(
  res: ServerResponse,
  result: Extract<NoteStoreResult<unknown>, { ok: false }>,
): void {
  const status = {
    "invalid-path": 400,
    forbidden: 403,
    "not-found": 404,
    conflict: 409,
    "too-large": 413,
    "already-exists": 409,
  }[result.reason];
  json(res, {
    error: result.detail,
    ...(result.currentRevision ? { currentRevision: result.currentRevision } : {}),
  }, status);
}

/** The session's post-settle activity, dropping an entry that has been quiet
 *  for too long to still be describing anything. Live work never goes stale
 *  here: the engine reports its end, and has its own backstop for a lost one. */
function currentRuntimeActivity(session: Session, context: ApiContext): RuntimeActivityInfo | undefined {
  const activity = context.backgroundActivity?.get(session.id);
  if (!activity) return undefined;
  const stale = activity.activeStreams <= 0
    && (activity.activeMonitors ?? 0) <= 0
    && !isBackgroundWorkLive(activity)
    && Date.now() - activity.lastActivityAt > BACKGROUND_ACTIVITY_STALE_MS;
  if (stale) {
    context.backgroundActivity?.delete(session.id);
    return undefined;
  }
  return activity;
}

function getSessionTransportState(session: Session, context: ApiContext): "idle" | "queued" | "running" | "error" | "interrupted" {
  const queue = context.sessionManager.getQueue();
  const base = queue.getTransportState(session.sessionKey || session.sourceRef, session.status);
  if (runtimeTransportRunning(currentRuntimeActivity(session, context)) && base !== "error" && base !== "interrupted") return "running";
  return base;
}

function blocksEngineSwitch(transportState: Session["transportState"]): boolean {
  return transportState === "running" || transportState === "queued";
}

/** JSON escaping can expand one byte to six characters (for example NUL). */
const NOTES_BODY_ROUTE_MAX_BYTES = NOTE_FILE_MAX_BYTES * 6 + 64_000;

/** The compact summary shape the GRS-020 reference-layer routes return
 *  (GRS-020a-fix finding 5): only the documented fields — never the full
 *  serialized session (sourceRef/replyContext/transportMeta/promptExcerpt/cost
 *  fields stay off the reference surface), never message bodies. Workflow-owned
 *  records retain their explicit provenance so compact search hits are attributable. */
function compactSessionSummary(session: Session): Record<string, unknown> {
  return {
    id: session.id,
    title: session.title ?? null,
    employee: session.employee ?? null,
    engine: session.engine,
    status: session.status,
    lastActivity: session.lastActivity ?? null,
    parentSessionId: session.parentSessionId ?? null,
  };
}

function requireTodoRouteId(res: ServerResponse, value: string): boolean {
  if (isTodoId(value)) return true;
  badRequest(res, "Invalid Todo ID; expected <AAA>-N with a positive safe-integer suffix");
  return false;
}

function resolveWorkItemCaller(req: HttpRequest, res: ServerResponse, context: ApiContext): WorkItemCaller | undefined {
  const identity = resolveScopedWriteCallerIdentity(req, context);
  if (identity.kind === "unidentified-tool" || identity.kind === "unauthenticated") {
    json(res, { error: UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
    return undefined;
  }
  if (identity.kind === "operator") {
    const named = identity.namedSession;
    return { kind: 'operator', origin: readWriteOrigin(req.headers[WRITE_ORIGIN_HEADER]), ...(named ? { namedSession: named } : {}) };
  }
  const session = getSession(identity.callerId);
  if (!session) {
    json(res, { error: UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
    return undefined;
  }
  return { kind: 'session', callerId: identity.callerId, session, origin: readWriteOrigin(req.headers[WRITE_ORIGIN_HEADER]) };
}

/**
 * The calendar's view of a Todo caller: a person with a slot of their own, or a session. `operator` says whether the
 * person stands for `@operator`, so that their request is about `@operator`'s calendar unless it names theirs: every
 * owner account until the operator's is confirmed, that account alone after, and the gateway's own token. Undefined for
 * a browser with no account once the operator's is confirmed, which has no calendar of its own and must not read
 * the operator's.
 */
function calendarCallerOf(req: HttpRequest, caller: WorkItemCaller, context: ApiContext): CalendarCaller | undefined {
  const { actor } = resolveTodoEditAuthority(caller);
  if (caller.kind === "session") {
    return { kind: "session", calendars: sessionCalendars(initDb(), { kind: "session", sessionId: caller.callerId, employee: caller.session.employee ?? null }), actor, sessionId: caller.callerId };
  }
  const db = initDb();
  const person = requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken);
  if (person.kind === "account") {
    return { kind: "person", slot: memberIdentity(person.userId), operator: accountStandsForOperator(db, person.userId), owner: true, actor };
  }
  if (standsForNobody(db, person)) return undefined;
  const namedSession = namedSessionOf(req.headers, context.gatewayAuthToken);
  return { kind: "person", slot: OPERATOR_ASSIGNEE, operator: true, owner: true, actor, ...(person.kind === "gateway" ? { gateway: true } : {}), ...(namedSession ? { namedSession } : {}) };
}

/** The zone a date-time without an offset is read in on a Todo route; `todoId` is undefined on create. */
function dateEntryZone(req: HttpRequest, context: ApiContext, caller: WorkItemCaller, todoId: string | undefined): string {
  const db = initDb();
  const item = todoId ? getWorkItem(todoId) : undefined;
  const owner = item ? scheduleOwnerOf(readScheduleFields(db, item.id), item) : OPERATOR_ASSIGNEE;
  const person = calendarCallerOf(req, caller, context);
  // A browser with no account has no calendar of its own: a date it types is read in the instance's zone.
  return person ? entryTimeZone(db, context.getConfig(), person, owner) : instanceTimeZone(context.getConfig());
}

/** The gateway's one Google sync, and what it works with. */
export function calendarServices(context: ApiContext) {
  const home = context.hundredfoldHome ?? HUNDREDFOLD_HOME;
  const repair = () => (context.calendarRepair ??= new CalendarRepair({ config: () => context.getConfig() }));
  const google = () => (context.googleAuth ??= new GoogleAuth({ db: initDb, home, config: () => context.getConfig() }));
  const googleSync = () => (context.googleSync ??= new GoogleSync({
    db: initDb, config: () => context.getConfig(), auth: google, repair,
    personalBoard: (owner) => ownerPersonalBoard({ getConfig: context.getConfig, emit: context.emit }, owner),
  }));
  const notices = () => context.calendarNotices;
  return { home, repair, google, googleSync, notices };
}

/**
 * A deleted account's calendar is turned off, its run stopped, and its Google data and scheduler settings deleted.
 * The account is already gone: a failure here is logged, not answered, and one step failing does not keep the next from being done.
 */
function forgetCalendarOf(context: ApiContext, owner: string): void {
  const quietly = async (what: string, act: () => void | Promise<void>) => {
    try {
      await act();
    } catch (error) {
      logger.warn(`[calendar] could not ${what} of ${owner}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const db = initDb();
  void quietly("turn off the calendar", () => {
    if (readCalendarOwner(db, owner)) updateOwnerSettings(db, owner, { enabled: false }, context.getConfig());
  });
  void quietly("stop the scheduler run", () =>
    calendarRunsOf(context, (todoId) => emitTodoProjectionEvent(context, todoId, "metadata-updated")).forget(owner));
  void quietly("forget the Google connection", () =>
    forgetOwner({ db, home: context.hundredfoldHome ?? HUNDREDFOLD_HOME, auth: calendarServices(context).google(), owner }));
  void quietly("delete the scheduler settings", () => forgetConfig(owner));
}

function calendarDeps(req: HttpRequest, res: ServerResponse, context: ApiContext): CalendarApiDeps {
  let caller: WorkItemCaller | undefined;
  return {
    getConfig: context.getConfig,
    caller: () => {
      caller = resolveWorkItemCaller(req, res, context);
      const person = caller && calendarCallerOf(req, caller, context);
      if (caller && !person) json(res, { error: "Sign in to an account to use a calendar", code: "calendar_sign_in_required" }, 403);
      return person;
    },
    writers: () => (caller ? writersOfCaller(initDb(), req, context, caller) : UNRECORDED_WRITERS),
    refuseDetached: (todoId) => !!caller && refuseDetachedCaller(res, caller, todoId),
    mayClose: (todoId) => !!caller && !isDetachedCaller(caller, todoId),
    liveWork: (todoId) => (caller?.kind === "session" ? liveWorkOn(initDb(), todoId, caller.callerId) : undefined),
    boardMove: (move, confirmed) => caller && todoBoardMoveRefusal(req, context, caller, move, confirmed),
    announce: (item) => void persistTodoMutationActivity(req, context, item, "metadata-updated"),
    runs: () => calendarRunsOf(context, (todoId) => emitTodoProjectionEvent(context, todoId, "metadata-updated")),
    provenSession: () => {
      const identity = resolveCallerIdentity(req.headers, { sessionExists: (id) => !!getSession(id), verifySessionCapability, requireCapability: true });
      return identity.kind === "session" ? identity.callerId : undefined;
    },
    turnedOn: () => turnCalendarJobOn(),
    emit: context.emit,
    reloadConfig: () => context.reloadConfig?.(),
    visibility: () => requestVisibility(req, context),
    ...calendarServices(context),
  };
}

/**
 * `GET /api/cron/series`: the repeating Todos that start an employee, for the Cron page and `list_cron_jobs` (call C90). Each
 * reader is told only of the ones it may read (`calendar/cron-series.ts`); one that has no calendar to use, or with the calendar off,
 * is told of none rather than refused, because the Cron list is the company's and is read by those who have no calendar.
 */
function cronSeriesList(req: HttpRequest, res: ServerResponse, context: ApiContext): void {
  const caller = resolveWorkItemCaller(req, res, context);
  if (!caller) return;
  const config = context.getConfig();
  const person = calendarOn(config) ? calendarCallerOf(req, caller, context) : undefined;
  json(res, { series: person ? cronSeries(initDb(), config, person, requestVisibility(req, context), Date.now()) : [] });
}

function resolveNeedsAttentionTarget(req: HttpRequest, res: ServerResponse, requested: string, context: ApiContext): NeedsAttentionTarget | undefined {
  const identity = resolveScopedWriteCallerIdentity(req, context);
  if (identity.kind === "unidentified-tool" || identity.kind === "unauthenticated") {
    json(res, { error: UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
    return undefined;
  }
  if (identity.kind === "session") {
    const session = getSession(identity.callerId);
    if (!session?.employee) {
      json(res, { error: "needsAttentionFor=me requires a caller session with an agent identity" }, 403);
      return undefined;
    }
    if (requested !== "me" && requested !== session.employee) {
      json(res, { error: "capability-scoped callers can only read their own queue; use needsAttentionFor=me" }, 403);
      return undefined;
    }
    return { needsAttentionFor: session.employee };
  }
  if (requested === "me") {
    // The operator's own queue: held by the org root, or assigned to the operator.
    const root = resolveOrgRoot()?.name;
    if (root) return { needsAttentionFor: root, needsAttentionOperator: true };
    json(res, { error: "needsAttentionFor=me could not resolve the org root" }, 403);
    return undefined;
  }
  return { needsAttentionFor: requested };
}

function scopedCallerRequest(
  requestOrHeaders: HttpRequest | HttpRequest["headers"],
): HttpRequest | undefined {
  const possibleHeaders = (requestOrHeaders as { headers?: unknown }).headers;
  return possibleHeaders
    && typeof possibleHeaders === "object"
    && !Array.isArray(possibleHeaders)
    ? requestOrHeaders as HttpRequest
    : undefined;
}

function scopedCallerHeaders(
  requestOrHeaders: HttpRequest | HttpRequest["headers"],
): HttpRequest["headers"] {
  const request = scopedCallerRequest(requestOrHeaders);
  return request
    ? request.headers
    : requestOrHeaders as HttpRequest["headers"];
}

function terminalApiOptions(req: HttpRequest, context: ApiContext): TerminalApiOptions {
  return {
    getConfig: context.getConfig,
    employees: () => orgRegistry(context.getConfig()).values(),
    isOperator: () => scopedOperatorAuthenticated(req, context),
    isClosed: (sessionId) => !mayNameSession(requestVisibility(req, context), sessionId),
    serialize: (session) => serializeSessionResponse(session, context),
    onCreated: (session) => context.emit("session:created", { sessionId: session.id }),
    behind: () => behindRequestOf(req, context),
  };
}

/** `{ dispatch }` for the Todo detail, or nothing when the verdict cannot be read. */
function dispatchVerdictField(item: WorkItem): { dispatch?: ReturnType<typeof todoDispatchVerdict> } {
  try {
    return { dispatch: todoDispatchVerdict(item) };
  } catch (error) {
    logger.warn(`Dispatch verdict for ${item.id} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  }
}

/** The Todo's session tree with its runtime activity and the Dispatch answer the Todo page renders. */
function readSessionTreeOf(todoId: string, context: ApiContext, visibility: Visibility) {
  return readTodoSessionTree(
    todoId,
    (sessions, find) => sessionTreeActivity(buildSessionDelegatedActivityIndex(sessions, context, find), (session) => currentRuntimeActivity(session, context)),
    (item) => todoDispatchVerdict(item),
    sessionReader(visibility),
  );
}

function scopedGateDeps(req: HttpRequest, context: ApiContext): ScopedGateDeps {
  return {
    context,
    visibility: () => requestVisibility(req, context),
    serializeSessions: (sessions) => serializeSessionList(sessions, context),
    compactSessionSummary,
    readSessionTree: (todoId) => readSessionTreeOf(todoId, context, requestVisibility(req, context)),
  };
}

function resolveScopedWriteCallerIdentity(requestOrHeaders: HttpRequest | HttpRequest["headers"], context: ApiContext) {
  const request = scopedCallerRequest(requestOrHeaders);
  const headers = scopedCallerHeaders(requestOrHeaders);
  return withNamedSession(resolveCallerIdentity(headers, {
    sessionExists: (sessionId) => !!getSession(sessionId),
    verifySessionCapability,
    requireCapability: true,
    operatorAuthenticated:
      verifyGatewayAuth(headers, context.gatewayAuthToken, context.hundredfoldHome ?? HUNDREDFOLD_HOME)
      || (!shouldRequireGatewayAuth(context.getConfig()) && !!request && isSameOriginBrowserRequest(request, context.getConfig())),
  }), headers, context.gatewayAuthToken);
}

/** `behindOfWrite` for notes. */
function noteBehindOfWrite(req: HttpRequest, context: ApiContext): NoteBehind {
  const caller = resolveScopedWriteCallerIdentity(req, context);
  if (caller.kind === "session") return peopleBehindChat(initDb(), caller.callerId);
  return caller.kind === "operator" ? noteBehindRequest(req, context) : NOTE_UNRECORDED;
}

/** Who is behind a write: everybody behind the session that makes it, or the person in the app (call C85). */
function behindOfWrite(req: HttpRequest, context: ApiContext): Behind {
  const caller = resolveScopedWriteCallerIdentity(req, context);
  if (caller.kind === "session") return behindSession(initDb(), caller.callerId);
  return caller.kind === "operator" ? behindRequestOf(req, context) : UNKNOWN_BEHIND;
}

/** What the private boards let this request see. */
function requestVisibility(req: HttpRequest, context: ApiContext): Visibility {
  return new Visibility(initDb(), () => requestReader(req, context));
}

/** What says who is at the app behind a request, for people's notes (`appReader`). */
function noteSignIn(req: HttpRequest, context: ApiContext, config: HundredfoldConfig) {
  return {
    home: context.hundredfoldHome ?? HUNDREDFOLD_HOME, accounts: context.accounts, gatewayAuthToken: context.gatewayAuthToken,
    signInRequired: shouldRequireGatewayAuth(config), sameOriginBrowser: isSameOriginBrowserRequest(req, config),
  };
}

function requestReader(req: HttpRequest, context: ApiContext): Reader {
  const person = () => requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken);
  return readerFor(initDb(), resolveScopedWriteCallerIdentity(req, context), person);
}

function scopedOperatorAuthenticated(
  requestOrHeaders: HttpRequest | HttpRequest["headers"],
  context: ApiContext,
): boolean {
  return resolveScopedWriteCallerIdentity(requestOrHeaders, context).kind === "operator";
}

function singleHeader(headers: HttpRequest["headers"], name: string): string | undefined {
  const raw = headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isActivityProjectionEligibleSession(sessionId: string): boolean {
  const session = getSession(sessionId);
  return Boolean(session);
}

function hasActivityBlock(sessionId: string, blockId: string): boolean {
  return getMessages(sessionId).some((message) => message.blocks?.some((block) => block.id === blockId));
}

let lastActivityOrder = 0;

function nextActivityOrder(sessionId: string, blockId: string): number {
  const existingOrder = getMessages(sessionId)
    .flatMap((message) => message.blocks ?? [])
    .find((block) => block.id === blockId)?.activityOrder ?? 0;
  lastActivityOrder = Math.max(lastActivityOrder + 1, existingOrder + 1, Date.now() * 100);
  return lastActivityOrder;
}

function chatActivityContext(context: ApiContext): ChatActivityContext {
  return {
    sessionExists: isActivityProjectionEligibleSession,
    hasBlock: hasActivityBlock,
    nextActivityOrder,
    applyBlock: (sessionId, envelope, fallback) => applyBlockEnvelope(sessionId, envelope, fallback),
    emit: (event, payload) => context.emit?.(event, payload),
    log: (message) => logger.warn(message),
  };
}

function verifiedActivityTarget(
  headers: HttpRequest["headers"],
  context: ApiContext,
  expectedTools: string | readonly string[],
): { sessionId?: string; operation?: ActivityOperation } {
  const identity = resolveScopedWriteCallerIdentity(headers, context);
  if (identity.kind !== "session") return {};
  if (!isActivityProjectionEligibleSession(identity.callerId)) return {};
  const operationId = singleHeader(headers, ACTIVITY_OPERATION_HEADER);
  const toolName = singleHeader(headers, ACTIVITY_TOOL_HEADER);
  const toolMarker = singleHeader(headers, TOOL_CALL_HEADER);
  const allowedTools = typeof expectedTools === "string" ? [expectedTools] : expectedTools;
  const operation = isToolCallMarker(toolMarker)
    && operationId !== undefined
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId)
    && toolName !== undefined
    && toolName.length <= 160
    && allowedTools.includes(toolName)
      ? { id: operationId, toolName }
      : undefined;
  return operation ? { sessionId: identity.callerId, operation } : {};
}

const TODO_ACTIVITY_TOOLS: Record<string, string> = {
  created: "create_work_item",
  "metadata-updated": "update_work_item",
  "status-transitioned": "update_work_item",
  assigned: "assign_work_item",
  archived: "archive_work_item",
};

function persistTodoMutationActivity(
  req: HttpRequest,
  context: ApiContext,
  item: WorkItem,
  action: string,
  changed = true,
  /** The row's status before this write, for the routes whose write can reach
   *  `transition()`. A status that moved was already announced live from there
   *  — the seam every non-HTTP writer commits through — so emitting
   *  again here would double it. Assignment writes its own status change outside
   *  `transition()`, so that lane still announces itself here. */
  previousStatus?: WorkItemStatus,
  /** The department the Todo's board was before this write moved it, when it did. */
  fromDepartment?: string | null,
): string | undefined {
  const target = verifiedActivityTarget(req.headers, context, TODO_ACTIVITY_TOOLS[action] ?? []);
  const announced = previousStatus !== undefined && previousStatus !== item.status;
  return persistAndEmitActivityBlock({
    context: chatActivityContext(context),
    ...target,
    envelope: todoActivityBlock(item, action),
    ...(!changed ? { idempotentReplay: true } : {}),
    ...(changed && !announced ? {
      companyEvent: {
        entity: "todo" as const,
        action,
        id: item.id,
        version: item.version,
        value: withDateOnly(initDb(), item) as unknown as JsonObject,
        ...(fromDepartment !== undefined ? { fromDepartment } : {}),
        ...(target.sessionId ? { sessionId: target.sessionId } : {}),
      },
    } : {}),
  });
}

/** What the metadata pen's write came to: the stored Todo, or the typed refusal it answers with. */
type TodoPatchOutcome =
  | { ok: true; item: WorkItem; replayed: boolean; activityReceiptId: string | undefined }
  | { ok: false; status: number; body: Record<string, unknown> };

/**
 * The metadata pen's write, shared by `PATCH /api/work-items/:id` and the
 * operator's department move: the ownership check, the guarded conditional
 * update (department policy, archived departments, scope boundaries and
 * stranded holders are all enforced by the store inside it), the activity
 * record with the department the board left, and the typed refusal for each.
 * Who may make the edit is the caller's to decide before this runs.
 */
function commitTodoMetadataPatch(
  req: HttpRequest,
  context: ApiContext,
  item: WorkItem,
  patch: UpdateWorkItemInput,
  opts: { expectedVersion: number; idempotencyKey?: string; actor: string; origin?: WriteOrigin; dateZone?: () => string; caller: WorkItemCaller; confirmed: boolean },
): TodoPatchOutcome {
  // A root's department is its tree's board (FR-073: the board-change rule); a sub-task's is not.
  const moved = patch.department !== undefined && item.id === item.rootId
    ? todoBoardMoveRefusal(req, context, opts.caller, { from: item.department, to: patch.department }, opts.confirmed)
    : undefined;
  if (moved) return { ok: false, ...moved };
  const ownership = ownershipEditProblem(initDb(), item, patch);
  if (ownership) return { ok: false, status: 422, body: ownership };
  // A person's own employee is given a Todo only by that person or their other employees (call C83).
  const unreached = typeof patch.assignee === "string" && patch.assignee !== item.assignee
    ? reachRefusalFor(initDb(), patch.assignee, starterOfCaller(initDb(), req, context, opts.caller)) : undefined;
  if (unreached) return { ok: false, status: 409, body: { error: unreached.message, code: unreached.code } };
  try {
    const result = updateWorkItemConditional(item.id, patch, {
      expectedVersion: opts.expectedVersion,
      ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      actor: opts.actor,
      ...(opts.caller.kind === "session" ? { sessionId: opts.caller.callerId } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.dateZone ? { dateZone: opts.dateZone } : {}),
      writers: writersOfCaller(initDb(), req, context, opts.caller),
    });
    if (!result) return { ok: false, status: 404, body: { error: "Not found" } };
    // A root that changed board changes how every Todo below it reads, so each is announced, not only the root.
    if (!result.replayed && item.id === item.rootId && patch.department !== undefined && patch.department !== item.department) announceTreeBelow(item.id, item.department);
    const activityReceiptId = persistTodoMutationActivity(
      req, context, result.item, "metadata-updated", !result.replayed, undefined,
      patch.department !== undefined ? departmentBefore(item) : undefined,
    );
    return { ok: true, item: result.item, replayed: result.replayed, activityReceiptId };
  } catch (err) {
    if (err instanceof WorkItemVersionConflictError) {
      return { ok: false, status: 409, body: { error: "Todo changed since it was loaded.", code: "todo_version_conflict", currentVersion: err.currentVersion } };
    }
    if (err instanceof WorkItemIdempotencyConflictError) {
      return { ok: false, status: 409, body: { error: "This Todo edit key was already used for a different request.", code: "todo_idempotency_conflict", currentVersion: err.currentVersion } };
    }
    if (err instanceof PersonalBoardPersonError) return { ok: false, status: 422, body: { error: err.message, code: err.code } };
    if (err instanceof TodoDepartmentNotAllowedError) return { ok: false, status: 400, body: { error: err.message, code: "todo_invalid_department" } };
    if (err instanceof TodoDateOrderError) return { ok: false, status: 400, body: { error: err.message, code: "todo_invalid_patch" } };
    if (err instanceof DepartmentArchivedError) return { ok: false, status: 409, body: { error: err.message, code: "todo_department_archived", department: err.department } };
    if (err instanceof DepartmentBoundaryError) return { ok: false, status: 409, body: { error: err.message, code: err.code, holders: err.holders } };
    const refusedProject = projectErrorAnswer(err);
    if (refusedProject) return { ok: false, ...refusedProject };
    throw err;
  }
}

/** A write that would put a Todo into an archived department: a conflict with the
 *  department's state, not a malformed request, and the same answer on every route. */
function departmentArchivedRefusal(res: ServerResponse, err: DepartmentArchivedError): void {
  json(res, { error: err.message, code: "todo_department_archived", department: err.department }, 409);
}

/** A delegate's department, or none once it is archived, or when its name is one no new department may have. */
function unarchivedDepartment(department: string | null | undefined): string | null {
  return department && !isDepartmentArchived(initDb(), department) && canBeDepartment(initDb(), department) ? department : null;
}

/** Projection lanes (comments, attachments, relations, labels) don't
 * always rewrite the Todo row itself, but the web surfaces still need a change
 * signal to refetch live. One valueless event per affected item; the client
 * responds by invalidating that item's cached projections. */
export function emitTodoProjectionEvent(context: ApiContext, id: string, action: string, fromDepartment?: string | null, fromRootId?: string): void {
  const item = getWorkItem(id);
  if (!item) return;
  persistAndEmitActivityBlock({
    context: chatActivityContext(context),
    companyEvent: { entity: "todo", action, id, version: item.version, ...(fromDepartment !== undefined ? { fromDepartment } : {}), ...(fromRootId !== undefined ? { fromRootId } : {}) },
  });
}

function withActivityReceipt<T extends Record<string, unknown>>(body: T, activityReceiptId: string | undefined): T & { activityReceiptId?: string } {
  return activityReceiptId ? { ...body, activityReceiptId } : body;
}

const FORWARDED_REQUEST_HEADERS = new Set([
  "forwarded",
  "via",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  "x-real-ip",
]);

export const PROXIED_OPERATOR_AUTH_ERROR =
  "operator authentication failed: this request reached the gateway through a proxy " +
  "(forwarded headers present) but sign-in is turned off, so it cannot be trusted as the operator. " +
  "Turn sign-in on (remove gateway.authDisabled or gateway.authRequired: false) and pair your device; same-origin operator trust does not apply to proxied requests.";

function isLoopbackAuthorityHost(hostname: string): boolean {
  return isLoopback(hostname)
    || hostname === "::1"
    || hostname === "localhost"
    || hostname.endsWith(".localhost");
}

function authorityMatchesListener(authority: RequestAuthority, localAddress: string, localPort: number): boolean {
  if (authority.port !== localPort) return false;
  if (authority.hostname === "localhost" || authority.hostname.endsWith(".localhost")) return true;
  const normalizedLocalAddress = localAddress.toLowerCase().replace(/^::ffff:/, "");
  return authority.hostname === normalizedLocalAddress;
}

function originMatchesLoopbackViteProxy(
  req: Pick<HttpRequest, "headers" | "rawHeaders">,
  origin: string,
  authority: RequestAuthority,
): boolean {
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (parsed.protocol !== "http:"
      || parsed.username
      || parsed.password
      || parsed.origin === "null"
      || !isLoopbackAuthorityHost(hostname)
      || hostname !== authority.hostname) return false;

    // Vite's loopback changeOrigin proxy rewrites Host to the gateway listener
    // while preserving the browser-facing Origin and Referer ports. Require both
    // browser headers to agree on that exact loopback origin; forwarding headers,
    // external origins, non-loopback sockets, and auth-enabled gateways have
    // already failed closed above.
    const referer = singleRequestHeader(req, "referer");
    return !!referer && new URL(referer).origin === parsed.origin;
  } catch {
    return false;
  }
}

const FETCH_METADATA_HEADERS = ["sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"] as const;

/**
 * Whether a request is the no-auth gateway's own browser page, trusted as the operator.
 *
 * A fetch must carry same-origin fetch metadata. A WebSocket handshake reached
 * through the server's upgrade handler (`options.upgradeHandshake`) may carry
 * none: Chromium sends no Sec-Fetch-* on a WebSocket, so there the exact Origin
 * match, which every browser sends and no page can forge, is the cross-site
 * defence. Fetch metadata that is present must still say same-origin; on a
 * WebSocket its destination may be "empty" (Firefox) or "websocket" (WebKit).
 */
export function isSameOriginBrowserRequest(
  req: Pick<HttpRequest, "headers" | "rawHeaders" | "socket" | "method">,
  config: Pick<HundredfoldConfig, "gateway">,
  options: { upgradeHandshake?: boolean } = {},
): boolean {
  if (shouldRequireGatewayAuth(config)) return false;
  const socket = req.socket;
  if (!socket || !isLoopback(socket.remoteAddress) || !isLoopback(socket.localAddress)) return false;
  if (typeof socket.localPort !== "number") return false;
  if ([...FORWARDED_REQUEST_HEADERS].some((name) => requestHeaderValues(req, name).length > 0)) return false;

  const authority = parseRequestAuthority(req);
  if (!authority
    || !isLoopbackAuthorityHost(authority.hostname)
    || !authorityMatchesListener(authority, socket.localAddress!, socket.localPort)) return false;

  const upgrade = singleRequestHeader(req, "upgrade")?.toLowerCase();
  const websocketHandshake = options.upgradeHandshake === true && upgrade === "websocket" && req.method === "GET";
  const noFetchMetadata = FETCH_METADATA_HEADERS.every((name) => requestHeaderValues(req, name).length === 0);
  if (!(websocketHandshake && noFetchMetadata)) {
    const fetchSite = singleRequestHeader(req, "sec-fetch-site");
    const fetchMode = singleRequestHeader(req, "sec-fetch-mode");
    const fetchDest = singleRequestHeader(req, "sec-fetch-dest");
    const expectedMode = upgrade === "websocket" ? "websocket" : "cors";
    // WebKit labels a WebSocket handshake's destination "websocket"; Firefox uses "empty".
    const destOk = fetchDest === "empty" || (expectedMode === "websocket" && fetchDest === "websocket");
    if (fetchSite !== "same-origin" || fetchMode !== expectedMode || !destOk) return false;
  }

  const origins = requestHeaderValues(req, "origin");
  if (origins.length > 1 || (upgrade === "websocket" && origins.length !== 1)) return false;
  return origins.length === 0
    || originMatchesAuthority(origins[0], authority)
    || (upgrade !== "websocket" && originMatchesLoopbackViteProxy(req, origins[0], authority));
}

function isPublicIdentifiedCallerRoute(method: string, pathname: string): boolean {
  // Public liveness/bootstrap: safe summary used to discover whether the gateway is up.
  if (method === "GET" && pathname === "/api/status") return true;
  return false;
}

function allowsUnauthenticatedMutation(method: string, pathname: string): boolean {
  if (method !== "POST") return false;
  return pathname === "/api/auth/bootstrap"
    || pathname === "/api/auth/pairing-challenges"
    || pathname === "/api/auth/pairing-codes"
    || pathname === "/api/auth/pair"
    || pathname === "/api/auth/logout"
    || pathname === "/api/internal/hook"
    || PUBLIC_ACCOUNT_POST_PATHS.includes(pathname);
}

function rejectUnverifiedIdentifiedApiCaller(req: HttpRequest, res: ServerResponse, method: string, pathname: string, context: ApiContext): boolean {
  if (isPublicIdentifiedCallerRoute(method, pathname)) return false;
  const identity = resolveScopedWriteCallerIdentity(req, context);
  if (identity.kind === "unauthenticated") {
    const mutating = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
    if (!mutating || allowsUnauthenticatedMutation(method, pathname)) return false;
  } else if (identity.kind !== "unidentified-tool") {
    return false;
  } else {
    // The caller sees only the generic refusal; the reason is the gateway's to know.
    const claimed = headerString(req.headers[CALLER_SESSION_HEADER]);
    logger.warn(`Refused identified tool call ${method} ${pathname}${claimed ? ` from session ${JSON.stringify(claimed.slice(0, 80))}` : ""}: ${describeUnidentifiedTool(identity.reason)}`);
  }
  const proxiedWithoutAuth = identity.kind === "unauthenticated"
    && !shouldRequireGatewayAuth(context.getConfig())
    && [...FORWARDED_REQUEST_HEADERS].some((name) => requestHeaderValues(req, name).length > 0);
  json(res, { error: proxiedWithoutAuth ? PROXIED_OPERATOR_AUTH_ERROR : UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
  return true;
}

function requireOperatorControlPlaneAuthority(req: HttpRequest, res: ServerResponse, action: string, context: ApiContext): boolean {
  const identity = resolveScopedWriteCallerIdentity(req, context);
  if (identity.kind === "unidentified-tool" || identity.kind === "unauthenticated") {
    json(res, { error: UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
    return false;
  }
  if (identity.kind === "session") {
    json(res, { error: `${action} is operator-only control-plane authority; capability-bound agent sessions cannot mutate gateway configuration, scheduling, org, auth, or settings` }, 403);
    return false;
  }
  return true;
}

function requireCallbackRecoveryAuthority(req: HttpRequest, res: ServerResponse, context: ApiContext): boolean {
  const identity = resolveScopedWriteCallerIdentity(req, context);
  if (identity.kind === "operator") return true;
  if (identity.kind === "session") {
    const session = getSession(identity.callerId);
    const employee = session?.employee ? orgRegistry(context.getConfig()).get(session.employee) : undefined;
    if (employee?.rank === "manager" || employee?.rank === "executive") return true;
  }
  json(res, { error: "Callback recovery diagnostics require operator or manager authority" }, 403);
  return false;
}

function rejectScopedIdentityGrant(req: HttpRequest, res: ServerResponse, action: string, context: ApiContext): boolean {
  const identity = resolveScopedWriteCallerIdentity(req, context);
  if (identity.kind === "operator" || identity.kind === "unauthenticated") return false;
  if (identity.kind === "unidentified-tool") {
    json(res, { error: UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
    return true;
  }
  json(res, { error: `${action} cannot mint broader browser/operator identity for a capability-bound agent session` }, 403);
  return true;
}

/**
 * The parent a spawn or delegation is recorded under.
 *
 * A session caller is ALWAYS a parent. It may name another session it already
 * knows, but it can never mint a PARENTLESS child, because parentlessness is
 * the shape of the gateway's own top-level agent session
 * (`isPortalAgentSession`) and that shape carries operator-delegated authority.
 * An explicit `null` in the body used to slip through the "was it omitted?"
 * check and produce exactly that; it now collapses to the caller, as does an
 * id naming no session. The operator surface is unrestricted — it already holds
 * the authority a forged parentless child would be reaching for.
 */
function resolveSpawnParentSessionId(caller: CallerIdentity, requested: unknown, action: string, seen: Visibility): string | undefined {
  // A chat the caller may not write into is no parent of theirs: its children's replies would be messages to it.
  const requestedId = typeof requested === "string" && mayNameSession(seen, requested) ? requested : undefined;
  if (caller.kind !== "session") return requestedId;
  if (requestedId && getSession(requestedId)) return requestedId;
  if (getSession(caller.callerId)) return caller.callerId;
  logger.warn(`Ignoring unknown ${CALLER_SESSION_HEADER} "${caller.callerId}" on ${action}`);
  return undefined;
}

/** Comment identity is stamped server-side, never taken from the request body:
 *  operator surface → 'operator'; a session with a resolved employee comments
 *  as that employee (stable across their sessions); a bare session keeps the
 *  `session:<uuid>` identity workItemActor established. */
function workItemCommentAuthor(caller: WorkItemCaller): { author: string; authorKind: 'operator' | 'employee' } {
  if (caller.kind === 'operator') return { author: 'operator', authorKind: 'operator' };
  return { author: caller.session.employee ?? workItemActor(caller), authorKind: 'employee' };
}

/** The session a comment came from, from the verified caller identity — the
 *  agent never supplies it. The operator's own surface has none; a session named
 *  beside the gateway's token writes nothing as itself, and its marks go with it. */
function workItemCommentSession(caller: WorkItemCaller): { sessionId?: string; marksOf?: string } {
  if (caller.kind === 'session') return { sessionId: caller.callerId };
  return caller.namedSession ? { marksOf: caller.namedSession } : {};
}

/** The account an operator-surface comment is written under: the signed-in owner, or the forwarded proxy identity when
 *  one is configured. A session's comment names none here (the wake takes the session's own account), and the bearer
 *  token names no one. */
function workItemCommentAccount(req: HttpRequest, context: ApiContext, caller: WorkItemCaller): { userId?: string } {
  if (caller.kind !== 'operator') return {};
  const userId = requestUserId(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.getConfig().gateway.userHeader);
  return userId ? { userId } : {};
}

/** Attachment identity mirrors the comments model: server-stamped, pair-safe. */
function workItemAttachmentActor(caller: WorkItemCaller): AttachmentActor {
  return { ...workItemCommentAuthor(caller), operator: caller.kind === 'operator' };
}

function workItemAttachmentFailure(res: ServerResponse, err: unknown): void {
  if (err instanceof WorkItemAttachmentError) {
    if (err.code === 'comment-not-found' || err.code === 'attachment-not-found') return notFound(res);
    if (err.code === 'replace-target-not-found') return json(res, { error: err.message }, 404);
    if (err.code === 'attachment-forbidden') return json(res, { error: err.message }, 403);
    if (err.code === 'comment-deleted') return json(res, { error: err.message }, 409);
    if (err.code === 'attachment-unchanged') return json(res, { error: err.message, code: 'attachment_unchanged' }, 409);
    if (err.code === 'attachment-not-replaceable') return json(res, { error: err.message, code: 'attachment_not_replaceable' }, 409);
    if (err.code === 'attachment-name-taken') return json(res, { error: err.message, code: 'attachment_name_taken' }, 409);
    // attachment-too-large / attachment-item-budget
    return json(res, { error: err.message, code: 'attachment_too_large' }, 413);
  }
  if (err instanceof Error) return badRequest(res, err.message);
  return badRequest(res, String(err));
}

function workItemCommentFailure(res: ServerResponse, err: unknown): void {
  if (err instanceof WorkItemCommentError) {
    if (err.code === 'comment-not-found') return notFound(res);
    if (err.code === 'comment-forbidden') return json(res, { error: err.message }, 403);
    if (err.code === 'decision-open' || err.code === 'decision-comment') return json(res, { error: err.message, code: err.code.replace('-', '_') }, 409);
    return json(res, { error: err.message }, 409); // comment-deleted
  }
  if (err instanceof Error) return badRequest(res, err.message);
  return badRequest(res, String(err));
}

/**
 * A session naming the portal as the employee to spawn.
 *
 * The portal is the operator's coordinator, not an employee: the operator's own
 * surface spawning it opens a coordinator chat, which is why the route coerces
 * the name away. A session's child has a parent, though, so it would be a plain
 * session that believes it is the coordinator, with none of the standing that
 * belongs to the operator's chat, and every Todo action it tried would fail.
 * Refused, so the caller learns that here rather than three refusals later.
 */
function spawnAsPortalRefusal(caller: CallerIdentity, requested: unknown, portalName: string | undefined): string | undefined {
  if (caller.kind !== "session" || typeof requested !== "string" || !requested.trim()) return undefined;
  if (!portalName || coercePortalEmployee(requested, portalName) !== null) return undefined;
  // An employee sharing the portal's name is a supported, warned-about collision;
  // the message below would be untrue for it.
  const name = requested.trim().toLowerCase();
  if ([...orgRegistry().keys()].some((employee) => employee.toLowerCase() === name)) return undefined;
  return `"${portalName.trim()}" is the operator's coordinator, not an agent, and a session cannot spawn it: its standing over Todos `
    + "belongs to the operator's own chat, so a child under its name would have none. Spawn an agent by name, "
    + "omit employee for a plain session (which has no standing over Todos either), or comment why tagging the person it waits on (the person responsible get_work_item shows, else @operator), then move the Todo to blocked";
}

/**
 * The refusal for a session trying to mint a child that IS the employee-
 * hierarchy root, or undefined when the spawn is fine.
 *
 * Root identity carries standing the rest of the org lacks: it may assign,
 * delegate and archive any Todo anywhere beneath it. A session that can obtain
 * a root-identity child holds that authority in two hops, so every route that mints a session
 * refuses it. Which route it takes does not matter, hence one helper for both.
 * The operator surface is unrestricted: it already holds the authority the
 * impersonation would be reaching for.
 *
 * Only an `employee` root can be impersonated. With no executive at the top,
 * `resolveOrgRoot()` answers with a virtual root whose name belongs to no
 * employee: the portal's. A session naming it is refused by
 * {@link spawnAsPortalRefusal} instead, so there is nothing to claim here.
 */
function spawnAsRootRefusal(caller: CallerIdentity, employeeName: string | null | undefined): string | undefined {
  if (!employeeName || caller.kind !== "session") return undefined;
  const root = resolveOrgRoot();
  if (root?.kind !== "employee" || employeeName !== root.name) return undefined;
  return `a session cannot run work as "${root.name}", the agent-hierarchy root, because that identity carries operator-delegated authority; comment why tagging the person it waits on (the person responsible get_work_item shows, else @operator), then move the Todo to blocked, instead of running as it`;
}


/** Sessions already holding engine capacity: mid-turn, queued behind one, or parked on a gate.
 *  The delegated-activity index and a Workflow fan-out's ceiling both count exactly these. */
export function sessionsHoldingEngineCapacity(sessions: readonly Session[], context: ApiContext): Session[] {
  return sessions.filter((session) => session.status === "waiting" || ["running", "queued"].includes(getSessionTransportState(session, context)));
}

export function buildSessionDelegatedActivityIndex(
  sessions: readonly Session[],
  context: ApiContext,
  find?: (id: string) => Session | undefined,
): Map<string, DelegatedActivity> {
  return buildDelegatedActivityIndex(sessions, new Set(sessionsHoldingEngineCapacity(sessions, context).map((session) => session.id)), find);
}

/** The in-flight turn's progress instant, for the UI to age itself.
 *
 *  Deliberately carries no staleness verdict. A stalled session emits no events —
 *  that is what stalled means — so nothing invalidates the sessions query, and a
 *  server-side "is it stale yet?" would only reach the client if something else
 *  happened to trigger a refetch. The feature exists to surface a silent failure,
 *  so it must not depend on activity to be delivered.
 *
 *  Instead this reports the instant for any live turn. The client already receives
 *  a serialize at turn start, so it holds the value while the session is healthy
 *  and its own clock decides when the silence has gone on too long.
 *
 *  Null while a tool or upstream request explains the quiet — that is state rather
 *  than time, so the server is the right place to judge it — and both transitions
 *  emit hooks, hence events, hence a refetch. */
function computeLiveTurnProgress(session: Session, context: ApiContext): Session["turnProgress"] {
  if (session.status !== "running") return null;
  const engine = context.sessionManager.getEngine(session.engine);
  if (!engine || !reportsTurnProgress(engine)) return null;
  const progress = engine.turnProgress(session.id);
  if (!progress) return null;
  // Waiting behind a turn typed in the terminal is a state the UI shows, not a
  // silence to time.
  if (progress.waitingForTerminalTurn) {
    return { lastProgressAt: progress.lastProgressAt, awaitingSubmit: false, waitingForTerminalTurn: true };
  }
  if (progress.activeTools > 0 || progress.activeUpstream) return null;
  return { lastProgressAt: progress.lastProgressAt, awaitingSubmit: progress.awaitingSubmit };
}

export function serializeSession(
  session: Session,
  context: ApiContext,
  delegatedActivityIndex?: ReadonlyMap<string, DelegatedActivity>,
  pendingQueueItems?: ReadonlyMap<string, number>,
  detachmentIndex?: DetachmentIndex,
  todoDetachments?: ReadonlyMap<string, TodoDetachment>,
): Session {
  // The badge counts the durable pending rows the chat's queued bar lists, not
  // the in-process chain, which keeps a cancelled row until its slot is skipped;
  // plus the turns that only ever exist in that chain (connector messages).
  const queueKey = session.sessionKey || session.sourceRef;
  const queueDepth = (pendingQueueItems?.get(queueKey) ?? 0)
    + context.sessionManager.getQueue().getRowlessWaitingCount(queueKey);
  const transportState = getSessionTransportState(session, context);
  const bg = currentRuntimeActivity(session, context);
  const working = isBackgroundWorkLive(bg);
  return {
    ...session,
    // A turn that ended with background sub-agents (or the re-run they woke)
    // still working is work in progress: every reader — the session list, the
    // session tools, the stall and archive checks — must see it running.
    status: effectiveSessionStatus(session, bg),
    lastActivity: working && bg && bg.lastActivityAt > Date.parse(session.lastActivity)
      ? new Date(bg.lastActivityAt).toISOString()
      : session.lastActivity,
    queueDepth,
    ...sessionDetachmentView(session, detachmentIndex),
    todoDetachment: todoDetachmentView(todoDetachments ? todoDetachments.get(session.id) : openTodoDetachmentOfSession(session.id)),
    transportState,
    turnProgress: computeLiveTurnProgress(session, context),
    backgroundActivity: bg ? serializeRuntimeActivity(bg) : null,
    delegatedActivity: delegatedActivityIndex?.get(session.id) ?? null,
    claudeProfile: sessionClaudeProfileWire(session, context),
    // The balancer's record without its usage numbers: those are the fallback view's `pick`, which a scoped caller gets stripped.
    transportMeta: transportMetaWithoutPickNumbers(session.transportMeta),
  };
}

/** The Claude account the session was started on instead of its employee's own; `name` is null once config no longer declares it. */
function sessionClaudeProfileWire(session: Session, context: ApiContext): Session["claudeProfile"] {
  if (!session.claudeConfigDir) return null;
  const key = claudeAccountKey(claudeProfileFromDir(session.claudeConfigDir));
  return { name: declaredAccountByKey(context.getConfig(), key)?.name ?? null, key };
}

/** What a session read says about the Todo it was detached from (FR-014); null when it was not. */
function todoDetachmentView(detachment: TodoDetachment | undefined): Session["todoDetachment"] {
  return detachment ? { workItemId: detachment.workItemId, createdAt: detachment.createdAt, createdBy: detachment.createdBy } : null;
}

function serializeSessionList(sessions: readonly Session[], context: ApiContext): Session[] {
  const delegatedActivityIndex = buildSessionDelegatedActivityIndex(listSessions(), context);
  const pendingQueueItems = countPendingQueueItemsByKey();
  const detachmentIndex = activeDetachmentIndex();
  const todoDetachments = openTodoDetachmentIndex();
  return sessions.map((session) => serializeSession(session, context, delegatedActivityIndex, pendingQueueItems, detachmentIndex, todoDetachments));
}

function serializeSessionResponse(session: Session, context: ApiContext): Session {
  const delegatedActivityIndex = buildSessionDelegatedActivityIndex(listSessions(), context);
  return { ...serializeSession(session, context, delegatedActivityIndex, countPendingQueueItemsByKey()), stopped: isStoppedByUser(session) };
}

function isSessionLiveRunning(session: Session, context: ApiContext): boolean {
  if (session.status !== "running") return false;
  const engine = context.sessionManager.getEngine(session.engine);
  if (!engine || !isInterruptibleEngine(engine)) return true;
  if ("isTurnRunning" in engine) return Boolean((engine as any).isTurnRunning(session.id));
  return engine.isAlive(session.id);
}

function checkInstanceHealth(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request({ hostname: "localhost", port, path: "/api/status", timeout: 2000 }, (res) => {
      resolve(res.statusCode === 200);
      res.resume();
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.end();
  });
}

function requestWorkspaceOrigin(req: HttpRequest): string {
  for (const candidate of [headerValue(req, "origin"), headerValue(req, "referer")]) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.origin;
    } catch { /* try proxy/host headers */ }
  }
  const forwardedHost = headerValue(req, "x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || headerValue(req, "host") || "127.0.0.1";
  const forwardedProto = headerValue(req, "x-forwarded-proto")?.split(",")[0]?.trim();
  const encrypted = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  return new URL(`${forwardedProto === "https" || encrypted ? "https" : "http"}://${host}`).origin;
}

function workspaceDisplayName(instance: Instance): string {
  if (instance.displayName?.trim()) return instance.displayName.trim();
  try {
    const config = yaml.load(fs.readFileSync(path.join(instance.home, "config.yaml"), "utf8")) as {
      portal?: { companyName?: unknown };
    };
    if (typeof config?.portal?.companyName === "string" && config.portal.companyName.trim()) {
      return config.portal.companyName.trim();
    }
  } catch { /* registry name fallback */ }
  const slug = currentInstanceName(instance.name).replace(new RegExp(`^${NAMES.codename}-`), "");
  return slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : PRODUCT_NAME;
}

export async function defaultWorkspaceRunning(instance: Instance, current: boolean): Promise<boolean> {
  if (current) return true;
  const info = readGatewayInfo(path.join(instance.home, "gateway.json"));
  if (info && info.port !== instance.port) return false;
  if (!isHomeGatewayRunning(instance.home)) return false;
  return checkInstanceHealth(instance.port);
}

function workspaceUrl(origin: string): string {
  return new URL("/", origin).toString();
}

function workspaceView(instance: Instance, options: {
  running: boolean;
  current: boolean;
  switchUrl: string;
}) {
  return {
    id: instance.id,
    name: instance.name,
    displayName: workspaceDisplayName(instance),
    port: instance.port,
    running: options.running,
    current: options.current,
    switchUrl: workspaceUrl(options.switchUrl),
  };
}

export async function handleApiRequest(
  req: HttpRequest,
  res: ServerResponse,
  context: ApiContext,
): Promise<void> {
  if (!parseRequestAuthority(req)) {
    return json(res, { error: "Invalid request authority" }, 400);
  }
  const rawTarget = req.url || "/";
  if (!rawTarget.startsWith("/") || rawTarget.startsWith("//") || /[\x00-\x1f\\]/.test(rawTarget)) {
    return json(res, { error: "Invalid request target" }, 400);
  }
  let url: URL;
  try {
    url = new URL(rawTarget, "http://localhost");
  } catch {
    return json(res, { error: "Invalid request target" }, 400);
  }
  let pathname = url.pathname;
  const method = req.method || "GET";
  // Stashed on `res` because that is what json() holds: ParsedRoute carries the target, not the headers.
  (res as ResWithEncoding).__acceptEncoding = req.headers["accept-encoding"];

  try {
    const hundredfoldHome = context.hundredfoldHome ?? HUNDREDFOLD_HOME;

    const identifiedCaller = req.headers[TOOL_CALL_HEADER] !== undefined || req.headers[CALLER_SESSION_HEADER] !== undefined;
    const memoryDeps = { getConfig: context.getConfig, home: hundredfoldHome };
    // A memory route says how a session identifies itself where the gateway's own refusal would not (memory/routes.ts).
    if (identifiedCaller && refuseUnverifiedMemoryCaller(req, res, { method, pathname }, memoryDeps)) return;
    if (identifiedCaller && rejectUnverifiedIdentifiedApiCaller(req, res, method, pathname, context)) {
      return;
    }
    // D4: ahead of every handler, a connector anchor reaches only its tool profile's routes.
    if (identifiedCaller && refuseRemoteMcpRoute(res, method, pathname, resolveScopedWriteCallerIdentity(req, context))) return;
    // FR-077: what a tool is answered with says so when it carries private-board content (private-notice.ts).
    if (identifiedCaller) armPrivateNotice(res, { method, pathname, url }, headerString(req.headers[CALLER_SESSION_HEADER]));
    hideDepartmentNames(res, { method, pathname, url }, () => requestVisibility(req, context));
    // A ref (`<department>:<project>`) is split here, ahead of every gate, so each of them compares plain departments.
    if (await splitProjectRefs(req, res, { method, pathname, url }, () => mayReadAs(requestVisibility(req, context), resolveScopedWriteCallerIdentity(req, context)))) return;
    // FR-073: a Todo on a private board answers "not found" to anyone who is not on the board (private-todo-gate.ts).
    if (await handlePrivateTodos(req, res, { method, pathname, url }, () => requestVisibility(req, context))) return;
    const closedToSender = messageClosedToSender({ method, pathname: url.pathname, url }, () => requestVisibility(req, context));
    if (closedToSender) return json(res, { error: closedToSender, code: "personal_employee" }, 409);
    hidePrivateSession({ method, pathname: url.pathname, url }, () => requestVisibility(req, context), (id) => hasGatewayBearerAuth(req.headers, context.gatewayAuthToken) && claimedDeliveryInto(req.headers, id));
    filterPrivateReplies(res, { method, pathname: url.pathname, url }, () => requestVisibility(req, context));
    pathname = url.pathname; // these gates show a Todo or session the caller may not see to the route as an unknown id
    // FR-078: what private content a session is handed is recorded against it (private-mark-recorder.ts), one the gateway's token only names included.
    if (identifiedCaller || namedSessionOf(req.headers, context.gatewayAuthToken)) recordReceived(res, { method, pathname, url }, resolveScopedWriteCallerIdentity(req, context), () => requestVisibility(req, context));
    // FR-010: a session of a department-scoped employee reaches only its department (department-scope/gate.ts).
    if (identifiedCaller && await handleScopedCaller(req, res, { method, pathname, url }, resolveScopedWriteCallerIdentity(req, context), scopedGateDeps(req, context))) return;
    pathname = url.pathname;
    if (await handleTtsApi(req, res, pathname, context.getConfig())) return;
    if (!identifiedCaller && rejectUnverifiedIdentifiedApiCaller(req, res, method, pathname, context)) return;
    if (await handleHeartbeatApi(req, res, { method, pathname, url }, { resolveCaller: () => resolveScopedWriteCallerIdentity(req, context) })) return;
    if (await handleDecisionApi(req, res, { method, pathname, url }, { resolveCaller: () => resolveScopedWriteCallerIdentity(req, context), visibility: () => requestVisibility(req, context), behind: () => behindRequestOf(req, context), noteBehind: () => noteBehindRequest(req, context) })) return;
    if (await handleSelfCompactionApi(req, res, { method, pathname, url }, {
      resolveCaller: () => resolveScopedWriteCallerIdentity(req, context),
      opencodeMode: () => context.getConfig().engines.opencode?.mode,
      getConfig: context.getConfig,
    })) return;
    if (await handleSessionDetachApi(req, res, { method, pathname, url }, {
      resolveCaller: () => resolveScopedWriteCallerIdentity(req, context),
      emit: context.emit,
      present: (session) => serializeSession(session, context),
    })) return;
    if (await handleScheduledMessagesApi(req, res, { method, pathname, url }, {
      resolveCaller: () => resolveScopedWriteCallerIdentity(req, context),
      visibility: () => requestVisibility(req, context),
      operatorUserId: () => requestUserId(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.getConfig().gateway.userHeader),
      operatorPerson: () => requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken),
      behind: () => behindOfWrite(req, context),
      noteBehind: () => noteBehindOfWrite(req, context),
      emit: context.emit,
    })) return;
    if (await handleSessionContextApi(req, res, { method, pathname, url }, { getConfig: context.getConfig, resolveCaller: () => resolveScopedWriteCallerIdentity(req, context) })) return;
    if (await handleSessionInspectorApi(req, res, { method, pathname, url }, {
      getConfig: context.getConfig,
      resolveCaller: () => resolveScopedWriteCallerIdentity(req, context),
      fallbackView: (session, scopedCaller) => fallbackViewFor(session, context, scopedCaller),
      claudeProfile: (session) => {
        const profile = sessionClaudeProfileWire(session, context);
        return profile ? profile.name ?? profile.key : null;
      },
      employee: (name) => orgRegistry(context.getConfig()).get(name),
      visibility: () => requestVisibility(req, context),
    })) return;
    if (pathname.startsWith("/api/terminals") && await handleTerminalApi(req, res, { method, pathname, url }, terminalApiOptions(req, context))) return;

    // The calendar's routes, all behind `calendar.enabled` (calendar/routes.ts).
    if ((pathname.startsWith("/api/calendar") || matchRoute("/api/work-items/:id/schedule", pathname)
      || matchRoute("/api/work-items/:id/deadline-fixes", pathname))
      && await handleCalendarApi(req, res, { method, pathname, url }, calendarDeps(req, res, context))) return;

    if (await handleMemoryApi(req, res, { method, pathname }, memoryDeps)) return;

    if (method === "GET" && pathname === "/api/features") {
      const config = context.getConfig();
      return json(res, {
        notesEnabled: notesOn(config),
        calendarEnabled: calendarOn(config),
        memoryEnabled: memoryOn(config),
        workGrantsEnabled: workGrantsOn(config),
      });
    }

    if (pathname === "/api/notes" || pathname === "/api/notes/read") {
      if (!notesOn(context.getConfig())) {
        return json(res, { error: "Notes are not enabled" }, 404);
      }
    }

    const humanNotes = notesAnswer(method, pathname);
    const takeOn = takeOnRoute(method, pathname);
    if (humanNotes || takeOn) {
      const config = context.getConfig();
      const gateway = {
        db: initDb(), notesEnabled: notesOn(config), ...noteSignIn(req, context, config),
        notes: () => liveNotesOf(context), emit: context.emit, operatorName: config.portal?.operatorName ?? "Operator",
        agentNotes: { alwaysInclude: config.context?.alwaysInclude },
      };
      if (humanNotes) return await humanNotes(req, res, gateway);
      return await answerTakeOnRoute(req, res, takeOn!, {
        ...gateway, hooks: config.hooks, canReadTodo: (id) => requestVisibility(req, context).canReadTodo(id),
      });
    }

    const controlPlaneAction = operatorOnlyControlPlaneRoute(method, pathname);
    if (controlPlaneAction && !requireOperatorControlPlaneAuthority(req, res, controlPlaneAction, context)) {
      return;
    }

    if (pathname.startsWith("/api/work-grants") && await handleWorkGrantsApi(req, res, { method, pathname, url }, {
      config: context.getConfig, employees: () => orgRegistry(context.getConfig()).values(), source: context.workGrants ?? NO_HOSTS,
      claude: context.interactiveClaudeEngine,
    })) return;

    if (await handleTodoDoneArchiveApi(req, res, { method, pathname }, () => todoArchiveEnv(context.emit, context.sessionManager.getQueue()))) return;

    if (await handleVoiceApi(req, res, { method, pathname, url }, {
      getConfig: context.getConfig, emit: context.emit, resolveCaller: () => resolveScopedWriteCallerIdentity(req, context),
      ...(context.voiceRunning ? { voiceRunning: context.voiceRunning } : {}), ...(context.endVoiceCall ? { endCall: context.endVoiceCall } : {}),
    })) return;

    if (method === "GET" && pathname === "/api/callback-deliveries/dead-letter") {
      if (!requireCallbackRecoveryAuthority(req, res, context)) return;
      return json(res, { deliveries: listDeadLetterSessionDeliveries() });
    }

    const callbackRequeueParams = matchRoute("/api/callback-deliveries/:id/requeue", pathname);
    if (method === "POST" && callbackRequeueParams) {
      if (!requireCallbackRecoveryAuthority(req, res, context)) return;
      try {
        const delivery = requeueDeadLetterSessionDelivery(callbackRequeueParams.id);
        void recoverPendingSessionDeliveries().catch((error) => {
          logger.error(`[callbacks] Requeued delivery ${delivery.id} could not start recovery: ${error instanceof Error ? error.message : String(error)}`);
        });
        return json(res, { delivery });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json(res, { error: message }, /not found/i.test(message) ? 404 : 409);
      }
    }

    // Accounts: sign-in, invites and resets (no credential), then People, account setup and board sharing (operator).
    if (await handleAccountsApi(req, res, { method, pathname, url }, {
      accounts: context.accounts,
      isOperator: (r) => scopedOperatorAuthenticated(r as HttpRequest, context),
      rejectIdentityGrant: (r, response, action) => rejectScopedIdentityGrant(r as HttpRequest, response, action, context),
      getConfig: context.getConfig,
      forgetCalendar: (owner) => forgetCalendarOf(context, owner),
      resumeCalendar: (owner) => context.calendarNotices?.resume(owner),
      memberChats: () => memberChats(context),
      endMemberChats: (person, reason) => void endMemberChatsOf(context, person, reason),
      gatewayToken: () => context.gatewayAuthToken,
    })) return;

    // GET /api/auth/state — safe browser boot metadata. Never includes the token.
    if (method === "GET" && pathname === "/api/auth/state") {
      const state = buildAuthState(context.getConfig(), req, context.gatewayAuthToken, hundredfoldHome, context.accounts);
      if (state.authenticated) {
        touchAuthSession(hundredfoldHome, req);
        // A browser paired before a codename change holds the old cookie names: re-issue the same session under the new.
        const migrated = legacyAuthCookieMigration(req.headers, hundredfoldHome, () => requestArrivedOverHttps(req));
        if (migrated.length > 0) res.setHeader("Set-Cookie", migrated);
      }
      return json(res, state);
    }

    // POST /api/auth/bootstrap — exchange the short-lived, single-use credential
    // embedded by the trusted CLI launch path for a revocable browser session.
    // Loopback alone is not identity: local agent sessions can issue raw HTTP.
    if (method === "POST" && pathname === "/api/auth/bootstrap") {
      if (!context.gatewayAuthToken) return json(res, { authRequired: false });
      if (rejectScopedIdentityGrant(req, res, "auth bootstrap", context)) return;
      if (!isLoopback(req.socket.remoteAddress) || !isLoopbackHost(Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host)) {
        return json(res, { error: "Bootstrap is loopback-only" }, 403);
      }
      const rawGrant = req.headers[LOCAL_BOOTSTRAP_GRANT_HEADER];
      const grant = Array.isArray(rawGrant) ? rawGrant[0] : rawGrant;
      if (!consumeLocalBootstrapGrant(grant)) {
        return json(res, { error: "Missing, invalid, or expired local bootstrap grant" }, 401);
      }
      const session = createAuthSession(hundredfoldHome, req, { kind: "local" });
      res.setHeader("Set-Cookie", authCookieHeaders(session.secret, session.device.id, hundredfoldHome, requestArrivedOverHttps(req)));
      return json(res, { status: "ok", authRequired: true, device: { ...session.device, current: true } });
    }

    // POST /api/auth/pairing-challenges — begin proof that the caller controls
    // HUNDREDFOLD_HOME as its owner. Loopback is required too, but is not itself identity.
    // This deliberately proves same-user filesystem control, not human presence:
    // a local agent with shell access can complete it. Such a process can already
    // rewrite the persisted browser-device store, so this does not weaken a real
    // boundary against that adversary.
    if (method === "POST" && pathname === "/api/auth/pairing-challenges") {
      const parsed = await readJsonBody(req, res, { allowEmpty: true, maxBytes: AUTH_BODY_MAX_BYTES });
      if (!parsed.ok) return;
      if (!context.gatewayAuthToken) return json(res, { error: "Gateway auth token is not configured" }, 503);
      if (rejectScopedIdentityGrant(req, res, "auth pairing challenge", context)) return;
      const localCaller = isLoopback(req.socket.remoteAddress)
        && isLoopbackHost(Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host);
      if (!localCaller) return json(res, { error: "Pairing challenges can only be created locally" }, 403);

      const challenge = issuePairingChallenge(hundredfoldHome);
      return json(res, {
        challengeId: challenge.challengeId,
        nonce: challenge.nonce,
        path: challenge.path,
        expiresAt: new Date(challenge.expiresAt).toISOString(),
        ttlSeconds: Math.floor(PAIRING_CHALLENGE_TTL_MS / 1000),
      });
    }

    // POST /api/auth/pairing-codes — local helper for pairing a second browser.
    // Existing local browser sessions may mint directly. The CLI instead redeems
    // a single-use filesystem challenge; bearer possession alone stays forbidden.
    if (method === "POST" && pathname === "/api/auth/pairing-codes") {
      const parsed = await readJsonBody(req, res, { allowEmpty: true, maxBytes: AUTH_BODY_MAX_BYTES });
      if (!parsed.ok) return;
      if (!context.gatewayAuthToken) return json(res, { error: "Gateway auth token is not configured" }, 503);
      const bearer = hasGatewayBearerAuth(req.headers, context.gatewayAuthToken);
      if (bearer) {
        return json(res, { error: "Pairing codes require an authenticated browser session; bearer tokens cannot mint browser pairing material" }, 403);
      }
      if (rejectScopedIdentityGrant(req, res, "auth pairing-code mint", context)) return;
      const localCaller = isLoopback(req.socket.remoteAddress)
        && isLoopbackHost(Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host);
      if (!localCaller) return json(res, { error: "Pairing codes can only be created locally" }, 403);

      const body = parsed.body && typeof parsed.body === "object" ? parsed.body as Record<string, unknown> : {};
      const challengeId = typeof body.challengeId === "string" ? body.challengeId : undefined;
      if (challengeId) {
        if (!consumePairingChallenge(hundredfoldHome, challengeId)) {
          return json(res, { error: "Missing, invalid, expired, or already used pairing challenge" }, 403);
        }
      } else {
        const auth = authenticateGatewayRequest(req, context.gatewayAuthToken, hundredfoldHome);
        if (!auth.ok) return json(res, { error: auth.reason || "Unauthorized" }, 403);
      }
      const issued = issuePairingCode(createFilePairingCodeStore(hundredfoldHome));
      return json(res, {
        status: "ok",
        code: issued.code,
        expiresAt: new Date(issued.expiresAt).toISOString(),
        ttlSeconds: Math.floor((issued.expiresAt - Date.now()) / 1000),
      });
    }

    // POST /api/auth/pair — exchange a one-time pairing code for the HttpOnly
    // browser cookie used by APIs and WebSockets.
    if (method === "POST" && pathname === "/api/auth/pair") {
      if (rejectScopedIdentityGrant(req, res, "auth pair", context)) return;
      const parsed = await readJsonBody(req, res, { maxBytes: AUTH_BODY_MAX_BYTES });
      if (!parsed.ok) return;
      const body = parsed.body && typeof parsed.body === "object" ? parsed.body as Record<string, unknown> : {};
      const code = typeof body.code === "string" ? body.code : undefined;
      const ok = consumePairingCode(createFilePairingCodeStore(hundredfoldHome), code);
      if (!ok || !context.gatewayAuthToken) return json(res, { error: "Invalid or expired pairing code" }, 401);
      const session = createAuthSession(hundredfoldHome, req, { kind: "remote" });
      res.setHeader("Set-Cookie", authCookieHeaders(session.secret, session.device.id, hundredfoldHome, requestArrivedOverHttps(req)));
      return json(res, { status: "ok", authRequired: true, device: { ...session.device, current: true } });
    }

    // GET /api/auth/devices — authenticated browser list for Settings > Pairing.
    if (method === "GET" && pathname === "/api/auth/devices") {
      const auth = authenticateGatewayRequest(req, context.gatewayAuthToken, hundredfoldHome);
      if (!auth.ok) return json(res, { error: auth.reason || "Unauthorized" }, 401);
      touchAuthSession(hundredfoldHome, req);
      return json(res, { devices: listAuthSessions(hundredfoldHome, currentAuthDeviceId(req.headers, hundredfoldHome)) });
    }

    // DELETE /api/auth/devices/:id — shared unpair primitive used by Settings
    // and the CLI. Deleting the current browser also clears its cookies.
    if (method === "DELETE" && pathname.startsWith("/api/auth/devices/")) {
      const auth = authenticateGatewayRequest(req, context.gatewayAuthToken, hundredfoldHome);
      if (!auth.ok) return json(res, { error: auth.reason || "Unauthorized" }, 401);
      const rawDeviceId = pathname.slice("/api/auth/devices/".length);
      let deviceId = "";
      try {
        deviceId = decodeURIComponent(rawDeviceId);
      } catch {
        return badRequest(res, "Invalid paired browser id");
      }
      if (!deviceId) return badRequest(res, "Missing paired browser id");
      const currentDevice = currentAuthDeviceId(req.headers, hundredfoldHome);
      const removed = revokeAuthSession(hundredfoldHome, deviceId);
      if (!removed) return json(res, { error: "Paired browser not found" }, 404);
      const current = Boolean(currentDevice && currentDevice === deviceId);
      if (current) res.setHeader("Set-Cookie", clearAuthCookieHeaders(hundredfoldHome));
      return json(res, { status: "ok", current });
    }

    // POST /api/auth/logout — forget this browser by clearing the auth cookie.
    if (method === "POST" && pathname === "/api/auth/logout") {
      const parsed = await readJsonBody(req, res, { allowEmpty: true, maxBytes: AUTH_BODY_MAX_BYTES });
      if (!parsed.ok) return;
      const currentDevice = currentAuthDeviceId(req.headers, hundredfoldHome);
      if (currentDevice) revokeAuthSession(hundredfoldHome, currentDevice);
      res.setHeader("Set-Cookie", [...clearAuthCookieHeaders(hundredfoldHome), ...signOutUserSession(req, context.accounts)]);
      return json(res, { status: "ok" });
    }

    // GET /api/status
    if (method === "GET" && pathname === "/api/status") {
      const config = context.getConfig();
      // Only running rows can be "live running" (isSessionLiveRunning short-circuits
      // on status!=='running'), so hydrate just those (~handful, idx_sessions_status)
      // instead of materializing + JSON-parsing every session to count them.
      const registry = registryStatus(() => {
        const running = listSessions({ status: "running" }).filter((s) => isSessionLiveRunning(s, context)).length;
        return { total: countSessions(), running, active: running };
      });
      const connectors = Object.fromEntries(
        Array.from(context.connectors.values()).map((connector) => [connector.name, connector.getHealth()]),
      );
      return json(res, {
        status: registry.status,
        database: registry.database,
        version: getPackageVersion(),
        uptime: Math.floor((Date.now() - context.startTime) / 1000),
        port: config.gateway.port || 7777,
        // Derived from the model registry (single source of truth) so engine
        // availability stays consistent with /api/engines instead of drifting.
        engines: {
          default: config.engines.default,
          ...Object.fromEntries(Object.entries(withEngineHealth(getModelRegistry(config), config)).map(([name, entry]) => [
            name, { model: entry.defaultModel, available: entry.available, health: entry.health },
          ])),
        },
        sessions: registry.sessions,
        connectors,
      });
    }

    // POST /api/system/restart — spawn the detached restart helper from the
    // gateway process itself, after the HTTP response has been flushed.
    if (method === "POST" && pathname === "/api/system/restart") {
      const auth = authenticateGatewayRequest(req, context.gatewayAuthToken, hundredfoldHome);
      if (!auth.ok) return json(res, { error: auth.reason || "Unauthorized" }, 401);
      if (process.env.HUNDREDFOLD_CONTAINER === "1") {
        return json(res, {
          code: "container_restart_unsupported",
          error: CONTAINER_RESTART_UNSUPPORTED_MESSAGE,
        }, 409);
      }
      const requestingSessionId = headerValue(req, wireHeader("session-id"))?.trim();
      if (requestingSessionId) {
        const requestingSession = getSession(requestingSessionId);
        const completed = markRunningQueueItemsCompletedForSession(requestingSessionId);
        if (completed > 0) {
          logger.info(`Completed ${completed} active queue item(s) for restart-requesting session ${requestingSessionId}`);
        }
        const transportMeta = (requestingSession?.transportMeta && typeof requestingSession.transportMeta === "object" && !Array.isArray(requestingSession.transportMeta))
          ? { ...(requestingSession.transportMeta as JsonObject) }
          : {};
        transportMeta[RESTART_ACK_META_KEY] = new Date().toISOString();
        updateSession(requestingSessionId, {
          status: "idle",
          lastActivity: new Date().toISOString(),
          lastError: null,
          transportMeta,
        });
      }
      const restartGateway = context.restartGateway ?? restartDetached;
      logger.info("Gateway restart requested via API");
      const timer = setTimeout(() => {
        try {
          restartGateway({ port: context.runtimePort ?? context.config.gateway.port ?? 7777 });
        } catch (err) {
          logger.error(`Failed to spawn gateway restart helper: ${err instanceof Error ? err.stack : err}`);
        }
      }, 50);
      timer.unref?.();
      return json(res, { status: "restarting" });
    }

    // GET /api/instances — active/pinned host workspaces with server-resolved
    // launch URLs. The browser never guesses localhost or proxy/Tailscale ports.
    if (method === "GET" && pathname === "/api/instances") {
      let instances = (context.loadWorkspaceInstances ?? loadInstances)();
      const currentHome = resolveHomeIdentity(context.hundredfoldHome ?? HUNDREDFOLD_HOME);
      const currentOrigin = requestWorkspaceOrigin(req);
      const mappings = await (context.readWorkspaceAccessMappings ?? readTailscaleServeMappings)();
      const runningCheck = context.checkWorkspaceRunning ?? defaultWorkspaceRunning;
      const runtime = await Promise.all(instances.map(async (instance) => {
        const current = resolveHomeIdentity(instance.home) === currentHome;
        return { instance, current, running: await runningCheck(instance, current) };
      }));

      // Learn the current browser-facing origin for generic reverse proxies.
      // Keep separate local/remote observations so localhost never overwrites a
      // working remote URL, and prefer an exact provider mapping when present.
      const currentRow = runtime.find((row) => row.current);
      if (currentRow) {
        const parsedOrigin = new URL(currentOrigin);
        const local = isLoopbackHost(parsedOrigin.host);
        const providerOrigin = mappings.find((mapping) => mapping.internalPort === currentRow.instance.port)?.externalUrl;
        const observed = providerOrigin ?? currentOrigin;
        const accessUrls = { ...currentRow.instance.accessUrls, [local ? "local" : "remote"]: observed };
        if (currentRow.instance.accessUrls?.[local ? "local" : "remote"] !== observed) {
          instances = instances.map((instance) => instance.id === currentRow.instance.id ? { ...instance, accessUrls } : instance);
          (context.saveWorkspaceInstances ?? saveInstances)(instances);
          currentRow.instance = { ...currentRow.instance, accessUrls };
        }
      }

      return json(res, runtime
        .filter(({ instance, current, running }) => current || running || instance.pinned === true)
        .map(({ instance, current, running }) => workspaceView(instance, {
          current,
          running,
          switchUrl: resolveInstanceSwitchUrl({ instance, currentOrigin, tailscaleMappings: mappings }),
        })));
    }

    // POST /api/instances — create + start a clean workspace, clone safe local
    // access configuration, and return a one-use fragment credential so the
    // operator lands directly in the new instance's onboarding wizard.
    if (method === "POST" && pathname === "/api/instances") {
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      const body = parsed.body && typeof parsed.body === "object" ? parsed.body as Record<string, unknown> : {};
      if (typeof body.name !== "string" || !body.name.trim()) return badRequest(res, "Workspace name is required");
      if (body.port !== undefined && (typeof body.port !== "number" || !Number.isSafeInteger(body.port))) {
        return badRequest(res, "port must be an integer");
      }
      const currentConfig = context.getConfig();
      const currentPort = context.runtimePort ?? currentConfig.gateway.port ?? 7777;
      // The configured host, not the one HUNDREDFOLD_HOST resolved: this goes into the NEW
      // workspace's config.yaml, and the variable describes this container, not that
      // home. Undefined leaves the new config's own loopback default alone.
      const envHost = gatewayEnvOverrides().host;
      const configuredHost = currentConfig.gateway.host;
      let created: CreateInstanceResult;
      try {
        created = await (context.createWorkspaceInstance ?? createInstance)({
          name: body.name,
          port: body.port as number | undefined,
          currentPort,
          gatewayHost: configuredHost === envHost ? undefined : configuredHost,
          authRequired: shouldRequireGatewayAuth(currentConfig),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const conflict = /already exists|already in use/i.test(message);
        const invalid = /workspace name|port must/i.test(message);
        return json(res, { error: message }, conflict ? 409 : invalid ? 400 : 500);
      }
      const currentOrigin = requestWorkspaceOrigin(req);
      const mappings = await (context.readWorkspaceAccessMappings ?? readTailscaleServeMappings)();
      const switchOrigin = resolveInstanceSwitchUrl({
        instance: created.instance,
        currentOrigin,
        tailscaleMappings: mappings,
      });
      const code = context.issueWorkspacePairingCode
        ? context.issueWorkspacePairingCode(created.instance.home)
        : issuePairingCode(createFilePairingCodeStore(created.instance.home)).code;
      const launchUrl = new URL("/", switchOrigin);
      launchUrl.searchParams.set("onboarding", "1");
      launchUrl.hash = new URLSearchParams({ "hundredfold-pair": code }).toString();
      return json(res, {
        instance: workspaceView(created.instance, { running: true, current: false, switchUrl: switchOrigin }),
        launchUrl: launchUrl.toString(),
        ...(created.warning ? { warning: created.warning } : {}),
      }, 201);
    }

    // POST /api/instances/:id/start — start an existing offline workspace with
    // its registered home/port, provision matching remote access when possible,
    // and return a server-resolved URL for the browser to open.
    const workspaceStartParams = matchRoute("/api/instances/:id/start", pathname);
    if (method === "POST" && workspaceStartParams) {
      const instances = (context.loadWorkspaceInstances ?? loadInstances)();
      const instance = instances.find((candidate) => candidate.id === workspaceStartParams.id);
      if (!instance) return json(res, { error: "Workspace not found" }, 404);

      const currentHome = resolveHomeIdentity(context.hundredfoldHome ?? HUNDREDFOLD_HOME);
      const current = resolveHomeIdentity(instance.home) === currentHome;
      const runningCheck = context.checkWorkspaceRunning ?? defaultWorkspaceRunning;
      let started: StartInstanceResult = { instance };
      if (!await runningCheck(instance, current)) {
        try {
          started = await (context.startWorkspaceInstance ?? startInstance)({
            instance,
            currentPort: context.runtimePort ?? context.getConfig().gateway.port ?? 7777,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return json(res, { error: message }, /already in use|already running/i.test(message) ? 409 : 500);
        }
      }

      const currentOrigin = requestWorkspaceOrigin(req);
      const mappings = await (context.readWorkspaceAccessMappings ?? readTailscaleServeMappings)();
      return json(res, {
        ...workspaceView(started.instance, {
          running: true,
          current,
          switchUrl: resolveInstanceSwitchUrl({ instance: started.instance, currentOrigin, tailscaleMappings: mappings }),
        }),
        ...(started.warning ? { warning: started.warning } : {}),
      });
    }

    // `/api/search/*` — moved to search-api.ts when the global route was added:
    // api.ts is at its size budget and cannot hold a fifth search route.
    if (await handleSearchApi(req, res, { method, pathname, url }, {
      context,
      compactSessionSummary,
      resolveNeedsAttentionTarget: (requested) => resolveNeedsAttentionTarget(req, res, requested, context),
      visibility: () => requestVisibility(req, context),
      noteReader: () => appReader(initDb(), { req, ...noteSignIn(req, context, context.getConfig()) }),
    })) return;

    if (await handleUsageAnalyticsApi(res, { method, pathname, url }, context, () => requestVisibility(req, context))) return;

    // GET /api/cost/report — GRS-020c cost-only read surface. Deterministic
    // aggregate over existing sessions.total_cost/total_turns/unpriced_turns; no budgets,
    // thresholds, work-item joins, or mutation.
    if (method === "GET" && pathname === "/api/cost/report") {
      const groupBy = readCleanSearchParam(url, "groupBy") || "employee";
      if (groupBy !== "employee" && groupBy !== "day") return badRequest(res, 'groupBy must be "employee" or "day"');
      const parseIso = (name: "since" | "until"): string | undefined => {
        const raw = readCleanSearchParam(url, name);
        if (!raw) return undefined;
        if (Number.isNaN(Date.parse(raw))) return "";
        return new Date(raw).toISOString();
      };
      const since = parseIso("since");
      if (since === "") return badRequest(res, "since must be an ISO-8601 timestamp");
      const until = parseIso("until");
      if (until === "") return badRequest(res, "until must be an ISO-8601 timestamp");
      const employee = readCleanSearchParam(url, "employee") || undefined;
      const limit = Math.max(1, Math.min(parseInt(url.searchParams.get("limit") || "100", 10) || 100, 100));
      const report = getCostReport({ groupBy, since, until, employee, limit });
      return json(res, {
        ...report,
        hint: "Costs are engine-reported per session. unpricedTurns had no known cost and are missing from cost, so above zero the real spend may be higher.",
      });
    }

    // Notes is the editable projection of knowledge/**/*.md. docs/ remains on
    // the legacy read-only knowledge surface and cannot enter these routes.
    if (method === "GET" && pathname === "/api/notes") {
      const q = readCleanSearchParam(url, "q") ?? undefined;
      if (q && q.length > SEARCH_QUERY_ROUTE_CHAR_CAP) {
        return badRequest(res, `q is too long (${q.length} chars, max ${SEARCH_QUERY_ROUTE_CHAR_CAP}) — shorten the query`);
      }
      const chat = agentNotesFor(context, resolveScopedWriteCallerIdentity(req, context));
      const words = peopleWords(q);
      if (chat && words !== undefined) return listForAgent(res, chat, words);
      // The Notes search box asks for the words round each match too; a list nobody asks them of is as it was.
      const found = url.searchParams.has("found");
      return json(res, { ...listNotes({ home: hundredfoldHome, found, ...(q ? { query: q } : {}) }), ...(chat ? { peopleHint: PEOPLE_HINT } : {}) });
    }

    if (method === "GET" && pathname === "/api/notes/read") {
      const rawPath = url.searchParams.get("path");
      if (rawPath !== null && hasControlBytes(rawPath)) {
        return badRequest(res, "path contains control bytes — pass a path returned by list_notes exactly");
      }
      if (!rawPath) return badRequest(res, "path is required");
      const chat = agentNotesFor(context, resolveScopedWriteCallerIdentity(req, context));
      if (chat && isPeoplePath(rawPath)) return await readForAgent(res, chat, rawPath);
      const result = readNote(rawPath, hundredfoldHome);
      if (!result.ok) return noteStoreFailureResponse(res, result);
      // A person who may copy this one is told so. What an agent is answered is the same as ever.
      const config = context.getConfig();
      const copy = mayCopyToOwn(initDb(), { ...noteSignIn(req, context, config), req }, config.context?.alwaysInclude, result.value.path);
      return json(res, { note: copy ? { ...result.value, copy: true } : result.value });
    }

    if (method === "POST" && pathname === "/api/notes") {
      const parsed = await readJsonBody(req, res, { maxBytes: NOTES_BODY_ROUTE_MAX_BYTES });
      if (!parsed.ok) return;
      const body = parsed.body && typeof parsed.body === "object" && !Array.isArray(parsed.body)
        ? parsed.body as Record<string, unknown>
        : {};
      if (typeof body.title !== "string") return badRequest(res, "title is required and must be a string");
      if (body.body !== undefined && typeof body.body !== "string") return badRequest(res, "body must be a string");
      if (body.folder !== undefined && typeof body.folder !== "string") return badRequest(res, "folder must be a string");
      const caller = resolveScopedWriteCallerIdentity(req, context);
      const chat = agentNotesFor(context, caller);
      if (chat && meansPeople(body.folder)) return await createForAgent(res, chat, { title: body.title, body: body.body ?? "", folder: body.folder as string });
      if (refuseNoteCreate(res, context.getConfig(), caller, { title: body.title, folder: typeof body.folder === "string" ? body.folder : "" })) return;
      const result = createNote({
        title: body.title,
        ...(typeof body.body === "string" ? { body: body.body } : {}),
        ...(typeof body.folder === "string" ? { folder: body.folder } : {}),
      }, hundredfoldHome);
      if (!result.ok) return noteStoreFailureResponse(res, result);
      context.emit("notes:changed", { path: result.value.path, revision: result.value.revision, action: "created" });
      return json(res, { note: result.value }, 201);
    }

    if (method === "PUT" && pathname === "/api/notes") {
      const parsed = await readJsonBody(req, res, { maxBytes: NOTES_BODY_ROUTE_MAX_BYTES });
      if (!parsed.ok) return;
      const body = parsed.body && typeof parsed.body === "object" && !Array.isArray(parsed.body)
        ? parsed.body as Record<string, unknown>
        : {};
      if (typeof body.path !== "string") return badRequest(res, "path is required and must be a string");
      if (typeof body.expectedRevision !== "string") return badRequest(res, "expectedRevision is required and must be a string");
      for (const field of ["title", "body", "append"] as const) {
        if (body[field] !== undefined && typeof body[field] !== "string") return badRequest(res, `${field} must be a string`);
      }
      if (body.body !== undefined && body.append !== undefined) return badRequest(res, "body and append are mutually exclusive");
      if (body.title === undefined && body.body === undefined && body.append === undefined) {
        return badRequest(res, "at least one of title, body, or append is required");
      }
      const caller = resolveScopedWriteCallerIdentity(req, context);
      const chat = agentNotesFor(context, caller);
      if (chat && isPeoplePath(body.path)) {
        const { path, expectedRevision, title, body: text, append } = body as Record<string, string>;
        return await updateForAgent(res, chat, { path: path!, expectedRevision: expectedRevision!, title, body: text, append });
      }
      if (refuseNoteUpdate(res, context.getConfig(), caller, body.path)) return;
      const result = updateNote({
        path: body.path,
        expectedRevision: body.expectedRevision,
        ...(typeof body.title === "string" ? { title: body.title } : {}),
        ...(typeof body.body === "string" ? { body: body.body } : {}),
        ...(typeof body.append === "string" ? { append: body.append } : {}),
      }, hundredfoldHome);
      if (!result.ok) return noteStoreFailureResponse(res, result);
      context.emit("notes:changed", { path: result.value.path, revision: result.value.revision, action: "updated" });
      return json(res, { note: result.value });
    }


    // GET /api/knowledge/search — GRS-020b: deterministic token-AND search over
    // the two allowlisted knowledge roots (knowledge/ + docs/, .md only).
    // Snippets only, never bodies; query is control-stripped + length-capped
    // (the GRS-020a hardening, reused).
    if (method === "GET" && pathname === "/api/knowledge/search") {
      const q = readCleanSearchParam(url, "q");
      if (!q) return badRequest(res, "q is required");
      if (q.length > SEARCH_QUERY_ROUTE_CHAR_CAP) {
        return badRequest(res, `q is too long (${q.length} chars, max ${SEARCH_QUERY_ROUTE_CHAR_CAP}) — shorten the query`);
      }
      const chat = agentNotesFor(context, resolveScopedWriteCallerIdentity(req, context));
      const words = peopleWords(q);
      if (chat && words !== undefined) return searchForAgent(res, chat, q, words);
      return json(res, { query: q, results: searchKnowledge(q, hundredfoldHome), ...(chat ? { peopleHint: PEOPLE_HINT } : {}) });
    }

    // GET /api/knowledge/read — read ONE file inside the active Hundredfold instance.
    // SECURITY-CRITICAL: the store enforces instance-root containment, so
    // `..`, absolute paths, symlink escapes and bad offsets are refused (400/403). This route is
    // deliberately SEPARATE from the operator/UI GET /api/files/read.
    if (method === "GET" && pathname === "/api/knowledge/read") {
      // GRS-020b-fix: REJECT control bytes on the RAW path — never strip. The
      // shared readCleanSearchParam STRIPS control bytes (correct for free-text
      // search queries) which would silently REPAIR a `%00`-tampered path into a
      // valid one and read it (the claimed "%00 -> 400" contract failing). The
      // security-critical read surface rejects on the raw param first; the store
      // primitive mirrors the same reject as defense-in-depth.
      const rawPath = url.searchParams.get("path");
      if (rawPath !== null && hasControlBytes(rawPath)) {
        return badRequest(res, "path contains control bytes");
      }
      const rel = readCleanSearchParam(url, "path");
      if (!rel) return badRequest(res, 'path is required — use a relative path inside the Hundredfold instance, e.g. "knowledge/some-file.md"');
      const result = readKnowledgeFile(rel, hundredfoldHome, Number(url.searchParams.get("offset") ?? 0));
      // A file of a chat closed to the caller is not there for them, whatever the read made of it.
      if ((result.ok || result.reason !== "invalid-path") && !new FileAccess(requestVisibility(req, context)).canReadPath(path.resolve(hundredfoldHome, rel))) {
        return json(res, { error: `no such instance file: ${rel}` }, 404);
      }
      if (!result.ok) {
        if (result.reason === "forbidden") return json(res, { error: result.detail }, 403);
        if (result.reason === "not-found") return json(res, { error: result.detail }, 404);
        return badRequest(res, result.detail);
      }
      // A person's own employee's file carries its persona, which is its person's alone.
      const head = result.offset > 0 ? readKnowledgeFile(rel, hundredfoldHome, 0) : result;
      if (head.ok && readsUnreadablePersona(hundredfoldHome, rel, head.content, personaReaderOfReader(requestReader(req, context)))) {
        return json(res, { error: `no such instance file: ${rel}` }, 404);
      }
      const { ok: _ok, ...payload } = result;
      return json(res, payload);
    }

    if (method === "GET" && pathname === "/api/pins") {
      return json(res, { pins: listChatPins() });
    }

    if (method === "POST" && pathname === "/api/pins") {
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      const key = (parsed.body as { key?: unknown }).key;
      if (typeof key !== "string" || !key.trim()) return badRequest(res, "key must be a non-empty string");
      pinChat(key.trim());
      context.emit("pins:changed", {});
      return json(res, { status: "pinned" });
    }

    const pinParams = matchRoute("/api/pins/:key", pathname);
    if (method === "DELETE" && pinParams) {
      unpinChat(pinParams.key);
      context.emit("pins:changed", {});
      return json(res, { status: "unpinned" });
    }

    // GET /api/sessions: the list, in its own module (api.ts is over its size budget).
    if (await handleSessionsListApi(res, { method, pathname, url }, { serialize: (sessions) => serializeSessionList(sessions, context), portalSlug: () => context.getConfig().portal?.portalName, visibility: () => requestVisibility(req, context) })) return;

    // GET /api/sessions/:id/waits: what the session waits on, in its own module (api.ts is over its size budget).
    if (handleSessionWaitsApi(res, { method, pathname, url }, {
      holdingCapacity: (all) => sessionsHoldingEngineCapacity(all, context),
      statusOf: (waiting) => effectiveSessionStatus(waiting, currentRuntimeActivity(waiting, context)),
      engines: (waiting) => [context.sessionManager.getEngine(waiting.engine), context.ptyViewEngines?.[waiting.engine]],
      employeeDisplayName: (employee) => orgRegistry(context.getConfig()).get(employee)?.displayName ?? null,
      callerDepartment: () => resolveScopedCaller(resolveScopedWriteCallerIdentity(req, context))?.department ?? null,
      visibility: () => requestVisibility(req, context),
    })) return;

    // GET /api/sessions/:id/tool-details/:toolId: a cut tool call's whole input and output, in its own module.
    if (handleToolDetailsApi(res, { method, pathname, url })) return;

    // GET /api/sessions/:id/subagents/:agentId/transcript: a background sub-agent's conversation, in its own module.
    if (handleSubagentTranscriptApi(res, { method, pathname, url }, {
      claudeSessionId: (parent) => getEngineSessionRef(parent, "claude").id,
      transcriptOf: findTranscriptOfSession,
      callerDepartment: () => resolveScopedCaller(resolveScopedWriteCallerIdentity(req, context))?.department ?? null,
    })) return;

    // GET /api/sessions/:id/messages?before=<messageId>&limit=N
    // Bounded older-history page for seamless transcript prepending in the web UI.
    let params = matchRoute("/api/sessions/:id/messages", pathname);
    if (method === "GET" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      const limit = parseMessageLimit(url.searchParams.get("limit"), 100);
      const before = url.searchParams.get("before") || undefined;
      const page = getMessagePage(params.id, { before, limit });
      return json(res, page);
    }

    // GET /api/sessions/:id
    params = matchRoute("/api/sessions/:id", pathname);
    if (method === "GET" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      const includeMessages = url.searchParams.get("messages") !== "0";
      const lastN = parseMessageLimit(url.searchParams.get("last"), 0);
      // `thinking=0`: a reader that is an agent leaves the model's thinking out; the chat view keeps it.
      const withoutThinking = url.searchParams.get("thinking") === "0";
      const page = includeMessages && lastN > 0
        ? getMessagePage(params.id, { limit: lastN, withoutThinking })
        : null;
      const storedMessages = includeMessages
        ? page ? page.messages : getMessages(params.id).filter((message) => !withoutThinking || message.role !== "thinking")
        : [];
      // While a turn runs, the text block it is streaming comes from the turn's writer
      // and is read in the same tick as the rows: the stored row of that block trails
      // the stream by up to one flush, and a view opened now lines the live deltas up
      // against this text by their offsets.
      const liveStream = includeMessages && session.status === "running"
        ? getLiveStreamBlock(session.id, session.attemptToken)
        : null;
      const streamed = liveStream?.messageId
        ? storedMessages.map((message) => message.id === liveStream.messageId ? { ...message, content: liveStream.text } : message)
        : storedMessages;
      // A message is logged when it is accepted. One still waiting behind a turn says so,
      // or a reader takes it for read.
      const waiting = streamed.length > 0 ? pendingTurnMessageIds(session.id, session.sessionKey || session.sourceRef || session.id) : null;
      const messages = waiting && waiting.size > 0
        ? streamed.map((message) => waiting.has(message.id) ? { ...message, queued: true } : message)
        : streamed;

      // Backfill from Claude Code's JSONL transcript if our DB has no messages.
      // Run async + transactional so the GET doesn't block on multi-MB JSONL
      // parsing + N individual INSERTs. Subsequent GETs will see the messages
      // once the backfill finishes; this one returns whatever is in DB now.
      const claudeSessionId = getEngineSessionRef(session, "claude").id;
      if (includeMessages && messages.length === 0 && session.engine === "claude" && claudeSessionId) {
        scheduleTranscriptBackfill(params.id, claudeSessionId, claudeProfileForSession(session), context);
      } else if (includeMessages && session.engine === "claude") {
        // On-load safety net for PTY-native (CLI-typed) turns whose unclaimed
        // Stop was missed entirely: fire-and-forget a transcript tail sync.
        // Cheap (one stat() in the common case) and never delays this GET —
        // the frontend refetches on `session:external-turn`.
        scheduleOnLoadTailSync(params.id, context.emit, {
          resolveEmployee: (slug) => orgRegistry(context.getConfig()).get(slug),
        });
      }

      // Who the session is attributed to, for the instance's own callers: an email is not for a scoped session's eyes.
      const attribution = resolveScopedWriteCallerIdentity(req, context).kind === "operator"
        ? { userEmail: accountEmailOf(session.userId, context.accounts) }
        : {};
      return json(res, withFallbackView({
        ...serializeSessionResponse(session, context),
        ...attribution,
        ...(includeMessages ? { messages } : {}),
        ...(liveStream ? { liveStream } : {}),
        ...(page ? { messagesPage: { hasOlder: page.hasOlder } } : {}),
      }, session, context, resolveScopedCaller(resolveScopedWriteCallerIdentity(req, context)) !== null));
    }

    // PUT|PATCH /api/sessions/:id — update title and/or mid-chat model/effort
    params = matchRoute("/api/sessions/:id", pathname);
    if ((method === "PUT" || method === "PATCH") && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      const _parsed = await readJsonBody(req, res);
      if (!_parsed.ok) return;
      const body = _parsed.body as any;
      const updates: UpdateSessionFields = {};
      if (body.title !== undefined) {
        if (typeof body.title !== "string") return badRequest(res, "title must be a string");
        const trimmed = body.title.trim();
        if (!trimmed) return badRequest(res, "title must not be empty");
        updates.title = trimmed.slice(0, 200);
      }
      // A title is words in the chat: it takes the marks of the session that gives it, where the token names one.
      const write = () => handOver(resolveScopedWriteCallerIdentity(req, context), () => updateSession(session.id, updates), (written) => [updates.title === undefined ? undefined : written?.id]);
      const fallbackPatch = parseFallbackModePatch(body.fallbackMode);
      if (!fallbackPatch.ok) return badRequest(res, fallbackPatch.error);
      if (fallbackPatch.mode !== undefined) updates.fallbackMode = fallbackPatch.mode;
      const targetPatch = applyFallbackTargetPatch(body.fallbackTarget, session, context, updates);
      if (!targetPatch.ok) return badRequest(res, targetPatch.error);
      // `applyToChildren`: the fallback change goes to the sessions beneath this one too, checked for all of them first.
      const cascadePlan = planSessionCascade(body, session.id, updates, context);
      if (!cascadePlan.ok) return json(res, cascadePlan.body, 400);
      const configForPatch = context.getConfig();
      let requestedEngine: string | undefined;
      if (body.engine !== undefined) {
        if (typeof body.engine !== "string" || !body.engine.trim()) {
          return badRequest(res, "engine must be a non-empty string");
        }
        requestedEngine = body.engine.trim();
        if (namesOwnLogin(requestedEngine)) {
          return badRequest(res, `engine "${requestedEngine}" names the own login, which is chosen when a session is created; to move an existing session to it send "profile": null, and keep engine an engine name`);
        }
        if (namesClaudeProfile(requestedEngine)) {
          return badRequest(res, `engine "${requestedEngine}" names a Claude profile, which is chosen when a session is created; to change it afterwards send "profile", and keep engine an engine name`);
        }
        // A held chat can run on Claude Code or opencode only, and its next turn is checked on whichever it is moved to.
        if (isHeldSession(session.id) && !isHeldEngine(body.engine.trim())) {
          return badRequest(res, "this chat can move only between engines that can hold it");
        }
      }

      const profileField = parseProfileField(body.profile);
      if (!profileField.ok) return badRequest(res, profileField.error);
      // An engine or profile move: the operator's switch (park, history pointer, notice). Anything else falls through to model/effort.
      const moved = patchSessionTarget({
        session,
        config: configForPatch,
        emit: context.emit,
        body: { engine: requestedEngine, profile: profileField.profile, model: body.model, effortLevel: body.effortLevel },
        busy: blocksEngineSwitch(getSessionTransportState(session, context)),
      });
      if (moved.kind === "refused") return badRequest(res, moved.error);
      // A session balanced onto its own login, sent to it unbalanced: the pick goes with whatever else the request changes.
      if (moved.kind === "none" && moved.transportMeta) updates.transportMeta = moved.transportMeta;
      if (moved.kind === "switched") {
        const switched = Object.keys(updates).length > 0 ? write() ?? moved.session : moved.session;
        context.emit("session:updated", { sessionId: params.id });
        return json(res, withFallbackView(serializeSessionResponse(switched, context), switched, context));
      }

      // Mid-chat model / effort switch (applies from the next turn). Validated
      // against the current engine unless this request intentionally switched
      // engines above.
      if (body.model !== undefined || body.effortLevel !== undefined) {
        const engineConfigForPatch =
          (configForPatch.engines as unknown as Record<string, { model?: string } | undefined>)[session.engine] ?? {};
        const patch = validateSessionPatch(configForPatch, session.engine, session.model, body, {
          engineSessionId: getEngineSessionRef(session, session.engine).id,
          defaultModel: engineConfigForPatch.model,
        });
        if (!patch.ok) return badRequest(res, patch.error || "invalid model/effort");
        if (patch.updates?.model !== undefined) {
          updates.model = patch.updates.model;
          // A model named on an opencode session is an account the operator chose: the balancer's pick no longer describes it.
          const unpicked = metaWithoutPickForModel(session, patch.updates.model);
          if (unpicked) updates.transportMeta = unpicked;
        }
        if (patch.updates?.effortLevel !== undefined) updates.effortLevel = patch.updates.effortLevel;
      }
      if (Object.keys(updates).length === 0) return badRequest(res, "no valid fields to update");
      const updated = write();
      if (!updated) return notFound(res);
      context.emit("session:updated", { sessionId: params.id });
      const cascade = cascadePlan.run?.();
      const answer = withFallbackView(serializeSessionResponse(updated, context), updated, context);
      return cascade ? json(res, { ...answer, cascade }, cascade.failed.length > 0 ? 207 : 200) : json(res, answer);
    }

    // DELETE /api/sessions/:id
    params = matchRoute("/api/sessions/:id", pathname);
    if (method === "DELETE" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);

      if (session.workItemId) {
        preserveLinkedAttempt(context, session, "Interrupted: deletion refused for linked execution attempt");
        return json(res, {
          error: "Linked execution attempts are durable Todo evidence and cannot be deleted",
          preserved: true,
          sessionId: session.id,
          workItemId: session.workItemId,
        }, 409);
      }

      // A detachment row is the link of record for spend and history, so the session is
      // preserved before anything is torn down: its turn keeps running and its queue stays.
      if (hasTodoDetachmentRow(session.id)) {
        return json(res, {
          error: "Sessions detached from a Todo are durable Todo history and cannot be deleted",
          preserved: true,
          sessionId: session.id,
          workItemId: null,
        }, 409);
      }

      // Tear down any live/warm engine processes for this session before deleting it.
      // kill() is safe to call unconditionally — it's a no-op when nothing is running.
      logger.info(`Killing engine process for deleted session ${params.id}`);
      killSessionEngines(context, session, "Interrupted: session deleted");
      endSessionAllowance(session);
      context.sessionManager.getQueue().clearQueue(session.sessionKey || session.sourceRef || session.id);

      const deleted = deleteSession(params.id);
      if (!deleted) return notFound(res);
      cleanUpDeletedSession(params.id);
      logger.info(`Session deleted: ${params.id}`);
      context.emit("session:deleted", { sessionId: params.id });
      context.emit("pins:changed", {});
      return json(res, { status: "deleted" });
    }

    // POST /api/sessions/:id/archive — reversible operator cleanup. The
    // session, transcript, and engine snapshot remain intact; normal list
    // queries simply omit its archived_at row until unarchived. Archiving does
    // not delete the Codex overlay either, but it does not exempt it from the
    // 14-day idle retention sweep (see startCodexSessionHomeSweeps).
    params = matchRoute("/api/sessions/:id/archive", pathname);
    if (method === "POST" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      const status = effectiveSessionStatus(session, currentRuntimeActivity(session, context));
      if (status === "running" || status === "waiting") {
        return json(res, { error: "Cannot archive a chat while it is running or waiting" }, 409);
      }
      const archived = archiveSession(params.id);
      if (!archived) return notFound(res);
      context.emit("session:updated", { sessionId: params.id });
      return json(res, serializeSessionResponse(archived, context));
    }

    // POST /api/sessions/:id/unarchive — restore a retained chat to normal
    // session lists without mutating its transcript or execution state.
    params = matchRoute("/api/sessions/:id/unarchive", pathname);
    if (method === "POST" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      const restored = unarchiveSession(params.id);
      if (!restored) return notFound(res);
      // Put back by hand, so a Todo's wait to archive it once idle no longer applies.
      deletePendingArchive(params.id);
      context.emit("session:updated", { sessionId: params.id });
      return json(res, serializeSessionResponse(restored, context));
    }

    // POST /api/sessions/:id/stop
    params = matchRoute("/api/sessions/:id/stop", pathname);
    if (method === "POST" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      if (isTerminalSession(session)) return json(res, { error: TERMINAL_HAS_NO_TURN }, 409);
      // GRS-017a — an agent-initiated stop (declared caller identity) is scoped
      // to the caller's OWN DESCENDANTS: cross-tree stops are a lateral
      // authority grab, so peers and ancestors are refused. Operator/UI calls
      // carry neither identity nor tool marker and keep today's full access.
      // A TOOL call that LOST its identity (marker, no caller header) fails
      // CLOSED — it must never fall through to this unrestricted operator path
      // (codex finding 2). Honor-system caveat (design §5): with a shared
      // bearer token the scoping is best-effort — it refuses to TEACH the
      // pattern, it cannot police curl.
      const stopCaller = resolveScopedWriteCallerIdentity(req, context);
      if (!callerMayActOnSession(res, session, stopCaller, {
        verb: "stop",
        instead: "Ask the operator or the session's parent instead.",
      })) return;
      const stopped = stopSession(context, session, effectiveSessionStatus(session, currentRuntimeActivity(session, context)),
        { stoppedBy: stopCaller.kind === "session" ? stopCaller.callerId : undefined });
      noteOwnerStopOfChat(session.id, stopped);
      // A stop on an idle session changes no status, so nothing else tells open pages (the Todo rail reads the stop mark).
      if (stopped.changed) context.emit("session:updated", { sessionId: params.id });
      return json(res, stopReply(params.id, stopped, sessionReader(requestVisibility(req, context))(session)));
    }

    // POST /api/sessions/:id/reset — clear stuck session state (stale engine IDs, errors)
    params = matchRoute("/api/sessions/:id/reset", pathname);
    if (method === "POST" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      if (isTerminalSession(session)) return json(res, { error: TERMINAL_HAS_NO_TURN }, 409);
      killSessionEngines(context, session, SESSION_RESET_INTERRUPTION_REASON);
      context.sessionManager.getQueue().clearQueue(session.sessionKey || session.sourceRef || session.id);
      // Read after the kill, which may have marked the row (an app's side session is settled by it).
      const meta = { ...(getSession(params.id)?.transportMeta || {}) } as Record<string, unknown>;
      delete meta["engineOverride"];
      delete meta["fallbackRun"]; // off a stand-in, so no run; the hops stay
      delete meta[LOST_CONVERSATION_META_KEY]; // a clean start is owed nothing of what was said before
      delete meta[UNHEARD_CONVERSATION_META_KEY];
      clearEngineSessionRefs(params.id);
      ptySnapshotStore.deleteSync(params.id);
      updateSession(params.id, {
        status: "interrupted",
        attemptOutcome: "interrupted",
        lastActivity: new Date().toISOString(),
        lastError: SESSION_RESET_INTERRUPTION_REASON,
        transportMeta: meta as any,
      });
      logger.info(`Session ${params.id} reset via API (cleared engine session refs, engineOverride, engineSessionId, lastError)`);
      context.emit("session:updated", { sessionId: params.id });
      return json(res, { status: "reset", sessionId: params.id });
    }

    // POST /api/sessions/:id/duplicate — duplicate a session (snapshot fork)
    params = matchRoute("/api/sessions/:id/duplicate", pathname);
    if (method === "POST" && params) {
      const source = getSession(params.id);
      if (!source) return notFound(res);
      if (!source.engineSessionId) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Session has no engine session ID — cannot duplicate" }));
        return;
      }

      let newSessionId: string | null = null;
      try {
        // 1. Duplicate session + messages in the registry
        const { session: newSession, messageCount } = duplicateSession(params.id, undefined, requestUserId(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.getConfig().gateway.userHeader));
        newSessionId = newSession.id;
        copyMarks(initDb(), params.id, newSession.id); // the copy holds the source's content, all its marks, though not its Todo link
        copyPinnedTodo(initDb(), params.id, newSession.id); // and so follows the same Todo's rules for memory
        // The copy has everybody behind its source, and whoever copied it (call C85).
        recordCopy(initDb(), params.id, newSession.id, behindOfWrite(req, context), noteBehindOfWrite(req, context));
        recordRequester(initDb(), newSession.id, requesterFromCaller(initDb(), resolveScopedWriteCallerIdentity(req, context), () => requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken), source.employee));

        // 2. Fork the engine session (Claude/Codex). For Claude, route through
        //    the interactive PTY fork (no `-p`) so the duplicate bills as
        //    cc_entrypoint=cli rather than the de-subsidized Agent-SDK headless
        //    pool. Codex ignores the interactive ctx (it just copies the JSONL).
        const interactive = source.engine === "claude" && context.interactiveClaudeEngine
          ? {
              sourceHundredfoldSessionId: params.id,
              engine: context.interactiveClaudeEngine,
              bin: context.getConfig().engines.claude.bin,
            }
          : undefined;
        const codex = source.engine === "codex"
          ? {
              sourceSessionsRoot: path.join(CODEX_HOMES_DIR, params.id, "sessions"),
              destinationSessionsRoot: path.join(CODEX_HOMES_DIR, newSession.id, "sessions"),
            }
          : undefined;
        const forkResult = await forkEngineSession(source.engine, source.engineSessionId, spawnCwd(source), { interactive, codex, claudeProfile: claudeProfileForSession(source), scopedSession: Boolean(sessionScopeDepartment(source)) });

        // 3. Store the new engine session ID
        recordEngineSessionId(newSession.id, newSession.engine, forkResult.engineSessionId, {
          model: newSession.model ?? undefined,
          effortLevel: newSession.effortLevel ?? undefined,
        });

        const result = getSession(newSession.id)!;
        logger.info(`Session duplicated: ${params.id} → ${newSession.id} (engine: ${forkResult.engineSessionId}, ${messageCount} messages)`);
        context.emit("session:created", { sessionId: newSession.id });
        return json(res, serializeSessionResponse(result, context));
      } catch (err: any) {
        // Clean up orphaned session if the engine fork failed after DB insert
        if (newSessionId) {
          try { deleteSession(newSessionId); } catch { /* best effort */ }
        }
        logger.error(`Failed to duplicate session ${params.id}: ${err.message}`);
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `Duplicate failed: ${err.message}` }));
        return;
      }
    }

    if (await handleSessionQueueRoute({ method, pathname }, req, res, context, { behind: () => behindOfWrite(req, context), noteBehind: () => noteBehindOfWrite(req, context), caller: () => resolveScopedWriteCallerIdentity(req, context) })) return;

    // POST /api/sessions/bulk-delete
    if (method === "POST" && pathname === "/api/sessions/bulk-delete") {
      const _parsed = await readJsonBody(req, res);
      if (!_parsed.ok) return;
      const body = _parsed.body as any;
      const ids: string[] = body.ids;
      if (!Array.isArray(ids) || ids.length === 0) return badRequest(res, "ids array is required");

      const seen = requestVisibility(req, context);
      const sessions = ids.flatMap((id) => {
        const session = getSession(id);
        return session && mayDeleteInBulk(seen, session) ? [session] : [];
      });
      const preserved = sessions.filter((session) => session.workItemId || hasTodoDetachmentRow(session.id));
      const deletable = sessions.filter((session) => !preserved.includes(session));

      for (const session of preserved) {
        // A detached session keeps running: only a linked attempt is interrupted.
        if (session.workItemId) {
          preserveLinkedAttempt(context, session, "Interrupted: bulk deletion refused for linked execution attempt");
        }
      }
      // Tear down any live/warm engine processes before deleting. kill() is safe
      // to call unconditionally — it's a no-op when nothing is running.
      for (const session of deletable) {
        killSessionEngines(context, session, "Interrupted: session deleted");
        endSessionAllowance(session);
        context.sessionManager.getQueue().clearQueue(session.sessionKey || session.sourceRef || session.id);
      }

      const deletableIds = deletable.map((session) => session.id);
      const count = deleteSessions(deletableIds);
      for (const id of deletableIds) {
        cleanUpDeletedSession(id);
        context.emit("session:deleted", { sessionId: id });
      }
      if (count > 0) context.emit("pins:changed", {});
      logger.info(`Bulk deleted ${count} sessions`);
      return json(res, {
        status: "deleted",
        count,
        preserved: preserved.map((session) => ({ sessionId: session.id, workItemId: session.workItemId })),
      });
    }

    // GET /api/sessions/:id/children
    params = matchRoute("/api/sessions/:id/children", pathname);
    if (method === "GET" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      const children = listChildSessions(params.id).filter(sessionReader(requestVisibility(req, context)));
      return json(res, serializeSessionList(children, context));
    }

    // GET /api/sessions/:id/context?message=<id>&radius=<n> — GRS-020a: the
    // bounded ±radius window around a message anchor (a search hit), so a hit
    // becomes readable in place. Message bodies are returned as stored, except
    // that a notification reads as the full body it carries rather than its
    // banner; the session field is the COMPACT summary (GRS-020a-fix finding 5).
    params = matchRoute("/api/sessions/:id/context", pathname);
    if (method === "GET" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      const messageId = readCleanSearchParam(url, "message");
      if (!messageId) return badRequest(res, "message (the anchor message id, from a search hit) is required");
      const radius = Math.max(
        1,
        Math.min(parseInt(url.searchParams.get("radius") || "3", 10) || 3, MESSAGE_CONTEXT_MAX_RADIUS),
      );
      const context_ = getMessageContext(params.id, messageId, radius);
      if (!context_) {
        return json(res, { error: `message "${messageId}" not found in session "${params.id}" — anchors come from message-search results` }, 404);
      }
      return json(res, {
        session: compactSessionSummary(session),
        anchorMessageId: context_.anchorMessageId,
        messages: context_.messages,
      });
    }

    // GET /api/work-items — compact Todo list for MCP/web surfaces.
    if (method === "GET" && pathname === "/api/work-items") {
      const rawIds = url.searchParams.get("ids");
      if (rawIds !== null) {
        if (!rawIds.trim()) return badRequest(res, "ids is required as a comma-separated list of Todo IDs");
        const ids = rawIds.split(",").map((id) => id.trim());
        if (ids.length > 100) return badRequest(res, "ids must contain at most 100 Todo IDs");
        if (ids.some((id) => !isTodoId(id))) {
          return badRequest(res, "ids must be a comma-separated list of Todo IDs in <AAA>-N format");
        }
        const visibility = requestVisibility(req, context);
        const workItems = getWorkItems(ids).filter((item) => visibility.canReadTodo(item.id));
        const eventsById = listWorkItemEventsForItems(workItems.map((item) => item.id));
        return json(res, {
          workItems: openWorkItemPayloads(workItems, eventsById, decisionReaderOfHeaders(req.headers), visibility.canSee, mayTellAs(visibility)),
        });
      }
      const parsedQuery = readWorkItemQueryParams(url);
      if (!parsedQuery.ok) return badRequest(res, parsedQuery.error);
      const { filter, limit, offset } = parsedQuery.value;
      const needsAttentionFor = readCleanSearchParam(url, "needsAttentionFor");
      if (needsAttentionFor) {
        const target = resolveNeedsAttentionTarget(req, res, needsAttentionFor, context);
        if (!target) return;
        Object.assign(filter, target);
      }
      return json(res, workItemPageFor(req.headers, url, filter, { limit, offset }, requestVisibility(req, context)));
    }

    // POST /api/work-items — GRS-021c create. Tool callers must carry identity.
    if (method === "POST" && pathname === "/api/work-items") {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = parsed.body as Record<string, unknown>;
      if (body.provenance !== undefined) {
        return badRequest(res, "provenance cannot be supplied on public Todo creation — the server assigns source provenance: public creation uses source=human or source=session, while cron and delegation create their own records; source=workflow is historical audit provenance and is not currently minted");
      }
      if (body.assignee !== undefined) return badRequest(res, "assignee cannot be supplied at Todo creation — create first, then grant ownership through the assign flow (assign_work_item / POST /api/work-items/:id/assign), which is its own action: it validates the roster and derives the department (unless gateway.todoDepartments keeps it). Assigning starts nothing; a dispatch does");
      const retired = retiredTodoFieldError(body);
      if (retired) return badRequest(res, retired);
      const title = typeof body.title === "string" ? stripControlChars(body.title).trim() : "";
      if (!title) return badRequest(res, "title is required");
      // A Todo made on somebody's personal board by anyone else (a person, or a session acting for one) would be out of the
      // maker's sight at once, and would say that the board is there: refused as a move onto one is, naming no board. Another
      // private board, which anyone may file on, is not touched.
      if (typeof body.department === "string") {
        const board = body.department.trim();
        if (personalOwnerOfBoard(initDb(), board) !== null && !requestVisibility(req, context).canReadBoard(board)) {
          return json(res, { error: "This puts the Todo on a board you are not on, and you could no longer see it", code: "private_board_move" }, 409);
        }
      }
      const parentId = typeof body.parentId === 'string' && body.parentId.trim() ? body.parentId.trim() : null;
      // Placing work under a Todo is working it: a session detached from that Todo, or one above it, may not (T5).
      if (parentId && refuseDetachedCaller(res, caller, parentId)) return;
      const zone = () => dateEntryZone(req, context, caller, undefined);
      const dueRaw = typeof body.dueAt === 'string' ? body.dueAt.trim() : '';
      const due = dueRaw ? readStoredDate(dueRaw, zone) : undefined;
      if (dueRaw && !due) return badRequest(res, 'dueAt must be an ISO 8601 timestamp');
      const dueAt = due?.instant ?? null;
      const startAt = readStartAtField(body, { blankIsNone: true, zone }); // like dueAt: blank on create is no date
      if (!startAt.ok) return badRequest(res, startAt.error);
      let priority: number | undefined;
      if (body.priority !== undefined) {
        if (typeof body.priority !== 'number' || !Number.isInteger(body.priority) || body.priority < 0 || body.priority > 3) {
          return badRequest(res, 'priority must be an integer 0..3');
        }
        priority = body.priority;
      }
      // Labels at creation carry the same contract as PUT /api/work-items/:id/labels:
      // EXISTING labels only, by id or name. Nothing is created implicitly.
      if (body.labels !== undefined) {
        if (!Array.isArray(body.labels) || body.labels.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > 256)) {
          return badRequest(res, "labels must be an array of label ids or names (non-empty strings)");
        }
        if (body.labels.length > TODO_LABELS_MAX) {
          return badRequest(res, `labels accepts at most ${TODO_LABELS_MAX} entries per Todo (got ${body.labels.length})`);
        }
      }
      const labelRefs = body.labels === undefined ? undefined : (body.labels as string[]).map((entry) => entry.trim());
      // the auto-start opt-out at creation, so a Todo an employee mints
      // from a session that is already working it never has a window between
      // create and assign in which the board walk could start a second
      // session. Only `false` is worth storing; `true` is what absence means.
      if (body.autoStart !== undefined && typeof body.autoStart !== "boolean") {
        return badRequest(res, "autoStart must be a boolean");
      }
      const autoStartOptOut = body.autoStart === false;
      const createSprint = readCreateSprint(body, parentId);
      if (createSprint.error) return badRequest(res, createSprint.error);
      const sprintRef = createSprint.sprint;
      // A caller-supplied create key, same shape rules as the edit key.
      // Cron and connector retries create duplicate Todos without one.
      let idempotencyKey: string | undefined;
      if (body.idempotencyKey !== undefined) {
        if (typeof body.idempotencyKey !== "string" || !body.idempotencyKey.trim()) {
          return badRequest(res, "idempotencyKey must be a non-empty string");
        }
        idempotencyKey = body.idempotencyKey.trim();
        if (idempotencyKey.length > 256) return badRequest(res, "idempotencyKey is too long (max 256 characters)");
        if (/[\x00-\x1f\x7f]/.test(idempotencyKey)) return badRequest(res, "idempotencyKey contains invalid characters");
      }
      const source: WorkItemSource = caller.kind === "session" ? "session" : "human";
      const filed = writeProjectOf(req);
      const input: CreateWorkItemInput = {
        ...(filed ? { projectId: filed.projectId } : {}),
        title: title.slice(0, 200),
        body: typeof body.body === "string" ? body.body : null,
        // The department key is included only when the request carries one, so a
        // sub-task with no department inherits the parent's at the store layer.
        ...(body.department !== undefined
          ? { department: typeof body.department === "string" && body.department.trim() ? body.department.trim() : null }
          : {}),
        source,
        // A random ref per create — EXCEPT under an idempotency key, where the
        // ref must be stable or the replay would look like a different create
        // (and the `(source, source_ref)` unique index would not catch it either).
        sourceRef: source === "session" && caller.kind === "session"
          ? `session:${caller.callerId}:${idempotencyKey
              ? `idempotency:${crypto.createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 24)}`
              : crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`
          : null,
        parentId,
        dueAt,
        dateZone: zone,
        ...(due?.dateOnly ? { dueDateOnly: true } : {}),
        ...(startAt.value ? { startAt: startAt.value } : {}),
        ...(startAt.dateOnly ? { startDateOnly: true } : {}),
        ...(priority !== undefined ? { priority } : {}),
        // Slice-5 decision 7: a session with a resolved employee creates AS
        // that employee (the comments identity model); `session:<uuid>` remains
        // only for employee-less raw sessions.
        createdBy: workItemCommentAuthor(caller).author,
        origin: caller.origin,
        // Not said: createWorkItem defaults a top-level Todo to the active sprint. null is "none", kept distinct.
        ...(sprintRef !== undefined ? { sprint: sprintRef } : {}),
        sprintActor: workItemActor(caller),
      };
      try {
        // Tagging runs inside the create transaction: an unknown label must fail
        // the whole request rather than leave an untagged Todo behind.
        let labels: Label[] | undefined;
        const writers = writersOfCaller(initDb(), req, context, caller);
        const create = () => idempotencyKey
          ? createWorkItemIdempotent(input, idempotencyKey, {
            labels: labelRefs,
            ...(autoStartOptOut ? { autoStart: false } : {}),
          }, writers)
          : { item: createWorkItem(input, { writers }), replayed: false };
        const created = labelRefs === undefined && !autoStartOptOut
          ? create()
          : initDb().transaction(() => {
            const result = create();
            // A replay's labels were written by the create it replays. Setting
            // them again would rewrite a set the Todo may have had edited since.
            if (!result.replayed && labelRefs !== undefined) {
              labels = setWorkItemLabels(result.item.id, labelRefs, workItemActor(caller), caller.origin);
            }
            if (!result.replayed && autoStartOptOut) writeAutoStartRow(initDb(), result.item.id, false, result.item.createdAt);
            return result;
          })();
        if (created.replayed) return json(res, { workItem: replayedWorkItem(created.item, mayTellAs(requestVisibility(req, context))), replayed: true }, 200);
        if (parentId && caller.kind === "session") armChildWatch(caller.callerId);
        const activityReceiptId = persistTodoMutationActivity(req, context, created.item, "created");
        // Placed inside the create transaction (named, or the default), so a sprint that cannot take the
        // Todo (unknown, closed, none active when named) leaves no Todo behind.
        const sprint = parentId ? undefined : getWorkItemSprint(created.item.id) ?? undefined;
        if (sprint) {
          emitTodoProjectionEvent(context, created.item.id, "sprint-updated");
          context.emit("company:changed", { entity: "sprint", action: "moved", id: created.item.id });
        }
        return json(res, withActivityReceipt({ workItem: writtenWorkItem(created.item), ...(labels ? { labels } : {}), ...(sprint ? { sprint } : {}) }, activityReceiptId), 201);
      } catch (err) {
        if (err instanceof WorkItemCreateIdempotencyConflictError) {
          return json(res, { error: err.message, code: "todo_create_idempotency_conflict", workItemId: err.workItemId }, 409);
        }
        if (err instanceof DepartmentArchivedError) return departmentArchivedRefusal(res, err);
        const refusedProject = projectErrorAnswer(err);
        if (refusedProject) return json(res, refusedProject.body, refusedProject.status);
        return badRequest(res, err instanceof Error ? err.message : String(err));
      }
    }

    // GET /api/work-items/trees?ids=a,b,c — batched subtrees for board
    // enrichment. Values have the same shape as the single-tree route's
    // `tree`; unknown IDs are omitted.
    if (method === "GET" && pathname === "/api/work-items/trees") {
      const rawIds = url.searchParams.get("ids");
      if (!rawIds?.trim()) return badRequest(res, "ids is required as a comma-separated list of Todo IDs");
      const ids = rawIds.split(",").map((id) => id.trim());
      if (ids.length > 100) return badRequest(res, "ids must contain at most 100 Todo IDs");
      if (ids.some((id) => !isTodoId(id))) {
        return badRequest(res, "ids must be a comma-separated list of Todo IDs in <AAA>-N format");
      }
      const visibility = requestVisibility(req, context);
      return json(res, { trees: workItemTreesPayload(getWorkItemTrees(ids.filter((id) => visibility.canReadTodo(id))), visibility.canSee) });
    }

    // GET /api/work-items/:id — full Todo detail.
    params = matchRoute("/api/work-items/:id", pathname);
    if (method === "GET" && params) {
      if (!requireTodoRouteId(res, params.id)) return;
      const item = getWorkItem(params.id);
      if (!item) return notFound(res);
      // Additive: the Dispatch verdict the rail renders, carried here so the controls draw with the Todo rather than after the
      // session tree, whose whole-table read is the slow part of the page. A verdict that cannot be read leaves the field out
      // (the page falls back to the tree) rather than failing the Todo.
      const seen = requestVisibility(req, context);
      return json(res, { ...fullWorkItemPayload(item, decisionReaderOfHeaders(req.headers), seen.canSee, mayTellAs(seen)), ...dispatchVerdictField(item) });
    }

    // PATCH /api/work-items/:id — the metadata pen. Authority is per-field and
    // resolved in todo-edit-authority.ts: content is open to every authenticated
    // session, ownership and review are the operator's, and the Todo's own
    // assignee or creator may declare where its product lands. Status is
    // intentionally excluded: lifecycle changes remain behind the guarded
    // transition and archive surfaces below.
    params = matchRoute("/api/work-items/:id", pathname);
    if (method === "PATCH" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      // An edit can hand the Todo to someone else, as assign does: a detached session may not make one (T5).
      if (refuseDetachedCaller(res, caller, params.id)) return;
      const invalidJsonResponse = { error: "Todo edit request must be valid JSON.", code: "todo_invalid_patch" } as const;
      const tooLargeResponse = { error: "Todo edit request exceeds the 64 KiB limit.", code: "todo_edit_too_large" } as const;
      const contentLength = todoEditContentLength(req.headers["content-length"]);
      if (contentLength === null) return json(res, invalidJsonResponse, 400);
      if (contentLength !== undefined && contentLength > TODO_EDIT_BODY_MAX_BYTES) {
        return json(res, tooLargeResponse, 413);
      }
      if (!hasSupportedTodoEditContentEncoding(req.headers["content-encoding"])) {
        return json(res, invalidJsonResponse, 400);
      }
      if (!isJsonMediaType(req.headers["content-type"])) {
        return json(res, invalidJsonResponse, 400);
      }
      const parsed = await readJsonBody(req, res, {
        invalidJsonResponse,
        maxBytes: TODO_EDIT_BODY_MAX_BYTES,
        rejectDuplicateTopLevelKeys: true,
        tooLargeResponse,
      });
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return todoEditValidationError(res, "Todo edit request must be a JSON object.");
      }
      const body = parsed.body as Record<string, unknown>;
      const precondition = readTodoEditPrecondition(req, body);
      if (!precondition.ok) return json(res, precondition.body, precondition.status);
      if (Object.prototype.hasOwnProperty.call(body, "status")) {
        return todoEditValidationError(res, "Todo status must use the guarded status transition surface.");
      }
      const retired = retiredTodoFieldError(body);
      if (retired) return todoEditValidationError(res, retired);
      const metadataFields = ["title", "body", "assignee", "humanAssignee", "department", "priority", "rank", "dueAt", "startAt"] as const;
      const allowed = new Set([...metadataFields, "dueDateOnly", "startDateOnly", "expectedVersion", "idempotencyKey", "confirm"]);
      const unsupported = Object.keys(body).filter((key) => !allowed.has(key));
      if (unsupported.length > 0) {
        return todoEditValidationError(res, "Todo edit request contains unsupported fields.");
      }
      if (!metadataFields.some((key) => Object.prototype.hasOwnProperty.call(body, key))) {
        return todoEditValidationError(res, "Todo edit request must contain at least one editable field.");
      }
      if (body.confirm !== undefined && typeof body.confirm !== "boolean") return todoEditValidationError(res, "confirm must be a boolean");

      let idempotencyKey: string | undefined;
      if (Object.prototype.hasOwnProperty.call(body, "idempotencyKey")) {
        if (typeof body.idempotencyKey !== "string" || !body.idempotencyKey.trim()) {
          return todoEditValidationError(res, "Todo edit idempotency key must be a non-empty string.");
        }
        idempotencyKey = body.idempotencyKey.trim();
        if (idempotencyKey.length > 256) return todoEditValidationError(res, "Todo edit idempotency key is too long.");
        if (/[\x00-\x1f\x7f]/.test(idempotencyKey)) return todoEditValidationError(res, "Todo edit idempotency key contains invalid characters.");
      }

      const patch: UpdateWorkItemInput = {};
      if (Object.prototype.hasOwnProperty.call(body, "title")) {
        if (typeof body.title !== "string") return todoEditValidationError(res, "title must be a string");
        const title = stripControlChars(body.title).trim();
        if (!title) return todoEditValidationError(res, "title must not be empty");
        if (title.length > 200) return todoEditValidationError(res, "title must be at most 200 characters");
        patch.title = title;
      }
      if (Object.prototype.hasOwnProperty.call(body, "body")) {
        if (body.body !== null && typeof body.body !== "string") return todoEditValidationError(res, "body must be a string or null");
        patch.body = body.body as string | null;
      }
      if (Object.prototype.hasOwnProperty.call(body, "assignee")) {
        if (body.assignee !== null && typeof body.assignee !== "string") return todoEditValidationError(res, "assignee must be a non-empty string or null");
        if (typeof body.assignee === "string") {
          const assignee = body.assignee.trim();
          if (!assignee) return todoEditValidationError(res, "assignee must be a non-empty string or null");
          const roster = orgRegistry(context.getConfig());
          const checked = checkAssignee(roster, assignee, { operator: true });
          // A typed validation response never reflects an unknown value back; a
          // system employee is a roster name, so its refusal may say which one.
          if (!checked.ok) {
            const error = roster.has(assignee) ? checked.error : "Unknown agent for Todo assignee. Check the organization directory.";
            return todoEditValidationError(res, error, "todo_invalid_assignee");
          }
          patch.assignee = assignee;
        } else {
          patch.assignee = null;
        }
      }
      if (Object.prototype.hasOwnProperty.call(body, "humanAssignee")) {
        if (body.humanAssignee !== null && (typeof body.humanAssignee !== "string" || !body.humanAssignee.trim())) {
          return todoEditValidationError(res, "humanAssignee must be a non-empty string or null");
        }
        patch.humanAssignee = body.humanAssignee === null ? null : (body.humanAssignee as string).trim();
      }
      if (Object.prototype.hasOwnProperty.call(body, "department")) {
        if (body.department !== null && typeof body.department !== "string") return todoEditValidationError(res, "department must be a non-empty string or null");
        if (typeof body.department === "string") {
          const department = body.department.trim();
          if (!department) return todoEditValidationError(res, "department must be a non-empty string or null");
          patch.department = department;
        } else {
          patch.department = null;
        }
      }
      if (Object.prototype.hasOwnProperty.call(body, "priority")) {
        if (typeof body.priority !== "number" || !Number.isInteger(body.priority) || body.priority < 0 || body.priority > 3) {
          return todoEditValidationError(res, "priority must be an integer from 0 through 3");
        }
        patch.priority = body.priority;
      }
      if (Object.prototype.hasOwnProperty.call(body, "rank")) {
        if (body.rank !== null && (typeof body.rank !== "number" || !Number.isFinite(body.rank))) {
          return todoEditValidationError(res, "rank must be a finite number or null");
        }
        patch.rank = body.rank as number | null;
      }
      const flags = readDateOnlyFlags(body);
      if (!flags.ok) return todoEditValidationError(res, flags.error);
      const zone = () => dateEntryZone(req, context, caller, params!.id);
      if (Object.prototype.hasOwnProperty.call(body, "dueAt")) {
        if (body.dueAt !== null && typeof body.dueAt !== "string") {
          return todoEditValidationError(res, "dueAt must be an ISO 8601 timestamp or null");
        }
        if (typeof body.dueAt === "string") {
          const due = readStoredDate(body.dueAt.trim(), zone, flags.dueDateOnly); // normalized like the create route
          if (!due) return todoEditValidationError(res, "dueAt must be an ISO 8601 timestamp or null");
          patch.dueAt = due.instant;
          if (due.dateOnly) patch.dueDateOnly = true;
        } else {
          patch.dueAt = null;
        }
      }
      const startAt = readStartAtField(body, { zone, dateOnly: flags.startDateOnly });
      if (!startAt.ok) return todoEditValidationError(res, startAt.error);
      if (startAt.value !== undefined) patch.startAt = startAt.value;
      if (startAt.dateOnly) patch.startDateOnly = true;

      const item = getWorkItem(params.id);
      if (!item) return notFound(res);
      const retag = applyRefToEdit(writeProjectOf(req), item, patch);
      if (retag && !mayRetagTodo(caller, item)) return json(res, { error: PROJECT_CHANGE_REFUSAL }, 403);
      const authority = resolveTodoEditAuthority(caller);
      // The project is judged above; with a ref into the Todo's own department, `department` moves nothing.
      const patchedFields = (Object.keys(patch) as Array<keyof UpdateWorkItemInput>).filter((field) => field !== "projectId" && !(retag && field === "department"));
      for (const field of patchedFields) {
        if (!authority.fields.has(field)) {
          return json(res, { error: todoEditRefusal(field, authority.who) }, 403);
        }
      }

      const committed = commitTodoMetadataPatch(req, context, item, patch, {
        expectedVersion: precondition.expectedVersion,
        dateZone: zone,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        actor: authority.actor,
        caller,
        confirmed: body.confirm === true,
      });
      if (!committed.ok) return json(res, committed.body, committed.status);
      // The armed dispatch as the edit left it (a changed start date moves or disarms it), so the answer carries what a read would.
      const armed = scheduledDispatchOf(initDb(), committed.item.id);
      return json(res, withActivityReceipt({ workItem: writtenWorkItem(committed.item), replayed: committed.replayed, ...(armed ? { scheduledDispatch: armed } : {}) }, committed.activityReceiptId));
    }

    // POST|PUT /api/work-items/:id/status — GRS-021c guarded status update.
    // POST serves capability-scoped agent/MCP updates; PUT is the authenticated
    // operator surface. Both use the same manual-transition legality checks.
    params = matchRoute("/api/work-items/:id/status", pathname);
    if ((method === "POST" || method === "PUT") && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (method === "PUT" && caller.kind !== "operator") {
        return json(res, { error: "manual Todo status PUT requires the authenticated operator surface" }, 403);
      }
      if (!requireTodoRouteId(res, params.id)) return;
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return badRequest(res, "request body must be a JSON object");
      const body = parsed.body as Record<string, unknown>;
      const target = typeof body.status === "string" ? body.status : "";
      if (!(WORK_ITEM_STATUSES as readonly string[]).includes(target)) {
        return badRequest(res, `status must be one of ${WORK_ITEM_STATUSES.join(", ")}`);
      }
      const item = getWorkItem(params.id);
      if (!item) return notFound(res);
      // A detached session is refused before its body is read for shape, so what it sent
      // (a retired note, a bad kind) cannot answer 400 where the gate answers 403.
      if (refuseDetachedCaller(res, caller, item.id)) return;
      // The lane (work-item-status-lane.ts) decides who may make this move: the
      // operator's surfaces walk every declared edge with human authority, the
      // coordinator and a `closeTodos` employee may close as done with a reason,
      // every other session stays inside the open statuses.
      const operatorLane = hasOperatorLane(caller);
      const fields = parseStatusUpdateFields(body, target, operatorLane);
      if (!fields.ok) return json(res, { error: fields.error }, fields.status);
      const { note, blockKind, cascade, stopCause, undoClose } = fields;
      const resolved = resolveStatusLane(caller, item, target as WorkItemStatus, fields);
      if (!resolved.ok) return json(res, { error: resolved.error }, resolved.status);
      const lane = resolved.lane;
      const overrideShape = cascadeOverrideShapeError(body);
      if (overrideShape) return badRequest(res, overrideShape);
      const unconfirmed = cascade ? cascadeOverrideRefusal(caller, item, body, "close") : undefined;
      if (unconfirmed) return json(res, { error: unconfirmed.error }, unconfirmed.status);
      const actingAsOperator = lane.kind === "coordinator" ? lane.actingAs : undefined;
      const actor = actingAsOperator ? "operator" : workItemActor(caller);
      const actorEmployee = actingAsOperator ? undefined : workItemActorEmployee(caller);
      const detail = writeDetail({
        ...(note ? { note } : {}),
        ...(actingAsOperator ? { asOperator: actingAsOperator } : {}),
        // An employee carrying out the operator's close in their chat: the actor is the operator, this names who did it.
        ...(lane.kind === "coordinator" && lane.employee ? { asOperatorEmployee: lane.employee } : {}),
        ...(actorEmployee ? { actorEmployee } : {}),
        // The connector moves with the operator's authority but is recorded as its
        // own session; the marker is what lets the reconciler treat it as his.
        ...(lane.kind === "operator" && caller.kind === "session" ? { operatorLane: true } : {}),
        // A close on the operator's standing grant says so: the actor stays the closer's own session.
        ...(lane.kind === "closer" ? { closeTodos: true } : {}),
        // The parent's owner accepting or sending back a child's review: the actor stays its own session.
        ...(lane.kind === "parent-owner" ? parentOwnerEventDetail(lane) : {}),
      }, caller.origin);
      // A move into blocked rests on a comment the mover posted first, so the
      // reason is in the thread before the transition fires its wakes. The agent
      // lane must have one; the operator's own is recorded when there is one.
      // A re-statement of a stop already in place needs none.
      // The operator's own surface blocks first and then opens the comment box,
      // so its move also records `blockerFollows`: the first comment the
      // operator writes after it is read as the reason (block-reason.ts).
      // An undone close goes back to a stop that already has its reason.
      let blockerDetail: { blockerCommentId?: string; blockerFollows?: true } = {};
      if (target === "blocked" && item.status !== "blocked" && !undoClose) {
        const sessionId = caller.kind === "session" ? { sessionId: caller.callerId } : {};
        const blocker = blockerCommentFor(item.id, operatorLane
          ? { operator: true, ...sessionId }
          : { ...sessionId, ...(actorEmployee ? { employee: actorEmployee } : {}) });
        if (!blocker && !operatorLane) return json(res, { error: BLOCKED_NEEDS_COMMENT }, 400);
        // The comment must also tag the person the Todo waits on (the person responsible when a board
        // member can still be named, else the operator), so the decision reaches someone. A dependency
        // wait is on other work, not a person.
        if (blocker && !operatorLane && blockKind !== "dependency") {
          const addressee = blockerAddressee(initDb(), item);
          if (!parseMentions(blocker.body).includes(addressee.tag.slice(1))) return json(res, { error: blockedNeedsTag(addressee) }, 400);
        }
        blockerDetail = {
          ...(blocker ? { blockerCommentId: blocker.id } : {}),
          ...(caller.kind === "operator" ? { blockerFollows: true as const } : {}),
        };
      }
      try {
        const result = operatorLane && target === "cancelled"
          ? {
              // Cancellation keeps its dedicated archive path, with the human
              // authority every other operator-lane exit carries.
              item: archiveWorkItem(params.id, actor, { human: true, ...(note ? { note } : {}) }),
              escalated: false,
            }
          : transition(params.id, target as WorkItemStatus, actor, {
              manual: true,
              human: operatorLane || undefined,
              // Agent lane: resolveStatusLane already held the move to the
              // agent pairs, so the manual-start rule does not also govern it.
              agent: lane.kind === "agent" || undefined,
              // The parent's owner sending a child back from review is the review bounce.
              ...parentOwnerMoveOptions(lane, target as WorkItemStatus),
              callerSessionId: caller.kind === "session" ? caller.callerId : undefined, ...(blockKind ? { blockKind } : {}),
              ...(cascade ? { cascade: true } : {}), ...(stopCause ? { stopCause } : {}), ...(undoClose ? { undoClose: true } : {}),
              detail: Object.keys(blockerDetail).length > 0 ? { ...detail, ...blockerDetail } : detail,
            });
        // The coordinator's reason is the record of why the operator's decision
        // was taken for them: it goes on the Todo, under the coordinator's session.
        const writers = writersOfCaller(initDb(), req, context, caller);
        if (actingAsOperator && result.item.status === "done") {
          addComment({ workItemId: params.id, ...workItemCommentAuthor(caller), ...workItemCommentSession(caller), body: `Closed as done for the operator. Reason: ${note}`, origin: caller.origin, writers });
        }
        const closeComment = result.item.status === "done" ? employeeCloseComment(lane, note) : undefined;
        if (closeComment) {
          addComment({ workItemId: params.id, ...workItemCommentAuthor(caller), ...workItemCommentSession(caller), body: closeComment, origin: caller.origin, writers });
        }
        // A retried move posts a note that an earlier caller wrote, who may not be this one.
        const noteWriters = result.item.status !== item.status ? writers : [...writers, ...UNRECORDED_WRITERS];
        if (result.item.status !== item.status) result.item = linkSelfStartedTodo(caller, result.item, actor);
        // A review handoff or send-back note is a comment under whoever moved it; a retried move posts it too.
        if (target === "in_review" || target === "executing") postReviewNote(params.id, { actor, ...workItemCommentAuthor(caller), ...workItemCommentSession(caller), ...workItemCommentAccount(req, context, caller), origin: caller.origin, writers: noteWriters });
        const activityReceiptId = persistTodoMutationActivity(
          req,
          context,
          result.item,
          "status-transitioned",
          result.item.version !== item.version,
          item.status,
        );
        return json(res, withActivityReceipt({ workItem: writtenWorkItem(result.item), escalated: result.escalated }, activityReceiptId));
      } catch (err) {
        if (err instanceof TransitionError) {
          if (err.code === "not-found") return notFound(res);
          // An undeclared edge is no one's to override, so it names its rule and nothing more; the
          // other refusals say what the human surface can do about them.
          const human = err.code === "illegal-edge"
            ? err.message
            : err.code === "self-review-banned"
              ? `${err.message} — use the human review surface / a reviewer session to mark done`
              : `${err.message} — use the human surface for this transition if it is intentional`;
          const statusCode = err.code === "illegal-edge" ? 400 : 403;
          return json(res, { error: human }, statusCode);
        }
        throw err;
      }
    }

    // POST /api/work-items/:id/assign — roster-validated collaborative write.
    params = matchRoute("/api/work-items/:id/assign", pathname);
    if (method === "POST" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = parsed.body as Record<string, unknown>;
      // `@unassigned` (or an explicit null) clears the assignee; a missing or empty value is still a mistake.
      const requested = typeof body.assignee === "string" ? (body.assignee as string).trim() : "";
      const unassign = body.assignee === null || requested === UNASSIGNED_FILTER;
      if (!unassign && !requested) return badRequest(res, "assignee is required — name an agent, @operator, or @unassigned to clear it");
      let assignee: string | null = null;
      let employee: Employee | undefined;
      if (!unassign) {
        const roster = orgRegistry(context.getConfig());
        // The assignee is an employee or the operator; never a system employee,
        // which routes and shapes Todos but owns none.
        const checked = checkAssignee(roster, requested, { operator: true });
        if (!checked.ok) return badRequest(res, checked.error);
        assignee = requested;
        employee = checked.employee;
      }
      const current = getWorkItem(params.id);
      if (!current) return notFound(res);
      if (refuseDetachedCaller(res, caller, current.id)) return;
      if (STICKY_STATUSES.has(current.status)) {
        return json(res, { error: `cannot assign Todo ${current.id} while it is in terminal state ${current.status}` }, 409);
      }
      const explicitSelfClaim =
        caller.kind === "session" &&
        current.status === "backlog" &&
        current.assignee === null &&
        assignee !== null &&
        caller.session.employee === assignee;
      if (!explicitSelfClaim) {
        const authorized = authorizeWorkItemOwnerManagerOrRoot(caller, current, "assign");
        if (!authorized.ok) return json(res, { error: authorized.error }, authorized.status);
      }
      // A self-claim skips the check above, but neither it nor any other
      // assignment may hand an employee standing over sub-tasks the caller
      // has none over. The operator as assignee owns nothing, so gains nothing.
      if (employee && assignee !== current.assignee) {
        const overSubTasks = authorizeAssignOverSubTasks(caller, current);
        if (!overSubTasks.ok) return json(res, { error: overSubTasks.error }, overSubTasks.status);
      }
      // A person's own employee is given a Todo only by that person or their other employees (call C83).
      const unreached = employee && assignee !== current.assignee ? reachRefusalFor(initDb(), employee.name, starterOfCaller(initDb(), req, context, caller)) : undefined;
      if (unreached) return json(res, { error: unreached.message, code: unreached.code, workItemId: current.id }, 409);
      // The same move as a delegation's: assigning to an employee of a private board the caller is not on would hide the Todo from them.
      const leaves = moveRefusal(initDb(), current, employee?.department ?? null, requestVisibility(req, context), assignee);
      if (leaves) return json(res, { error: leaves.message, code: leaves.code, workItemId: current.id }, 409);
      try {
        const assigned = assignWorkItem(params.id, assignee, employee?.department ?? null, workItemActor(caller),
          { origin: caller.origin, actorEmployee: workItemActorEmployee(caller), announcesMove: true });
        if (!assigned) return notFound(res);
        const item = assigned.assignee !== current.assignee ? linkSelfStartedTodo(caller, assigned, workItemActor(caller)) : assigned;
        const activityReceiptId = persistTodoMutationActivity(req, context, item, "assigned", item.version !== current.version, undefined, departmentBefore(current));
        return json(res, withActivityReceipt({ workItem: writtenWorkItem(item) }, activityReceiptId));
      } catch (err) {
        if (err instanceof TransitionError) {
          const statusCode = err.code === "conflict" ? 409 : 400;
          return json(res, { error: err.message }, statusCode);
        }
        throw err;
      }
    }

    // POST /api/work-items/:id/archive — non-deleting Todo archive. This preserves
    // the work_items row and event log, using the existing closed `cancelled`
    // terminal internally while presenting the action as archive on tool surfaces.
    params = matchRoute("/api/work-items/:id/archive", pathname);
    if (method === "POST" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const parsed = await readJsonBody(req, res, { allowEmpty: true });
      if (!parsed.ok) return;
      if (parsed.body !== undefined && (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body))) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = (parsed.body ?? {}) as Record<string, unknown>;
      const note = typeof body.note === "string" ? body.note.trim() : "";
      const cascade = body.cascade === true;
      const item = getWorkItem(params.id);
      if (!item) return notFound(res);
      // Archiving is the operator's alone: their own surface or their remote
      // connector. No agent session archives, whatever its standing on the Todo.
      if (!hasOperatorLane(caller)) {
        return json(res, { error: `archiving Todo ${item.id} is the operator's decision; agents do not archive Todos` }, 403);
      }
      const overrideShape = cascadeOverrideShapeError(body);
      if (overrideShape) return badRequest(res, overrideShape);
      const unconfirmed = cascade ? cascadeOverrideRefusal(caller, item, body, "cancel") : undefined;
      if (unconfirmed) return json(res, { error: unconfirmed.error }, unconfirmed.status);
      try {
        const archived = archiveWorkItem(params.id, workItemActor(caller), {
          human: true, ...(cascade ? { cascade: true } : {}),
          ...(caller.kind === "session" ? { callerSessionId: caller.callerId } : {}),
          ...(note ? { note } : {}),
        });
        const activityReceiptId = persistTodoMutationActivity(req, context, archived, "archived", true, item.status);
        return json(res, withActivityReceipt({ workItem: writtenWorkItem(archived), archived: true }, activityReceiptId));
      } catch (err) {
        if (err instanceof TransitionError) {
          if (err.code === "not-found") return notFound(res);
          const statusCode = err.code === "illegal-edge" ? 400 : 403;
          return json(res, { error: `${err.message} — archive preserves the Todo; use another lifecycle action first if needed` }, statusCode);
        }
        throw err;
      }
    }

    // GET /api/work-items/:id/sessions — execution attempts linked to a work item.
    // The read-back half of the GRS-002 work-item slice (cron mints+links an item).
    params = matchRoute("/api/work-items/:id/sessions", pathname);
    if (method === "GET" && params) {
      if (!requireTodoRouteId(res, params.id)) return;
      // Opt-in: the flat shape stays the default so its existing callers keep parsing.
      if (url.searchParams.get("tree") === "1") return json(res, readSessionTreeOf(params.id, context, requestVisibility(req, context)));
      const linked = listSessionsByWorkItem(params.id).filter(sessionReader(requestVisibility(req, context)));
      // `stopped` lets the Todo page tell an idle session that is waiting between turns from one stopped on purpose, which takes no message.
      return json(res, serializeSessionList(linked, context).map((session) => ({ ...session, stopped: isStoppedByUser(session) })));
    }

    // POST /api/work-items/:id/sessions/:sessionId/detach and /reattach — the operator takes a session off a Todo, or puts it back.
    if (await handleTodoSessionDetachApi(req, res, { method, pathname }, {
      context,
      resolveCaller: () => resolveWorkItemCaller(req, res, context),
      isClosed: (sessionId) => !mayNameSession(requestVisibility(req, context), sessionId),
      userId: requestUserId(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.getConfig().gateway.userHeader),
      effectiveStatus: (session) => effectiveSessionStatus(session, currentRuntimeActivity(session, context)),
      emitProjection: (id, action) => emitTodoProjectionEvent(context, id, action),
    })) return;

    // POST /api/work-items/:id/dispatch — start the built-in Todo Dispatcher, now, or at `at` (an ISO time: the Todo's start
    // date plus an arm that the firing ticker acts on, see dispatch-schedule-fire.ts).
    // The dispatcher is itself the durable thread for this Todo, so a live one
    // is the idempotency receipt: repeat clicks return it instead of spawning.
    params = matchRoute("/api/work-items/:id/dispatch", pathname);
    if (method === "POST" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const dispatchBody = await readDispatchBody(req, res);
      if (!dispatchBody.ok) return;
      const item = getWorkItem(params.id);
      if (!item) return json(res, { error: `Todo ${params.id} not found` }, 404);
      // Starting a Dispatcher on the Todo is acting on it: a detached session may not (T5).
      if (refuseDetachedCaller(res, caller, item.id)) return;
      const sticky = stickyDispatchRefusal(item);
      if (sticky) return json(res, { error: sticky, code: TODO_NOT_DISPATCHABLE, workItemId: item.id }, 409);
      // A session needs standing over the Todo, and over its open sub-tasks when it is unassigned.
      const standing = authorizeDispatch(caller, item);
      if (!standing.ok) return json(res, { error: standing.error }, standing.status);
      const requesterUserId = caller.kind === "session"
        ? getSession(caller.callerId)?.userId ?? undefined
        : requestUserId(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.getConfig().gateway.userHeader);

      const verdict = dispatchBody.at === undefined ? ({ kind: "now" } as const) : judgeDispatchAt(item, dispatchBody.at, () => dateEntryZone(req, context, caller, item.id), starterOfCaller(initDb(), req, context, caller));
      if (verdict.kind === "refused") return json(res, { error: verdict.error, ...(verdict.code ? { code: verdict.code } : {}), workItemId: item.id }, verdict.status);
      if (verdict.kind === "later") {
        const scheduled = scheduleDispatch(item, verdict, {
          by: workItemActor(caller), userId: requesterUserId, marksOf: caller.kind === "operator" ? caller.namedSession : undefined,
          person: caller.kind === "operator" ? requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken) : undefined,
        });
        emitTodoProjectionEvent(context, item.id, "dispatch-scheduled");
        return json(res, scheduled);
      }

      // Pressing Dispatch on an armed Todo starts it now and takes the schedule with it.
      const press = itemForPress(item);
      const started = startTodoDispatcher(press.item, context, {
        actor: workItemActor(caller),
        // The chat started carries the pressing session's private marks (FR-078).
        wordsOf: marksSessionOf(caller),
        // Who is behind the press: a person's own employee is started only for that person or their other employees (call C83).
        by: starterOfCaller(initDb(), req, context, caller),
        behind: behindCaller(initDb(), req, context, caller),
        noteBehind: noteBehindCaller(initDb(), req, context, caller),
        // The Dispatcher hands the Todo on with the presser's standing.
        ...(caller.kind === "session" ? { transportMeta: { [DISPATCH_PRESSED_BY_META_KEY]: caller.callerId } } : {}),
        // The Dispatcher is a root: it carries whoever pressed the button, the account or the pressing session's own.
        userId: requesterUserId,
        emitProjectionEvent: (id, action) => emitTodoProjectionEvent(context, id, action),
      });
      if (started.ok && press.armed) {
        settleArmedPress(item, press.armed, press.dateAhead, workItemActor(caller));
        emitTodoProjectionEvent(context, item.id, "dispatch-schedule-cancelled");
      }
      return json(res, started.body, started.status);
    }

    // DELETE /api/work-items/:id/dispatch-schedule — disarm a scheduled dispatch, keeping the start date. Idempotent.
    params = matchRoute("/api/work-items/:id/dispatch-schedule", pathname);
    if (method === "DELETE" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const item = getWorkItem(params.id);
      if (!item) return json(res, { error: `Todo ${params.id} not found` }, 404);
      if (refuseDetachedCaller(res, caller, item.id)) return;
      // Cancelling a dispatch is the same standing as arming one.
      const standing = authorizeDispatch(caller, item);
      if (!standing.ok) return json(res, { error: standing.error }, standing.status);
      const armedBefore = scheduledDispatchOf(initDb(), item.id);
      const cancelled = cancelScheduledDispatch(item, workItemActor(caller));
      if (armedBefore) emitTodoProjectionEvent(context, item.id, "dispatch-schedule-cancelled");
      return json(res, cancelled);
    }

    // GET /api/work-items/:id/tree — subtree with status totals + derived spend.
    params = matchRoute("/api/work-items/:id/tree", pathname);
    if (method === "GET" && params) {
      if (!requireTodoRouteId(res, params.id)) return;
      const tree = getWorkItemTree(params.id);
      if (!tree) return notFound(res);
      return json(res, { tree: workItemTreePayload(tree, requestVisibility(req, context).canSee) });
    }

    // GET /api/work-items/:id/comments — chronological thread page (any caller).
    params = matchRoute("/api/work-items/:id/comments", pathname);
    if (method === "GET" && params) {
      if (!requireTodoRouteId(res, params.id)) return;
      if (!getWorkItem(params.id)) return notFound(res);
      let limit = COMMENT_PAGE_DEFAULT_LIMIT;
      let offset = 0;
      for (const name of ["limit", "offset"] as const) {
        const raw = url.searchParams.get(name);
        if (raw === null) continue;
        if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw.trim()))) {
          return badRequest(res, `${name} must be a non-negative integer`);
        }
        const value = Number(raw.trim());
        if (name === "limit") limit = Math.min(Math.max(value, 1), COMMENT_PAGE_MAX_LIMIT);
        else offset = value;
      }
      const page = listComments(params.id, { limit, offset });
      return json(res, { ...outwardCommentPage(page, decisionReaderOfHeaders(req.headers)), limit, offset });
    }

    // POST /api/work-items/:id/comments — add a comment (single-level threading).
    // Author identity is stamped server-side from the caller; the body cannot
    // carry author fields, and the whole request is byte-capped like Todo edits.
    params = matchRoute("/api/work-items/:id/comments", pathname);
    if (method === "POST" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const tooLargeResponse = { error: "Comment request exceeds the 64 KiB limit.", code: "comment_too_large" } as const;
      const contentLength = todoEditContentLength(req.headers["content-length"]);
      if (contentLength === null) return badRequest(res, "request body must be valid JSON");
      if (contentLength !== undefined && contentLength > TODO_EDIT_BODY_MAX_BYTES) {
        return json(res, tooLargeResponse, 413);
      }
      const parsed = await readJsonBody(req, res, { maxBytes: TODO_EDIT_BODY_MAX_BYTES, tooLargeResponse });
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = parsed.body as Record<string, unknown>;
      if (body.author !== undefined || body.authorKind !== undefined) {
        return badRequest(res, "author fields cannot be supplied — comment identity is stamped from the authenticated caller");
      }
      const text = typeof body.body === "string" ? body.body : "";
      if (!text.trim()) return badRequest(res, "body is required and must be a non-empty string");
      let parentCommentId: string | null = null;
      if (body.parentCommentId !== undefined && body.parentCommentId !== null) {
        if (typeof body.parentCommentId !== "string" || !/^wic_[0-9a-f]{12}$/.test(body.parentCommentId)) {
          return badRequest(res, "parentCommentId must be a comment ID such as wic_0a1b2c3d4e5f");
        }
        parentCommentId = body.parentCommentId;
      }
      if (!getWorkItem(params.id)) return notFound(res);
      // A `~` session tag the caller may not deliver refuses the comment, before it is stored, with the reason.
      const tagSeen = requestVisibility(req, context);
      const tagRefused = sessionTagRefusal(text, { ...workItemCommentAuthor(caller), sessionId: workItemCommentSession(caller).sessionId, mayName: (session) => mayNameSession(tagSeen, session.id) });
      if (tagRefused) return json(res, { error: tagRefused.error, code: "session_tag_refused" }, tagRefused.status);
      try {
        const comment = addComment({
          workItemId: params.id,
          body: text,
          ...workItemCommentAuthor(caller),
          ...workItemCommentSession(caller),
          ...workItemCommentAccount(req, context, caller),
          parentCommentId,
          origin: caller.origin,
          writers: writersOfCaller(initDb(), req, context, caller),
        });
        emitTodoProjectionEvent(context, params.id, "commented");
        return json(res, { comment: outwardComment(comment) }, 201);
      } catch (err) {
        return workItemCommentFailure(res, err);
      }
    }

    // PATCH /api/work-items/:id/comments/:cid — edit own comment (author or operator).
    params = matchRoute("/api/work-items/:id/comments/:cid", pathname);
    if (method === "PATCH" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const tooLargeResponse = { error: "Comment request exceeds the 64 KiB limit.", code: "comment_too_large" } as const;
      const parsed = await readJsonBody(req, res, { maxBytes: TODO_EDIT_BODY_MAX_BYTES, tooLargeResponse });
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = parsed.body as Record<string, unknown>;
      const text = typeof body.body === "string" ? body.body : "";
      if (!text.trim()) return badRequest(res, "body is required and must be a non-empty string");
      // Resolve BEFORE mutating so a comment reached under the wrong Todo path
      // 404s without side effects.
      const existing = getComment(params.cid);
      if (!existing || existing.workItemId !== params.id) return notFound(res);
      try {
        const comment = editComment(params.cid, text, {
          ...workItemCommentAuthor(caller),
          operator: caller.kind === "operator",
          ...workItemCommentSession(caller),
        }, writersOfCaller(initDb(), req, context, caller));
        emitTodoProjectionEvent(context, params.id, "comment-edited");
        return json(res, { comment: outwardComment(comment) });
      } catch (err) {
        return workItemCommentFailure(res, err);
      }
    }

    // DELETE /api/work-items/:id/comments/:cid — tombstone own comment (author or
    // operator): body cleared, row and thread shape retained.
    params = matchRoute("/api/work-items/:id/comments/:cid", pathname);
    if (method === "DELETE" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const existing = getComment(params.cid);
      if (!existing || existing.workItemId !== params.id) return notFound(res);
      try {
        const comment = tombstoneComment(params.cid, {
          ...workItemCommentAuthor(caller),
          operator: caller.kind === "operator",
        }, caller.origin);
        emitTodoProjectionEvent(context, params.id, "comment-deleted");
        return json(res, { comment: outwardComment(comment) });
      } catch (err) {
        return workItemCommentFailure(res, err);
      }
    }

    // POST /api/work-items/:id/attachments — upload a file onto a Todo or one
    // of its live comments (any identified caller; comment targets are
    // author-or-operator). Accepts multipart form-data (field `file`, optional
    // `commentId`/`filename`/`replaces`) — what the MCP tool sends from the
    // session's host, which may be a remote build host — OR JSON `{ path,
    // commentId?, filename?, replaces? }` where the GATEWAY reads a file on its
    // own filesystem. `replaces` (an attachment id) revises that CURRENT
    // Todo-level file instead of adding a new one: the filename defaults to the
    // target's, a different one renames its version chain, and only the
    // uploader or the operator may do it (see the module header in
    // work-items/attachments.ts).
    params = matchRoute("/api/work-items/:id/attachments", pathname);
    if (method === "POST" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      if (!getWorkItem(params.id)) return notFound(res);
      const contentType = (req.headers["content-type"] || "").toLowerCase();
      let filename: string | undefined;
      let commentIdRaw: unknown;
      let replacesRaw: unknown;
      let stagedPath: string;
      if (contentType.includes("multipart/form-data")) {
        let uploadedFile: Awaited<ReturnType<typeof readMultipartFile>>;
        try {
          uploadedFile = await readMultipartFile(req, ATTACHMENT_MAX_BYTES);
        } catch (err) {
          if (err instanceof MultipartUploadError) {
            return json(res, { error: err.message, ...(err.status === 413 ? { code: "attachment_too_large" } : {}) }, err.status);
          }
          return badRequest(res, err instanceof Error ? err.message : String(err));
        }
        if (uploadedFile.truncated) {
          return json(res, { error: "attachment exceeds the 25 MB per-file limit", code: "attachment_too_large" }, 413);
        }
        if (!uploadedFile.filename || uploadedFile.buffer.length === 0) {
          return badRequest(res, "no file provided — send a multipart 'file' field with content");
        }
        commentIdRaw = uploadedFile.fields.commentId || undefined;
        replacesRaw = uploadedFile.fields.replaces || undefined;
        // A replace keeps the target's name unless one is named: the upload's own
        // basename says nothing about which file it revises.
        const named = uploadedFile.fields.filename?.trim();
        if (named) filename = sanitizeUploadFilename(named);
        else if (!replacesRaw) filename = sanitizeUploadFilename(uploadedFile.filename);
        stagedPath = stageAttachmentBuffer(uploadedFile.buffer);
      } else {
        const tooLargeResponse = { error: "Attachment request exceeds the 64 KiB limit.", code: "attachment_request_too_large" } as const;
        const parsed = await readJsonBody(req, res, { maxBytes: TODO_EDIT_BODY_MAX_BYTES, tooLargeResponse });
        if (!parsed.ok) return;
        if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
          return badRequest(res, "request body must be a JSON object");
        }
        const body = parsed.body as Record<string, unknown>;
        if (typeof body.path !== "string" || !body.path.trim()) {
          return badRequest(res, "path is required — the local file to attach (or send multipart form-data)");
        }
        if (body.filename !== undefined && (typeof body.filename !== "string" || !body.filename.trim())) {
          return badRequest(res, "filename must be a non-empty string when provided");
        }
        // Review F1: the caller names an arbitrary local path, so the read is
        // gated by the standing file-read policy (assessFileRead) against the
        // canonical opened file, size-capped by fstat on the same descriptor,
        // and copied from that descriptor (symlink-swap-proof).
        const ingested = readLocalFileForIngestion(body.path.trim(), ATTACHMENT_MAX_BYTES, new FileAccess(requestVisibility(req, context)));
        if (!ingested.ok) {
          return json(
            res,
            { error: ingested.error, ...(ingested.status === 413 ? { code: "attachment_too_large" } : {}) },
            ingested.status,
          );
        }
        commentIdRaw = body.commentId;
        replacesRaw = body.replaces;
        filename =
          typeof body.filename === "string"
            ? sanitizeUploadFilename(body.filename)
            : replacesRaw
              ? undefined
              : sanitizeUploadFilename(path.basename(ingested.realPath));
        // Copy (never move) the caller's file into staging.
        stagedPath = stageAttachmentBuffer(ingested.buffer);
      }
      let commentId: string | null = null;
      if (commentIdRaw !== undefined && commentIdRaw !== null && commentIdRaw !== "") {
        if (typeof commentIdRaw !== "string" || !/^wic_[0-9a-f]{12}$/.test(commentIdRaw)) {
          fs.rmSync(stagedPath, { force: true });
          return badRequest(res, "commentId must be a comment ID such as wic_0a1b2c3d4e5f");
        }
        commentId = commentIdRaw;
      }
      let replaces: string | undefined;
      if (replacesRaw !== undefined && replacesRaw !== null && replacesRaw !== "") {
        if (typeof replacesRaw !== "string" || !/^wia_[0-9a-f]{12}$/.test(replacesRaw)) {
          fs.rmSync(stagedPath, { force: true });
          return badRequest(res, "replaces must be an attachment ID such as wia_0a1b2c3d4e5f");
        }
        replaces = replacesRaw;
      }
      try {
        const attachment = addAttachment({
          workItemId: params.id,
          commentId,
          replaces,
          filename,
          mime: filename ? mimeFromFilename(filename) : undefined,
          stagedPath,
          uploader: workItemAttachmentActor(caller),
        });
        emitTodoProjectionEvent(context, params.id, "attachment-added");
        return json(res, { attachment }, 201);
      } catch (err) {
        return workItemAttachmentFailure(res, err);
      }
    }

    // GET /api/work-items/:id/attachments — list rows (item-level and per-comment)
    // with the gateway's ABSOLUTE storagePath; the MCP tool maps each row to the
    // caller host's path and the byte route below. A Todo lists one CURRENT row
    // per filename; `?includeSuperseded=1` also lists the replaced earlier
    // versions (each marked `supersededBy`).
    params = matchRoute("/api/work-items/:id/attachments", pathname);
    if (method === "GET" && params) {
      if (!requireTodoRouteId(res, params.id)) return;
      if (!getWorkItem(params.id)) return notFound(res);
      const includeSuperseded = ["1", "true"].includes(url.searchParams.get("includeSuperseded") ?? "");
      return json(res, { attachments: listAttachments(params.id, { includeSuperseded }) });
    }

    // GET|HEAD /api/work-items/:id/attachments/:aid — stream or download (HEAD: the headers alone). Uploads are
    // hash-verified into content-addressed storage; reads keep the cheap size
    // guard so byte ranges never require loading and hashing the whole blob.
    params = matchRoute("/api/work-items/:id/attachments/:aid", pathname);
    if ((method === "GET" || method === "HEAD") && params) {
      if (!requireTodoRouteId(res, params.id)) return;
      const attachment = getAttachment(params.aid);
      if (!attachment || attachment.workItemId !== params.id) return notFound(res);
      await serveAttachmentBytes(req, res, attachment, pathname);
      return;
    }

    // DELETE /api/work-items/:id/attachments/:aid — remove a row (uploader or
    // operator). The stored file survives while any other row shares its hash.
    params = matchRoute("/api/work-items/:id/attachments/:aid", pathname);
    if (method === "DELETE" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const attachment = getAttachment(params.aid);
      if (!attachment || attachment.workItemId !== params.id) return notFound(res);
      try {
        if (!removeAttachment(params.aid, workItemAttachmentActor(caller))) return notFound(res);
        emitTodoProjectionEvent(context, params.id, "attachment-removed");
        return json(res, { removed: true });
      } catch (err) {
        return workItemAttachmentFailure(res, err);
      }
    }

    // POST /api/work-items/:id/relations — link two Todos (any identified
    // caller; createdBy stamped server-side; blocks edges are cycle-checked).
    params = matchRoute("/api/work-items/:id/relations", pathname);
    if (method === "POST" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = parsed.body as Record<string, unknown>;
      const kind = typeof body.kind === "string" ? body.kind : "";
      if (!["blocks", "relates", "duplicates"].includes(kind)) {
        return badRequest(res, "kind must be one of blocks, relates, duplicates");
      }
      const dstId = typeof body.dstId === "string" ? body.dstId.trim() : "";
      if (!isTodoId(dstId)) {
        return badRequest(res, "dstId must be a canonical Todo ID such as ACM-42");
      }
      if (!getWorkItem(params.id)) return notFound(res);
      if (!getWorkItem(dstId)) return notFound(res);
      try {
        const relation = addRelation(params.id, dstId, kind as RelationKind, workItemActor(caller));
        emitTodoProjectionEvent(context, params.id, "relation-added");
        emitTodoProjectionEvent(context, dstId, "relation-added");
        return json(res, { relation }, 201);
      } catch (err) {
        // relation-cycle carries the offending path in its message → 400.
        return badRequest(res, err instanceof Error ? err.message : String(err));
      }
    }

    // DELETE /api/work-items/:id/relations — unlink (relation creator or the
    // operator). `relates` accepts either endpoint order.
    params = matchRoute("/api/work-items/:id/relations", pathname);
    if (method === "DELETE" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = parsed.body as Record<string, unknown>;
      const kind = typeof body.kind === "string" ? body.kind : "";
      if (!["blocks", "relates", "duplicates"].includes(kind)) {
        return badRequest(res, "kind must be one of blocks, relates, duplicates");
      }
      const dstId = typeof body.dstId === "string" ? body.dstId.trim() : "";
      if (!isTodoId(dstId)) {
        return badRequest(res, "dstId must be a canonical Todo ID such as ACM-42");
      }
      if (!getWorkItem(params.id)) return notFound(res);
      try {
        const removed = removeRelation(params.id, dstId, kind as RelationKind, {
          actor: workItemActor(caller),
          operator: caller.kind === "operator" || remoteMcpHasOperatorStanding(caller),
        });
        if (!removed) return notFound(res);
        emitTodoProjectionEvent(context, params.id, "relation-removed");
        emitTodoProjectionEvent(context, dstId, "relation-removed");
        return json(res, { removed: true });
      } catch (err) {
        if (err instanceof WorkItemRelationError && err.code === "relation-forbidden") {
          return json(res, { error: err.message }, 403);
        }
        return badRequest(res, err instanceof Error ? err.message : String(err));
      }
    }

    if (await handleWorkItemKeptApi(req, res, { method, pathname, url }, {
      resolveCaller: () => resolveWorkItemCaller(req, res, context),
      emitProjection: (id) => emitTodoProjectionEvent(context, id, "kept-updated"),
    })) return;

    // PUT /api/work-items/:id/dispatch-config — how the NEXT attempt runs: the
    // skills it preloads and the engine/model it uses. Deliberately settable
    // while the Todo is `executing` (that is the point — it is the lever for
    // moving a stuck attempt onto another engine) and deliberately NOT part of
    // PATCH: these live in a side table, and the PATCH field order feeds the
    // canonical edit fingerprint that existing idempotency receipts were made
    // against. Same authority as labels: operator, creator, or assignee; and
    // the owner of an executing or blocked Todo above it, so an owner can stop
    // the board walk starting a duplicate another session created in its tree.
    // That last change is the one made on someone else's Todo, so it is logged.
    params = matchRoute("/api/work-items/:id/dispatch-config", pathname);
    if (method === "PUT" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const item = getWorkItem(params.id);
      if (!item) return notFound(res);
      if (refuseDetachedCaller(res, caller, item.id)) return;
      const employee = caller.kind === "session" ? caller.session.employee ?? null : null;
      const allowed =
        caller.kind === "operator" ||
        item.createdBy === workItemActor(caller) ||
        (employee !== null && (item.assignee === employee || item.createdBy === employee));
      const ownerStanding = !allowed && employee !== null ? ancestorOwnerStanding(employee, item) : undefined;
      if (!allowed && !ownerStanding) {
        return json(res, { error: "setting a Todo's dispatch config requires the operator, the item creator, the assignee, or the owner of an executing or blocked Todo above it" }, 403);
      }
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = parsed.body as Record<string, unknown>;
      for (const key of ["engine", "model"] as const) {
        if (body[key] !== undefined && body[key] !== null && (typeof body[key] !== "string" || !(body[key] as string).trim())) {
          return badRequest(res, `${key} must be a non-empty string or null`);
        }
      }
      if (body.autoStart !== undefined && typeof body.autoStart !== "boolean") {
        return badRequest(res, "autoStart must be a boolean");
      }
      const requested = {
        ...(body.skills !== undefined ? { skills: body.skills } : {}),
        ...(body.engine !== undefined ? { engine: body.engine === null ? null : (body.engine as string).trim() } : {}),
        ...(body.model !== undefined ? { model: body.model === null ? null : (body.model as string).trim() } : {}),
        ...(body.autoStart !== undefined ? { autoStart: body.autoStart as boolean } : {}),
      };
      const result = setTodoDispatchConfig(params.id, requested, context.getConfig());
      if (!result.ok) return badRequest(res, result.error);
      if (ownerStanding) {
        appendWorkItemEvent({
          workItemId: params.id,
          kind: "note",
          actor: workItemActor(caller),
          detail: writeDetail({
            dispatchConfig: requested,
            ...(employee ? { actorEmployee: employee } : {}),
            parentOwner: true,
            ...(ownerStanding.direct ? {} : { ancestorOwner: ownerStanding.ancestorId }),
          }, caller.origin),
          versionEffect: "audit",
        });
      }
      emitTodoProjectionEvent(context, params.id, "dispatch-config-updated");
      return json(res, { dispatchConfig: result.config });
    }

    // Sprints: the registry, its lifecycle, and moving a Todo between sprints.
    if (await handleSprintsApi(req, res, { method, pathname, url }, {
      resolveCaller: () => resolveWorkItemCaller(req, res, context),
      getConfig: context.getConfig,
      emitProjection: (id) => emitTodoProjectionEvent(context, id, "sprint-updated"),
      emitSprintChange: (action, id) => context.emit("company:changed", { entity: "sprint", action, id }),
    })) return;

    // POST /api/work-items/:id/department — the operator's department move, for one Todo or its whole tree.
    if (await handleDepartmentMoveApi(req, res, { method, pathname, url }, {
      resolveCaller: () => resolveWorkItemCaller(req, res, context),
      commit: (item, patch, opts) => commitTodoMetadataPatch(req, context, item, patch, opts),
      refuseDetached: (caller, id) => refuseDetachedCaller(res, caller, id),
      named: (projectId, todoId) => projectName(projectId, todoId, mayTellAs(requestVisibility(req, context))),
    })) return;

    // PUT /api/work-items/:id/parent — make a Todo a sub-task of another, or detach it to a root.
    if (await handleReparentApi(req, res, { method, pathname, url }, {
      resolveCaller: () => resolveWorkItemCaller(req, res, context),
      boardMove: (caller, move, confirmed) => todoBoardMoveRefusal(req, context, caller, move, confirmed),
      canReadBoard: (board) => requestVisibility(req, context).canReadBoard(board),
      emitProjection: (id, fromDepartment, fromRootId) => emitTodoProjectionEvent(context, id, "reparented", fromDepartment, fromRootId),
    })) return;

    // PUT /api/work-items/:id/labels — `labels` replaces the whole set, `add`/`remove`
    // touch only what they name (operator, item creator, or assignee — the pre-slice-4
    // subset of edit authority). Only EXISTING labels are accepted, none created implicitly.
    params = matchRoute("/api/work-items/:id/labels", pathname);
    if (method === "PUT" && params) {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!requireTodoRouteId(res, params.id)) return;
      const item = getWorkItem(params.id);
      if (!item) return notFound(res);
      if (refuseDetachedCaller(res, caller, item.id)) return;
      if (!mayRetagTodo(caller, item)) {
        return json(res, { error: "changing a Todo's labels requires the operator, the item creator, or the assignee" }, 403);
      }
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      const change = parseLabelChange(parsed.body);
      if ("error" in change) return badRequest(res, change.error);
      try {
        const labels = applyLabelChange(params.id, change, workItemActor(caller), caller.origin);
        emitTodoProjectionEvent(context, params.id, "labels-updated");
        return json(res, { labels });
      } catch (err) {
        return badRequest(res, err instanceof Error ? err.message : String(err));
      }
    }

    // GET /api/labels — the shared label registry (any caller; agents discover
    // valid labels here before label_work_item).
    if (method === "GET" && pathname === "/api/labels") {
      return json(res, { labels: listLabels() });
    }

    // GET /api/departments, GET and PATCH /api/departments/:slug, POST .../archive and .../unarchive.
    if (await handleDepartmentsApi(req, res, { method, pathname, url }, context, () => requestReader(req, context))) return;
    if (await handlePrivateBoardsApi(req, res, { method, pathname, url }, context)) return;
    if (await handleProjectsApi(req, res, { method, pathname, url }, { context, visibility: () => requestVisibility(req, context) })) return;

    // POST /api/labels — create a label (operator or a manager: an employee
    // with direct reports in the org hierarchy).
    if (method === "POST" && pathname === "/api/labels") {
      const caller = resolveWorkItemCaller(req, res, context);
      if (!caller) return;
      if (!(await mayOrganiseTags(caller, context.getConfig()))) {
        return json(res, { error: "creating labels requires the operator or a manager (an agent with direct reports)" }, 403);
      }
      const parsed = await readJsonBody(req, res);
      if (!parsed.ok) return;
      if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = parsed.body as Record<string, unknown>;
      if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 256) {
        return badRequest(res, "name is required and must be a non-empty string");
      }
      if (body.color !== undefined && body.color !== null && typeof body.color !== "string") {
        return badRequest(res, "color must be a 6-digit hex string such as #22cc88");
      }
      if (body.department !== undefined && body.department !== null && (typeof body.department !== "string" || body.department.length > 256)) {
        return badRequest(res, "department must be a string");
      }
      try {
        const label = createLabel({
          name: body.name,
          color: (body.color as string | null | undefined) ?? null,
          department: (body.department as string | null | undefined) ?? null,
        });
        return json(res, { label }, 201);
      } catch (err) {
        return badRequest(res, err instanceof Error ? err.message : String(err));
      }
    }

    // GET /api/sessions/:id/transcript — return raw Claude Code session transcript
    params = matchRoute("/api/sessions/:id/transcript", pathname);
    if (method === "GET" && params) {
      const session = getSession(params.id);
      if (!session) return notFound(res);
      const claudeSessionId = getEngineSessionRef(session, "claude").id;
      if (!claudeSessionId) return json(res, []);
      const entries = loadRawTranscript(claudeSessionId, claudeProfileForSession(session));
      return json(res, entries);
    }

    // POST /api/delegations — the delegation transaction (GRS-017d, design §4).
    // ONE atomic in-process handler: resolve or mint the work item (the durable
    // record of INTENT), spawn the delegate session, link the two, derive the
    // item's live status — all before responding. It lives HERE, where the store functions
    // live, because composing mint→spawn→link as three HTTP calls from a client
    // (the MCP tool) would re-create exactly the partial-failure windows
    // GRS-003b-2b spent a wave closing (crash after spawn, before link → orphan).
    //
    // MINT-BEFORE-SPAWN, LINK-BEFORE-DISPATCH (the cron bridge's proven
    // ordering, tightened per the 017d codex review): the work item (intent) is
    // minted first; the session ROW is created and LINKED before the engine
    // turn is dispatched. So a crash at any point leaves either a recoverable
    // `open` item with zero sessions, or a linked reconciler-derivable pair —
    // never a running-but-unlinked orphan. Status is `open` at mint, never
    // hardcoded `active`: reconcileWorkItem DERIVES the live status from the
    // linked session (the GRS-003a single-source-of-truth rule).
    //
    // Unlike the cron bridge (where the item is best-effort dogfood around a
    // job that must run regardless), here the work item IS the deliverable — a
    // delegation is "tracked work" by definition — so a mint failure aborts the
    // whole transaction with nothing spawned.
    if (method === "POST" && pathname === "/api/delegations") {
      const _parsed = await readJsonBody(req, res);
      if (!_parsed.ok) return;

      // Fail-closed tool identity (GRS-017 codex finding 2), same rule as spawn:
      // a delegation always acts on behalf of a session, so a tool call whose
      // identity got lost must never fall through to the operator path. Headers
      // only — the identity gate outranks body validation.
      const delegationCaller = resolveScopedWriteCallerIdentity(req, context);
      if (delegationCaller.kind === "unidentified-tool") {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: UNIDENTIFIED_TOOL_CALL_ERROR }));
        return;
      }

      // Body shape guard (017d codex review finding 2): `null`, arrays, and
      // scalars are valid JSON but not a delegation — a structured 400, not a
      // property-access 500 TypeError.
      if (!_parsed.body || typeof _parsed.body !== "object" || Array.isArray(_parsed.body)) {
        return badRequest(res, "request body must be a JSON object");
      }
      const body = _parsed.body as any;

      const callerRef = delegationCaller.kind === "session" ? delegationCaller.callerId : "operator";
      const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : undefined;
      if (body.idempotencyKey !== undefined && !idempotencyKey) {
        return badRequest(res, "idempotencyKey must be a non-empty string when provided");
      }
      if (idempotencyKey && idempotencyKey.length > 256) {
        return badRequest(res, "idempotencyKey must be at most 256 characters");
      }
      const idempotencyDigest = idempotencyKey
        ? crypto.createHash("sha256").update(`${callerRef}\0${idempotencyKey}`).digest("hex")
        : undefined;
      const idempotencySessionKey = idempotencyDigest
        ? `delegation-idempotency:${idempotencyDigest}`
        : undefined;

      // Parent resolution must outrank durable idempotency replay: a historical
      // Workflow run projection stays read-only even when the key already owns
      // an ordinary delegation receipt.
      const parentSessionId = resolveSpawnParentSessionId(delegationCaller, body.parentSessionId, "delegation", requestVisibility(req, context));
      const delegatorSession = parentSessionId ? getSession(parentSessionId) : undefined;
      // The flag is judged before a replay is answered: a retry cannot get through what the first call would be refused.
      const notify = parseNotifyParent(body.notifyParent);
      if (!notify.ok) return badRequest(res, notify.error);
      const notifyRefused = notify.notifyParent === false ? notifyParentRefusal(delegationCaller, parentSessionId) : undefined;
      if (notifyRefused) return json(res, { error: notifyRefused }, 403);
      // A completed first call is the durable idempotency receipt. Resolve it
      // before re-validating the remaining mutable request context: the caller-
      // chosen key owns the result, and an ordinary retry returns the original
      // pair without effects.
      if (idempotencySessionKey) {
        const spawned = getSessionBySessionKey(idempotencySessionKey);
        const replay = spawned ?? reusedDelegationReceipt(idempotencyDigest!);
        if (replay) {
          if (!replay.workItemId) {
            return json(res, { error: "delegation idempotency receipt exists without a linked Todo", sessionId: replay.id }, 409);
          }
          // The stored state, never the replayed request's flag.
          const replayed = delegationReplayBody(replay, !spawned);
          return json(res, parentSessionId && activeDetachment(parentSessionId, replay.id) ? { ...replayed, notifyParent: false } : replayed);
        }
      }

      // Validation — ALL of it before the mint, so a 400 never litters the
      // work-item table with garbage intent records.
      const task = typeof body.task === "string" && body.task.trim() ? (body.task as string) : undefined;
      if (!task) return badRequest(res, "task is required — the full brief for the delegate");
      // WHY this session is being linked, when the caller says so. Left unsaid,
      // the Todo's own status decides (see resolveDelegationLinkRole): a Todo
      // already in `in_review` is being handed to a reviewer, and a reviewer
      // linked as its producer is refused the close.
      let intent: WorkItemLinkRole | undefined;
      if (body.intent !== undefined && body.intent !== null) {
        if (typeof body.intent !== "string" || !WORK_ITEM_LINK_ROLES.includes(body.intent.trim() as WorkItemLinkRole)) {
          return badRequest(res, `intent must be one of ${WORK_ITEM_LINK_ROLES.join(", ")} when provided`);
        }
        intent = body.intent.trim() as WorkItemLinkRole;
      }
      const employeeName = typeof body.employee === "string" && body.employee.trim() ? (body.employee as string).trim() : undefined;
      const engineParam = typeof body.engine === "string" && body.engine.trim() ? (body.engine as string).trim() : undefined;
      if (!employeeName && !engineParam) {
        return badRequest(res, "employee or engine is required — delegate to a named agent (GET /api/org lists them) or to a bare engine");
      }
      const delegateAsRoot = spawnAsRootRefusal(delegationCaller, employeeName);
      if (delegateAsRoot) return json(res, { error: delegateAsRoot }, 403);
      const fallbackParam = parseFallbackModeParam(body.fallbackMode);
      if (!fallbackParam.ok) return badRequest(res, fallbackParam.error);
      const fresh = parseFreshSession(body.freshSession);
      if (!fresh.ok) return badRequest(res, fresh.error);
      let attachments: string[] | undefined;
      if (body.attachments !== undefined) {
        if (!Array.isArray(body.attachments) || body.attachments.length > 20) {
          return badRequest(res, "attachments must be an array of at most 20 managed file IDs");
        }
        if (body.attachments.some((entry: unknown) => typeof entry !== "string" || !entry.trim())) {
          return badRequest(res, "attachments must contain only non-empty managed file IDs");
        }
        const normalizedAttachments = body.attachments.map((entry: string) => entry.trim());
        attachments = normalizedAttachments;
        const unresolvedAttachments = findUnresolvedAttachmentIds(normalizedAttachments, new FileAccess(requestVisibility(req, context)));
        if (unresolvedAttachments.length > 0) {
          return json(res, {
            error: "One or more managed attachments could not be resolved",
            unresolvedAttachments,
          }, 400);
        }
      }
      const config = context.getConfig();
      let roster: Map<string, Employee> | undefined;
      let delegateEmployee: Employee | undefined;
      if (employeeName) {
        roster = orgRegistry(config);
        // Delegation assigns the Todo to its delegate and runs them: an employee, never a system one.
        const checked = checkAssignee(roster, employeeName, { operator: false });
        if (!checked.ok) return badRequest(res, checked.error);
        delegateEmployee = checked.employee;
        // A person's own employee is delegated to only by that person or their other employees (call C83), with a Todo or without.
        const unreached = reachRefusalFor(initDb(), employeeName, starterOfCaller(initDb(), req, context, delegationCaller.kind === "session" ? { kind: "session", session: getSession(delegationCaller.callerId)! } : { kind: "operator" }));
        if (unreached) return json(res, { error: unreached.message, code: unreached.code }, 409);
      }
      const employeeDefaults = delegateEmployee
        ? {
            engine: delegateEmployee.engine,
            model: delegateEmployee.model,
            // GRS-017f: name the employee so an unregistered configured model
            // fails with an actionable, employee-named error, not a bare engine
            // string — the same clear signal spawn now surfaces.
            employee: employeeName,
            ...(delegateEmployee.effortLevel ? { effortLevel: delegateEmployee.effortLevel } : {}),
          }
        : undefined;
      // A Todo's own override outranks both the request and the
      // employee's YAML — it is the lever for retrying a Todo somewhere else,
      // and a caller repeating the engine that just failed would defeat it.
      // A named engine with no model resolves that engine's default, so the
      // previous engine's model is not carried across.
      const todoDispatch = typeof body.workItemId === "string" && isTodoId(body.workItemId.trim())
        ? resolveTodoDispatch(body.workItemId.trim(), context.getConfig(), employeeName ?? null, delegatorSession)
        // A new Todo carries nothing yet, but the delegator's own private content may be in the brief (FR-077).
        : { ok: true as const, preamble: { prefix: privateNoticePrefix(initDb(), { speaking: delegatorSession ? [delegatorSession.id] : [] }), engine: null, model: null } };
      if (!todoDispatch.ok) return json(res, { error: todoDispatch.error }, 409);
      const todoOverride = todoDispatch.preamble;
      const fallbackMode = childFallbackMode(config, delegatorSession, fallbackParam.mode);
      const fallbackTarget = childFallbackTarget(config, delegatorSession, fallbackMode, { employee: employeeName });
      // `engine: "claude:<name>"` starts the delegate on that declared Claude account. A Todo's engine override outranks the
      // request's engine, profile included, like it does for any other engine named.
      const primary = todoOverride.engine || engineParam === undefined
        ? undefined
        : resolvePrimaryEngine(config, engineParam, { employee: delegateEmployee, scopedCaller: resolveScopedCaller(delegationCaller) !== null, operatorCaller: delegationCaller.kind === "operator" });
      if (primary && !primary.ok) return json(res, { error: primary.error }, primary.status);
      const requestedEngine = primary?.engine ?? body.engine;
      const claudeConfigDir = primary?.profile?.profile.dir;
      const selection = validateNewSessionSelection(config, {
        engine: todoOverride.engine ?? requestedEngine,
        model: todoOverride.engine ? todoOverride.model ?? undefined : body.model,
        effortLevel: body.effortLevel,
      }, { ...(todoOverride.engine ? { employee: employeeName } : employeeDefaults), ...(fallbackMode ? { fallbackMode } : {}), ...(choosesAccount(primary) ? { namedProfile: true } : {}) });
      if (!selection.ok) return badRequest(res, selection.error || "invalid engine/model/effort");
      const engineName = selection.engine || config.engines.default;

      const title = (
        typeof body.title === "string" && body.title.trim() ? (body.title as string).trim() : task.split("\n")[0].trim()
      ).slice(0, 200);

      const requestedWorkItemId = typeof body.workItemId === "string" && body.workItemId.trim()
        ? body.workItemId.trim()
        : undefined;
      if (body.workItemId !== undefined && !requestedWorkItemId) {
        return badRequest(res, "workItemId must be a non-empty string when provided");
      }

      // 1. RESOLVE/MINT — workItemId preserves the canonical Todo; otherwise
      //    mint as before. An idempotency key makes the minted sourceRef stable,
      //    so a retry after a pre-session failure reuses the same intent.
      let workItem: WorkItem;
      if (requestedWorkItemId) {
        const existingWorkItem = getWorkItem(requestedWorkItemId);
        if (!existingWorkItem) return json(res, { error: `Todo ${requestedWorkItemId} not found` }, 404);
        workItem = existingWorkItem;
        if (refuseDetachedCaller(res, delegationCaller, workItem.id)) return;
        if (STICKY_STATUSES.has(workItem.status)) {
          return json(res, { error: `Todo ${requestedWorkItemId} is ${workItem.status} and cannot accept a new delegation` }, 409);
        }
        if (delegationCaller.kind === "session") {
          const authorized = authorizeWorkItemDelegation(
            { kind: "session", callerId: delegationCaller.callerId, session: getSession(delegationCaller.callerId)! },
            workItem,
            employeeName,
          );
          if (!authorized.ok) return json(res, { error: authorized.error }, authorized.status);
        }
        // FR-070, before anything is claimed or assigned: a private board's Todo goes only to an employee on it.
        const barred = dispatchRefusal(initDb(), workItem, employeeName ?? null,
          starterOfCaller(initDb(), req, context, delegationCaller.kind === "session" ? { kind: "session", session: getSession(delegationCaller.callerId)! } : { kind: "operator" }));
        if (barred) return json(res, { error: barred.message, code: barred.code, workItemId: workItem.id }, 409);
        // The assignment below moves the Todo to the delegate's board: not to one the caller is not on, which would hide it from them.
        const leaves = employeeName ? moveRefusal(initDb(), workItem, delegateEmployee?.department ?? null, requestVisibility(req, context), employeeName) : undefined;
        if (leaves) return json(res, { error: leaves.message, code: leaves.code, workItemId: workItem.id }, 409);
        // A bare engine has no agent to assign, so the hold rule would never see it.
        if (!employeeName) assertAgentlessMayTakeOn(workItem.id, scopeDepartmentOfTodo(workItem));
      } else {
        // A closed department policy classifies by work, not by who does it: leave it to the
        // store's default, except for a scoped delegate, whose Todo can only be in its department.
        // An archived delegate department leaves the Todo unclassified, as assignment does; a
        // scoped one still refuses, since its Todos cannot live anywhere else.
        // A person's own employee's Todo goes on that person's personal board only when the caller can read it (call C83).
        const personalBoard = personalMintBoard(initDb(), employeeName, requestVisibility(req, context));
        const mintedIn = personalBoard !== undefined
          ? personalBoard ?? undefined
          : scopedDepartmentOf(employeeName) ?? (resolveTodoDepartments() ? undefined : unarchivedDepartment(delegateEmployee?.department));
        // Made on a private board the caller is not on, the Todo would be one they could not see.
        const unseen = mintRefusal(initDb(), mintedIn, requestVisibility(req, context));
        if (unseen) return json(res, { error: unseen.message, code: unseen.code }, 409);
        try {
          const writers = writersOfCaller(initDb(), req, context, delegationCaller.kind === "session"
            ? { kind: "session", session: { id: delegationCaller.callerId } }
            : { kind: "operator" });
          workItem = createWorkItem({
            title,
            body: task,
            status: "backlog",
            source: "delegation",
            sourceRef: idempotencyDigest
              ? `delegate:${callerRef}:idempotency:${idempotencyDigest}`
              : `delegate:${callerRef}:${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
            assignee: employeeName ?? null,
            workedByNonMember: !employeeName,
            department: mintedIn,
            // Slice-5 decision 7: the DELEGATING caller is the creator — the
            // operator, or the delegating session's resolved employee slug
            // (`session:<uuid>` only when that session carries no employee).
            createdBy: delegationCaller.kind === "session"
              ? getSession(delegationCaller.callerId)?.employee ?? `session:${delegationCaller.callerId}`
              : "operator",
          }, { writers });
        } catch (mintErr) {
          if (mintErr instanceof DepartmentBoundaryError) throw mintErr; // 409 with the reason, like every other assignee writer
          if (mintErr instanceof TodoDepartmentNotAllowedError) return badRequest(res, mintErr.message);
          if (mintErr instanceof DepartmentArchivedError) return departmentArchivedRefusal(res, mintErr);
          logger.warn(`Delegation work-item mint failed: ${mintErr instanceof Error ? mintErr.message : mintErr}`);
          return json(res, { error: "delegation failed before any work started — the work item could not be minted; nothing was spawned" }, 500);
        }
      }
      // One session per employee per Todo: when the delegate already has a live
      // session on it, the brief lands there and that session takes the claim
      // (or keeps the one it holds) instead of a second session being spawned.
      // `freshSession` asks for the opposite: that session is ended and a new one is spawned and linked in its place.
      const live = requestedWorkItemId && employeeName ? liveEmployeeSession(workItem.id, employeeName) : undefined;
      // A session of the delegate's that is working the Todo without being linked to it (it started the Todo by setting its
      // status while busy on another) cannot take the brief: a session carries one Todo link. Spawning beside it would run the
      // Todo twice, so the delegation is refused, naming that session, whether or not it asked for a fresh one. Only while the
      // delegate is still the Todo's assignee: once the Todo has been handed to somebody else, that session's trace is stale.
      // A linked session that only consults gives way to it, as it does for a mention.
      const unlinked = requestedWorkItemId && employeeName && workItem.assignee === employeeName ? executorOverConsult(workItem, employeeName, live) : undefined;
      if (unlinked) {
        const where = `session ${unlinked.session.id}`;
        return json(res, {
          error: unlinked.idle
            ? `Todo ${workItem.id} is executing: ${employeeName} is working it in ${where}, idle between turns, and that session is linked to another Todo so it cannot take this one. `
              + "Message that session to resume the work rather than delegating a second attempt, or reassign the Todo first if someone else should take it over."
            : `Todo ${workItem.id} is already being worked by ${employeeName} in ${where}, which is busy on another Todo and cannot be linked to this one. `
              + "Message that session or stop it instead of delegating a second attempt.",
          code: TODO_ALREADY_EXECUTING,
          workItemId: workItem.id,
          sessionId: unlinked.session.id,
        }, 409);
      }
      const replaced = fresh.fresh ? live : undefined;
      const reused = replaced ? undefined : live;
      // The brief would land in a session whose answer comes back here (FR-078).
      if (reused && delegationCaller.kind === "session" && !mayMessageSession(requestVisibility(req, context), reused)) {
        const closed = closedToItsSender(requestVisibility(req, context), reused);
        const error = closed
          ? `${employeeName}'s session on Todo ${workItem.id} cannot be written into: ${closed}; delegate with freshSession: true to start another`
          : `${employeeName}'s session on Todo ${workItem.id} holds private-board content you may not read; delegate with freshSession: true to start another`;
        return json(res, { error, code: closed ? "personal_employee" : "private_session", workItemId: workItem.id }, 409);
      }
      const loop = reused && delegationLoopError(workItem.id, reused, parentSessionId);
      if (loop) return json(res, { error: loop }, 409);
      const freshRefusal = replaced && freshSessionRefusal(workItem.id, replaced, {
        delegatorSessionId: parentSessionId, sessionCallerId: delegationCaller.kind === "session" ? delegationCaller.callerId : undefined,
      });
      if (freshRefusal) return json(res, { error: freshRefusal.error }, freshRefusal.status);
      // `notifyParent: false` detaches the delegator from the delegate it is about to create (or land in), from the first turn on.
      // A landing into a session the delegator is already detached from stays detached, flag or not: only an explicit re-attach undoes it.
      const asksToDetach = notify.notifyParent === false && !!delegatorSession && !!parentSessionId;
      const alreadyDetached = !!reused && !!parentSessionId && !!activeDetachment(parentSessionId, reused.id);
      const detachedFromDelegator = asksToDetach || alreadyDetached;
      // The refusal a detach would give, before the Todo is claimed or assigned and before any session exists.
      if (detachedFromDelegator) {
        const blocking = blockingTodosForCreation(parentSessionId!, { workItem, liveSessionId: reused?.id });
        if (blocking.length > 0) {
          return json(res, asksToDetach ? refusalForBlockingTodos(blocking) : refusalForDetachedLanding(reused!.id, blocking), 409);
        }
      }
      let claim = (reused && claimHeldBy(workItem.id, reused)) || (replaced && claimBeforeReplacing(workItem.id, replaced))
        || claimTodoForDelegation(res, workItem.id, delegationCaller.kind === "session" ? delegationCaller.callerId : undefined);
      if (!claim) return;

      // 2. SPAWN — the irreversible step. A failure here PRESERVES the minted
      //    `backlog` item (durable intent, recoverable) and reports its id.
      const engine = context.sessionManager.getEngine(engineName);
      if (!engine && !reused) {
        claim.release();
        return json(res, {
          error: `engine "${engineName}" not available`,
          workItemId: workItem.id,
          hint: "the work item was minted before the spawn and is preserved as backlog — the delegation intent is durable, not lost",
        }, 502);
      }
      // The assignment no-ops when the Todo already carries this assignee, so the link is the only record that a caller delegated at all.
      const delegationWorkItemCaller: WorkItemCaller = delegationCaller.kind === "session"
        ? { kind: "session", callerId: delegationCaller.callerId, session: getSession(delegationCaller.callerId)! }
        : { kind: "operator" };
      const delegationActor = workItemActor(delegationWorkItemCaller);
      if (requestedWorkItemId && employeeName) {
        try {
          workItem = assignWorkItem(workItem.id, employeeName, delegateEmployee?.department ?? null, delegationActor,
            { actorEmployee: workItemActorEmployee(delegationWorkItemCaller) }) ?? workItem;
        } catch (assignmentErr) {
          claim.release();
          return json(res, { error: assignmentErr instanceof Error ? assignmentErr.message : String(assignmentErr) }, 409);
        }
      }
      // The Todo's skills are preloaded by prefixing the brief the delegate reads; its project, when it has one, follows the task.
      const project = projectBrief(workItem.id);
      const brief = [todoOverride.prefix + task, ...project.paragraphs].join("\n\n");
      const taskWriter = delegationCaller.kind === "session" ? delegationCaller.callerId : undefined;
      const announcement = {
        context, activity: chatActivityContext(context), parentSessionId, delegatorSession, workItem, employeeName, engineName, delegateEmployee, roster, title,
        taskWriter, told: () => noteBehindCaller(initDb(), req, context, delegationWorkItemCaller),
        caller: delegationCaller,
        mayTell: (manager: Session) => delegationCaller.kind !== "session" || mayMessageSession(requestVisibility(req, context), manager),
      };
      if (reused && employeeName) {
        try {
          // The detachment is written with the landing, so the delegate's turn for this brief starts already detached.
          const landingClaim = claim;
          handOver(delegationCaller, () => {
            if (asksToDetach) detachSession(parentSessionId!, reused.id, "creation");
            recordMarks(initDb(), reused.id, project.boards);
            // What the delegator wrote and attached marks that session before the brief is stored there.
            const briefed = handOnDelegation(delegatorSession?.id, reused);
            new FileAccess(requestVisibility(req, context)).markGiven(attachments, reused.id);
            landInLiveSession({
              workItem, session: briefed, employeeName, delegateEmployee, claim: landingClaim, actor: delegationActor, attachments,
              role: resolveDelegationLinkRole(intent, workItem.status), parentSessionId, brief, title, idempotencyDigest,
              notListening: detachedFromDelegator,
              behind: behindCaller(initDb(), req, context, delegationWorkItemCaller),
              noteBehind: noteBehindCaller(initDb(), req, context, delegationWorkItemCaller),
            });
          }, () => [reused.id]);
        } catch (linkErr) {
          claim.release();
          return json(res, { error: `delegation into session ${reused.id} failed: ${linkErr instanceof Error ? linkErr.message : linkErr}`, workItemId: workItem.id }, 500);
        }
        announceDelegation({ ...announcement, session: reused, dispatchedAt: Date.now() });
        if (delegationCaller.kind === "session" && !detachedFromDelegator) armChildWatch(delegationCaller.callerId);
        const landed = reusedDelegationBody(workItem.id, reused, title, { engine: engineName, model: selection.model, effortLevel: selection.effortLevel, fallbackMode: fallbackParam.mode, claudeConfigDir }, config);
        return json(res, detachedFromDelegator ? { ...landed, notifyParent: false } : landed);
      }
      // The key is the session's turn lane: SessionQueue serializes turns per
      // key, so it must be unique per session. Keyed on the Todo alone, every
      // delegation of the same item — a re-delegation to another employee, a
      // still-idle earlier delegate being messaged — shared one lane, and a
      // fresh delegate's brief sat parked behind the previous delegate's whole
      // turn until the reconciler reported it interrupted.
      const sessionKey = idempotencySessionKey ?? `delegation:${workItem.id}:${crypto.randomUUID()}`;
      // Every refusal has been answered; from here to the link nothing awaits, so no reconcile sees the gap.
      // Whoever had a message waiting for the replaced session is told once its successor can be named.
      let dropped: DroppedSends | undefined;
      if (replaced) {
        const effectiveStatus = effectiveSessionStatus(replaced, currentRuntimeActivity(replaced, context));
        ({ claim, dropped } = replaceLiveSession(context, { workItemId: workItem.id, live: replaced, effectiveStatus, claim,
          stoppedBy: delegationCaller.kind === "session" ? delegationCaller.callerId : undefined }));
      }
      // The delegate is told its delegator is not listening, and the row and the detachment land in one transaction.
      const spawnBrief = withNotListeningNotice(brief, DELEGATOR_NOT_LISTENING_NOTICE, detachedFromDelegator);
      let session: Briefed;
      try {
        const createDelegate = () => createSession({
          engine: engineName,
          source: "web",
          sourceRef: sessionKey,
          connector: "web",
          sessionKey,
          replyContext: { source: "web" },
          employee: employeeName ?? null,
          parentSessionId,
          // Everybody behind the delegator and its parent are behind the delegate (call C85).
          people: behindStart(initDb(), behindCaller(initDb(), req, context, delegationWorkItemCaller), parentSessionId),
          // The same for notes, with the writers of the Todo the brief is about.
          noteBehind: joinNoteBehind(
            noteBehindCaller(initDb(), req, context, delegationWorkItemCaller),
            parentSessionId ? peopleBehindChat(initDb(), parentSessionId) : undefined,
            noteBehindTodos(initDb(), [workItem.id]),
          ),
          // A delegation asked for from the dashboard is the signed-in account's; from a tool it inherits its parent's.
          userId: requestUserId(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.getConfig().gateway.userHeader),
          model: selection.model,
          effortLevel: selection.effortLevel,
          fallbackMode,
          fallbackTarget,
          claudeConfigDir: claudeConfigDir ?? selection.claudeConfigDir ?? undefined,
          prompt: spawnBrief,
          title,
          portalName: config.portal?.portalName,
          transportMeta: reroutedSessionMeta(selection.reroute, metaWithAccountPick({
            [DELEGATION_COMPLETION_TRACKED_META_KEY]: true,
            ...(replaced ? { [REPLACED_SESSION_META_KEY]: replaced.id } : {}),
            ...(delegateEmployee?.displayName ? { delegationEmployeeDisplay: delegateEmployee.displayName } : {}),
          }, { ...selection, ...(primary?.ownLogin ? { ownLogin: true } : {}) })),
        });
        session = handOver(delegationCaller, () => {
          const created = createDelegate();
          if (asksToDetach) detachSession(parentSessionId!, created.id, "creation");
          // The task, in its title and first message, is the caller's words: the row is written with their marks or not at all.
          if (taskWriter) recordNoteStarter(initDb(), created.id, taskWriter); // it may name another chat as the parent
          const briefedDelegate = handOnDelegation(delegatorSession?.id, created);
          // The brief's own marks, in the write that stores it: a chat that cannot carry them is not made.
          recordMarks(initDb(), created.id, project.boards);
          new FileAccess(requestVisibility(req, context)).markGiven(attachments, created.id);
          return briefedDelegate;
        }, (created) => [created.id]);
        recordRequester(initDb(), session.id, requesterFromCaller(initDb(), delegationCaller, () => requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken), employeeName ?? null));
        chargeAccountStart(selection);
        rehomeAttachmentsToSession(attachments, session.id);
        const delegationMedia = fileIdsToMedia(attachments);
        insertMessage(session.id, "user", spawnBrief, delegationMedia.length > 0 ? delegationMedia : undefined);
        recordMessageEvent(session.id, incomingKindOf("user", undefined, delegationCaller.kind === "session" ? "agent" : "operator"));
      } catch (spawnErr) {
        claim.release();
        const replay = idempotencySessionKey ? getSessionBySessionKey(idempotencySessionKey) : undefined;
        // A session made and not linked is no successor: a message would start it as a turn no Todo tracks.
        dropped?.tell({ successorId: replay?.workItemId ? replay.id : undefined, ownToo: true });
        if (replay?.workItemId) {
          return json(res, {
            workItemId: replay.workItemId,
            sessionId: replay.id,
            employee: replay.employee ?? null,
            engine: replay.engine,
            model: replay.model ?? null,
            effortLevel: replay.effortLevel ?? null,
            fallbackMode: replay.fallbackMode ?? null,
            status: replay.status,
            title: getWorkItem(replay.workItemId)?.title ?? replay.title ?? null,
            replayed: true,
            ...(parentSessionId && activeDetachment(parentSessionId, replay.id) ? { notifyParent: false } : {}),
          });
        }
        throw spawnErr;
      }

      // 3. LINK — BEFORE any dispatch step (017d codex review finding 1). The
      //    whole point of the in-process transaction is that the work item ↔
      //    session link is DURABLE before the worker can run: a crash from here
      //    on leaves a linked, reconciler-derivable pair, never a running-but-
      //    unlinked orphan next to a backlog item with zero sessions. The link is
      //    transactional and both rows were just created in-process, so a
      //    failure is a genuine anomaly — and because NOTHING has been
      //    dispatched yet, the honest response is to HALT: report both
      //    preserved ids (backlog item + idle, undispatched, re-linkable session)
      //    instead of dispatching an untracked turn.
      try {
        linkSession(workItem.id, session.id, delegationActor, resolveDelegationLinkRole(intent, workItem.status), { via: "delegation" });
        claim.bind(session.id);
        if (employeeName) recordNewDelegateSession(workItem.id, employeeName, session.id, parentSessionId);
      } catch (linkErr) {
        claim.release();
        dropped?.tell({ ownToo: true });
        logger.warn(`Delegation ${workItem.id} link failed before dispatch: ${linkErr instanceof Error ? linkErr.message : linkErr}`);
        return json(res, {
          error: "delegation halted before dispatch — linking the work item to the spawned session failed",
          workItemId: workItem.id,
          sessionId: session.id,
          hint: "nothing was dispatched: the backlog work item and the idle session row are both preserved and re-linkable",
        }, 500);
      }
      dropped?.tell({ successorId: session.id });
      // The ledger row for this attempt. Best-effort for the same
      // reason the derive below is: a run-ledger hiccup is a reporting gap, and
      // undoing a correctly linked delegation over one would be a worse trade.
      try {
        openWorkItemRun({ workItemId: workItem.id, sessionId: session.id });
      } catch (runErr) {
        logger.warn(`Delegation ${workItem.id} run ledger open failed: ${runErr instanceof Error ? runErr.message : runErr}`);
      }

      // 4. DERIVE + DISPATCH — mark the attempt running, let the reconciler
      //    derive the item's live status (`open`→`active`, the GRS-003a
      //    single-source-of-truth rule; best-effort — a derive hiccup never
      //    undoes a correctly linked delegation), then start the turn.
      updateSession(session.id, { status: "running", lastActivity: new Date().toISOString() });
      session.status = "running";
      try {
        reconcileWorkItem(workItem.id);
      } catch (reconcileErr) {
        logger.warn(`Delegation ${workItem.id} reconcile failed: ${reconcileErr instanceof Error ? reconcileErr.message : reconcileErr}`);
      }
      logger.info(`Delegation ${workItem.id}: session ${session.id} linked + dispatching for ${employeeName ?? engineName}`);
      const delegationQueueKey = session.sessionKey || session.sourceRef || session.id;
      const attachmentPaths = resolveAttachmentPaths(attachments);
      const delegationQueueItemId = enqueueQueueItem(session.id, delegationQueueKey, spawnBrief, { dispatch: firstTurnDispatch(attachmentPaths) });
      context.emit("queue:updated", { sessionId: session.id, sessionKey: delegationQueueKey });
      dispatchWebSessionRun(session, spawnBrief, engine as Engine, context, {
        queueItemId: delegationQueueItemId,
        attachments: attachmentPaths.length > 0 ? attachmentPaths : undefined,
      });
      announceDelegation({ ...announcement, session, dispatchedAt: Date.parse(session.createdAt) || Date.now() });
      if (delegationCaller.kind === "session" && !detachedFromDelegator) armChildWatch(delegationCaller.callerId);

      return json(res, {
        workItemId: workItem.id,
        sessionId: session.id,
        employee: employeeName ?? null,
        engine: engineName,
        model: selection.model ?? null,
        effortLevel: selection.effortLevel ?? null,
        fallbackMode: session.fallbackMode ?? null,
        status: session.status,
        title,
        ...(replaced ? { replacedSessionId: replaced.id } : {}),
        ...(dropped?.own.length ? { droppedSends: dropped.own } : {}),
        ...(detachedFromDelegator ? { notifyParent: false } : {}),
      }, 201);
    }

    // POST /api/sessions
    if (method === "POST" && pathname === "/api/sessions") {
      const _parsed = await readJsonBody(req, res);
      if (!_parsed.ok) return;
      const body = _parsed.body as any;
      const prompt = body.prompt || body.message;
      // A spoken start has nothing to say yet: only the operator's `speech: true`
      // spawn may omit the first message, and the session then waits for it.
      // Every other caller keeps the 400.
      const speechStart = !prompt && body.speech === true && resolveScopedWriteCallerIdentity(req, context).kind === "operator";
      const promptError = speechStart ? undefined : messageBodyError(prompt, "prompt or message");
      if (promptError) return badRequest(res, promptError);
      // GRS-017a identity seam: a spawn carrying x-hundredfold-caller-session (the hundredfold
      // MCP server run by another session) is auto-linked as that session's
      // child — the agent cannot forget the linkage and the child-completion
      // callback protocol works without it knowing the mechanic.
      // A TOOL spawn that LOST its identity fails CLOSED (codex finding 2):
      // silently inheriting the operator's parentless spawn would orphan the
      // child and break the callback protocol without anyone noticing.
      const spawnCaller = resolveScopedWriteCallerIdentity(req, context);
      if (spawnCaller.kind === "unidentified-tool") {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: UNIDENTIFIED_TOOL_CALL_ERROR }));
        return;
      }
      const askedParent = body.parentSessionId;
      body.parentSessionId = resolveSpawnParentSessionId(spawnCaller, body.parentSessionId, "session spawn", requestVisibility(req, context));
      // After the resolver, not before: a SESSION caller's unknown parent has
      // already collapsed to the caller, which is the documented fallback. What
      // survives to here is an operator-supplied id naming no row, which would
      // persist a child whose lineage dead-ends.
      if (spawnCaller.kind !== "session" && typeof askedParent === "string" && !getSession(body.parentSessionId ?? "")) {
        return badRequest(res, `unknown parentSessionId "${askedParent}"`);
      }
      const notifyParent = parseNotifyParent(body.notifyParent);
      if (!notifyParent.ok) return badRequest(res, notifyParent.error);
      const notifyRefused = notifyParent.notifyParent === false ? notifyParentRefusal(spawnCaller, body.parentSessionId) : undefined;
      if (notifyRefused) return json(res, { error: notifyRefused }, 403);
      // Nothing to detach from without a parent. A spawn has no Todo, so the refusal for a Todo the parent waits on cannot apply to it.
      const spawnedDetached = notifyParent.notifyParent === false && typeof body.parentSessionId === "string";
      const config = context.getConfig();
      const spawnAsPortal = spawnAsPortalRefusal(spawnCaller, body.employee, config.portal?.portalName);
      if (spawnAsPortal) return json(res, { error: spawnAsPortal }, 403);
      const employeeName = coercePortalEmployee(body.employee, config.portal?.portalName);
      const spawnAsRoot = spawnAsRootRefusal(spawnCaller, employeeName);
      if (spawnAsRoot) return json(res, { error: spawnAsRoot }, 403);
      // Opt-in SSO identity capture: when an auth proxy fronts the gateway and
      // `gateway.userHeader` is configured, persist the forwarded identity on the
      // session. Unset config → undefined → stored as NULL (single-user no-op).
      // Otherwise the account the request's device was signed in with; a spawn from a tool carries neither
      // and inherits its parent's.
      const userId = requestUserId(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.getConfig().gateway.userHeader);
      const access = new FileAccess(requestVisibility(req, context));
      const attachments = access.attachable(body.attachments);
      const spawned = await spawnSession(context, {
        prompt: spawnedDetached && typeof prompt === "string" ? withNotListeningNotice(prompt, SPAWNER_NOT_LISTENING_NOTICE, true) : prompt,
        detachedFromParent: spawnedDetached,
        employee: employeeName,
        engine: body.engine,
        model: body.model,
        effortLevel: body.effortLevel,
        scopedCaller: resolveScopedCaller(spawnCaller) !== null,
        operatorCaller: spawnCaller.kind === "operator",
        agentStarted: spawnCaller.kind === "operator" && spawnCaller.namedSession !== undefined,
        fallbackMode: body.fallbackMode,
        fallbackTarget: body.fallbackTarget,
        parentSessionId: body.parentSessionId,
        starter: starterOfCaller(initDb(), req, context, spawnCaller.kind === "session" ? { kind: "session", session: getSession(spawnCaller.callerId)! } : { kind: "operator" }),
        behind: behindCaller(initDb(), req, context, spawnCaller.kind === "session" ? { kind: "session", session: getSession(spawnCaller.callerId)! } : { kind: "operator" }),
        noteBehind: noteBehindCaller(initDb(), req, context, spawnCaller.kind === "session" ? { kind: "session", session: getSession(spawnCaller.callerId)! } : { kind: "operator" }),
        promptExcerpt: typeof body.promptExcerpt === "string" ? body.promptExcerpt : undefined,
        userId,
        requester: requesterFromCaller(initDb(), spawnCaller, () => requestPerson(req, context.hundredfoldHome ?? HUNDREDFOLD_HOME, context.accounts, context.gatewayAuthToken), employeeName),
        attachments,
        interactive: body.mode === "interactive",
        speech: body.speech === true,
        awaitFirstMessage: speechStart,
        onCreated: (id) => handOver(spawnCaller, () => {
          access.markGiven(attachments, id);
          if (spawnCaller.kind === "session") recordNoteStarter(initDb(), id, spawnCaller.callerId); // it may name another chat as the parent
        }, () => [id]),
      });
      if (!spawned.ok) return spawned.status === 403 ? json(res, { error: spawned.error }, 403) : badRequest(res, spawned.error);
      if (spawnCaller.kind === "session" && body.parentSessionId === spawnCaller.callerId && !spawnedDetached) armChildWatch(spawnCaller.callerId);

      return json(res, spawnedDetached
        ? { ...serializeSessionResponse(spawned.session, context), notifyParent: false }
        : serializeSessionResponse(spawned.session, context), 201);
    }

    // POST /api/sessions/:id/message
    params = matchRoute("/api/sessions/:id/message", pathname);
    if (method === "POST" && params) {
      let session = getSession(params.id);
      if (!session) return notFound(res);
      if (isTerminalSession(session)) return json(res, { error: TERMINAL_REFUSES_MESSAGES }, 409);
      const _parsed = await readJsonBody(req, res);
      if (!_parsed.ok) return;
      const body = _parsed.body as any;
      // Read it again: a stop (or a delete) can land while the body streams in, and
      // every guard below, the stop's included, must judge the session as it is now.
      // Nothing between here and the enqueue awaits.
      const current = getSession(params.id);
      if (!current) return notFound(res);
      session = maybeRevertEngineOverride(current, undefined, context.getConfig());
      // A file kept from the sender is dropped, as an id that names no file is.
      body.attachments = new FileAccess(requestVisibility(req, context)).attachable(body.attachments);

      // Child callbacks claim a durable outbox identity before entering this
      // route. The receipt is the source of truth; request payload fields are
      // ignored so an HTTP retry cannot mutate an already claimed delivery.
      const callbackDeliveryId = typeof body.callbackDeliveryId === "string"
        ? stripControlChars(body.callbackDeliveryId).trim()
        : "";
      const callbackDelivery = callbackDeliveryId ? getSessionDelivery(callbackDeliveryId) : undefined;
      if (callbackDeliveryId && !callbackDelivery) return notFound(res);
      // A request that names a delivery in its header (the gateway's own send, let past the private-chat gate on that id)
      // must carry that delivery in its body: only the ledger's own message goes in on it, never other words.
      const headerDeliveryId = deliveryIdOf(req.headers);
      if (headerDeliveryId && headerDeliveryId !== callbackDeliveryId) return notFound(res);
      if (callbackDelivery && callbackDelivery.targetSessionId !== session.id) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "callback parent mismatch" }));
        return;
      }
      // Whoever made a delivery and whenever it was claimed, it is judged again as it is carried out (own-delivery.ts).
      const refusal = callbackDelivery?.status === "pending" ? deliveryRefusal(callbackDelivery, session) : undefined;
      if (callbackDelivery && refusal) {
        deadLetterSessionDelivery(callbackDelivery.id, refusal);
        stopRefusedHeartbeat(callbackDelivery, refusal);
        releaseSelfCompactionOfDelivery(callbackDelivery);
        withdrawPendingSwitchOfDelivery(callbackDelivery);
        return json(res, { status: "not_delivered", sessionId: session.id, reason: refusal }, 409);
      }
      if (callbackDelivery?.status === "accepted") {
        return json(res, {
          status: "duplicate",
          sessionId: session.id,
          callbackDeliveryId: callbackDelivery.id,
          messageId: callbackDelivery.messageId,
          queueItemId: callbackDelivery.queueItemId,
        });
      }
      // A callback, Todo or restart delivery is no deliberate start. One for a
      // stopped session is given up on, not retried: a retry landing after a later,
      // deliberate start would replay it into a session that has moved on.
      // A `~` session tag is the exception: the operator named this session, which is a deliberate start.
      const deliberateTag = callbackDelivery?.deliveryKind === TODO_SESSION_TAG_DELIVERY_KIND;
      if (callbackDelivery && !deliberateTag && isStoppedByUser(session)) {
        deadLetterSessionDelivery(callbackDelivery.id, STOPPED_SESSION_NOT_DELIVERED);
        releaseSelfCompactionOfDelivery(callbackDelivery);
        withdrawPendingSwitchOfDelivery(callbackDelivery);
        refuseStoppedSession(res, session, req.headers);
        return;
      }
      // An automatic update from a child this session stopped listening to is
      // given up on the same way. Only the callback branch is gated: a deliberate
      // send_to_session from that child is delivered below, as always.
      if (callbackDelivery && suppressDetachedDelivery(callbackDelivery)) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "not_delivered", sessionId: session.id, reason: DETACHED_DELIVERY_REASON }));
        return;
      }
      // The same for a Todo delivery to a session the operator detached from that Todo (or one above it): claimed before the
      // detach, retried or replayed after it, it is given up on and never delivered.
      if (callbackDelivery && suppressTodoDetachedDelivery(callbackDelivery)) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "not_delivered", sessionId: session.id, reason: TODO_DETACHED_DELIVERY_REASON }));
        return;
      }
      if (callbackDelivery) {
        body.role = "notification";
        body.message = callbackDelivery.payload.message;
        body.displayMessage = callbackDelivery.payload.displayMessage;
        body.meta = callbackDelivery.payload.meta;
        body.block = callbackDelivery.payload.block;
      }

      // GRS-017a — agent-initiated (lateral / child follow-up) sends carry the
      // caller's session identity in x-hundredfold-caller-session (the hundredfold MCP server).
      // The substrate guards live HERE, route-side, so curl is equally guarded:
      // no self-messages and a relay hop budget. A
      // guarded send is rewritten into a sender-tagged notification (wakes the
      // target; queues if mid-turn — the callbacks mechanic, generalized).
      // Internal parent callbacks (sessions/callbacks.ts) send no headers and
      // are untouched. A TOOL send that LOST its identity fails CLOSED (codex
      // finding 2): without a caller it would bypass every guard and land as an
      // unprefixed operator-grade user message.
      const msgCaller = resolveScopedWriteCallerIdentity(req, context);
      let parentFollowUp: { caller: Session; message: string } | undefined;
      let lateralDedupeKey: string | undefined;
      let lateralDedupeWindowMs: number | undefined;
      let supersedes: { callerSessionId: string; queueItemId: string } | undefined;
      let lateralInterrupt = false;
      let chargeLateralSend: (() => void) | undefined;
      if (msgCaller.kind === "unidentified-tool") {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: UNIDENTIFIED_TOOL_CALL_ERROR }));
        return;
      }
      if (msgCaller.kind === "session") {
        const msgCallerId = msgCaller.callerId;
        const rawMessage = body.message || body.prompt;
        const rawMessageError = messageBodyError(rawMessage);
        if (rawMessageError) return badRequest(res, rawMessageError);
        const caller = getSession(msgCallerId);
        if (!caller) {
          return badRequest(res, `unknown caller session "${msgCallerId}" — agent-initiated sends need a live caller session`);
        }
        if (isSpentDispatcher(caller)) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: SPENT_DISPATCHER_MESSAGE_REFUSAL }));
          return;
        }
        const supersedeError = supersedeRequestError(body.supersedes, caller.id, params.id);
        if (supersedeError) return badRequest(res, supersedeError);
        if (typeof body.supersedes === "string") supersedes = { callerSessionId: caller.id, queueItemId: body.supersedes };
        if (body.interrupt !== undefined && typeof body.interrupt !== "boolean") return badRequest(res, "interrupt must be true or false");
        lateralInterrupt = body.interrupt === true;
        const callerParentId = reportingParentSessionId(caller);
        const targetParentId = reportingParentSessionId(session);
        // Whoever may stop a session may start it again by messaging it; anyone
        // else is told it was not delivered, so it never wakes a handed-over folder.
        if (isStoppedByUser(session) && !sessionIsWithinReach(session, caller.id) && refuseStoppedSession(res, session, req.headers)) return;
        const callerIsAboveTarget = isAboveSession(session, caller.id);
        const targetSessionId = params.id;
        // A caller-named key outranks the content identity: a retry after a timeout is
        // often re-worded, and the first attempt may well have been accepted already.
        const keyed = body.idempotencyKey;
        if (keyed !== undefined) {
          if (typeof keyed !== "string" || !keyed.trim()) return badRequest(res, "idempotencyKey must be a non-empty string");
          if (keyed.length > 256) return badRequest(res, "idempotencyKey is too long (max 256 characters)");
          if (/[\x00-\x1f\x7f]/.test(keyed)) return badRequest(res, "idempotencyKey contains invalid characters");
          lateralDedupeKey = lateralSendKeyedDedupeKey(caller.id, targetSessionId, keyed.trim());
          lateralDedupeWindowMs = IDEMPOTENCY_KEY_WINDOW_MS;
        } else {
          lateralDedupeKey = lateralSendDedupeKey(caller.id, targetSessionId, String(rawMessage));
        }
        const plan = prepareLateralSend({
          caller,
          targetSessionId: params.id,
          message: String(rawMessage),
          guards: sessionCommGuards,
          // A send that is already queued (a retry, or the same words again) queues
          // nothing and is never charged, so a spent budget does not refuse it: the
          // caller is told it landed. Nothing awaits between this and the claim below.
          alreadyQueued: !callbackDelivery && isDuplicateSend(lateralDedupeKey, lateralDedupeWindowMs),
          callerParentSessionId: callerParentId,
          // Named only in a refusal, so worked out only then: a live session
          // above the caller, other than the peer, whose pair with the caller
          // still has room (an escalation to it is pair-charged, below).
          callerCoordinatorSessionId: () =>
            coordinatorSessionId(caller, targetSessionId, (candidate) =>
              !isSpentDispatcher(candidate)
              && sessionCommGuards.pairCount(caller.id, candidate.id) < sessionCommGuards.pairMaxMessages()),
          // A send between a session and one above it, either way, is a reply or
          // an escalation inside one piece of work, never a relay.
          parentLink: callerParentId === session.id || targetParentId === caller.id
            || callerIsAboveTarget || isAboveSession(caller, session.id),
        });
        if (!plan.ok) {
          if (!isScheduledReplay(req.headers)) recordMessageEvent(caller.id, "notDelivered");
          res.writeHead(plan.status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: plan.error }));
          return;
        }
        body.role = "notification";
        body.message = plan.prompt;
        body.displayMessage = plan.displayMessage;
        body.meta = plan.meta;
        if (targetParentId === caller.id) {
          parentFollowUp = { caller, message: String(rawMessage) };
        } else if (noticeTargetSessionId(caller) === session.id && caller.attemptToken) {
          // The child is reporting UP to whoever its notice goes to (its parent,
          // or the session that sent it the message it is answering) via
          // send_to_session. The automatic completion callback fired at this
          // child's settle would be a SECOND injection of the same turn (the
          // operator sees a spurious "duplicate callback" wake). Mark the
          // attempt so notifyParentSession suppresses that redundant callback.
          recordChildReportedToParent(caller.id, caller.attemptToken);
        }
        // Charged once the message is actually queued, never before: a duplicate
        // (the same text, or a retry carrying the same key) queues nothing, so it
        // costs no budget and a retry of a send that landed is never refused for it.
        // Nothing awaits between the budget check above and this charge, so the
        // check still reads the counts the charge then adds to.
        const chargedTarget = session;
        const targetId = params.id;
        chargeLateralSend = () => {
          // A message from a session above the target (its parent, its delegator
          // or further up) is an instruction from whoever owns the work: it resets
          // the target's chain and its pair counts with every session not above
          // it, so a coordinator can let a long review carry on. Pairs with the
          // sessions above the target are kept, so coordinators cannot reset each
          // other's pairs and every reset is paid for. Applied before the delivery
          // is recorded, so this message still counts in its own pair. A duplicate
          // resets nothing: the send it repeats already did.
          if (callerIsAboveTarget) {
            sessionCommGuards.resetFromCoordinator(targetId, (otherId) => isAboveSession(chargedTarget, otherId));
          }
          // A message to or from a session above, or a reply, is not a relay hop:
          // it counts against the pair budget and never takes the receiver's chain
          // deeper than the deeper of the two, so a spawned session starts at hop 1
          // and a producer and reviewer can go round after round.
          if (plan.parentLink) sessionCommGuards.recordPairDelivery(caller.id, targetId, plan.hops);
          else sessionCommGuards.recordLateralDelivery(caller.id, targetId, plan);
        };
      } else if (body.role === "notification" && !deliberateTag && isStoppedByUser(session)) {
        // No session sent it (a compaction turn, an operator relay): never a deliberate start.
        return void refuseStoppedSession(res, session, req.headers);
      } else if (
        msgCaller.kind === "operator" &&
        body.role === "notification" &&
        typeof body.from === "string" &&
        body.from.trim() &&
        (body.message || body.prompt)
      ) {
        // An operator-authenticated caller may post a LABELED inter-session relay
        // (e.g. a COO routing a message between sessions once the lateral hop
        // budget between them is spent). Without this it falls through as a bare
        // `user` message that masquerades as the operator typing. Stamp the same
        // 📨 relay framing + agent-relay meta a session-origin send_to_session
        // would, so it renders as a relay banner instead. Operator origin ⇒ a
        // fresh hop with no lateral cap; `fromSessionId` is optional (pass the
        // real source session to make the relay openable/linked).
        const fromLabel = stripControlChars(body.from).trim().slice(0, 160);
        const relayFromSessionId = typeof body.fromSessionId === "string" && body.fromSessionId.trim()
          ? stripControlChars(body.fromSessionId).trim().slice(0, 160)
          : undefined;
        const relayBody = String(body.message || body.prompt);
        body.message = relayFromSessionId
          ? `📨 Message relayed from session ${relayFromSessionId} (${fromLabel}) via the operator:\n\n${relayBody}\n\n` +
            `To reply: send_to_session { sessionId: "${relayFromSessionId}" }.`
          : `📨 Message relayed from ${fromLabel} via the operator:\n\n${relayBody}`;
        body.displayMessage = `📨 From ${fromLabel}: ${relayBody.slice(0, 200)}${relayBody.length > 200 ? "…" : ""}`;
        body.meta = {
          kind: "agent-relay",
          ...(relayFromSessionId ? { fromSessionId: relayFromSessionId } : {}),
          fromLabel,
          viaOperator: true,
          hops: 1,
          maxHops: sessionCommGuards.maxHops(),
          ...fullMessageMeta(relayBody),
        };
      } else if (body.role !== "notification") {
        // A genuine user/operator message resets the target's relay-hop chain —
        // an operator instruction is a fresh start, not hop N of a relay.
        sessionCommGuards.clearInboundHop(params.id);
        // It also starts a new delegation-completion cycle. Internal callbacks
        // and the contract's own system-style nudge intentionally retain the
        // persisted guard so a second idle settlement is surfaced, not looped.
        session = clearDelegationCompletionContract(session);
      }

      const prompt = body.message || body.prompt;
      const messageError = messageBodyError(prompt) ?? messageDeliveryError(body.delivery);
      if (messageError) return badRequest(res, messageError);

      // Allow internal callers (e.g. child session callbacks) to specify a non-user role
      const messageRole: string = body.role === "notification" ? "notification" : "user";
      const isNotification = messageRole === "notification";
      // Dual audience: the engine (e.g. the COO) runs on the full `prompt`, while the
      // web UI persists + shows a clean `displayMessage` banner. Falls back to `prompt`.
      const displayMessage: string =
        typeof body.displayMessage === "string" && body.displayMessage.trim()
          ? body.displayMessage
          : prompt;
      let notificationMeta: JsonObject | undefined;
      if (isNotification && body.meta && typeof body.meta === "object" && !Array.isArray(body.meta)) {
        const rawMeta = body.meta as Record<string, unknown>;
        const kind = rawMeta.kind === "child-reply" || rawMeta.kind === "child-error" ? rawMeta.kind : undefined;
        const employee = typeof rawMeta.employee === "string" ? stripControlChars(rawMeta.employee).trim().slice(0, 160) : "";
        const employeeDisplay = typeof rawMeta.employeeDisplay === "string" ? stripControlChars(rawMeta.employeeDisplay).trim().slice(0, 160) : "";
        const childSessionId = typeof rawMeta.childSessionId === "string" ? stripControlChars(rawMeta.childSessionId).trim().slice(0, 160) : "";
        const full = readFullMessageMeta(rawMeta);
        const fullMessage = full?.fullMessage;
        if (rawMeta.kind === "agent-relay") {
          const fromSessionId = typeof rawMeta.fromSessionId === "string" ? stripControlChars(rawMeta.fromSessionId).trim().slice(0, 160) : "";
          const fromLabel = typeof rawMeta.fromLabel === "string" ? stripControlChars(rawMeta.fromLabel).trim().slice(0, 160) : "";
          const fromEmployee = typeof rawMeta.fromEmployee === "string" ? stripControlChars(rawMeta.fromEmployee).trim().slice(0, 160) : "";
          const hops = typeof rawMeta.hops === "number" && Number.isFinite(rawMeta.hops) ? Math.floor(rawMeta.hops) : 0;
          const maxHops = typeof rawMeta.maxHops === "number" && Number.isFinite(rawMeta.maxHops) ? Math.floor(rawMeta.maxHops) : 0;
          // fromSessionId is OPTIONAL: a session-origin send always carries it,
          // but an operator-origin relay has no source session and is still a
          // valid, renderable relay (the web parser treats it as non-openable).
          if (fromLabel && hops > 0 && maxHops > 0 && fullMessage !== undefined) {
            notificationMeta = {
              kind: "agent-relay",
              ...(fromSessionId ? { fromSessionId } : {}),
              fromLabel,
              ...(fromEmployee ? { fromEmployee } : {}),
              ...(rawMeta.viaOperator === true ? { viaOperator: true } : {}),
              hops,
              maxHops,
              ...full,
            };
          }
        } else if (kind && employee && childSessionId) {
          notificationMeta = {
            kind,
            employee,
            ...(employeeDisplay ? { employeeDisplay } : {}),
            childSessionId,
            ...full,
          };
        } else if (rawMeta.kind === APP_MESSAGE_KIND && fullMessage !== undefined) {
          const fromLabel = typeof rawMeta.fromLabel === "string" ? stripControlChars(rawMeta.fromLabel).trim().slice(0, 160) : "";
          if (fromLabel) notificationMeta = { kind: APP_MESSAGE_KIND, fromLabel, ...full };
        } else if (rawMeta.kind === "manager-visibility" && employee && childSessionId) {
          const manager = typeof rawMeta.manager === "string" ? stripControlChars(rawMeta.manager).trim().slice(0, 160) : "";
          const delegator = typeof rawMeta.delegator === "string" ? stripControlChars(rawMeta.delegator).trim().slice(0, 160) : "";
          const workItemId = typeof rawMeta.workItemId === "string" ? stripControlChars(rawMeta.workItemId).trim().slice(0, 160) : "";
          if (manager && delegator && workItemId) {
            notificationMeta = {
              kind: "manager-visibility",
              manager,
              delegator,
              employee,
              childSessionId,
              workItemId,
            };
          }
        }
      }

      let notificationBlock: ChatBlockEnvelope | undefined;
      if (isNotification && body.block !== undefined) {
        const validated = validateBlockEnvelope(body.block);
        if (!validated.ok) return badRequest(res, validated.error);
        notificationBlock = validated.envelope;
      }

      const config = context.getConfig();
      // CLI-mode sends route to the engine's PTY view when one exists so the
      // prompt/response are visible in xterm. Engines without a PTY view fall back.
      const ptyEngine = body.mode === "interactive" ? context.ptyViewEngines?.[session.engine] : undefined;
      const engine = ptyEngine ?? context.sessionManager.getEngine(session.engine);
      if (!engine) return serverError(res, `Engine "${session.engine}" not available`);

      // Only interrupt if a turn is actually in flight. With warm PTYs, isAlive is
      // also true for an idle-but-warm engine — isTurnRunning distinguishes them.
      // Headless engines lack isTurnRunning; their isAlive ≈ "turn running".
      const turnRunning = session.status === "running" && isInterruptibleEngine(engine)
        && ("isTurnRunning" in engine ? (engine as any).isTurnRunning(session.id) : engine.isAlive(session.id));
      // Per-message delivery choice (`delivery: "queue" | "now"`, or the legacy
      // `interrupt` boolean): queue waits for the running turn, now cuts it off.
      // Queued messages drain one per turn, in order, through the serial queue.
      const delivery = resolveMessageDelivery({ delivery: body.delivery, interrupt: body.interrupt });
      const pausableKey = session.sessionKey || session.sourceRef || session.id;
      // The operator's own Todo mention asks to reach a running turn. That is read
      // from the durable delivery row alone, which only the gateway writes: a
      // request body naming it would let any caller cut another session's turn.
      const targetSessionId = session.id;
      const runningAction = runningTurnAction({
        isNotification,
        prompt: String(prompt),
        interruptOnNewMessage: config.sessions?.interruptOnNewMessage,
        turnRunning,
        // A compaction under way or next in line runs to completion; the message waits behind it.
        compacting: turnRunning && compactionInFlight(session.id),
        delivery,
        queuePaused: () => context.sessionManager.getQueue().isPaused(pausableKey),
        reachRunningTurn: callbackDelivery?.payload.reachRunningTurn === true,
        // Never into a running /compact: the summary must not take in new input.
        canSteer: () => isSteerableEngine(engine) && !runningQueuePromptsForSession(targetSessionId).some(isCompactCommand) && engine.canSteer(targetSessionId),
      });
      const shouldInterruptRunningTurn = runningAction === "interrupt";
      // An agent's send that asked to interrupt (`interrupt: true`) cuts the turn short between two tool calls;
      // an engine that cannot stop at one leaves the message queued, and the sender is told.
      const boundaryInterrupt = lateralInterrupt && interruptsAtToolBoundary({
        requested: true,
        turnRunning,
        compacting: turnRunning && compactionInFlight(session.id),
        queuePaused: () => context.sessionManager.getQueue().isPaused(pausableKey),
      });
      const boundaryEngine = boundaryInterrupt && isBoundaryInterruptibleEngine(engine) ? engine : undefined;
      if (shouldInterruptRunningTurn) supersedeRunningTurn(session);

      // Persist the message immediately. For notifications, store the clean
      // human-facing `displayMessage` (what the UI banner renders) — the engine
      // still runs on the full `prompt` via the dispatch below.
      // For user messages, attach media (file IDs → descriptors) so the bubble
      // shows chips/thumbnails on reload — never the raw injected path text.
      const userMedia = isNotification ? [] : fileIdsToMedia(body.attachments);
      // Re-home any attachments uploaded without a sessionId (defensive; usually a no-op
      // since the web client now scopes uploads to the session).
      new FileAccess(requestVisibility(req, context)).markGiven(body.attachments, session.id);
      if (isNotification) recordFilesGiven(initDb(), body.attachments, session.id);
      else rehomeAttachmentsToSession(body.attachments, session.id);
      const sessionKey = session.sessionKey || session.sourceRef || session.id;
      // Parent callbacks and agent-to-agent notifications must survive a crash
      // after this route accepts them but before their engine turn starts. Persist
      // the full engine-facing prompt before the display-only message below; the
      // internal flag keeps it out of operator queue controls while boot replay
      // still sees it. User messages retain their existing enqueue point below.
      let queueItemId: string | undefined;
      let incomingMessageId: string;
      let callbackQueueNeedsDispatch = true;
      let supersededSend: SupersedeOutcome | undefined;
      if (callbackDelivery) {
        const acceptance = acceptSessionDelivery(callbackDelivery.id, session.id, sessionKey);
        if (!acceptance.accepted) {
          return json(res, {
            status: "duplicate",
            sessionId: session.id,
            callbackDeliveryId: acceptance.delivery.id,
            messageId: acceptance.delivery.messageId,
            queueItemId: acceptance.delivery.queueItemId,
          });
        }
        queueItemId = acceptance.delivery.queueItemId!;
        incomingMessageId = acceptance.delivery.messageId!;
        if (deliberateTag) endStopOnDeliberateSend(session);
        // A completion accepted into an already-owned pending batch only updates
        // that row's engine-facing payload. Enqueuing the alias would add a
        // second promise-chain slot for the same durable work. An orphaned batch
        // (for example after restart) is not owned and still needs dispatch.
        const queue = context.sessionManager.getQueue();
        if (shouldHoldParentCompletionQueueDispatch(queueItemId)) {
          queue.holdForCallbackDrain(sessionKey, queueItemId);
        } else {
          queue.releaseCallbackDrain(sessionKey, queueItemId);
        }
        if (callbackDelivery.sourceKind === "session") {
          for (const held of listReleasableParentCompletionQueuesForSource(callbackDelivery.sourceId)) {
            queue.releaseCallbackDrain(held.sessionKey, held.queueItemId);
          }
        }
        callbackQueueNeedsDispatch = !queue.hasInFlightItem(queueItemId);
        // A mention that reaches a running turn runs before anything queued earlier,
        // a child's callback included: the turn ends, or a withdrawn steer is
        // taken back, and the lane hands over to the head row. Nothing is cut off.
        if (runningAction === "promote" || runningAction === "steer") movePendingQueueItemToHead(sessionKey, queueItemId);
      } else {
        const claim = handOver(msgCaller, () => claimIncomingTurn({
          sessionId: targetSessionId, sessionKey, prompt, isNotification, role: messageRole, dedupeKey: lateralDedupeKey, dedupeWindowMs: lateralDedupeWindowMs,
          content: isNotification ? displayMessage : prompt, media: userMedia, meta: notificationMeta, supersedes,
          // Whoever wrote it is behind the session from now on: the sender's own people, or the person in the app (call C85).
          written: (to) => recordWriters(
            initDb(), to,
            msgCaller.kind === "session" ? behindSession(initDb(), msgCaller.callerId) : behindRequestOf(req, context),
            msgCaller.kind === "session" ? peopleBehindChat(initDb(), msgCaller.callerId) : noteBehindRequest(req, context),
          ),
        }), (claimed) => [claimed.deduplicated ? undefined : targetSessionId]);
        supersededSend = claim.superseded;
        if (supersededSend?.outcome === "withdrawn" && supersededSend.messageId) {
          context.emit("queue:updated", { sessionId: session.id, sessionKey, withdrawnMessageId: supersededSend.messageId });
        }
        if (claim.deduplicated) {
          // The identical message is already queued; asking to interrupt acts on that row.
          let duplicateInterrupt: LateralInterruptOutcome | undefined;
          if (boundaryEngine && claim.queueItemId && msgCaller.kind === "session") duplicateInterrupt = await interruptForLateralSend({ context, engine: boundaryEngine, session, queueItemId: claim.queueItemId, callerSessionId: msgCaller.callerId });
          else if (lateralInterrupt && session.status === "running") duplicateInterrupt = isBoundaryInterruptibleEngine(engine) ? "held" : "unsupported";
          return json(res, { status: "duplicate", sessionId: session.id, queueItemId: claim.queueItemId, ...(supersededSend ? { superseded: supersededSend.outcome } : {}), ...(duplicateInterrupt ? { interrupt: duplicateInterrupt } : {}) });
        }
        endStopOnDeliberateSend(session);
        queueItemId = claim.queueItemId;
        incomingMessageId = claim.messageId;
      }
      // Every duplicate answer has returned above, so what reaches here is queued.
      recordMessageEvent(session.id, incomingKindOf(messageRole, notificationMeta, msgCaller.kind === "session" ? "agent" : "operator"));
      chargeLateralSend?.();
      if (parentFollowUp) {
        const preview = clipSessionMessage(parentFollowUp.message, 220);
        const fullMessage = parentFollowUp.message.trim();
        const employee = session.employee || session.engine;
        const storedDisplay = session.transportMeta?.delegationEmployeeDisplay;
        const employeeDisplay = typeof storedDisplay === "string" && storedDisplay.trim()
          ? storedDisplay.trim()
          : employee
              .split(/[-_\s]+/)
              .filter(Boolean)
              .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
              .join(" ");
        const dispatchBlock: ChatBlockEnvelope = {
          op: "put",
          block: {
            id: `dp-${incomingMessageId}`,
            type: "dispatch",
            version: 1,
            status: "done",
            payload: {
              targetSessionId: session.id,
              employee,
              employeeDisplay,
              preview,
              // The words themselves, for the inline card; the one-line preview stays for fallbacks and older clients.
              ...(fullMessage ? { message: clipDispatchMessage(fullMessage) } : {}),
              sentAt: Date.now(),
            },
          },
        };
        // The block is a display extra on a send that is already queued: it must never fail the send, so a
        // message whose escaped form would overflow the block cap goes without its text and keeps the preview.
        if (JSON.stringify(dispatchBlock).length > DISPATCH_BLOCK_BUDGET_CHARS) delete dispatchBlock.block.payload.message;
        const fallbackContent = blockFallbackText(dispatchBlock.block);
        applyBlockEnvelope(parentFollowUp.caller.id, dispatchBlock, fallbackContent);
        context.emit("session:delta", {
          sessionId: parentFollowUp.caller.id,
          type: "block",
          content: fallbackContent,
          block: dispatchBlock,
        });
      }
      if (notificationBlock) {
        // Callback acceptance persisted this block with its queue/message in one
        // transaction. Ordinary notifications still persist it here.
        if (!callbackDelivery) applyBlockEnvelope(session.id, notificationBlock);
        context.emit("session:delta", {
          sessionId: session.id,
          type: "block",
          content: displayMessage,
          block: notificationBlock,
        });
      }
      // Push the banner live to any connected web client viewing the parent.
      if (isNotification) {
        context.emit("session:notification", {
          sessionId: session.id,
          message: displayMessage,
          messageId: incomingMessageId,
          ...(notificationMeta ? { meta: notificationMeta } : {}),
          ...(callbackDelivery?.payload.media?.length ? { media: callbackDelivery.payload.media } : {}),
        });
      }
      // Note: notification-role messages (e.g. child session callbacks) fall
      // through to enqueue + dispatch so the engine (e.g. the COO) actually
      // processes the notification and can respond — they do not return early.

      if (!isNotification && session.status === "waiting") {
        // A new user message on a rate-limit-paused session is an explicit
        // "retry now" — e.g. the user cleared the limit on the provider side.
        // handleRateLimit's wait-and-retry loop is sleeping until the engine's
        // OWN reported resetsAt while holding this session's serial queue slot,
        // so simply queueing this message would park it behind a now-stale reset
        // and the session keeps reporting "still limited" (the limit is stale
        // inside hundredfold, not on the provider). Flip out of `waiting` so that loop's
        // status guard unwinds it as cancelled and frees the queue; the message
        // enqueued below then runs immediately against the — now available —
        // engine. Notifications (child callbacks) never trigger this.
        updateSession(session.id, {
          status: "idle",
          lastActivity: new Date().toISOString(),
          lastError: null,
        });
        session = getSession(session.id) ?? session;
      }

      // If a turn is already running, check whether we should interrupt or queue.
      // Notifications (child completion callbacks) should never interrupt — just queue.
      if (session.status === "running") {
        if (shouldInterruptRunningTurn && isInterruptibleEngine(engine)) {
          logger.info(`Interrupting running session ${session.id} for new message`);
          engine.kill(session.id, USER_MESSAGE_INTERRUPTION_REASON);
          // SessionQueue serializes per-session; the new turn enqueued below will
          // wait for the killed run()'s promise to settle before starting.
          context.emit("session:interrupted", { sessionId: session.id, reason: "new message" });
        }
      }

      // If session was interrupted by a restart, clear the error and resume
      if (session.status === "interrupted") {
        logger.info(`Resuming interrupted session ${session.id} (engineSessionId: ${session.engineSessionId})`);
        updateSession(session.id, {
          status: "running",
          lastActivity: new Date().toISOString(),
          lastError: null,
        });
      }

      // Clear any pending cancellation so the new message runs normally.
      context.sessionManager.getQueue().clearCancelled(session.sessionKey || session.sourceRef || session.id);

      const attachmentPaths = resolveAttachmentPaths(body.attachments);

      // Speech-derived operator messages carry a hidden context note to the engine
      // only. Everything persisted/queued/emitted above uses the clean `prompt`;
      // notifications (callbacks, relays) never qualify, and interactive dispatch
      // (ptyEngine truthy) suppresses the note so the visible PTY paste stays the
      // operator's exact text. Recomputed per request → exactly one note, never
      // persisted, never rendered, never duplicated on retry/reload/reconnect.
      const speechDerived = speechContextApplies({
        speech: body.speech === true,
        isNotification,
        promptRendered: !!ptyEngine,
        rawEngineCommand: isRawEngineCommand(session.engine, String(prompt)),
      });
      const { engine: enginePrompt } = resolveMessageAudiences(prompt, speechDerived);

      // Internal notification-role messages are already durably queued above;
      // only real user messages create a visible queue-panel item here. The row
      // carries the whole payload, and keeps it if "send this one now" moves it.
      if (!isNotification) {
        queueItemId = enqueueQueueItem(session.id, sessionKey, prompt, { messageId: incomingMessageId, dispatch: { attachments: attachmentPaths, speechDerived, typed: msgCaller.kind === "operator" } });
        // A message that cut the turn off takes everything parked with it: one turn, in send order.
        if (shouldInterruptRunningTurn) mergePendingQueueItems(sessionKey, queueItemId);
        context.emit("queue:updated", { sessionId: session.id, sessionKey });
      }

      if (!callbackDelivery || callbackQueueNeedsDispatch) {
        // Handed to the turn running now, which reads it at its next step. The row
        // still waits behind that turn; its slot asks how the hand-over ended.
        if (runningAction === "steer" && isSteerableEngine(engine)) {
          logger.info(`Steering a Todo mention into running session ${session.id}`);
          registerSteeredDelivery(queueItemId!, Promise.resolve().then(() => engine.steer(session.id, enginePrompt)));
        }
        dispatchWebSessionRun(session, enginePrompt, engine, context, {
          queueItemId,
          attachments: attachmentPaths.length > 0 ? attachmentPaths : undefined,
          operatorTurn: !isNotification && msgCaller.kind === "operator",
          userTurn: !isNotification,
        });
      }

      // After the dispatch, so the row is already waiting in its lane when the turn ahead of it is cut.
      let interrupt: LateralInterruptOutcome | undefined;
      if (boundaryEngine && queueItemId && msgCaller.kind === "session") interrupt = await interruptForLateralSend({ context, engine: boundaryEngine, session, queueItemId, callerSessionId: msgCaller.callerId });
      else if (lateralInterrupt && session.status === "running") interrupt = isBoundaryInterruptibleEngine(engine) ? "held" : "unsupported";

      return json(res, {
        status: "queued",
        sessionId: session.id,
        messageId: incomingMessageId,
        queueItemId,
        ...(msgCaller.kind === "session" ? sendReceipt(msgCaller.callerId, { id: session.id, sessionKey }, session.status === "running", supersededSend) : {}),
        ...(interrupt ? { interrupt } : {}),
        ...(delivery ? { delivery } : {}),
        ...(callbackDelivery ? { callbackDeliveryId: callbackDelivery.id } : {}),
      });
    }

    // POST /api/sessions/:id/attachments and GET /api/sessions/:id/files/{read,raw} (session-file-read.ts).
    if (await handleSessionFileRoutes(req, res, { method, pathname, url }, { caller: () => resolveScopedWriteCallerIdentity(req, context), seen: () => requestVisibility(req, context) }, context)) return;

    if (method === "GET" && pathname === "/api/cron/series") return cronSeriesList(req, res, context);
    if (await handleCronApi(req, res, { method, pathname, url }, context)) return;
    if (await handleOrgApi(req, res, { method, pathname, url }, context, { starter: () => starterOfReader(requestReader(req, context)), visibility: () => requestVisibility(req, context) })) return;
    if (await handleFallbackChainsApi(res, { method, pathname, url }, context)) return;
    if (await handleSkillsApi(req, res, { method, pathname, url }, context)) return;
    if (handleNoticesApi(req, res, pathname)) return;
    if (await handleAppsApi(req, res, { method, pathname, url }, { context, resolveCaller: () => resolveScopedWriteCallerIdentity(req, context) })) return;

    // GET /api/engines — resolved model + capability registry (single source of truth
    // for the UI model/effort selectors). Synthesized from engines.<name>.model
    // when no `models:` block is configured.
    if (method === "GET" && pathname === "/api/engines") {
      return json(res, enginesPayload(context.getConfig()));
    }

    // GET /api/fallback-preview?engine=&model=&employee= — the fallback view a new session
    // with that selection would start with (the new-chat screen's chip, before a session exists).
    if (method === "GET" && pathname === "/api/fallback-preview") {
      const param = (name: string) => url.searchParams.get(name)?.trim() || undefined;
      // `engine=claude:<name>`: the chain a session started on that declared Claude account would get.
      const requested = param("engine");
      // Previewed as the caller would be refused or allowed creating it, so the operator's chip works for a scoped department's employee too.
      const operatorCaller = resolveScopedWriteCallerIdentity(req, context).kind === "operator";
      const employee = param("employee") ? orgRegistry(context.getConfig()).get(param("employee")!) : undefined;
      const primary = requested === undefined ? undefined : resolvePrimaryEngine(context.getConfig(), requested, { employee, operatorCaller });
      if (primary && !primary.ok) return json(res, { error: primary.error }, primary.status);
      return json(res, { fallback: fallbackPreviewFor(context, { engine: primary?.engine, model: param("model"), employee: param("employee"), claudeConfigDir: primary?.profile?.profile.dir }) });
    }

    // POST /api/engines/held-check/retry — the operator has a version that failed the hold check tried again (sessions/held/version-gate.ts)
    if (method === "POST" && pathname === "/api/engines/held-check/retry") {
      const parsed = await readJsonBody(req, res, { allowEmpty: true, maxBytes: AUTH_BODY_MAX_BYTES });
      if (!parsed.ok) return;
      const engine = typeof (parsed.body as { engine?: unknown } | undefined)?.engine === "string" ? (parsed.body as { engine: string }).engine : undefined;
      return json(res, { retried: retryFailedChecks(engine) });
    }

    // POST /api/engines/refresh — re-run dynamic model discovery and return the
    // rebuilt registry. Lets the UI pick up models added to dynamic CLIs without
    // restarting the gateway.
    if (method === "POST" && pathname === "/api/engines/refresh") {
      const config = context.getConfig();
      await Promise.all([
        refreshClaudeModels(config),
        refreshCodexModels(config),
        refreshAntigravityModels(config),
        refreshPiModels(config),
        refreshOpencodeModels(config, { secondLook: true, env: opencodeDiscoveryEnv(config) }),
        refreshGrokModels(config),
        refreshMusecodeModels(config),
        refreshHermesModels(config),
      ]);
      context.emit("engines:updated", {});
      return json(res, enginesPayload(config));
    }

    if (await handleEngineLimitsApi(req, res, { method, pathname, url }, context, () => sessionReader(requestVisibility(req, context)))) return;
    if (await handleBoardWalkApi(req, res, { method, pathname, url }, context)) return;
    if (await handleBoardHooksApi(req, res, { method, pathname, url }, context)) return;

    // GET /api/config
    if (method === "GET" && pathname === "/api/config") {
      // Body and revision come off the FILE: it is what a PUT deep-merges into, so it
      // is what a conflict is about, and the in-memory config can be behind it.
      const { config, revision } = readConfigSnapshot(context.getConfig);
      setConfigRevisionHeaders(res, revision);
      return json(res, configDocumentForApi(config, CONFIG_TOP_LEVEL_KEYS));
    }

    // PUT /api/config
    if (method === "PUT" && pathname === "/api/config") {
      const _parsed = await readJsonBody(req, res);
      if (!_parsed.ok) return;
      const body = _parsed.body as any;
      // Object.keys(null) throws, and an array would report index-named "unknown keys"
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return badRequest(res, "Config must be a JSON object");
      }
      // A Settings page open since before plugins were removed saves back the whole document it was served: dropped, not
      // refused, so it goes on to hear that config.yaml changed under it.
      delete body.plugins;
      // On the body, before the merge: a key we would not save back is the caller's mistake to hear about.
      const unknownKeys = Object.keys(body).filter((k) => !CONFIG_TOP_LEVEL_KEYS.includes(k));
      if (unknownKeys.length > 0) {
        return badRequest(res, `Unknown config keys: ${unknownKeys.join(", ")}`);
      }
      // Before the merge and before the write: a caller holding a revision older than
      // the file is about to overwrite an edit it never saw. A caller that sends no
      // revision is untouched — see isStaleConfigRevision for why that is deliberate.
      if (isStaleConfigRevision(req.headers, currentConfigRevision())) {
        return json(res, configConflictBody(req.headers), 409);
      }
      // GET /api/config serves the EFFECTIVE binding, so the Settings page echoes
      // HUNDREDFOLD_HOST/HUNDREDFOLD_PORT back with every unrelated edit; saveConfigAtomic drops those.
      // A different value is a real edit, and refusing beats accepting a no-op.
      const envGateway = gatewayEnvOverrides();
      for (const key of ["host", "port"] as const) {
        const override = envGateway[key];
        if (override === undefined || body.gateway?.[key] === undefined) continue;
        if (body.gateway[key] !== override) {
          const variable = key === "host" ? "HUNDREDFOLD_HOST" : "HUNDREDFOLD_PORT";
          return badRequest(
            res,
            `gateway.${key} is set to ${JSON.stringify(override)} by ${variable} in this environment and cannot be ` +
            `changed here. Unset ${variable} to manage gateway.${key} from config.yaml.`,
          );
        }
      }
      // Deep-merge with the file to preserve fields the update omits (e.g. connector
      // tokens); the merge output is what gets validated, since a PUT body is partial.
      const unreadable = `${CONFIG_PATH} could not be read as a config object; refusing to rewrite it`;
      let existing: Record<string, unknown> = {};
      try {
        const loaded = parseConfigYaml(fs.readFileSync(CONFIG_PATH, "utf-8")) ?? {};
        if (typeof loaded !== "object" || Array.isArray(loaded)) return serverError(res, unreadable);
        existing = loaded as Record<string, unknown>;
      } catch (err) {
        // ENOENT is the one honest "start fresh": any other failure means rewriting a file we could not read.
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") return serverError(res, unreadable);
      }
      let merged: Record<string, unknown>;
      try {
        merged = mergeConfigUpdate(existing, body);
      } catch (err) {
        if (!(err instanceof ConfigRefusal)) throw err;
        return json(res, { error: err.message, code: err.code, instanceId: err.instanceId }, 400);
      }
      // A value the shape validator would reject must not reach the file: loadConfig() then throws and the gateway cannot restart.
      const problems = validateConfigShape(merged, { tolerateDuplicates: unchangedDuplicates(existing) });
      if (problems.length > 0) return badRequest(res, `Invalid config: ${problems.join("; ")}`);
      const retired = retiredSpeakingChoice(existing.voice, merged.voice);
      if (retired) return badRequest(res, `Invalid config: ${retired}`);
      // Of what was written, not of a re-read: an edit landing since is one this page never saw.
      const saved = saveConfigAtomic(merged);
      const revision = configRevisionOf(saved);
      keepRecord(() => recordHooks(initDb(), existing.hooks, (parseConfigYaml(saved) as Record<string, unknown>).hooks, writersOfRequest(req, context)));
      context.reloadConfig?.(); // refresh in-memory config now (don't wait on the watcher)
      invalidateModelRegistry(); // models/engines may have changed — rebuild on next read
      logger.info("Config updated via API");
      setConfigRevisionHeaders(res, revision);
      return json(res, { status: "ok" });
    }

    if (await handleLogsApi(req, res, { method, pathname, url })) return;

    // POST /api/connectors/reload — stop all instance connectors and restart from config
    if (method === "POST" && pathname === "/api/connectors/reload") {
      if (!context.reloadConnectorInstances) {
        return json(res, { error: "Connector reload not available" }, 501);
      }
      try {
        const result = await context.reloadConnectorInstances();
        return json(res, result);
      } catch (err) {
        return json(res, { error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    // POST /api/connectors/:name/send — send via the connector with that instance id
    params = matchRoute("/api/connectors/:name/send", pathname);
    if (method === "POST" && params) {
      if (!isValidConnectorId(params.name)) return badRequest(res, `connector id ${CONNECTOR_ID_REQUIREMENTS}`);
      const connector = context.connectors.get(params.name);
      if (!connector) return notFound(res);
      const _parsed = await readJsonBody(req, res);
      if (!_parsed.ok) return;
      const body = _parsed.body as any;
      if (!body.channel || !body.text) return badRequest(res, "channel and text are required");
      await connector.sendMessage(
        { channel: body.channel, thread: body.thread },
        redactText(String(body.text)),
      );
      return json(res, { status: "sent" });
    }

    // GET /api/connectors/:id/qr — return the selected WhatsApp instance QR as a PNG data URL
    params = matchRoute("/api/connectors/:id/qr", pathname);
    if (method === "GET" && params) {
      if (!isValidConnectorId(params.id)) return badRequest(res, `connector id ${CONNECTOR_ID_REQUIREMENTS}`);
      const waConnector = context.connectors.get(params.id);
      if (!waConnector || waConnector.name !== "whatsapp" || !("getQrCode" in waConnector)) return notFound(res);
      const qrString = (waConnector as WhatsAppConnector).getQrCode();
      if (!qrString) return json(res, { qr: null });
      const dataUrl = await QRCode.toDataURL(qrString, { width: 256, margin: 2 });
      return json(res, { qr: dataUrl });
    }

    // GET /api/connectors — list available connectors
    if (method === "GET" && pathname === "/api/connectors") {
      const connectors = Array.from(context.connectors.entries()).map(([instanceId, connector]) => ({
        name: connector.name,
        instanceId,
        employee: connector.getEmployee?.() ?? undefined,
        ...connector.getHealth(),
      }));
      return json(res, connectors);
    }

    // GET /api/onboarding — check if onboarding is needed
    if (method === "GET" && pathname === "/api/onboarding") {
      // Only the count is surfaced — use a pure COUNT(*) instead of hydrating +
      // JSON-parsing every session row on this polled endpoint.
      const sessionsCount = countSessions();
      const hasEmployees = fs.existsSync(ORG_DIR) &&
        fs.readdirSync(ORG_DIR, { recursive: true }).some(
          (f) => String(f).endsWith(".yaml") && !String(f).endsWith("department.yaml")
        );
      // Off the file: the web app keeps its copy of these names in step with this, and the in-memory config can be behind a hand edit.
      const { config } = readConfigSnapshot(context.getConfig);
      let todoPrefix: string | null;
      try {
        todoPrefix = resolveTodoIdPrefix(
          config.portal?.companyName ?? LEGACY_PORTAL_NAME,
          config.portal?.companyPrefix,
        );
      } catch {
        todoPrefix = null;
      }
      const onboarded = config.portal?.onboarded === true;
      const setupComplete = config.portal?.setupComplete === true || onboarded;
      return json(res, {
        needed: onboardingNeeded(onboarded),
        onboarded,
        setupComplete,
        conversationNeeded: !setupComplete,
        sessionsCount,
        hasEmployees,
        companyName: config.portal?.companyName ?? null,
        companyPrefix: config.portal?.companyPrefix ?? null,
        todoPrefix,
        // Todos v2: allocation is per-prefix — a renamed company prefix simply
        // opens its own namespace, so the prefix is never frozen anymore.
        todoPrefixFrozen: false,
        portalName: config.portal?.portalName ?? null,
        operatorName: config.portal?.operatorName ?? null,
        operatorEmoji: config.portal?.operatorEmoji ?? null,
        language: config.portal?.language ?? null,
        starterTeams: starterTeamsIn(starterTeamHome(HUNDREDFOLD_HOME, config)),
      });
    }

    // POST /api/onboarding — persist portal personalization
    if (method === "POST" && pathname === "/api/onboarding") {
      const _parsed = await readJsonBody(req, res);
      if (!_parsed.ok) return;
      const body = _parsed.body as any;
      const { companyName, companyPrefix, portalName, operatorName, operatorEmoji, language, engine, model, effortLevel, team } = body;
      // The whole document is written back, so it starts from the file: the in-memory one can be behind a hand edit.
      const { config, revision: current, loads } = readConfigSnapshot(context.getConfig);
      if (!loads) return json(res, CONFIG_UNLOADABLE_BODY, 409);
      // Settings sends the revision it loaded. The onboarding wizard never read the file, so it sends none.
      if (isStaleConfigRevision(req.headers, current)) return json(res, configConflictBody(req.headers), 409);
      // Todos v2: prefixes are per-namespace and never freeze — a changed company
      // prefix mints future Todos under its own sequence. Only validity is checked.
      if (companyPrefix !== undefined && companyPrefix !== null) {
        try {
          resolveTodoIdPrefix(companyName ?? config.portal?.companyName ?? LEGACY_PORTAL_NAME, companyPrefix);
        } catch (error) {
          return badRequest(res, error instanceof Error ? error.message : "Invalid Todo prefix");
        }
      }
      if (companyName !== undefined || companyPrefix !== undefined) {
        try {
          resolveTodoIdPrefix(
            companyName ?? config.portal?.companyName ?? LEGACY_PORTAL_NAME,
            companyPrefix === null ? undefined : companyPrefix ?? config.portal?.companyPrefix,
          );
        } catch (error) {
          return badRequest(res, error instanceof Error ? error.message : "Invalid company name");
        }
      }

      // Merge engine choice + portal settings
      const updated = {
        ...applyEngineChoice(config, { engine, model, effortLevel }),
        portal: {
          ...config.portal,
          onboarded: true,
          setupComplete: true,
          ...(companyName !== undefined && { companyName }),
          ...(companyPrefix !== undefined && { companyPrefix: companyPrefix || undefined }),
          ...(portalName !== undefined && { portalName: portalName || undefined }),
          ...(operatorName !== undefined && { operatorName: operatorName || undefined }),
          ...(operatorEmoji !== undefined && { operatorEmoji: operatorEmoji || undefined }),
          ...(language !== undefined && { language: language || undefined }),
        },
      };

      const withTeam = addChosenTeam(team, HUNDREDFOLD_HOME, updated);
      if ("failure" in withTeam) return json(res, withTeam.failure.body, withTeam.failure.status);

      // Write updated config, then refresh the in-memory copy synchronously so
      // GET /api/onboarding reflects onboarded:true immediately (not after the
      // debounced file-watcher fires ~1s later).
      const revision = configRevisionOf(saveConfigAtomic(withTeam.config));
      context.reloadConfig?.();
      if (team) context.reloadOrg?.();
      logger.info(`Onboarding: company configured=${companyName !== undefined}, portal name="${portalName}", operator="${operatorName}", language="${language}"`);

      // Partial posts (e.g. just an operator emoji) must not rewrite the manual:
      // omitted fields would reset the name to its default and drop the language section.
      if (portalName !== undefined || language !== undefined) {
        personalizeOperatingManual(HUNDREDFOLD_HOME, {
          portalName: updated.portal.portalName,
          language: updated.portal.language,
        });
      }
      setConfigRevisionHeaders(res, revision);
      return json(res, { status: "ok", portal: updated.portal });
    }

    // /api/files — file upload/download/management
    if (pathname.startsWith("/api/files")) {
      const handled = await handleFilesRequest(req, res, { method, pathname, url }, context, () => requestVisibility(req, context));
      if (handled) return;
    }

    // POST /api/internal/held/tools-served: the server of a held session, or of one confined to a toolset, says the engine
    // has its tools (sessions/held/handover.ts)
    // (the path is `TOOLS_SERVED_PATH`, spelt out so that the route lists can find it)
    if (method === "POST" && pathname === "/api/internal/held/tools-served") {
      const identity = resolveCallerIdentity(req.headers, { sessionExists: (id) => !!getSession(id), verifySessionCapability, requireCapability: true });
      if (identity.kind !== "session" || !(isHeldSession(identity.callerId) || handoverBegun(identity.callerId))) return json(res, { error: "forbidden" }, 403);
      return json(res, { served: toolsServed(identity.callerId) });
    }

    // POST /api/internal/hook — receive Claude Code turn hooks from the relay script
    if (method === "POST" && pathname === "/api/internal/hook") {
      if (!context.hookRegistry || !context.hookSecret) {
        return json(res, { error: "Interactive mode not active" }, 503);
      }
      // Loopback check FIRST — before reading the body — so a non-loopback
      // caller can't force unbounded body buffering by sending a huge POST.
      const remote = req.socket.remoteAddress;
      if (!isLoopback(remote)) {
        return json(res, { message: "forbidden" }, 403);
      }
      // A loopback socket is not a local caller. Any reverse proxy that
      // terminates on this host — cloudflared, `tailscale serve`, nginx —
      // connects to the origin from 127.0.0.1, so everything it forwards
      // arrives looking loopback, and this endpoint's only other guard is a
      // shared secret. The relay always posts to a loopback authority, so pin
      // Host too. This runs before the Content-Length branch below so that the
      // 413-vs-403 difference cannot be used as an oracle for whether the
      // loopback check passed.
      const hookHost = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host;
      if (!isLoopbackHost(hookHost)) {
        return json(res, { message: "forbidden" }, 403);
      }
      // Reject oversized bodies up front via Content-Length, then enforce
      // the cap mid-stream too in case the header was missing or lies.
      const contentLength = Number(req.headers["content-length"] ?? NaN);
      if (Number.isFinite(contentLength) && contentLength > HOOK_BODY_MAX_BYTES) {
        return json(res, { error: "Payload too large" }, 413);
      }
      const _parsed = await readJsonBody(req, res, { maxBytes: HOOK_BODY_MAX_BYTES });
      if (!_parsed.ok) return;
      const hookBody = _parsed.body as import("./hook-endpoint.js").HookPostBody;
      const hookSessionId = readHookSessionId(_parsed.body);
      // Remote containment: a session running over SSH reaches the org's real
      // knowledge/docs/org through one sshfs mount. If that mount drops, writes
      // to a HUNDREDFOLD_HOME-shaped path succeed into an empty local directory on the
      // remote box and the org diverges with no error anywhere — so the mount
      // root travels with the hook and the policy refuses anything outside it.
      // Left undefined for a local employee, which keeps this path unchanged,
      // and resolved only for PreToolUse — the sole event the policy inspects —
      // so the Stop/SessionStart path costs no session or org lookup.
      const hookConfig = context.getConfig();
      const hookSession = hookBody.hook?.hook_event_name === "PreToolUse" && hookSessionId
        ? getSession(hookSessionId)
        : undefined;
      const hookEmployee = hookSession?.employee
        ? orgRegistry(hookConfig).get(hookSession.employee)
        : undefined;
      const remoteMountRoot = isRemoteTarget(hookEmployee) ? hookConfig.remote?.mount : undefined;
      // The remote user's $HOME, so the policy can judge a `$HOME/.hundredfold/...`
      // token instead of skipping it. Read from the spawn-time cache only —
      // never probed here, because this runs on every PreToolUse.
      const remoteHome = isRemoteTarget(hookEmployee)
        ? cachedRemoteFacts(sshDestination(hookEmployee))?.home
        : undefined;
      const rejected = validateHookPost(
        {
          reg: context.hookRegistry,
          secret: context.hookSecret,
          remoteAddress: remote,
          ...(hookHost ? { hostHeader: hookHost } : {}),
          ...(remoteMountRoot
            ? { remoteMountRoot, gatewayHome: context.hundredfoldHome ?? HUNDREDFOLD_HOME, ...(remoteHome ? { remoteHome } : {}) }
            : {}),
        },
        req.headers[wireHeader("hook-secret")] as string | undefined,
        hookBody,
      );
      if (rejected) return json(res, { message: rejected.body }, rejected.status);
      const hundredfoldSessionId = hookSessionId!;
      const hook = hookBody.hook!;
      // A held session's process says which it is on every hook; one that an earlier process sends (a refused one, still
      // ending) is not the current turn's, and is not delivered to it.
      if (isHeldSession(hundredfoldSessionId) && !hookIsFromCurrentProcess(hundredfoldSessionId, (hookBody as { heldProcess?: unknown }).heldProcess)) {
        return json(res, { ignored: true });
      }
      // A held session's message, and the first one of a process confined to a toolset, goes only once the gateway's
      // server has handed the engine its tools: Claude Code does not wait for them, and sends the message without any.
      if (hook.hook_event_name === "UserPromptSubmit" && (isHeldSession(hundredfoldSessionId) || handoverBegun(hundredfoldSessionId))) {
        if (!(await awaitHandover(hundredfoldSessionId))) {
          heldEvents.violation(hundredfoldSessionId, { kind: "missing", reason: "the gateway's tools did not reach the engine in time" });
          return json(res, { message: "The gateway's tools did not reach the engine in time." }, 451);
        }
      }
      await context.hookRegistry.deliver(hundredfoldSessionId, hook);
      // Central engineSessionId capture: persist claude's OWN session id the moment
      // the conversation it names can be resumed (claude-conversation-id.ts),
      // independent of turn state. Without this, an interrupted turn or a turn typed
      // in the terminal never persisted the id, so the next cold respawn ran `claude`
      // with resume:none → a fresh conversation (the convo-wipe bug). Write-once
      // guarded so it's not chatty.
      const proven = resumableConversationId(hook);
      if (proven) {
        const conversationId = proven.id;
        const existing = getSession(hundredfoldSessionId);
        const previous = existing ? getEngineSessionRef(existing, "claude").id : undefined;
        if (existing && previous !== conversationId && (!proven.backup || (!previous && existing.status === "running"))) {
          // Logged because the next turn resumes this id: a conversation that
          // is later missing is traced back to the hook that filed it.
          const source = typeof hook.source === "string" ? ` (${hook.source})` : "";
          const where = hook.transcript_path ? `, transcript ${hook.transcript_path}` : "";
          logger.info(`Session ${hundredfoldSessionId}: claude ${hook.hook_event_name}${source} filed conversation ${conversationId} in place of ${previous ?? "none"}${where}`);
          recordEngineSessionId(hundredfoldSessionId, "claude", conversationId);
        }
      }
      // Claude Code runs this hook after it compacts the conversation; what the relay prints from
      // the reply goes back into the conversation (sessions/turn/compaction-reminder.ts).
      // A tool call the policy let through is rewritten to run through a grant where the host wraps heavy commands.
      const hookOutput = compactionHookOutput(hundredfoldSessionId, hook, () => memoryAfterCompaction(context.getConfig(), hundredfoldSessionId));
      const reply = hookOutput ? { hookOutput } : sessionHookReply(hook, hookEmployee, { id: hundredfoldSessionId, held: isHeldSession(hundredfoldSessionId), engine: context.interactiveClaudeEngine });
      return json(res, { message: "ok", ...reply });
    }

    return notFound(res);
  } catch (err) {
    reportRegistryFault(err, `${method} ${pathname}`);
    const msg = err instanceof Error ? err.message : String(err);
    // A route that failed after its status line went out (a stream that broke
    // mid-body) cannot be answered with an error status: a second writeHead
    // throws and nothing would catch it. Cut an unfinished response so the
    // client sees it truncated, never one that looks complete; a reply that
    // already ended is left to flush.
    if (res.headersSent) {
      if (!isClientAbort(err)) logger.error(`API error after the response started (${method} ${pathname}): ${msg}`);
      if (!res.writableEnded && !res.destroyed) res.destroy();
      return;
    }
    // FR-015: a write a department's boundary refuses, from whichever store writer the route reached.
    if (err instanceof DepartmentBoundaryError) return json(res, { error: err.message, code: err.code, holders: err.holders }, 409);
    // A link a Todo detachment forbids: the session was detached from this Todo (or one above it) and must be re-attached first.
    if (err instanceof SessionDetachedFromTodoError) return json(res, { error: err.message, code: err.code, workItemId: err.workItemId }, 409);
    logger.error(`API error: ${msg}`);
    return serverError(res, msg);
  }
}

/**
 * Track which sessions currently have an in-flight transcript backfill so
 * concurrent GETs don't kick off duplicate (expensive) parses. Once a backfill
 * finishes and inserts rows, subsequent GETs see messages.length > 0 and skip
 * scheduling entirely.
 */
const backfillInProgress = new Set<string>();

function scheduleTranscriptBackfill(sessionId: string, engineSessionId: string, profile: ClaudeProfile, context: ApiContext): void {
  if (backfillInProgress.has(sessionId)) return;
  backfillInProgress.add(sessionId);
  // Defer off the request-handling tick so the GET returns immediately.
  setImmediate(() => {
    try {
      // Re-check inside the deferred task: another concurrent GET may have
      // backfilled this session already (extremely unlikely given the Set
      // guard, but cheap insurance).
      const existing = getMessages(sessionId);
      if (existing.length > 0) return;
      const transcriptMessages = loadTranscriptMessages(engineSessionId, profile);
      if (transcriptMessages.length === 0) return;
      // One transaction for the whole backfill — better-sqlite3 executes the
      // inner inserts synchronously inside a single BEGIN/COMMIT, which is
      // dramatically faster than autocommitting per row.
      const db = initDb();
      const txn = db.transaction((items: Array<{ role: string; content: string }>) => {
        for (const tm of items) {
          // No message event: this copies an old conversation in for display. Nothing is sent now, and the transcript does not say who sent it.
          insertMessage(sessionId, tm.role, tm.content);
        }
      });
      txn(transcriptMessages);
      logger.info(`Backfilled ${transcriptMessages.length} transcript message(s) for session ${sessionId}`);
      // Notify subscribers (web client) so they re-fetch and display the
      // newly backfilled messages instead of waiting for another event.
      context.emit("session:updated", { sessionId });
    } catch (err) {
      logger.warn(`Transcript backfill failed for session ${sessionId}: ${err instanceof Error ? err.message : err}`);
    } finally {
      backfillInProgress.delete(sessionId);
    }
  });
}

export { resolveUserHeader } from "../accounts/request-account.js";
