import { NextResponse } from "next/server";
import { z } from "zod";
import { metric } from "@vercel/functions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  appendAuditLog,
  ensureWorkspaceInitialized,
  getDecryptedVaultSecret,
} from "@/lib/workspace/bootstrap";
import { submitGitHubPullRequest } from "@/lib/integrations/github";
import { submitHackerOneReportDraft } from "@/lib/integrations/hackerone";
import type { SolutionFileArtifact } from "@/types/limo";
import type { Json } from "@/types/database";

const ApprovalSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  impact_summary: z.string().max(2000).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const startedAt = performance.now();
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: submissionId } = await context.params;
  const workspace = await ensureWorkspaceInitialized(supabase, user);

  const body = await request.json().catch(() => null);
  const parsed = ApprovalSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid approval payload", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const { data: sub, error: subErr } = await supabase
    .from("limo_submissions")
    .select("*")
    .eq("id", submissionId)
    .eq("user_id", user.id)
    .single();

  if (subErr || !sub) {
    return NextResponse.json({ error: "Submission not found" }, { status: 404 });
  }

  if (parsed.data.decision === "reject") {
    const { data: rejected } = await supabase
      .from("limo_submissions")
      .update({
        approval_status: "rejected_by_user",
        submission_status: "rejected",
      })
      .eq("id", sub.id)
      .select("*")
      .single();

    await appendAuditLog(supabase, {
      userId: user.id,
      eventType: "submission.rejected_by_owner",
      severity: "info",
      entityType: "submission",
      entityId: sub.id,
      summary: `Owner withheld submission ${sub.id} from external platform.`,
    });

    metric("limo.submissions.executed", 1, { outcome: "rejected_by_owner" });
    return NextResponse.json({ submission: rejected });
  }

  if (workspace.emergency_stop) {
    return NextResponse.json(
      { error: "Emergency Stop is active. Submissions are blocked." },
      { status: 409 }
    );
  }

  // Verify the linked solution actually passed automated tests!
  const { data: solution } = await supabase
    .from("limo_solutions")
    .select("*")
    .eq("id", sub.solution_id)
    .eq("user_id", user.id)
    .single();

  if (!solution || !solution.test_passed || !solution.verification_hash) {
    return NextResponse.json(
      { error: "Blocked: solution has not passed automated verification tests." },
      { status: 400 }
    );
  }

  const { data: opp } = await supabase
    .from("limo_opportunities")
    .select("*")
    .eq("id", sub.opportunity_id)
    .eq("user_id", user.id)
    .single();

  if (!opp) {
    return NextResponse.json({ error: "Opportunity missing" }, { status: 404 });
  }

  const files = (solution.files as unknown as SolutionFileArtifact[]) || [];
  const rules = (opp.submission_rules || {}) as Record<string, unknown>;

  try {
    if (sub.submission_mode === "github_pr") {
      const githubCred = await getDecryptedVaultSecret(supabase, user.id, "github");
      const token = githubCred?.secret || process.env.GITHUB_PAT;
      if (!token) {
        return NextResponse.json(
          {
            error:
              "GitHub PAT with public_repo scope is required in Settings -> Encrypted Vault to open a Pull Request.",
          },
          { status: 400 }
        );
      }

      const repo = String(rules.repository || sub.target_repository || "");
      const issueNumber = Number(rules.issue_number || 0);
      const pr = await submitGitHubPullRequest({
        token,
        repository: repo,
        issueNumber,
        title: opp.title,
        summary: solution.summary,
        verificationHash: solution.verification_hash,
        files,
      });

      const { data: updated } = await supabase
        .from("limo_submissions")
        .update({
          approval_status: "approved",
          submission_status: "submitted",
          target_repository: repo,
          external_submission_id: String(pr.prNumber),
          confirmation_receipt_url: pr.prUrl,
          receipt_payload: pr.receiptPayload as Json,
          approved_at: new Date().toISOString(),
          submitted_at: new Date().toISOString(),
          synced_at: new Date().toISOString(),
        })
        .eq("id", sub.id)
        .select("*")
        .single();

      await supabase
        .from("limo_opportunities")
        .update({ status: "submitted" })
        .eq("id", opp.id);

      await appendAuditLog(supabase, {
        userId: user.id,
        eventType: "submission.github_pr_created",
        severity: "info",
        entityType: "submission",
        entityId: sub.id,
        summary: `Created verified Draft PR #${pr.prNumber} on ${repo}`,
        metadata: { prUrl: pr.prUrl, prNumber: pr.prNumber },
      });

      metric("limo.submissions.executed", 1, {
        outcome: "submitted",
        mode: "github_pr",
      });
      metric("limo.submissions.duration_ms", performance.now() - startedAt);
      return NextResponse.json({ submission: updated });
    }

    if (sub.submission_mode === "hackerone_report") {
      const h1Cred = await getDecryptedVaultSecret(supabase, user.id, "hackerone");
      const username =
        String(h1Cred?.metadata?.username || "") ||
        process.env.HACKERONE_API_USER ||
        "";
      const apiToken = h1Cred?.secret || process.env.HACKERONE_API_TOKEN || "";
      if (!username || !apiToken) {
        return NextResponse.json(
          {
            error:
              "HackerOne API credentials required in Encrypted Vault before submitting reports.",
          },
          { status: 400 }
        );
      }

      const teamHandle = String(rules.program_handle || opp.external_id);
      const report = await submitHackerOneReportDraft({
        username,
        apiToken,
        teamHandle,
        title: opp.title,
        vulnerabilityInformation: solution.summary,
        impact:
          parsed.data.impact_summary ||
          `Verified defensive findings within authorized scope @${teamHandle} (hash ${solution.verification_hash}).`,
      });

      const { data: updated } = await supabase
        .from("limo_submissions")
        .update({
          approval_status: "approved",
          submission_status: "submitted",
          external_submission_id: report.reportId,
          confirmation_receipt_url: report.reportUrl,
          receipt_payload: report.receiptPayload as Json,
          approved_at: new Date().toISOString(),
          submitted_at: new Date().toISOString(),
          synced_at: new Date().toISOString(),
        })
        .eq("id", sub.id)
        .select("*")
        .single();

      await supabase
        .from("limo_opportunities")
        .update({ status: "submitted" })
        .eq("id", opp.id);

      await appendAuditLog(supabase, {
        userId: user.id,
        eventType: "submission.hackerone_submitted",
        severity: "security",
        entityType: "submission",
        entityId: sub.id,
        summary: `Submitted owner-approved HackerOne report #${report.reportId} to @${teamHandle}`,
      });

      metric("limo.submissions.executed", 1, {
        outcome: "submitted",
        mode: "hackerone_report",
      });
      return NextResponse.json({ submission: updated });
    }

    // ToS-compliant verified bundle (e.g., Codeforces where automated bot submit is prohibited)
    const { data: readyBundle } = await supabase
      .from("limo_submissions")
      .update({
        approval_status: "approved",
        submission_status: "ready",
        external_submission_id: `BUNDLE-${solution.verification_hash.slice(0, 12).toUpperCase()}`,
        confirmation_receipt_url: opp.external_url,
        receipt_payload: {
          mode: "manual_verified_bundle",
          verification_hash: solution.verification_hash,
          reason:
            "Platform ToS restricts automated bot submissions; verified bundle approved for owner submission.",
        } as Json,
        approved_at: new Date().toISOString(),
      })
      .eq("id", sub.id)
      .select("*")
      .single();

    await appendAuditLog(supabase, {
      userId: user.id,
      eventType: "submission.verified_bundle_approved",
      severity: "info",
      entityType: "submission",
      entityId: sub.id,
      summary: `Approved ToS-compliant verified submission bundle for "${opp.title}"`,
    });

    metric("limo.submissions.executed", 1, {
      outcome: "ready_bundle",
      mode: "manual_verified_bundle",
    });
    return NextResponse.json({ submission: readyBundle });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Submission failed";
    await supabase
      .from("limo_submissions")
      .update({
        submission_status: "failed",
        receipt_payload: { error: msg } as Json,
      })
      .eq("id", sub.id);

    metric("limo.submissions.executed", 1, { outcome: "error" });
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
