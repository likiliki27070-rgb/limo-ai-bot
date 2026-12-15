import type { Database } from "./database";

export type WorkspaceRow = Database["public"]["Tables"]["limo_workspaces"]["Row"];
export type PlatformRow = Database["public"]["Tables"]["limo_platforms"]["Row"];
export type OpportunityRow = Database["public"]["Tables"]["limo_opportunities"]["Row"];
export type TaskRow = Database["public"]["Tables"]["limo_tasks"]["Row"];
export type SolutionRow = Database["public"]["Tables"]["limo_solutions"]["Row"];
export type SubmissionRow = Database["public"]["Tables"]["limo_submissions"]["Row"];
export type RewardRow = Database["public"]["Tables"]["limo_rewards"]["Row"];
export type PayoutAccountRow = Database["public"]["Tables"]["limo_payout_accounts"]["Row"];
export type PayoutTransactionRow = Database["public"]["Tables"]["limo_payout_transactions"]["Row"];
export type AutomationRunRow = Database["public"]["Tables"]["limo_automation_runs"]["Row"];
export type AuditLogRow = Database["public"]["Tables"]["limo_audit_logs"]["Row"];

export type PlatformSlug = PlatformRow["slug"];
export type VaultProviderSlug =
  Database["public"]["Tables"]["limo_vault_credentials"]["Row"]["provider_slug"];

export interface SolutionFileArtifact {
  path: string;
  content: string;
  role: "solution" | "test" | "doc";
}

export interface RequirementsSpec {
  objective: string;
  constraints: string[];
  acceptanceCriteria: string[];
  recommendedLanguage: "typescript" | "javascript" | "python";
  authorizedScopeVerified: boolean;
  submissionTarget: string;
}

export interface VaultCredentialSummary {
  id: string;
  provider_slug: VaultProviderSlug;
  label: string;
  key_hint: string;
  metadata: Record<string, unknown>;
  is_sandbox: boolean;
  status: string;
  last_verified_at: string | null;
  updated_at: string;
}

export interface PlatformPerformanceMetric {
  platform_slug: PlatformSlug;
  display_name: string;
  status: string;
  discovered_count: number;
  eligible_count: number;
  solved_count: number;
  submitted_count: number;
  accepted_count: number;
  rejected_count: number;
  confirmed_inr: number;
}

export interface DashboardMetrics {
  availableOpportunities: number;
  activeTasks: number;
  completedTasks: number;
  pendingSubmissions: number;
  acceptedSubmissions: number;
  rejectedSubmissions: number;
  confirmedRewardsUsd: number;
  confirmedRewardsInr: number;
  availableBalanceInr: number;
  pendingPaymentsInr: number;
  completedPaymentsInr: number;
  sponsorSettledInr: number;
  liveBankSettledInr: number;
  sandboxSimulatedInr: number;
}

export interface DashboardSnapshot {
  workspace: WorkspaceRow;
  metrics: DashboardMetrics;
  platforms: PlatformRow[];
  platformPerformance: PlatformPerformanceMetric[];
  opportunities: OpportunityRow[];
  tasks: Array<
    TaskRow & {
      opportunity: OpportunityRow | null;
      latestSolution: SolutionRow | null;
      solutions: SolutionRow[];
    }
  >;
  submissions: Array<
    SubmissionRow & {
      opportunity: OpportunityRow | null;
      solution: SolutionRow | null;
    }
  >;
  rewards: RewardRow[];
  payoutAccounts: PayoutAccountRow[];
  payoutTransactions: PayoutTransactionRow[];
  vaultCredentials: VaultCredentialSummary[];
  automationRuns: AutomationRunRow[];
  auditLogs: AuditLogRow[];
}
