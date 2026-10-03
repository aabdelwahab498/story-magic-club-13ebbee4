/**
 * Admin Service Distribution Center (V2) — non-technical UX for activating
 * subscriptions, granting courses and inviting customers.
 *
 * Every final action goes through `adminDistributionApi`, which throws
 * `CommerceNotConnectedError` until Backend Core implements the route. The UI
 * never fabricates success: a not-connected result is shown as an honest
 * notice and only a real server response produces a success toast.
 */
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Crown,
  Gift,
  Loader2,
  Mail,
  PlugZap,
  Search,
  Send,
  TriangleAlert,
  UserCheck,
  UserSearch,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import {
  adminCommerceApi,
  adminDistributionApi,
  CommerceNotConnectedError,
  type CustomerSummary,
  type EmailKind,
  type GrantReason,
  type InvitationStatus,
  type PaymentReviewStatus,
  type SubscriptionAction,
  isPaidTier,
} from "@/api/adminCommerce.api";
import { usePlans, type PlanAPI } from "@/lib/plansApi";
import { useProducts, type ProductRow } from "@/lib/contentApi";

export const BACKEND_REQUIRED_MSG = "This action is ready in the frontend but requires Backend Core implementation.";

/* ---------------- shared ---------------- */

const tone = {
  green: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  red: "bg-destructive/15 text-destructive",
  blue: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  gray: "bg-muted text-muted-foreground",
};
const inviteTone: Record<InvitationStatus, string> = {
  not_sent: tone.gray,
  sent: tone.blue,
  delivered: tone.blue,
  claimed: tone.green,
  failed: tone.red,
  expired: tone.amber,
};
const nice = (s: string) => s.replace(/_/g, " ");

