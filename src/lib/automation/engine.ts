import type { SupabaseClient } from "@supabase/supabase-js";
import { metric } from "@vercel/functions";
import type { Database, Json } from "@/types/database";
import type { WorkspaceRow } from "@/types/limo";
import {
  appendAuditLog,
  getDecryptedVaultSecret,
} from "@/lib/workspace/bootstrap";
import {
  discoverGitHubOpportunities,
  syncGitHubPullRequestStatus,
} from "@/lib/integrations/github";
import { discoverCodeforcesOpportunities } from "@/lib/integrations/codeforces";
import { discoverHackerOneOpportunities } from "@/lib/integrations/hackerone";
import {
  toOpportunityInsertRow,
  type DiscoveredOpportunityInput,
} from "@/lib/integrations/types";
import { solveTaskWithVerification } from "@/lib/solver/engine";
import {
  fetchRazorpayXPayoutStatus,
  resolveRazorpayXCredentials,
} from "@/lib/payments/razorpayx";

export async function runDiscoveryForUser(params: {
  supabase: SupabaseClient<Database>;
  userId: string;
  workspace: WorkspaceRow;
  triggerType: "manual" | "schedule" | "workflow";
}): Promise<{
  runId: string | null;
  discoveredCount: number;
  updatedCount: number;
  halted: boolean;
  platformReports: Array<{ slug: string; fetched: number; error?: string }>;
}> {
  const startedAt = performance.now();
  const { supabase, userId, workspace, triggerType } = params;

  if (workspace.emergency_stop) {
    const { data: run } = await supabase
      .from("limo_automation_runs")
      .insert({
        user_id: userId,
        trigger_type: triggerType,
        job_type: "discovery",
        status: "halted",
        error_message: "Skipped: Emergency Stop is active.",
        finished_at: new Date().toISOString(),
      })
      .select("id")
      .single();

    return {
      runId: run?.id ?? null,
      discoveredCount: 0,
      updatedCount: 0,
      halted: true,
      platformReports: [],
    };
  }

  const { data: runRow } = await supabase
    .from("limo_automation_runs")
    .insert({
      user_id: userId,
      trigger_type: triggerType,
      job_type: "discovery",
      status: "running",
    })
    .select("id")
    .single();

  const { data: platforms } = await supabase
    .from("limo_platforms")
    .select("*")
    .eq("user_id", userId)
    .eq("enabled", true);

  const githubCred = await getDecryptedVaultSecret(supabase, userId, "github");
  const githubToken = githubCred?.secret || process.env.GITHUB_PAT || null;
  const h1Cred = await getDecryptedVaultSecret(supabase, userId, "hackerone");

  const collected: DiscoveredOpportunityInput[] = [];
  const platformReports: Array<{ slug: string; fetched: number; error?: string }> =
    [];

  for (const platform of platforms ?? []) {
    try {
      if (platform.slug === "github_bounties" || platform.slug === "algora") {
        const res = await discoverGitHubOpportunities({
          mode: platform.slug,
          token: githubToken,
          limit: 8,
        });
        collected.push(...res.items);
        platformReports.push({
          slug: platform.slug,
          fetched: res.items.length,
          error: res.error,
        });
        await supabase
          .from("limo_platforms")
          .update({
            status: res.error ? "rate_limited" : "active",
            last_synced_at: new Date().toISOString(),
            last_sync_status: res.error ? "error" : "ok",
            last_error: res.error || null,
          })
          .eq("id", platform.id);
      } else if (platform.slug === "codeforces") {
        const res = await discoverCodeforcesOpportunities({ limit: 8 });
        collected.push(...res.items);
        platformReports.push({
          slug: "codeforces",
          fetched: res.items.length,
          error: res.error,
        });
        await supabase
          .from("limo_platforms")
          .update({
            status: res.error ? "error" : "active",
            last_synced_at: new Date().toISOString(),
            last_sync_status: res.error ? "error" : "ok",
            last_error: res.error || null,
          })
          .eq("id", platform.id);
      } else if (platform.slug === "hackerone") {
        const h1User =
          String(h1Cred?.metadata?.username || "") ||
          process.env.HACKERONE_API_USER ||
          "";
        const h1Token = h1Cred?.secret || process.env.HACKERONE_API_TOKEN || "";
        if (!h1User || !h1Token) {
          platformReports.push({
            slug: "hackerone",
            fetched: 0,
            error: "Credentials required in Encrypted Vault",
          });
          await supabase
            .from("limo_platforms")
            .update({
              status: "needs_credentials",
              last_sync_status: "needs_credentials",
              last_error: "Add HackerOne API username & token in Vault.",
            })
            .eq("id", platform.id);
        } else {
          const res = await discoverHackerOneOpportunities({
            username: h1User,
            apiToken: h1Token,
            limit: 6,
          });
          collected.push(...res.items);
          platformReports.push({
            slug: "hackerone",
            fetched: res.items.length,
            error: res.error,
          });
          await supabase
            .from("limo_platforms")
            .update({
              status: res.error ? "error" : "active",
              last_synced_at: new Date().toISOString(),
              last_sync_status: res.error ? "error" : "ok",
              last_error: res.error || null,
            })
            .eq("id", platform.id);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Connector failed";
      platformReports.push({ slug: platform.slug, fetched: 0, error: msg });
      await supabase
        .from("limo_platforms")
        .update({
          status: "error",
          last_sync_status: "error",
          last_error: msg,
        })
        .eq("id", platform.id);
    }
  }

  // Deduplicate against existing user opportunities while preserving active statuses
  const { data: existingRows } = await supabase
    .from("limo_opportunities")
    .select("id, dedupe_hash, status")
    .eq("user_id", userId);

  const existingByHash = new Map(
    (existingRows ?? []).map((r) => [r.dedupe_hash, r])
  );

  const toInsert: Database["public"]["Tables"]["limo_opportunities"]["Insert"][] =
    [];
  let updatedCount = 0;

  const seenHashes = new Set<string>();
  for (const item of collected) {
    const row = toOpportunityInsertRow(userId, item, Number(workspace.inr_per_usd));
    if (seenHashes.has(row.dedupe_hash)) continue;
    seenHashes.add(row.dedupe_hash);

    const existing = existingByHash.get(row.dedupe_hash);
    if (!existing) {
      toInsert.push(row);
    } else if (existing.status === "discovered") {
      await supabase
        .from("limo_opportunities")
        .update({
          title: row.title,
          description: row.description,
          reward_amount: row.reward_amount,
          reward_inr_estimate: row.reward_inr_estimate,
          priority_score: row.priority_score,
          eligibility_status: row.eligibility_status,
          eligibility_notes: row.eligibility_notes,
        })
        .eq("id", existing.id);
      updatedCount += 1;
    }
  }

  if (toInsert.length > 0) {
    await supabase.from("limo_opportunities").insert(toInsert);
  }

  if (runRow?.id) {
    await supabase
      .from("limo_automation_runs")
      .update({
        status: "completed",
        items_discovered: toInsert.length,
        items_synced: updatedCount,
        details: { platformReports } as unknown as Json,
        finished_at: new Date().toISOString(),
      })
      .eq("id", runRow.id);
  }

  await appendAuditLog(supabase, {
    userId,
    eventType: "automation.discovery_completed",
    severity: "info",
    entityType: "automation_run",
    entityId: runRow?.id || "discovery",
    summary: `Discovery synced ${toInsert.length} new opportunities and refreshed ${updatedCount} existing entries.`,
    metadata: { platformReports },
  });

  metric("limo.discovery.runs", 1, { trigger: triggerType, outcome: "completed" });
  metric("limo.discovery.duration_ms", performance.now() - startedAt);

  return {
    runId: runRow?.id ?? null,
    discoveredCount: toInsert.length,
    updatedCount,
    halted: false,
    platformReports,
  };
}

export async function runSolveQueueForUser(params: {
  supabase: SupabaseClient<Database>;
  userId: string;
  workspace: WorkspaceRow;
  maxTasks?: number;
}): Promise<{ solved: number; failed: number; halted: boolean }> {
  const { supabase, userId, workspace } = params;
  if (workspace.emergency_stop) {
    return { solved: 0, failed: 0, halted: true };
  }

  const limit = Math.min(params.maxTasks ?? workspace.max_concurrent_tasks, 5);
  const { data: queuedTasks } = await supabase
    .from("limo_tasks")
    .select("*")
    .eq("user_id", userId)
    .eq("status", "queued")
    .order("priority_rank", { ascending: false })
    .limit(limit);

  let solved = 0;
  let failed = 0;

  for (const task of queuedTasks ?? []) {
    const { data: opp } = await supabase
      .from("limo_opportunities")
      .select("*")
      .eq("id", task.opportunity_id)
      .single();

    if (!opp) continue;

    const result = await solveTaskWithVerification({
      supabase,
      userId,
      workspace,
      task,
      opportunity: opp,
    });

    if (result.task.status === "verified") solved += 1;
    else if (result.task.status === "halted") {
      return { solved, failed, halted: true };
    } else {
      failed += 1;
    }
  }

  return { solved, failed, halted: false };
}

export async function syncSubmissionsAndPayoutsForUser(params: {
  supabase: SupabaseClient<Database>;
  userId: string;
  workspace: WorkspaceRow;
}): Promise<{ syncedSubmissions: number; syncedPayouts: number }> {
  const { supabase, userId, workspace } = params;
  const githubCred = await getDecryptedVaultSecret(supabase, userId, "github");
  const githubToken = githubCred?.secret || process.env.GITHUB_PAT || null;

  const { data: activeSubs } = await supabase
    .from("limo_submissions")
    .select("*")
    .eq("user_id", userId)
    .eq("submission_status", "submitted")
    .eq("submission_mode", "github_pr");

  let syncedSubmissions = 0;

  for (const sub of activeSubs ?? []) {
    if (!sub.target_repository || !sub.external_submission_id) continue;
    const prNumber = Number(sub.external_submission_id);
    if (!Number.isInteger(prNumber) || prNumber <= 0) continue;

    try {
      const prStatus = await syncGitHubPullRequestStatus({
        token: githubToken,
        repository: sub.target_repository,
        prNumber,
      });

      await supabase
        .from("limo_submissions")
        .update({
          submission_status: prStatus.status,
          synced_at: new Date().toISOString(),
          receipt_payload: prStatus.raw as unknown as Json,
        })
        .eq("id", sub.id);

      if (prStatus.status === "accepted") {
        await supabase
          .from("limo_opportunities")
          .update({ status: "accepted" })
          .eq("id", sub.opportunity_id);

        const { data: opp } = await supabase
          .from("limo_opportunities")
          .select("reward_amount, reward_currency, reward_inr_estimate, platform_slug")
          .eq("id", sub.opportunity_id)
          .single();

        if (opp) {
          const inrAmount =
            Number(opp.reward_inr_estimate) ||
            Number(opp.reward_amount) * Number(workspace.inr_per_usd);

          await supabase.from("limo_rewards").upsert(
            {
              user_id: userId,
              submission_id: sub.id,
              opportunity_id: sub.opportunity_id,
              platform_slug: opp.platform_slug,
              gross_amount: opp.reward_amount,
              currency: opp.reward_currency,
              inr_equivalent: inrAmount,
              status: "confirmed",
              official_reference:
                prStatus.detectedRewardUrl ||
                sub.confirmation_receipt_url ||
                `${sub.target_repository}#${prNumber}`,
              confirmation_payload: {
                ...prStatus.raw,
                payout_channel: "sponsor_direct",
                detected_reward_url: prStatus.detectedRewardUrl,
              } as unknown as Json,
              confirmed_at: new Date().toISOString(),
            },
            { onConflict: "submission_id" }
          );
        }
      } else if (prStatus.status === "rejected") {
        await supabase
          .from("limo_opportunities")
          .update({ status: "rejected" })
          .eq("id", sub.opportunity_id);
      }

      syncedSubmissions += 1;
    } catch {
      // Leave submission status unchanged on transient API error
    }
  }

  // Sync in-flight RazorpayX payouts
  let syncedPayouts = 0;
  const rzpCreds = await resolveRazorpayXCredentials(supabase, userId);
  if (rzpCreds) {
    const { data: pendingPayouts } = await supabase
      .from("limo_payout_transactions")
      .select("*")
      .eq("user_id", userId)
      .in("status", ["queued", "processing"]);

    for (const tx of pendingPayouts ?? []) {
      if (!tx.provider_payout_id || tx.provider_mode === "sandbox") continue;
      try {
        const live = await fetchRazorpayXPayoutStatus({
          creds: rzpCreds,
          providerPayoutId: tx.provider_payout_id,
        });
        await supabase
          .from("limo_payout_transactions")
          .update({
            status: live.status,
            utr_reference: live.utrReference || tx.utr_reference,
            provider_response: live.rawResponse as unknown as Json,
            processed_at:
              live.status === "processed" ? new Date().toISOString() : tx.processed_at,
          })
          .eq("id", tx.id);
        syncedPayouts += 1;
      } catch {
        // Ignore transient sync error
      }
    }
  }

  return { syncedSubmissions, syncedPayouts };
}
