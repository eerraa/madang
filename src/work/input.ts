import { z } from 'zod';
import { WORK_WRITE_ACTIONS } from './store';

// Shared by mail_admin and the authenticated console. No controller, delivery
// grants, proof of termination or remaining budget is accepted from the wire.
export const workFields = {
  firstSeq:z.int().positive().optional(),lastSeq:z.int().positive().optional(),
  rootInstructionId:z.string().optional(), relationKind:z.enum(['root','child','fork','replacement']).optional(),
  assigneeKind:z.enum(['local_agent','console_pc','dot_worker']).optional(), assigneeId:z.string().optional(),
  materialIds:z.array(z.string()).max(64).optional(), maxExternalRuns:z.int().min(1).max(100).optional(),
  deadlineAt:z.int().positive().optional(), readOnly:z.boolean().optional(), sessionReuse:z.boolean().optional(),
  resultFormat:z.enum(['text','files']).optional(), verifyMode:z.enum(['none','optional','required']).optional(),
  hostId:z.string().optional(), grantRef:z.string().optional(), specRef:z.string().optional(), specHash:z.string().optional(),
  limits:z.strictObject({followUps:z.int().nonnegative(),checks:z.int().nonnegative(),reviews:z.int().min(0).max(1)}).optional(),
  replyTo:z.string().optional(), expectedPrevAttemptId:z.string().optional(), mode:z.enum(['confirmed','explicit']).optional(),
  answerId:z.string().optional(), reason:z.string().trim().min(1).max(500).optional(),
  acknowledgeDuplicateRisk:z.boolean().optional(), confirmIndependentEvidence:z.boolean().optional(),
  queryId:z.string().optional(), attemptId:z.string().optional(), resultId:z.string().optional(),
  submissionId:z.string().optional(), snapshotHash:z.string().optional(), verificationId:z.string().optional(),
  expectedSubmissionId:z.string().min(1).max(128).optional(),
  cascade:z.boolean().optional(),
};
export const workInput=z.strictObject({
  action:z.enum(WORK_WRITE_ACTIONS),job:z.string(),request:z.string(),body:z.string().optional(),
  runId:z.string().optional(),parentRunId:z.string().optional(),...workFields,
});
export type WorkInput=z.infer<typeof workInput>;