function Pill({ t, children }: { t: string; children: React.ReactNode }) {
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-bold capitalize ${t}`}>{children}</span>;
}

export function ConnectionRequired({ text = "Backend connection required" }: { text?: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
      <PlugZap className="h-3 w-3" /> {text}
    </span>
  );
}

/** Runs a server action once at a time; never reports success unless the server confirms. */
export function useHonestAction() {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, okMsg: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await fn();
      toast.success(okMsg);
    } catch (e) {
      if (e instanceof CommerceNotConnectedError) setNotice(BACKEND_REQUIRED_MSG);
      else toast.error(e instanceof Error ? e.message : "Request failed");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return { run, busy, notice };
}

function Notice({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div role="status" data-testid="backend-required" className="rounded-xl border-2 border-dashed border-muted-foreground/30 bg-muted/40 p-3 text-sm flex gap-2">
      <PlugZap className="h-4 w-4 shrink-0 mt-0.5 text-muted-foreground" />
      <span>{text} Nothing was changed.</span>
    </div>
  );
}

/** Confirmation dialog that states exactly what will happen. */
function ConfirmAction({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{confirmLabel}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Steps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex flex-wrap gap-1.5 text-xs" aria-label="Wizard steps">
      {steps.map((s, i) => (
        <li
          key={s}
          aria-current={i === current ? "step" : undefined}
          className={`rounded-full px-2.5 py-1 font-semibold ${
            i === current ? "bg-primary text-primary-foreground" : i < current ? tone.green : tone.gray
          }`}
        >
          {i + 1}. {s}
        </li>
      ))}
    </ol>
  );
}

function WizardShell({
  open,
  onOpenChange,
  title,
  description,
  steps,
  step,
  setStep,
  canNext,
  children,
  finalButton,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  steps: string[];
  step: number;
  setStep: (n: number) => void;
  canNext: boolean;
  children: React.ReactNode;
  finalButton: React.ReactNode;
}) {
  const last = step === steps.length - 1;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Steps steps={steps} current={step} />
        <div className="space-y-4 py-2">{children}</div>
        <div className="flex flex-wrap justify-between gap-2 border-t pt-3">
          <Button variant="outline" disabled={step === 0} onClick={() => setStep(step - 1)}>
            <ChevronLeft className="h-4 w-4 mr-1" /> Back
          </Button>
          {last ? (
            finalButton
          ) : (
            <Button disabled={!canNext} onClick={() => setStep(step + 1)}>
              Next <ChevronRight className="h-4 w-4 ml-1" />
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- customer lookup step ---------------- */

export interface ChosenCustomer {
  /** Canonical user UUID from the admin users API. null = no matching account found. */
  id?: string | null;
  email: string;
  name: string | null;
  /** null = unknown because lookup isn't connected. */
  hasAccount: boolean | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function CustomerStep({
  value,
  onChange,
  onInvite,
}: {
  value: ChosenCustomer | null;
  onChange: (c: ChosenCustomer | null) => void;
  onInvite?: (email: string) => void;
}) {
  const [email, setEmail] = useState(value?.email ?? "");
  const [looking, setLooking] = useState(false);
  const [lookupState, setLookupState] = useState<"idle" | "not_connected" | "error">("idle");

  const lookup = async () => {
    const e = email.trim().toLowerCase();
    if (!EMAIL_RE.test(e)) return;
    setLooking(true);
    try {
      const res = await adminDistributionApi.searchCustomers(e);
      const hit = res.find((c) => c.email.toLowerCase() === e);
      onChange({ id: hit?.id ?? null, email: e, name: hit?.name ?? null, hasAccount: hit ? hit.accountStatus !== "no_account" : false });
      setLookupState("idle");
    } catch (err) {
      setLookupState(err instanceof CommerceNotConnectedError ? "not_connected" : "error");
      onChange({ id: null, email: e, name: null, hasAccount: null });
    } finally {
      setLooking(false);
    }
  };

  return (
    <div className="space-y-3">
      <label htmlFor="wiz-email" className="text-sm font-bold">Customer email</label>
      <div className="flex gap-2">
        <Input
          id="wiz-email"
          type="email"
          placeholder="customer@example.com"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            onChange(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && lookup()}
        />
        <Button onClick={lookup} disabled={!EMAIL_RE.test(email.trim()) || looking}>
          {looking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4 mr-1" />} Find
        </Button>
      </div>
      {value && (
        <div className="rounded-2xl border-2 border-muted bg-card p-3 text-sm space-y-1" data-testid="chosen-customer">
          <div><b>Customer:</b> {value.name ?? "Name not available"}</div>
          <div><b>Email:</b> {value.email}</div>
          <div className="flex items-center gap-2">
            <b>Account:</b>
            {value.hasAccount === null ? (
              <Pill t={tone.gray}>Unknown</Pill>
            ) : value.hasAccount ? (
              <Pill t={tone.green}>Existing account</Pill>
            ) : (
              <Pill t={tone.amber}>No account yet</Pill>
            )}
          </div>
          {lookupState === "not_connected" && (
            <p className="text-xs text-muted-foreground">
              Customer lookup isn&apos;t connected yet, so we can&apos;t confirm whether this person has an account.
            </p>
          )}
          {lookupState === "error" && <p className="text-xs text-destructive">Couldn&apos;t look up this customer.</p>}
          {value.hasAccount !== true && onInvite && (
            <Button size="sm" variant="outline" className="mt-1" onClick={() => onInvite(value.email)}>
              <Send className="h-3.5 w-3.5 mr-1" /> Send Account Invitation
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const planName = (p: PlanAPI) => p.name.en ?? Object.values(p.name)[0] ?? p.slug;
const productName = (p: ProductRow) => p.name?.en ?? Object.values(p.name ?? {})[0] ?? p.sku ?? "Product";

function PlanCards({ value, onChange, paidOnly = false }: { value: PlanAPI | null; onChange: (p: PlanAPI) => void; paidOnly?: boolean }) {
  const q = usePlans();
  if (q.isLoading) return <Skeleton className="h-32 w-full" />;
  if (q.error) return <p className="text-sm text-destructive">Couldn&apos;t load plans.</p>;
  return (
    <div className="grid sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Plans">
      {(q.data ?? []).filter((p) => !paidOnly || isPaidTier(p.slug)).map((p) => {
        const on = value?.id === p.id;
        return (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(p)}
            className={`text-left rounded-2xl border-2 p-3 space-y-1 transition ${on ? "border-primary bg-primary/5" : "border-muted hover:border-primary/40"}`}
          >
            <div className="flex justify-between items-center">
              <span className="font-extrabold uppercase">{planName(p)}</span>
              <span className="font-bold">{p.price_usd > 0 ? `$${p.price_usd}` : "Free"}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              {p.limits.STORIES_PER_MONTH ?? "—"} stories / month · {p.limits.ILLUSTRATION_CREDITS ?? 0} illustration credits
            </p>
            <div className="flex flex-wrap gap-1">
              <Pill t={p.features.includes("ILLUSTRATION_GENERATION") ? tone.green : tone.gray}>Illustrations</Pill>
              <Pill t={p.features.includes("AUDIO_NARRATION") ? tone.green : tone.gray}>Audio</Pill>
              <Pill t={p.features.includes("PDF_EXPORT") ? tone.green : tone.gray}>PDF</Pill>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function ProductCards({ value, onChange, filter }: { value: ProductRow | null; onChange: (p: ProductRow) => void; filter?: (p: ProductRow) => boolean }) {
  const q = useProducts();
  if (q.isLoading) return <Skeleton className="h-32 w-full" />;
  if (q.error) return <p className="text-sm text-destructive">Couldn&apos;t load products.</p>;
  const list = (q.data ?? []).filter(filter ?? (() => true));
  if (!list.length) return <p className="text-sm text-muted-foreground">No active products found in the catalog.</p>;
  return (
    <div className="grid sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Products">
      {list.map((p) => {
        const on = value?.id === p.id;
        return (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(p)}
            className={`text-left rounded-2xl border-2 p-2 flex gap-3 transition ${on ? "border-primary bg-primary/5" : "border-muted hover:border-primary/40"}`}
          >
            {p.image ? <img src={p.image} alt="" className="h-14 w-14 rounded-xl object-cover" /> : <div className="h-14 w-14 rounded-xl bg-muted" />}
            <span className="text-sm space-y-0.5">
              <span className="block font-bold leading-tight">{productName(p)}</span>
              <span className="block text-xs text-muted-foreground">SKU {p.sku ?? "—"} · ${p.price_usd ?? 0}</span>
              <span className="block text-xs capitalize text-muted-foreground">Access: {p.category ?? "digital"}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function SummaryRow({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b border-muted py-1.5 text-sm">
      <span className="text-muted-foreground">{k}</span>
      <span className="font-bold text-right">{v}</span>
    </div>
  );
}

/* ---------------- Activate subscription ---------------- */

export interface PaymentContext {
  status: PaymentReviewStatus;
  method?: string | null;
  reference?: string | null;
}

export function ActivateSubscriptionWizard({
  open,
  onOpenChange,
  initialCustomer = null,
  onInvite,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Kept for compatibility; manual activation uses an explicit admin acknowledgement instead. */
  payment?: PaymentContext | null;
  initialCustomer?: ChosenCustomer | null;
  onInvite?: (email: string) => void;
  onReviewPayments?: () => void;
}) {
  const steps = ["Find customer", "Choose plan", "Payment", "Review"];
  const [step, setStep] = useState(0);
  const [customer, setCustomer] = useState<ChosenCustomer | null>(initialCustomer);
  const [plan, setPlan] = useState<PlanAPI | null>(null);
  const [paymentAck, setPaymentAck] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { run, busy, notice } = useHonestAction();

  const tierOk = isPaidTier(plan?.slug);
  const hasUserId = !!customer?.id;
  const canActivate = !busy && hasUserId && tierOk && paymentAck;
  const canNext = [hasUserId, tierOk, paymentAck, true][step];

  return (
    <WizardShell
      open={open}
      onOpenChange={onOpenChange}
      title="Activate Subscription"
      description="Manually assign a paid plan (Parent, Growth or Pro) for one month."
      steps={steps}
      step={step}
      setStep={setStep}
      canNext={canNext}
      finalButton={
        <Button disabled={!canActivate} onClick={() => setConfirm(true)}>
          {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Crown className="h-4 w-4 mr-1" />} Activate Subscription
        </Button>
      }
    >
      {step === 0 && (
        <div className="space-y-2">
          <CustomerStep value={customer} onChange={setCustomer} onInvite={onInvite} />
          {customer && !customer.id && (
            <p className="text-xs text-destructive" data-testid="no-user-id">No existing account found for this email — a plan can only be assigned to an existing account.</p>
          )}
        </div>
      )}
      {step === 1 && <PlanCards value={plan} onChange={setPlan} paidOnly />}
      {step === 2 && (
        <div className="space-y-3">
          <SummaryRow k="Payment required" v={plan ? `$${plan.price_usd}` : "—"} />
          <div className="rounded-xl border-2 border-amber-500/40 bg-amber-500/10 p-3 text-sm space-y-2">
            <p className="font-bold flex items-center gap-2"><TriangleAlert className="h-4 w-4" /> Payment is verified manually outside Najmah. No payment record is created.</p>
            <label className="flex items-center gap-2 font-bold cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={paymentAck}
                onChange={(e) => setPaymentAck(e.target.checked)}
                aria-label="I confirm payment was verified manually."
              />
              I confirm payment was verified manually.
            </label>
          </div>
        </div>
      )}
      {step === 3 && customer && plan && (
        <div className="rounded-2xl border-2 border-primary/30 p-4 space-y-1">
          <p className="text-sm text-muted-foreground">You are about to give</p>
          <p className="text-xl font-extrabold">{planName(plan)} Plan</p>
          <p className="text-sm text-muted-foreground">to</p>
          <p className="font-bold">{customer.name ?? customer.email}</p>
          {customer.name && <p className="text-sm">{customer.email}</p>}
          <div className="pt-2">
            <SummaryRow k="Includes" v={`${plan.limits.STORIES_PER_MONTH ?? "—"} stories`} />
            <SummaryRow k="Valid for" v="1 month" />
            <SummaryRow k="Type" v="Manual admin assignment" />
            <SummaryRow k="Payment" v={paymentAck ? "Verified manually by admin" : "Not confirmed"} />
          </div>
          <Notice text={notice} />
        </div>
      )}
      <ConfirmAction
        open={confirm}
        onOpenChange={setConfirm}
        title={`Activate ${plan ? planName(plan) : ""} Plan for ${customer?.email ?? ""}?`}
        description={`Manual admin assignment: ${customer?.email ?? ""} will get the ${plan ? planName(plan) : ""} plan for one month. Payment was verified manually outside Najmah.`}
        confirmLabel="Yes, activate"
        onConfirm={() =>
          customer?.id && plan && tierOk && paymentAck &&
          run(() => adminDistributionApi.activateSubscription(customer.id as string, plan.slug), "Subscription activated by server")
        }
      />
    </WizardShell>
  );
}

/* ---------------- Give course access ---------------- */

const COURSE_REASONS: Array<[GrantReason, string]> = [
  ["paid_order", "Paid Order"],
  ["complimentary", "Complimentary Access"],
  ["promotion", "Promotion"],
  ["support_compensation", "Customer Support Adjustment"],
  ["other", "Other"],
];

function ReasonStep({
  reasons,
  reason,
  setReason,
  note,
  setNote,
  orderRef,
  setOrderRef,
}: {
  reasons: Array<[GrantReason, string]>;
  reason: GrantReason | null;
  setReason: (r: GrantReason) => void;
  note: string;
  setNote: (s: string) => void;
  orderRef: string;
  setOrderRef: (s: string) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Reason">
        {reasons.map(([k, l]) => (
          <Button key={k} type="button" role="radio" aria-checked={reason === k} size="sm" variant={reason === k ? "default" : "outline"} className="rounded-full" onClick={() => setReason(k)}>
            {l}
          </Button>
        ))}
      </div>
      {reason === "paid_order" && (
        <div className="space-y-1">
          <label htmlFor="wiz-order" className="text-xs font-bold">Approved order reference (required)</label>
          <Input id="wiz-order" placeholder="e.g. NM-1042" value={orderRef} onChange={(e) => setOrderRef(e.target.value)} />
          <p className="text-xs text-muted-foreground">The server will check that this order is paid and approved.</p>
        </div>
      )}
      {reason && reason !== "paid_order" && (
        <div className="space-y-1">
          <label htmlFor="wiz-note" className="text-xs font-bold">Admin note {reason === "complimentary" || reason === "other" ? "(required)" : "(recommended)"}</label>
          <Textarea id="wiz-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      )}
    </div>
  );
}

const reasonValid = (reason: GrantReason | null, note: string, orderRef: string) =>
  !!reason &&
  (reason !== "paid_order" || orderRef.trim().length > 0) &&
  (!["complimentary", "other"].includes(reason) || note.trim().length > 0);

export function GiveCourseWizard({
  open,
  onOpenChange,
  initialCustomer = null,
  onInvite,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  initialCustomer?: ChosenCustomer | null;
  onInvite?: (email: string) => void;
}) {
  const steps = ["Customer", "Product", "Reason", "Review"];
  const [step, setStep] = useState(0);
  const [customer, setCustomer] = useState<ChosenCustomer | null>(initialCustomer);
  const [product, setProduct] = useState<ProductRow | null>(null);
  const [reason, setReason] = useState<GrantReason | null>(null);
  const [note, setNote] = useState("");
  const [orderRef, setOrderRef] = useState("");
  const [confirm, setConfirm] = useState(false);
  const { run, busy, notice } = useHonestAction();
  const canNext = [!!customer, !!product, reasonValid(reason, note, orderRef), true][step];
  const reasonLabel = COURSE_REASONS.find(([k]) => k === reason)?.[1] ?? "";

  return (
    <WizardShell
      open={open}
      onOpenChange={onOpenChange}
      title="Give Course Access"
      description="Grant a course or workbook from your real product catalog."
      steps={steps}
      step={step}
      setStep={setStep}
      canNext={canNext}
      finalButton={
        <div className="flex flex-col items-end gap-1">
          <Button disabled={busy || !customer || !product || !reasonValid(reason, note, orderRef)} onClick={() => setConfirm(true)}>
            <BookOpen className="h-4 w-4 mr-1" /> Give Course Access
          </Button>
          <ConnectionRequired />
        </div>
      }
    >
      {step === 0 && <CustomerStep value={customer} onChange={setCustomer} onInvite={onInvite} />}
      {step === 1 && <ProductCards value={product} onChange={setProduct} />}
      {step === 2 && <ReasonStep reasons={COURSE_REASONS} reason={reason} setReason={setReason} note={note} setNote={setNote} orderRef={orderRef} setOrderRef={setOrderRef} />}
      {step === 3 && customer && product && (
        <div className="rounded-2xl border-2 border-primary/30 p-4 space-y-1">
          <SummaryRow k="Give" v={productName(product)} />
          <SummaryRow k="To" v={customer.email} />
          <SummaryRow k="Access" v="According to backend policy" />
          <SummaryRow k="Reason" v={reason === "paid_order" ? `Paid order ${orderRef}` : reasonLabel} />
          {note && <SummaryRow k="Note" v={note} />}
          <Notice text={notice} />
        </div>
      )}
      <ConfirmAction
        open={confirm}
        onOpenChange={setConfirm}
        title={`Give ${product ? productName(product) : ""} to ${customer?.email ?? ""}?`}
        description="The customer will be able to open this course once Backend Core confirms the access grant. This will be recorded in the activity history."
        confirmLabel="Yes, give access"
        onConfirm={() =>
          customer && product && reason &&
          run(() => adminDistributionApi.grantCourse(customer.email, product.id, reason, note || undefined, orderRef || undefined), "Course access granted by server")
        }
      />
    </WizardShell>
  );
}

/* ---------------- Give service manually ---------------- */

const MANUAL_REASONS: Array<[GrantReason, string]> = [
  ["complimentary", "Complimentary"],
  ["support_compensation", "Support compensation"],
  ["promotion", "Promotion"],
  ["manual_verified_payment", "Manual verified payment"],
  ["administrative_correction", "Administrative correction"],
  ["other", "Other"],
];

export function ManualServiceWizard({ open, onOpenChange, onInvite }: { open: boolean; onOpenChange: (o: boolean) => void; onInvite?: (email: string) => void }) {
  const steps = ["Customer", "Service type", "Select", "Reason", "Review"];
  const [step, setStep] = useState(0);
  const [customer, setCustomer] = useState<ChosenCustomer | null>(null);
  const [kind, setKind] = useState<"subscription" | "course" | "workbook" | null>(null);
  const [plan, setPlan] = useState<PlanAPI | null>(null);
  const [product, setProduct] = useState<ProductRow | null>(null);
  const [reason, setReason] = useState<GrantReason | null>(null);
  const [note, setNote] = useState("");
  const [orderRef, setOrderRef] = useState("");
  const [confirm, setConfirm] = useState(false);
  const { run, busy, notice } = useHonestAction();
  const selected = kind === "subscription" ? !!plan : !!product;
  const valid = !!customer && !!kind && selected && reasonValid(reason, note, orderRef);
  const canNext = [!!customer, !!kind, selected, reasonValid(reason, note, orderRef), true][step];
  const itemName = kind === "subscription" ? (plan ? `${planName(plan)} Plan` : "") : product ? productName(product) : "";

  return (
    <WizardShell
      open={open}
      onOpenChange={onOpenChange}
      title="Give Service Manually"
      description="For complimentary access, support compensation and corrections. Every action is recorded."
      steps={steps}
      step={step}
      setStep={setStep}
      canNext={canNext}
      finalButton={
        <div className="flex flex-col items-end gap-1">
          <Button disabled={busy || !valid} onClick={() => setConfirm(true)}>
            <Gift className="h-4 w-4 mr-1" /> Give Service
          </Button>
          <ConnectionRequired />
        </div>
      }
    >
      {step === 0 && <CustomerStep value={customer} onChange={setCustomer} onInvite={onInvite} />}
      {step === 1 && (
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Service type">
          {(["subscription", "course", "workbook"] as const).map((k) => (
            <Button key={k} role="radio" aria-checked={kind === k} variant={kind === k ? "default" : "outline"} className="h-16 capitalize" onClick={() => { setKind(k); setPlan(null); setProduct(null); }}>
              {k}
            </Button>
          ))}
        </div>
      )}
      {step === 2 && (kind === "subscription" ? <PlanCards value={plan} onChange={setPlan} /> : <ProductCards value={product} onChange={setProduct} />)}
      {step === 3 && <ReasonStep reasons={MANUAL_REASONS} reason={reason} setReason={setReason} note={note} setNote={setNote} orderRef={orderRef} setOrderRef={setOrderRef} />}
      {step === 4 && customer && (
        <div className="rounded-2xl border-2 border-primary/30 p-4">
          <SummaryRow k="Give" v={itemName} />
          <SummaryRow k="To" v={customer.email} />
          <SummaryRow k="Reason" v={MANUAL_REASONS.find(([k]) => k === reason)?.[1] ?? ""} />
          {note && <SummaryRow k="Note" v={note} />}
          <Notice text={notice} />
        </div>
      )}
      <ConfirmAction
        open={confirm}
        onOpenChange={setConfirm}
        title={`Give ${itemName} to ${customer?.email ?? ""}?`}
        description="This is a manual grant without a new payment. It will be written to the activity history once Backend Core confirms it."
        confirmLabel="Yes, give service"
        onConfirm={() =>
          customer && reason &&
          run(
            () =>
              kind === "subscription" && plan
                ? adminDistributionApi.activateSubscription(customer.id ?? "", plan.slug)
                : adminDistributionApi.grantCourse(customer.email, product!.id, reason, note || undefined),
            "Service granted by server",
          )
        }
      />
    </WizardShell>
  );
}

/* ---------------- Invitation ---------------- */

export function InvitationDialog({
  open,
  onOpenChange,
  email: initialEmail = "",
  servicesWaiting = [],
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  email?: string;
  servicesWaiting?: string[];
}) {
  const [email, setEmail] = useState(initialEmail);
  const [confirm, setConfirm] = useState(false);
  const { run, busy, notice } = useHonestAction();
  const ok = EMAIL_RE.test(email.trim());
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Send Account Invitation</DialogTitle>
          <DialogDescription>We&apos;ll email the customer a secure link to create or claim their Najmah account.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="space-y-1">
            <label htmlFor="inv-email" className="font-bold">To</label>
            <Input id="inv-email" type="email" placeholder="customer@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div>
            <p className="font-bold">Services waiting</p>
            {servicesWaiting.length ? (
              <ul className="list-disc ps-5">{servicesWaiting.map((s) => <li key={s}>{s}</li>)}</ul>
            ) : (
              <p className="text-muted-foreground">None linked yet — the server will attach waiting services automatically.</p>
            )}
          </div>
          <p className="text-xs text-muted-foreground">No password is created here. The secure link is generated and emailed by the server.</p>
          <Notice text={notice} />
          <div className="flex flex-col items-end gap-1">
            <Button disabled={!ok || busy} onClick={() => setConfirm(true)}>
              <Send className="h-4 w-4 mr-1" /> Send Invitation
            </Button>
            <ConnectionRequired text="Email service not connected yet." />
          </div>
        </div>
        <ConfirmAction
          open={confirm}
          onOpenChange={setConfirm}
          title={`Send an account invitation to ${email.trim()}?`}
          description="The customer will receive one email with a secure link. Nothing is sent until Backend Core confirms."
          confirmLabel="Yes, send"
          onConfirm={() => run(() => adminDistributionApi.sendInvitation(email.trim().toLowerCase()), "Invitation queued by server")}
        />
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Customer profile ---------------- */

const SUB_ACTIONS: Array<[SubscriptionAction, string, string]> = [
  ["add_quota", "Add Extra Stories", "add extra story credits to"],
  ["extend", "Extend Subscription", "extend the subscription of"],
  ["suspend", "Suspend", "suspend access for"],
  ["reinstate", "Reinstate", "reinstate access for"],
  ["renew", "Renew after Payment", "renew (requires a verified payment) for"],
];
const EMAILS: Array<[EmailKind, string]> = [
  ["payment_confirmation", "Send Payment Confirmation"],
  ["activation", "Send Activation Email"],
  ["course_access", "Send Course Access Email"],
  ["account_invitation", "Send Account Invitation"],
  ["resend_last", "Resend Last Email"],
];

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border-2 border-muted bg-card p-3 space-y-2">
      <h3 className="font-bold">{title}</h3>
      {children}
    </section>
  );
}

function NotConnectedLine({ what }: { what: string }) {
  return (
    <p className="text-xs text-muted-foreground flex items-center gap-1">
      <PlugZap className="h-3 w-3" /> {what}: not yet connected.
    </p>
  );
}

export function CustomerProfileSheet({
  customer,
  onOpenChange,
  onActivatePlan,
  onGiveCourse,
  onInvite,
}: {
  customer: CustomerSummary | null;
  onOpenChange: (o: boolean) => void;
  onActivatePlan: (c: ChosenCustomer) => void;
  onGiveCourse: (c: ChosenCustomer) => void;
  onInvite: (email: string) => void;
}) {
  const [pending, setPending] = useState<[SubscriptionAction, string, string] | null>(null);
  const { run, busy, notice } = useHonestAction();
  const c = customer;
  const chosen: ChosenCustomer | null = c ? { id: c.id, email: c.email, name: c.name, hasAccount: c.accountStatus !== "no_account" } : null;

  return (
    <Sheet open={!!c} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
        {c && chosen && (
          <>
            <SheetHeader>
              <SheetTitle className="text-2xl">{c.name ?? c.email}</SheetTitle>
              <p className="text-sm text-muted-foreground">{c.email}</p>
            </SheetHeader>
            <div className="mt-4 space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <SummaryRow k="Account" v={<Pill t={c.accountStatus === "active" ? tone.green : c.accountStatus === "suspended" ? tone.red : tone.amber}>{nice(c.accountStatus)}</Pill>} />
                <SummaryRow k="Current plan" v={c.currentPlan ?? "—"} />
                <SummaryRow k="Stories" v={c.storiesRemaining != null ? `${c.storiesRemaining} / ${c.storiesLimit ?? "—"} remaining` : "—"} />
                <SummaryRow k="Courses" v={`${c.ownedCourses} owned`} />
                <SummaryRow k="Recent payment" v={c.lastPaymentStatus ? nice(c.lastPaymentStatus) : "—"} />
                <SummaryRow k="Invitation" v={<Pill t={inviteTone[c.invitationStatus]}>{nice(c.invitationStatus)}</Pill>} />
              </div>

              <SectionCard title="Subscription">
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => onActivatePlan(chosen)}><Crown className="h-3.5 w-3.5 mr-1" /> Change / Activate Plan</Button>
                  {SUB_ACTIONS.map((a) => (
                    <Button key={a[0]} size="sm" variant={a[0] === "suspend" ? "destructive" : "outline"} disabled={busy} onClick={() => setPending(a)}>
                      {a[1]}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">Running out of stories is not the same as expiry. Suspending never deletes the customer&apos;s stories or courses.</p>
                <ConnectionRequired />
                <Notice text={notice} />
              </SectionCard>

              <SectionCard title="Courses & Workbooks">
                <NotConnectedLine what="Owned courses and secure access links" />
                <Button size="sm" variant="outline" onClick={() => onGiveCourse(chosen)}><BookOpen className="h-3.5 w-3.5 mr-1" /> Give Another Course</Button>
              </SectionCard>

              <SectionCard title="Invitations">
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => onInvite(c.email)}><Send className="h-3.5 w-3.5 mr-1" /> Send Invitation</Button>
                  <Button size="sm" variant="outline" onClick={() => onInvite(c.email)}>Resend Invitation</Button>
                </div>
                <ConnectionRequired text="Email service not connected yet." />
              </SectionCard>

              <SectionCard title="Emails">
                <EmailActions email={c.email} />
              </SectionCard>

              <SectionCard title="Payment History"><NotConnectedLine what="Payment history" /></SectionCard>
              <SectionCard title="Activity History"><NotConnectedLine what="Activity history" /></SectionCard>
            </div>
            <ConfirmAction
              open={!!pending}
              onOpenChange={(o) => !o && setPending(null)}
              title={pending ? `${pending[1]} for ${c.email}?` : ""}
              description={pending ? `This will ${pending[2]} ${c.email} after Backend Core confirms the request.` : ""}
              confirmLabel="Yes, continue"
              onConfirm={() => pending && run(() => adminDistributionApi.adjustSubscription(c.email, pending[0]), `${pending[1]} confirmed by server`)}
            />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

export function EmailActions({ email }: { email: string }) {
  const { run, busy, notice } = useHonestAction();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {EMAILS.map(([k, l]) => (
          <Button key={k} size="sm" variant="outline" disabled={busy} onClick={() => run(() => adminDistributionApi.sendEmail(email, k), "Email queued by server")}>
            <Mail className="h-3.5 w-3.5 mr-1" /> {l}
          </Button>
        ))}
      </div>
      <ConnectionRequired text="Email service not connected yet." />
      <Notice text={notice} />
    </div>
  );
}

/* ---------------- Customer search ---------------- */

const EXAMPLE_CUSTOMER: CustomerSummary = {
  id: "example",
  name: "Example Customer",
  email: "customer@example.com",
  accountStatus: "active",
  currentPlan: "Parent",
  storiesRemaining: 18,
  storiesLimit: 30,
  ownedCourses: 2,
  lastPaymentStatus: "verified",
  invitationStatus: "claimed",
};

function CustomerCard({
  c,
  example,
  onView,
  onActivate,
  onCourse,
  onInvite,
}: {
  c: CustomerSummary;
  example?: boolean;
  onView: () => void;
  onActivate: () => void;
  onCourse: () => void;
  onInvite: () => void;
}) {
  return (
    <div className={`rounded-2xl border-2 bg-card p-4 space-y-3 ${example ? "border-dashed border-muted-foreground/40" : "border-muted"}`}>
      {example && <Badge variant="outline">Example layout only — not a real customer</Badge>}
      <div>
        <p className="font-extrabold">{c.name ?? "Name not available"}</p>
        <p className="text-sm text-muted-foreground">{c.email}</p>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
        <span>Account: <b className="capitalize">{nice(c.accountStatus)}</b></span>
        <span>Plan: <b>{c.currentPlan ?? "—"}</b></span>
        <span>Stories left: <b>{c.storiesRemaining ?? "—"}</b></span>
        <span>Courses: <b>{c.ownedCourses}</b></span>
        <span>Last payment: <b className="capitalize">{c.lastPaymentStatus ? nice(c.lastPaymentStatus) : "—"}</b></span>
        <span>Invitation: <b className="capitalize">{nice(c.invitationStatus)}</b></span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={onView}><UserCheck className="h-3.5 w-3.5 mr-1" /> View Customer</Button>
        <Button size="sm" variant="outline" onClick={onActivate}>Activate Plan</Button>
        <Button size="sm" variant="outline" onClick={onCourse}>Give Course</Button>
        <Button size="sm" variant="outline" onClick={onInvite}>Send Invitation</Button>
      </div>
    </div>
  );
}

export function CustomerSearch({
  onView,
  onActivate,
  onCourse,
  onInvite,
}: {
  onView: (c: CustomerSummary) => void;
  onActivate: (c: ChosenCustomer) => void;
  onCourse: (c: ChosenCustomer) => void;
  onInvite: (email: string) => void;
}) {
  const [term, setTerm] = useState("");
  const [submitted, setSubmitted] = useState("");
  const q = useQuery({
    queryKey: ["commerce", "customers", submitted],
    queryFn: () => adminDistributionApi.searchCustomers(submitted),
    enabled: submitted.length > 1,
    retry: false,
  });
  const toChosen = (c: CustomerSummary): ChosenCustomer => ({ id: c.id, email: c.email, name: c.name, hasAccount: c.accountStatus !== "no_account" });
  const card = (c: CustomerSummary, example = false) => (
    <CustomerCard key={c.id} c={c} example={example} onView={() => onView(c)} onActivate={() => onActivate(toChosen(c))} onCourse={() => onCourse(toChosen(c))} onInvite={() => onInvite(example ? "" : c.email)} />
  );

  return (
    <div className="space-y-3">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setSubmitted(term.trim()); }}>
        <Input aria-label="Find customer" placeholder="Email, name or order reference" value={term} onChange={(e) => setTerm(e.target.value)} className="max-w-md" />
        <Button type="submit" disabled={term.trim().length < 2}><Search className="h-4 w-4 mr-1" /> Search</Button>
      </form>
      {submitted && q.isLoading && <Skeleton className="h-24 w-full" />}
      {submitted && q.error instanceof CommerceNotConnectedError && (
        <div role="status" className="rounded-2xl border-2 border-dashed border-muted-foreground/30 bg-muted/30 p-4 text-sm">
          <p className="font-bold flex items-center gap-2"><PlugZap className="h-4 w-4" /> Not yet connected</p>
          <p className="text-muted-foreground">Customer search needs Backend Core. No results are shown rather than made-up customers.</p>
        </div>
      )}
      {q.data?.map((c) => card(c))}
      {q.data && q.data.length === 0 && <p className="text-sm text-muted-foreground">No customers match &quot;{submitted}&quot;.</p>}
      {!q.data && card(EXAMPLE_CUSTOMER, true)}
    </div>
  );
}

/* ---------------- Invitation center ---------------- */

export function InvitationCenter({ onInvite }: { onInvite: (email?: string) => void }) {
  const q = useQuery({ queryKey: ["commerce", "invitations"], queryFn: adminDistributionApi.listInvitations, retry: false });
  const tabs: Array<[string, (s: InvitationStatus) => boolean]> = [
    ["Needs Invitation", (s) => s === "not_sent"],
    ["Sent", (s) => s === "sent" || s === "delivered"],
    ["Claimed", (s) => s === "claimed"],
    ["Failed", (s) => s === "failed"],
    ["Expired", (s) => s === "expired"],
    ["All", () => true],
  ];
  return (
    <div className="space-y-3">
      <div className="rounded-2xl border-2 border-amber-500/40 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-semibold">Customer has paid, but needs to create an account before access can be delivered? Send them a secure invitation.</p>
        <Button onClick={() => onInvite()}><Send className="h-4 w-4 mr-1" /> Send Account Invitation</Button>
      </div>
      <Tabs defaultValue="Needs Invitation">
        <TabsList className="flex flex-wrap h-auto">
          {tabs.map(([t]) => <TabsTrigger key={t} value={t}>{t}</TabsTrigger>)}
        </TabsList>
        {tabs.map(([t, f]) => (
          <TabsContent key={t} value={t}>
            {q.isLoading ? (
              <Skeleton className="h-16 w-full" />
            ) : q.error instanceof CommerceNotConnectedError ? (
              <div role="status" className="rounded-2xl border-2 border-dashed border-muted-foreground/30 bg-muted/30 p-4 text-sm text-center">
                <p className="font-bold">Not yet connected</p>
                <p className="text-muted-foreground">Invitation tracking needs Backend Core.</p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border-2 border-muted bg-card">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs uppercase">
                    <tr><th className="text-start p-3">Customer</th><th className="text-start p-3">Order</th><th className="text-start p-3">Waiting</th><th className="text-start p-3">Sent</th><th className="text-start p-3">Status</th><th className="p-3" /></tr>
                  </thead>
                  <tbody>
                    {(q.data ?? []).filter((i) => f(i.status)).map((i) => (
                      <tr key={i.id} className="border-t border-muted">
                        <td className="p-3">{i.email}</td>
                        <td className="p-3">{i.relatedOrderReference ?? "—"}</td>
                        <td className="p-3">{i.servicesWaiting.join(", ") || "—"}</td>
                        <td className="p-3">{i.sentAt ? new Date(i.sentAt).toLocaleDateString() : "—"}</td>
                        <td className="p-3"><Pill t={inviteTone[i.status]}>{nice(i.status)}</Pill></td>
                        <td className="p-3"><Button size="sm" variant="outline" onClick={() => onInvite(i.email)}>{i.status === "not_sent" ? "Send Invitation" : "Resend"}</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

/* ---------------- Quick actions + overview cards ---------------- */

export type QuickActionKey = "payments" | "subscription" | "course" | "invite" | "find" | "problems" | "manual";

export function QuickActions({ onAction }: { onAction: (k: QuickActionKey) => void }) {
  const items: Array<[QuickActionKey, string, string, typeof Crown, boolean]> = [
    ["payments", "Review Payments", "Pending payment requests", CreditCard, false],
    ["subscription", "Activate Subscription", "Give a customer a plan", Crown, true],
    ["course", "Give Course Access", "Courses and workbooks", BookOpen, true],
    ["invite", "Send Customer Invitation", "Secure account link", Send, true],
    ["find", "Find Customer", "Search by email, name or order", UserSearch, false],
    ["problems", "Delivery Problems", "Failed or incomplete items", TriangleAlert, false],
    ["manual", "Give Service Manually", "Complimentary or correction", Gift, true],
  ];
  return (
    <section aria-labelledby="qa-title" className="space-y-2">
      <h2 id="qa-title" className="text-lg font-extrabold">Quick Actions</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {items.map(([k, title, sub, Icon, needsBackend]) => (
          <button
            key={k}
            type="button"
            onClick={() => onAction(k)}
            className="group text-left rounded-2xl border-2 border-muted bg-card p-4 min-h-[96px] hover:border-primary/50 hover:shadow-soft transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center gap-3">
              <span className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center"><Icon className="h-5 w-5" /></span>
              <span>
                <span className="block font-extrabold">{title}</span>
                <span className="block text-xs text-muted-foreground">{sub}</span>
              </span>
            </span>
            {needsBackend && <span className="block mt-2"><ConnectionRequired /></span>}
          </button>
        ))}
      </div>
    </section>
  );
}

export function OperationalCards() {
  const q = useQuery({ queryKey: ["commerce", "overview"], queryFn: adminCommerceApi.getOverview, retry: false });
  const d = q.data;
  const cards: Array<[string, number | undefined, string]> = [
    ["Payments awaiting review", d?.paymentsToVerify, tone.amber],
    ["Verified, awaiting approval", undefined, tone.amber],
    ["Approved, awaiting delivery", d?.approvedAwaitingDelivery, tone.blue],
    ["Failed deliveries", d?.fulfillmentErrors, tone.red],
    ["Active subscriptions", d?.activeSubscriptions, tone.green],
    ["Quota exhausted", d?.quotaExhausted, tone.amber],
    ["Expiring soon", d?.expiringSoon, tone.amber],
    ["Course access granted", d?.courseOrders, tone.green],
    ["Invitations awaiting claim", undefined, tone.blue],
    ["Failed notifications", d?.failedNotifications, tone.red],
  ];
  const notConnected = q.error instanceof CommerceNotConnectedError;
  return (
    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3" data-testid="operational-cards">
      {cards.map(([k, v, t]) => (
        <div key={k} className="rounded-2xl border-2 border-muted bg-card p-3 space-y-1">
          <p className="text-xs text-muted-foreground font-semibold">{k}</p>
          {q.isLoading ? (
            <Skeleton className="h-7 w-12" />
          ) : v != null ? (
            <p className="text-2xl font-extrabold"><Pill t={t}>{v}</Pill></p>
          ) : (
            <p className="text-xs font-bold text-muted-foreground flex items-center gap-1"><PlugZap className="h-3 w-3" /> {notConnected || !d ? "Not yet connected" : "Not reported"}</p>
          )}
        </div>
      ))}
    </div>
  );
}

