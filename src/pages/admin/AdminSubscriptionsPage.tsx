import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, CheckCircle2, XCircle, Clock, CreditCard, AlertCircle } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import ImmediateDowngradeDialog from "./ImmediateDowngradeDialog";

type SubRow = {
  id: string;
  user_id: string;
  cancel_at_period_end?: boolean;
  plan_tier: string;
  status: string;
  starts_at: string;
  expires_at: string | null;
  payment_method: string | null;
  created_at: string;
};

type PaddleWebhookRow = {
  id: string;
  event_id: string;
  event_type: string;
  processed_at: string | null;
  error: string | null;
  created_at: string;
};

type ManualReqRow = {
  id: string;
  user_id: string;
  plan_tier: string;
  amount: number;
  currency: string;
  method: string;
  status: string;
  admin_note: string | null;
  created_at: string;
};

const StatusBadge = ({ status }: { status: string }) => {
  const cls =
    status === "active"
      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
      : status === "pending"
      ? "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
      : status === "expired" || status === "superseded"
      ? "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
      : status === "approved"
      ? "bg-emerald-100 text-emerald-700"
      : status === "rejected" || status === "cancelled" || status === "canceled"
      ? "bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
      : "bg-muted text-foreground";
  return (
    <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold capitalize ${cls}`}>
      {status}
    </span>
  );
};

const AdminSubscriptionsPage = () => {
  const [tab, setTab] = useState<"subs" | "paddle" | "manual">("subs");
  const [busy, setBusy] = useState<string | null>(null);
  const qc = useQueryClient();

  const subsQ = useQuery({
    queryKey: ["admin-all-subs"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_subscriptions")
        .select("id,user_id,plan_tier,status,starts_at,expires_at,payment_method,created_at,cancel_at_period_end")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as SubRow[];
    },
  });

  const [nowTarget, setNowTarget] = useState<SubRow | null>(null);

  const runDowngrade = async (r: SubRow, mode: "immediate" | "period_end") => {
    setBusy(r.id);
    try {
      // Re-read the live row; never act on stale UI state.
      const { data: live, error: readErr } = await supabase
        .from("user_subscriptions")
        .select("id,user_id,plan_tier,status,cancel_at_period_end,expires_at")
        .eq("id", r.id)
        .maybeSingle();
      if (readErr) { toast.error(readErr.message); return; }
      const changed =
        !live ||
        live.status !== "active" ||
        live.user_id !== r.user_id ||
        live.plan_tier !== r.plan_tier ||
        live.plan_tier === "free" ||
        !!live.cancel_at_period_end !== !!r.cancel_at_period_end ||
        (live.expires_at ?? null) !== (r.expires_at ?? null);
      if (changed) {
        toast.warning("This subscription changed since you opened it. Nothing was done — list refreshed.");
        qc.invalidateQueries({ queryKey: ["admin-all-subs"] });
        return;
      }
      const { data, error } = await supabase.rpc("admin_downgrade_subscription", {
        _user_id: r.user_id, _mode: mode,
      });
      if (error) { toast.error(error.message); return; }
      const res = data as { applied?: boolean } | null;
      toast.success(res?.applied ? "Downgrade recorded" : "Already on Free — nothing changed");
      qc.invalidateQueries({ queryKey: ["admin-all-subs"] });
    } finally {
      setBusy(null);
      setNowTarget(null);
    }
  };

  const downgradeAtPeriodEnd = (r: SubRow) => {
    if (!r.expires_at) return;
    const msg = `Schedule downgrade of this ${r.plan_tier} customer (${r.user_id}) to Free at period end?\n\nPaid access remains until the current paid period ends (${new Date(r.expires_at).toLocaleDateString()}).`;
    if (!window.confirm(msg)) return;
    void runDowngrade(r, "period_end");
  };

  const paddleQ = useQuery({
    queryKey: ["admin-paddle-events"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("paddle_webhook_events")
        .select("id,event_id,event_type,processed_at,error,created_at")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return (data ?? []) as PaddleWebhookRow[];
    },
    enabled: tab === "paddle",
  });

  const manualQ = useQuery({
    queryKey: ["admin-manual-all"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("manual_payment_requests")
        .select("id,user_id,plan_tier,amount,currency,method,status,admin_note,created_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as ManualReqRow[];
    },
    enabled: tab === "manual",
  });

  const tabs: { key: typeof tab; label: string; icon: typeof CreditCard }[] = [
    { key: "subs", label: "Subscriptions", icon: CheckCircle2 },
    { key: "paddle", label: "Paddle events", icon: CreditCard },
    { key: "manual", label: "Local payment attempts", icon: Clock },
  ];

  const counts = (() => {
    const list = subsQ.data ?? [];
    return {
      active: list.filter((s) => s.status === "active").length,
      expired: list.filter((s) => s.status === "expired").length,
      cancelled: list.filter((s) => s.status === "cancelled" || s.status === "canceled").length,
      superseded: list.filter((s) => s.status === "superseded").length,
    };
  })();

  return (
    <div className="space-y-5">
      <ImmediateDowngradeDialog
        target={nowTarget}
        busy={!!nowTarget && busy === nowTarget.id}
        onCancel={() => setNowTarget(null)}
        onConfirm={() => nowTarget && void runDowngrade(nowTarget, "immediate")}
      />
      <header>
        <h1 className="text-2xl font-extrabold">
          Subscriptions & Payments Status
        </h1>
        <p className="text-sm text-muted-foreground">
          Track every subscription and review Paddle and local payment attempts with failure reasons.
        </p>
      </header>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: "Active", value: counts.active, cls: "from-emerald-500 to-teal-500" },
          { label: "Expired", value: counts.expired, cls: "from-slate-500 to-slate-700" },
          { label: "Cancelled", value: counts.cancelled, cls: "from-rose-500 to-red-500" },
          { label: "Superseded", value: counts.superseded, cls: "from-amber-500 to-orange-500" },
        ].map((c) => (
          <div key={c.label} className={`rounded-2xl p-4 text-white bg-gradient-to-br ${c.cls}`}>
            <p className="text-xs font-bold opacity-90">{c.label}</p>
            <p className="text-3xl font-extrabold">{c.value}</p>
          </div>
        ))}
      </div>

      <div className="flex gap-2 flex-wrap">
        {tabs.map((tb) => {
          const Icon = tb.icon;
          return (
            <button
              key={tb.key}
              onClick={() => setTab(tb.key)}
              className={`px-3 py-1.5 rounded-full text-sm font-bold border-2 inline-flex items-center gap-1.5 ${
                tab === tb.key
                  ? "bg-primary text-primary-foreground border-primary"
                  : "border-muted text-foreground"
              }`}
            >
              <Icon className="h-4 w-4" />
              {tb.label}
            </button>
          );
        })}
      </div>

      {tab === "subs" && (
        <Section loading={subsQ.isLoading} empty={!subsQ.data?.length}>
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs uppercase">
              <tr>
                <th className="text-start p-3">Date</th>
                <th className="text-start p-3">User</th>
                <th className="text-start p-3">Plan</th>
                <th className="text-start p-3">Status</th>
                <th className="text-start p-3">Method</th>
                <th className="text-start p-3">Expires</th>
                <th className="text-start p-3">Downgrade</th>
              </tr>
            </thead>
            <tbody>
              {subsQ.data?.map((r) => (
                <tr key={r.id} className="border-t border-muted">
                  <td className="p-3 whitespace-nowrap">{new Date(r.created_at).toLocaleDateString()}</td>
                  <td className="p-3 font-mono text-[11px]">{r.user_id.slice(0, 8)}…</td>
                  <td className="p-3 capitalize font-bold">{r.plan_tier}</td>
                  <td className="p-3">
                    <StatusBadge status={r.status} />
                    {r.cancel_at_period_end && r.status === "active" && (
                      <span className="ms-1 text-[10px] text-muted-foreground">ends at period end</span>
                    )}
                  </td>
                  <td className="p-3 capitalize">{(r.payment_method ?? "—").replace("_", " ")}</td>
                  <td className="p-3 whitespace-nowrap">{r.expires_at ? new Date(r.expires_at).toLocaleDateString() : "—"}</td>
                  <td className="p-3 whitespace-nowrap">
                    {r.status === "active" && r.plan_tier !== "free" && (
                      <div className="flex flex-col gap-1 items-start">
                        <div className="flex gap-1">
                          {!r.cancel_at_period_end && (
                            <Button size="sm" variant="outline" disabled={busy === r.id || !r.expires_at}
                              title={r.expires_at
                                ? "Paid access remains until the current paid period ends."
                                : "No end date — period-end downgrade is not available."}
                              onClick={() => downgradeAtPeriodEnd(r)}>At period end</Button>
                          )}
                          <Button size="sm" variant="destructive" disabled={busy === r.id}
                            onClick={() => setNowTarget(r)}>Immediate…</Button>
                        </div>
                        {!r.expires_at && (
                          <span className="text-[10px] text-muted-foreground">No end date: period-end unavailable</span>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {tab === "paddle" && (
        <Section loading={paddleQ.isLoading} empty={!paddleQ.data?.length}>
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs uppercase">
              <tr>
                <th className="text-start p-3">Date</th>
                <th className="text-start p-3">Event</th>
                <th className="text-start p-3">Status</th>
                <th className="text-start p-3">Failure reason</th>
              </tr>
            </thead>
            <tbody>
              {paddleQ.data?.map((r) => (
                <tr key={r.id} className="border-t border-muted align-top">
                  <td className="p-3 whitespace-nowrap">{new Date(r.created_at).toLocaleString()}</td>
                  <td className="p-3 font-mono text-[12px]">{r.event_type}</td>
                  <td className="p-3">
                    {r.error ? (
                      <span className="inline-flex items-center gap-1 text-rose-600 font-bold text-xs">
                        <XCircle className="h-3.5 w-3.5" /> Failed
                      </span>
                    ) : r.processed_at ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 font-bold text-xs">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Processed
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-600 font-bold text-xs">
                        <Clock className="h-3.5 w-3.5" /> Pending
                      </span>
                    )}
                  </td>
                  <td className="p-3 text-xs text-rose-600 break-all max-w-[400px]">
                    {r.error ? (
                      <span className="inline-flex items-start gap-1">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" /> {r.error}
                      </span>
                    ) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      {tab === "manual" && (
        <Section loading={manualQ.isLoading} empty={!manualQ.data?.length}>
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs uppercase">
              <tr>
                <th className="text-start p-3">Date</th>
                <th className="text-start p-3">User</th>
                <th className="text-start p-3">Plan</th>
                <th className="text-start p-3">Amount</th>
                <th className="text-start p-3">Method</th>
                <th className="text-start p-3">Status</th>
                <th className="text-start p-3">Admin note / reject reason</th>
              </tr>
            </thead>
            <tbody>
              {manualQ.data?.map((r) => (
                <tr key={r.id} className="border-t border-muted align-top">
                  <td className="p-3 whitespace-nowrap">{new Date(r.created_at).toLocaleDateString()}</td>
                  <td className="p-3 font-mono text-[11px]">{r.user_id.slice(0, 8)}…</td>
                  <td className="p-3 capitalize font-bold">{r.plan_tier}</td>
                  <td className="p-3 whitespace-nowrap">{r.amount} {r.currency}</td>
                  <td className="p-3 capitalize">{r.method.replace("_", " ")}</td>
                  <td className="p-3"><StatusBadge status={r.status} /></td>
                  <td className="p-3 text-xs text-muted-foreground break-words max-w-[300px]">
                    {r.admin_note ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </div>
  );
};

const Section = ({
  loading,
  empty,
  children,
}: {
  loading: boolean;
  empty: boolean;
  children: React.ReactNode;
}) => {
  if (loading) {
    return (
      <div className="py-10 text-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary mx-auto" />
      </div>
    );
  }
  if (empty) {
    return (
      <div className="py-10 text-center text-sm text-muted-foreground bg-white dark:bg-card rounded-2xl border-2 border-muted">
        No records
      </div>
    );
  }
  return (
    <div className="overflow-x-auto bg-white dark:bg-card rounded-2xl border-2 border-muted">
      {children}
    </div>
  );
};

export default AdminSubscriptionsPage;
