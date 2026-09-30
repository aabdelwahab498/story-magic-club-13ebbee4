import { useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import PaymentMethodsSettings from "@/components/admin/commerce/PaymentMethodsSettings";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  PlugZap,
  RefreshCw,
  Search,
  Truck,
  XCircle,
  ExternalLink,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { toast } from "sonner";
import {
  adminCommerceApi,
  canDeliver,
  CommerceNotConnectedError,
  type CommerceOrder,
  type DeliveryStatus,
  type FulfillmentResult,
  type PaymentReviewStatus,
} from "@/api/adminCommerce.api";
import type { CustomerSummary } from "@/api/adminCommerce.api";
import {
  ActivateSubscriptionWizard,
  CustomerProfileSheet,
  CustomerSearch,
  GiveCourseWizard,
  InvitationCenter,
  InvitationDialog,
  ManualServiceWizard,
  OperationalCards,
  QuickActions,
  type ChosenCustomer,
  type QuickActionKey,
} from "@/components/admin/commerce/ServiceDistribution";

/* ---------- shared bits ---------- */

function NotConnected({ what }: { what: string }) {
  return (
    <div
      role="status"
      className="rounded-2xl border-2 border-dashed border-muted-foreground/30 bg-muted/30 p-6 text-center space-y-2"
    >
      <PlugZap className="mx-auto h-7 w-7 text-muted-foreground" />
      <p className="font-bold">Not yet connected</p>
      <p className="text-sm text-muted-foreground">
        {what} needs a Backend Core endpoint that isn&apos;t available yet. No data is shown
        rather than showing made-up numbers.
      </p>
      <Badge variant="outline">Concept / Pending backend integration</Badge>
    </div>
  );
}

function QueryState({
  q,
  what,
  children,
}: {
  q: { isLoading: boolean; error: unknown; refetch: () => void };
  what: string;
  children: React.ReactNode;
}) {
  if (q.isLoading) {
    return (
      <div className="space-y-2" aria-busy="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-2/3" />
      </div>
    );
  }
  if (q.error instanceof CommerceNotConnectedError) return <NotConnected what={what} />;
  if (q.error) {
    return (
      <div role="alert" className="rounded-2xl border-2 border-destructive/40 bg-destructive/5 p-5 space-y-2">
        <p className="font-bold text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4" /> Couldn&apos;t load {what.toLowerCase()}
        </p>
        <p className="text-sm text-muted-foreground">
          {q.error instanceof Error ? q.error.message : "Unknown error"}
        </p>
        <Button size="sm" variant="outline" onClick={() => q.refetch()}>
          <RefreshCw className="h-3 w-3 mr-1" /> Retry
        </Button>
      </div>
    );
  }
  return <>{children}</>;
}

const paymentTone: Record<PaymentReviewStatus, string> = {
  pending: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  under_review: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  verified: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  rejected: "bg-destructive/15 text-destructive",
};
const deliveryTone: Record<DeliveryStatus, string> = {
  not_started: "bg-muted text-muted-foreground",
  queued: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  delivered: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  failed: "bg-destructive/15 text-destructive",
  awaiting_account_claim: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  revoked: "bg-muted text-muted-foreground line-through",
};
const label = (s: string) => s.replace(/_/g, " ");

function Pill({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold capitalize ${tone}`}>{children}</span>;
}

/* ---------- Orders & Fulfillment ---------- */

export function OrderDetail({ order, onChanged }: { order: CommerceOrder; onChanged?: () => void }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [result, setResult] = useState<FulfillmentResult | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const eligible = canDeliver(order);
  const statusOf = (id: string, fallback: DeliveryStatus) =>
    result?.items.find((r) => r.itemId === id)?.status ?? fallback;
  const pendingItems = order.items.filter((i) => {
    const s = statusOf(i.id, i.deliveryStatus);
    return s === "not_started" || s === "failed";
  });

  const run = async (fn: () => Promise<unknown>, okMsg: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await fn();
      toast.success(okMsg);
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Request failed");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const deliver = () =>
    run(async () => {
      const r = await adminCommerceApi.fulfill(order.id, pendingItems.map((i) => i.id));
      setResult(r);
      const failed = r.items.filter((i) => i.status === "failed").length;
      if (failed) throw new Error(`${failed} item(s) failed — retry available`);
    }, "Delivery confirmed by server");

  const blockedReason =
    order.payment.status !== "verified"
      ? "Payment is not verified yet. A receipt upload is not proof of payment."
      : order.approval.status !== "approved"
        ? "Order is not approved yet."
        : !order.eligibility.canFulfill
          ? order.eligibility.reason ?? "Server reports this order is not eligible."
          : pendingItems.length === 0
            ? "All items delivered."
            : null;

  return (
    <div className="space-y-5 text-sm">
      <section className="grid grid-cols-2 gap-2">
        <div><b>Customer:</b> {order.customerEmail}</div>
        <div><b>Total:</b> {order.total} {order.currency}</div>
        <div><b>Payment:</b> <Pill tone={paymentTone[order.payment.status]}>{label(order.payment.status)}</Pill></div>
        <div><b>Approval:</b> <span className="capitalize">{label(order.approval.status)}</span></div>
        <div><b>Provider verified:</b> {order.payment.providerVerified ? "Yes" : "No"}</div>
        <div><b>Provider ref:</b> {order.payment.providerTransactionRef ?? "—"}</div>
        {order.approval.by && <div className="col-span-2 text-xs text-muted-foreground">Approved by {order.approval.by} at {order.approval.at}</div>}
      </section>

      {order.payment.receiptSignedUrl && (
        <a href={order.payment.receiptSignedUrl} target="_blank" rel="noreferrer" className="text-primary text-xs inline-flex items-center gap-1">
          <ExternalLink className="h-3 w-3" /> Open receipt (signed link)
        </a>
      )}

      <section>
        <h3 className="font-bold mb-2">Line items</h3>
        <ul className="space-y-2">
          {order.items.map((i) => {
            const s = statusOf(i.id, i.deliveryStatus);
            return (
              <li key={i.id} data-testid={`item-${i.id}`} className="flex items-center justify-between rounded-xl border-2 border-muted p-2">
                <span>
                  <span className="text-xs uppercase text-muted-foreground mr-2">{i.type}</span>
                  {i.title}
                </span>
                <Pill tone={deliveryTone[s]}>{label(s)}</Pill>
              </li>
            );
          })}
        </ul>
      </section>

      {order.payment.status !== "verified" && order.payment.status !== "rejected" && (
        <div className="flex gap-2 flex-wrap">
          <Button size="sm" disabled={busy} onClick={() => run(() => adminCommerceApi.verifyPayment(order.id), "Payment verified by server")}>
            <CheckCircle2 className="h-4 w-4 mr-1" /> Verify payment
          </Button>
        </div>
      )}
      {order.payment.status === "verified" && order.approval.status === "not_approved" && (
        <div className="space-y-2">
          <Button size="sm" disabled={busy} onClick={() => run(() => adminCommerceApi.approveOrder(order.id), "Order approved")}>
            Approve order
          </Button>
        </div>
      )}
      {order.approval.status !== "approved" && order.payment.status !== "rejected" && (
        <div className="space-y-1">
          <label htmlFor="reject-reason" className="text-xs font-semibold">Rejection reason (required)</label>
          <Textarea id="reject-reason" rows={2} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
          <Button
            size="sm"
            variant="destructive"
            disabled={busy || !rejectReason.trim()}
            onClick={() => run(() => adminCommerceApi.rejectOrder(order.id, rejectReason.trim()), "Order rejected")}
          >
            <XCircle className="h-4 w-4 mr-1" /> Reject
          </Button>
        </div>
      )}

      <section className="rounded-2xl border-2 border-primary/30 p-3 space-y-2">
        <h3 className="font-bold flex items-center gap-2"><Truck className="h-4 w-4" /> Service fulfillment</h3>
        {blockedReason && <p className="text-xs text-muted-foreground" data-testid="deliver-blocked">{blockedReason}</p>}
        <Button
          disabled={!eligible || busy || pendingItems.length === 0}
          onClick={() => setConfirmOpen(true)}
        >
          {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Truck className="h-4 w-4 mr-1" />}
          {result?.items.some((r) => r.status === "failed") ? "Retry failed items" : "Deliver service"}
        </Button>
      </section>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Service Delivery Summary</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm" data-testid="delivery-summary">
                <p>We will deliver {pendingItems.length} item(s):</p>
                <ul className="space-y-1">
                  {pendingItems.map((i) => (
                    <li key={i.id} className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-primary" /> {i.title}</li>
                  ))}
                </ul>
                <p><b>Customer:</b> {order.customerEmail} · <b>Payment:</b> {label(order.payment.status)} · <b>Order:</b> {label(order.approval.status)}</p>
                <p>The server re-checks payment and approval for each item. Items already delivered are never sent again.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={deliver}>Confirm delivery &amp; deliver services</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function OrdersTab({ paymentsOnly }: { paymentsOnly?: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["commerce", "orders"], queryFn: adminCommerceApi.listOrders, retry: false });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<PaymentReviewStatus | "all">(paymentsOnly ? "pending" : "all");
  const [selected, setSelected] = useState<CommerceOrder | null>(null);
  const rows = useMemo(
    () =>
      (q.data ?? []).filter(
        (o) =>
          (status === "all" || o.payment.status === status) &&
          (!search || `${o.reference} ${o.customerEmail}`.toLowerCase().includes(search.toLowerCase())),
      ),
    [q.data, search, status],
  );
  const chips: Array<PaymentReviewStatus | "all"> = ["pending", "under_review", "verified", "rejected", "all"];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative">
          <Search className="h-4 w-4 absolute left-2 top-2.5 text-muted-foreground" />
          <Input aria-label="Search orders" placeholder="Order ID or email" className="pl-8 w-64" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {chips.map((c) => (
          <Button key={c} size="sm" variant={status === c ? "default" : "outline"} className="rounded-full capitalize" aria-pressed={status === c} onClick={() => setStatus(c)}>
            {label(c)}
          </Button>
        ))}
      </div>
      <QueryState q={q} what={paymentsOnly ? "Payments to verify" : "Orders"}>
        <div className="overflow-x-auto rounded-2xl border-2 border-muted bg-card">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs uppercase">
              <tr>
                <th className="text-start p-3">Order</th><th className="text-start p-3">Customer</th>
                <th className="text-start p-3">Items</th><th className="text-start p-3">Payment</th>
                <th className="text-start p-3">Approval</th><th className="text-start p-3">Total</th>
                <th className="text-start p-3">Date</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.id} className="border-t border-muted hover:bg-muted/30 cursor-pointer" onClick={() => setSelected(o)}>
                  <td className="p-3 font-bold">{o.reference}</td>
                  <td className="p-3">{o.customerEmail}</td>
                  <td className="p-3 capitalize">{[...new Set(o.items.map((i) => i.type))].join(", ")}</td>
                  <td className="p-3"><Pill tone={paymentTone[o.payment.status]}>{label(o.payment.status)}</Pill></td>
                  <td className="p-3 capitalize">{label(o.approval.status)}</td>
                  <td className="p-3">{o.total} {o.currency}</td>
                  <td className="p-3">{new Date(o.createdAt).toLocaleDateString()}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">No orders match.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </QueryState>
      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          <SheetHeader><SheetTitle>Order {selected?.reference}</SheetTitle></SheetHeader>
          {selected && <div className="mt-4"><OrderDetail order={selected} onChanged={() => qc.invalidateQueries({ queryKey: ["commerce"] })} /></div>}
        </SheetContent>
      </Sheet>
    </div>
  );
}

/* ---------- Subscriptions / Courses / Customers / Audit ---------- */

function SubscriptionsTab() {
  const q = useQuery({ queryKey: ["commerce", "subs"], queryFn: adminCommerceApi.listSubscriptions, retry: false });
  return (
    <QueryState q={q} what="Subscriptions & quota">
      <ul className="space-y-2">
        {(q.data ?? []).map((s) => (
          <li key={s.userEmail} className="rounded-xl border-2 border-muted p-3 text-sm flex flex-wrap gap-3 justify-between">
            <span className="font-bold">{s.userEmail}</span>
            <span className="capitalize">{s.activePlan} · {label(s.status)}</span>
            <span>{s.quotaUsed}/{s.quotaLimit} stories</span>
            <span className="text-muted-foreground">{s.startsAt ?? "—"} → {s.endsAt ?? "—"}</span>
          </li>
        ))}
      </ul>
    </QueryState>
  );
}

function CoursesTab() {
  const q = useQuery({ queryKey: ["commerce", "entitlements"], queryFn: adminCommerceApi.listEntitlements, retry: false });
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Catalog editing stays on <Link className="text-primary underline" to="/admin/dashboard/products">Products</Link>. A store order marked
        &quot;fulfilled&quot; is not proof of course access — only a backend entitlement is.
      </p>
      <QueryState q={q} what="Course & workbook access">
        <ul className="space-y-2">
          {(q.data ?? []).map((e) => (
            <li key={e.id} className="rounded-xl border-2 border-muted p-3 text-sm flex flex-wrap gap-3 justify-between">
              <span className="font-bold">{e.productTitle}</span>
              <span>{e.customerEmail}</span>
              <span className="capitalize">{label(e.status)} · {label(e.accessPolicy)}</span>
              {e.secureAccessUrl?.startsWith("https://") && !e.secureAccessUrl.includes("/object/public/") ? (
                <a className="text-primary text-xs" href={e.secureAccessUrl} target="_blank" rel="noreferrer">Secure viewer</a>
              ) : (
                <span className="text-xs text-muted-foreground">No secure link</span>
              )}
            </li>
          ))}
        </ul>
      </QueryState>
    </div>
  );
}

function AuditTab() {
  const q = useQuery({ queryKey: ["commerce", "audit"], queryFn: adminCommerceApi.listAudit, retry: false });
  return (
    <QueryState q={q} what="Notifications & audit">
      <ul className="space-y-2">
        {(q.data ?? []).map((a) => (
          <li key={a.id} className="rounded-xl border-2 border-muted p-3 text-sm flex flex-wrap gap-3 justify-between">
            <span><b>{a.actor}</b> {a.action} <i>{a.target}</i></span>
            {a.notificationStatus && <span className="capitalize">{a.notificationStatus}</span>}
            <span className="text-muted-foreground">{new Date(a.at).toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </QueryState>
  );
}

function ExistingTools() {
  const links: Array<[string, string]> = [
    ["Store orders (current)", "/admin/dashboard/orders"],
    ["Manual payment requests (current)", "/admin/dashboard/payments"],
    ["Subscriptions status (current)", "/admin/dashboard/subscriptions"],
    ["Plans", "/admin/dashboard/plans"],
    ["Payment settings", "/admin/dashboard/payment-settings"],
    ["Audit logs", "/admin/dashboard/ai/audit"],
  ];
  return (
    <div className="flex flex-wrap gap-2">
      {links.map(([l, to]) => (
        <Button key={to} asChild size="sm" variant="outline" className="rounded-full"><Link to={to}>{l}</Link></Button>
      ))}
    </div>
  );
}

const VALID_TABS = ["overview", "customers", "payments", "payment-methods", "orders", "subscriptions", "courses", "invitations", "audit"];
const ACTION_TO_WIZARD: Record<string, "subscription" | "course" | "manual" | "invite"> = {
  "activate-subscription": "subscription",
  "give-course": "course",
  "manual-service": "manual",
  "invite-customer": "invite",
};

export default function AdminCommerceHubPage() {
  const [params, setParams] = useSearchParams();
  const tabParam = params.get("tab");
  const actionParam = params.get("action");
  const tab = tabParam && VALID_TABS.includes(tabParam) ? tabParam : "overview";
  const actionTarget = actionParam ? ACTION_TO_WIZARD[actionParam] : undefined;
  const wizard = actionTarget && actionTarget !== "invite" ? actionTarget : null;
  const inviteFromUrl = actionTarget === "invite";
  const [wizardCustomer, setWizardCustomer] = useState<ChosenCustomer | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [profile, setProfile] = useState<CustomerSummary | null>(null);

  const update = (next: { tab?: string | null; action?: string | null }) => {
    const p = new URLSearchParams(params);
    if (next.tab !== undefined) { if (next.tab && next.tab !== "overview") p.set("tab", next.tab); else p.delete("tab"); }
    if (next.action !== undefined) { if (next.action) p.set("action", next.action); else p.delete("action"); }
    setParams(p, { replace: false });
  };
  const setTab = (t: string) => update({ tab: t });
  const closeAction = () => update({ action: null });
  const WIZARD_TO_ACTION = { subscription: "activate-subscription", course: "give-course", manual: "manual-service" } as const;

  const openWizard = (w: "subscription" | "course" | "manual", c: ChosenCustomer | null = null) => {
    setWizardCustomer(c);
    update({ action: WIZARD_TO_ACTION[w] });
  };
  const openInvite = (email = "") => {
    setInviteEmail(email);
    update({ action: "invite-customer" });
  };
  const onQuick = (k: QuickActionKey) => {
    if (k === "payments") setTab("payments");
    else if (k === "find") setTab("customers");
    else if (k === "problems") setTab("orders");
    else if (k === "invite") openInvite();
    else openWizard(k);
  };

  return (
    <div className="space-y-5">
      <header className="space-y-1">
        <h1 className="text-2xl font-extrabold">Commerce &amp; Fulfillment</h1>
        <p className="text-sm text-muted-foreground">
          Customer paid → verify payment → approve → choose service → activate or grant → send invitation → track delivery.
          Owner and Admin share these permissions.
        </p>
        <Badge variant="outline">Concept / Pending backend integration</Badge>
      </header>
      {actionParam && !actionTarget && (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm flex items-center justify-between gap-3">
          <span>This link asks for an action that isn't available: “{actionParam}”. Nothing was opened.</span>
          <Button size="sm" variant="outline" onClick={closeAction}>Dismiss</Button>
        </div>
      )}
      <ExistingTools />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex flex-wrap h-auto">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="customers">Customers</TabsTrigger>
          <TabsTrigger value="payments">Payments</TabsTrigger>
          <TabsTrigger value="payment-methods">Payment Methods &amp; Settings</TabsTrigger>
          <TabsTrigger value="orders">Orders &amp; Fulfillment</TabsTrigger>
          <TabsTrigger value="subscriptions">Subscriptions</TabsTrigger>
          <TabsTrigger value="courses">Course Access</TabsTrigger>
          <TabsTrigger value="invitations">Invitations</TabsTrigger>
          <TabsTrigger value="audit">Notifications &amp; Audit</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="space-y-5">
          <QuickActions onAction={onQuick} />
          <OperationalCards />
        </TabsContent>
        <TabsContent value="customers">
          <CustomerSearch
            onView={setProfile}
            onActivate={(c) => openWizard("subscription", c)}
            onCourse={(c) => openWizard("course", c)}
            onInvite={openInvite}
          />
        </TabsContent>
        <TabsContent value="payments"><OrdersTab paymentsOnly /></TabsContent>
        <TabsContent value="payment-methods"><PaymentMethodsSettings /></TabsContent>
        <TabsContent value="orders"><OrdersTab /></TabsContent>
        <TabsContent value="subscriptions"><SubscriptionsTab /></TabsContent>
        <TabsContent value="courses"><CoursesTab /></TabsContent>
        <TabsContent value="invitations"><InvitationCenter onInvite={openInvite} /></TabsContent>
        <TabsContent value="audit"><AuditTab /></TabsContent>
      </Tabs>

      {wizard === "subscription" && (
        <ActivateSubscriptionWizard
          open
          onOpenChange={(o) => !o && closeAction()}
          initialCustomer={wizardCustomer}
          onInvite={openInvite}
          onReviewPayments={() => update({ tab: "payments", action: null })}
        />
      )}
      {wizard === "course" && (
        <GiveCourseWizard open onOpenChange={(o) => !o && closeAction()} initialCustomer={wizardCustomer} onInvite={openInvite} />
      )}
      {wizard === "manual" && <ManualServiceWizard open onOpenChange={(o) => !o && closeAction()} onInvite={openInvite} />}
      {inviteFromUrl && <InvitationDialog open email={inviteEmail} onOpenChange={(o) => { if (!o) { setInviteEmail(""); closeAction(); } }} />}
      <CustomerProfileSheet
        customer={profile}
        onOpenChange={(o) => !o && setProfile(null)}
        onActivatePlan={(c) => { setProfile(null); openWizard("subscription", c); }}
        onGiveCourse={(c) => { setProfile(null); openWizard("course", c); }}
        onInvite={(e) => { setProfile(null); openInvite(e); }}
      />
    </div>
  );
}

