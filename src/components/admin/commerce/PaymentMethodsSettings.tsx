/**
 * Payment Methods & Settings (V1). Frontend only.
 * Values are local drafts; Save/Enable/Disable/Reorder/Test go through
 * `paymentSettingsApi`, which reports "not connected" until Backend Core exists.
 * No gateway secrets are requested or stored in the browser.
 */
import { Fragment, useState } from "react";
import { ArrowDown, ArrowUp, Building2, Copy, CreditCard, Eye, Landmark, PlugZap, Settings2, TriangleAlert, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  METHOD_TEMPLATES, accountsForCheckout, bankFieldsFor, paymentSettingsApi,
  type BankAccountConfig, type PayCurrency, type PaymentMethodConfig,
} from "@/api/paymentSettings.api";
import { useHonestAction, ConnectionRequired } from "./ServiceDistribution";

const ALL_CCY: PayCurrency[] = ["USD", "EUR", "EGP", "GBP"];

function HonestNotice({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div role="status" data-testid="backend-required" className="rounded-xl border-2 border-dashed border-muted-foreground/30 bg-muted/40 p-3 text-sm flex gap-2">
      <PlugZap className="h-4 w-4 shrink-0 mt-0.5 text-muted-foreground" />
      <span>{text} Nothing was changed.</span>
    </div>
  );
}

const icon = (m: PaymentMethodConfig) =>
  m.type === "paymob" ? Wallet : m.type === "paddle" ? CreditCard : m.type === "wire_swift" ? Landmark : Building2;

const statusLabel = (s: string) => (s === "unknown" ? "Not reported by backend" : s.replace(/_/g, " "));

function emptyAccount(m: PaymentMethodConfig): BankAccountConfig {
  return {
    id: `draft-${Date.now()}`, displayName: "", beneficiaryName: "", bankName: "", bankCountry: "",
    accountOrIban: "", currencies: [...m.currencies], countries: [...m.countries], instructions: "",
    processingTime: "", referenceRequired: true, proofRequired: true, enabled: true,
  };
}

/* ---------------- Configure dialog ---------------- */

function ConfigureDialog({ method, onClose, onDraft }: { method: PaymentMethodConfig | null; onClose: () => void; onDraft: (m: PaymentMethodConfig) => void }) {
  const [draft, setDraft] = useState<PaymentMethodConfig | null>(method);
  const [confirmLive, setConfirmLive] = useState(false);
  const save = useHonestAction();
  if (method && draft?.id !== method.id) setDraft(method);
  if (!method || !draft) return null;
  const f = bankFieldsFor(draft.type);
  const setAcc = (i: number, patch: Partial<BankAccountConfig>) =>
    setDraft({ ...draft, accounts: (draft.accounts ?? []).map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  const doSave = () => { onDraft(draft); save.run(() => paymentSettingsApi.update(draft), "Payment method saved"); };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Configure {draft.name}</DialogTitle>
          <DialogDescription>
            {draft.kind === "gateway"
              ? "Only safe display settings are edited here. API keys and webhook secrets are never entered in the browser — they are set on the server."
              : "Enter the real receiving account. Najmah never creates bank accounts; the unique order reference is issued by Backend Core."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div><Label htmlFor="pm-name">Display name</Label>
            <Input id="pm-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></div>
          <div>
            <Label>Supported currencies</Label>
            <div className="flex flex-wrap gap-2 mt-1">
              {ALL_CCY.map((c) => (
                <button key={c} type="button" aria-pressed={draft.currencies.includes(c)}
                  onClick={() => setDraft({ ...draft, currencies: draft.currencies.includes(c) ? draft.currencies.filter((x) => x !== c) : [...draft.currencies, c] })}
                  className={`px-3 py-1 rounded-full border text-xs font-bold ${draft.currencies.includes(c) ? "bg-primary text-primary-foreground border-primary" : "border-muted"}`}>{c}</button>
              ))}
            </div>
          </div>
          <div><Label htmlFor="pm-countries">Countries (comma-separated codes, empty = all)</Label>
            <Input id="pm-countries" value={draft.countries.join(",")} onChange={(e) => setDraft({ ...draft, countries: e.target.value.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean) })} /></div>
          <div><Label htmlFor="pm-instr">Customer instructions</Label>
            <Textarea id="pm-instr" value={draft.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} /></div>

          {draft.kind === "manual" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-extrabold">Receiving bank accounts</h4>
                <Button size="sm" variant="outline" onClick={() => setDraft({ ...draft, accounts: [...(draft.accounts ?? []), emptyAccount(draft)] })}>Add account</Button>
              </div>
              {(draft.accounts ?? []).length === 0 && <p className="text-sm text-muted-foreground">No accounts yet.</p>}
              {(draft.accounts ?? []).map((a, i) => (
                <fieldset key={a.id} className="rounded-xl border p-3 grid sm:grid-cols-2 gap-2" data-testid="bank-account-form">
                  <Input aria-label="Account display name" placeholder="Display name" value={a.displayName} onChange={(e) => setAcc(i, { displayName: e.target.value })} />
                  <Input aria-label="Beneficiary name" placeholder="Beneficiary name" value={a.beneficiaryName} onChange={(e) => setAcc(i, { beneficiaryName: e.target.value })} />
                  <Input aria-label="Bank name" placeholder="Bank name" value={a.bankName} onChange={(e) => setAcc(i, { bankName: e.target.value })} />
                  <Input aria-label="Bank country" placeholder="Bank country" value={a.bankCountry} onChange={(e) => setAcc(i, { bankCountry: e.target.value })} />
                  <Input aria-label="Account number or IBAN" placeholder="Account number / IBAN" value={a.accountOrIban} onChange={(e) => setAcc(i, { accountOrIban: e.target.value })} />
                  {f.routing && <Input aria-label="Routing / ABA number" placeholder="Routing / ABA" value={a.routingAba ?? ""} onChange={(e) => setAcc(i, { routingAba: e.target.value })} />}
                  {f.swift && <Input aria-label="SWIFT / BIC" placeholder="SWIFT / BIC" value={a.swiftBic ?? ""} onChange={(e) => setAcc(i, { swiftBic: e.target.value })} />}
                  <Input aria-label="Account currencies" placeholder="Currencies e.g. USD,EUR" value={a.currencies.join(",")} onChange={(e) => setAcc(i, { currencies: e.target.value.split(",").map((s) => s.trim().toUpperCase()).filter((s): s is PayCurrency => (ALL_CCY as string[]).includes(s)) })} />
                  <Input aria-label="Processing time" placeholder="Expected processing time" value={a.processingTime} onChange={(e) => setAcc(i, { processingTime: e.target.value })} />
                  <label className="flex items-center gap-2 text-sm"><Switch checked={a.referenceRequired} onCheckedChange={(v) => setAcc(i, { referenceRequired: v })} aria-label="Reference required" /> Reference required</label>
                  <label className="flex items-center gap-2 text-sm"><Switch checked={a.proofRequired} onCheckedChange={(v) => setAcc(i, { proofRequired: v })} aria-label="Payment proof required" /> Payment proof required</label>
                  <label className="flex items-center gap-2 text-sm"><Switch checked={a.enabled} onCheckedChange={(v) => setAcc(i, { enabled: v })} aria-label="Account enabled" /> Enabled</label>
                </fieldset>
              ))}
              {draft.type === "ach" && <p className="text-xs text-muted-foreground">ACH is a delayed-settlement transfer. It is never treated as paid when initiated — only after funds settle and you confirm.</p>}
            </div>
          )}

          <p className="text-xs text-amber-700 dark:text-amber-300 flex gap-1"><TriangleAlert className="h-3.5 w-3.5 mt-0.5" /> Existing payments keep the account details they were issued with. Edits apply to new checkouts only.</p>
          <HonestNotice text={save.notice} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>Close</Button>
            <Button disabled={save.busy} onClick={() => (draft.enabled ? setConfirmLive(true) : doSave())}>Save Changes</Button>
          </div>
        </div>

        <AlertDialog open={confirmLive} onOpenChange={setConfirmLive}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Change live payment instructions?</AlertDialogTitle>
              <AlertDialogDescription>This method is enabled. New customers will see the updated details. Existing orders are not moved to the new account.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={doSave}>Yes, save</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Customer preview ---------------- */

export function CustomerInstructionsPreview({ method, currency, country, amount }: { method: PaymentMethodConfig; currency: PayCurrency; country: string; amount: number }) {
  const supported = method.enabled && method.currencies.includes(currency) && (method.countries.length === 0 || method.countries.includes(country));
  if (!supported) return <p className="text-sm text-muted-foreground" data-testid="method-hidden">This method is not offered for {currency} / {country}.</p>;
  if (method.kind === "gateway") {
    return (
      <div className="space-y-2 text-sm">
        <p>{method.instructions || `Pay securely with ${method.name}.`}</p>
        <p className="rounded-lg bg-muted p-2">Checkout link: <ConnectionRequired text="Issued by Backend Core — not yet connected" /></p>
        <p className="text-xs text-muted-foreground">A successful redirect is not proof of payment. Status is confirmed by the server.</p>
      </div>
    );
  }
  const accts = accountsForCheckout(method, currency, country);
  return (
    <div className="space-y-3 text-sm">
      <p className="font-bold">Amount: {amount} {currency}</p>
      <p>Order reference: <ConnectionRequired text="Issued by Backend Core" /></p>
      {accts.length === 0 && <p className="text-muted-foreground">No enabled receiving account for {currency}.</p>}
      {accts.map((a) => (
        <div key={a.id} className="rounded-xl border p-3 space-y-1" data-testid="preview-account">
          {[["Beneficiary", a.beneficiaryName], ["Bank", a.bankName], ["Account / IBAN", a.accountOrIban], ["Routing / ABA", a.routingAba], ["SWIFT / BIC", a.swiftBic]]
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k} className="flex justify-between gap-2">
                <span className="text-muted-foreground">{k}</span>
                <span className="font-mono flex items-center gap-1">{v}
                  <button type="button" aria-label={`Copy ${k}`} onClick={() => navigator.clipboard?.writeText(String(v))}><Copy className="h-3 w-3" /></button>
                </span>
              </div>
            ))}
          {a.processingTime && <p className="text-xs text-muted-foreground">{a.processingTime}</p>}
          {a.referenceRequired && <p className="text-xs">Include your order reference in the transfer note.</p>}
          {a.proofRequired && <p className="text-xs">You'll be asked to upload a payment receipt.</p>}
        </div>
      ))}
      <p className="text-xs text-muted-foreground">After submitting, your payment shows as "Payment Under Review" until our team confirms the funds.</p>
    </div>
  );
}

function PreviewDialog({ method, onClose }: { method: PaymentMethodConfig | null; onClose: () => void }) {
  const [currency, setCurrency] = useState<PayCurrency>("USD");
  const [country, setCountry] = useState("US");
  if (!method) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Customer preview — {method.name}</DialogTitle>
          <DialogDescription>Sample amount only. Real amounts and references come from Backend Core.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <select aria-label="Preview currency" className="border rounded-md px-2 py-1 bg-background" value={currency} onChange={(e) => setCurrency(e.target.value as PayCurrency)}>
            {ALL_CCY.map((c) => <option key={c}>{c}</option>)}
          </select>
          <Input aria-label="Preview country" className="w-24" value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} />
        </div>
        <CustomerInstructionsPreview method={method} currency={currency} country={country} amount={9} />
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Operational views ---------------- */

const OPS = [
  "Enabled payment methods", "Payments awaiting review", "Bank transfers awaiting confirmation",
  "ACH transfers awaiting settlement", "Provider-verified awaiting approval", "Payment discrepancies",
  "Rejected or failed payments", "Approved orders awaiting delivery", "Refunds / reversals",
];

function PaymentOps() {
  return (
    <section className="space-y-3">
      <h3 className="font-extrabold">Payment operations</h3>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Filter method" className="border rounded-md px-2 py-1 bg-background text-sm"><option>All methods</option>{METHOD_TEMPLATES.map((m) => <option key={m.id}>{m.name}</option>)}</select>
        <select aria-label="Filter status" className="border rounded-md px-2 py-1 bg-background text-sm"><option>All statuses</option><option>Under review</option><option>Verified</option><option>Rejected</option></select>
        <select aria-label="Filter currency" className="border rounded-md px-2 py-1 bg-background text-sm"><option>All currencies</option>{ALL_CCY.map((c) => <option key={c}>{c}</option>)}</select>
        <Input type="date" aria-label="Filter date" className="w-40" />
        <Input aria-label="Filter order reference" placeholder="Order reference" className="w-40" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {OPS.map((o) => (
          <div key={o} className="rounded-xl border p-3" data-testid="ops-card">
            <div className="text-sm font-bold">{o}</div>
            <div className="text-xs text-muted-foreground mt-1">Not yet connected</div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------------- Main ---------------- */

export default function PaymentMethodsSettings() {
  const [methods, setMethods] = useState<PaymentMethodConfig[]>(METHOD_TEMPLATES);
  const [configuring, setConfiguring] = useState<PaymentMethodConfig | null>(null);
  const [previewing, setPreviewing] = useState<PaymentMethodConfig | null>(null);
  const [disableTarget, setDisableTarget] = useState<PaymentMethodConfig | null>(null);
  const action = useHonestAction();

  const replace = (m: PaymentMethodConfig) => setMethods((all) => all.map((x) => (x.id === m.id ? m : x)));
  const toggle = (m: PaymentMethodConfig, enable: boolean) => {
    replace({ ...m, enabled: enable });
    action.run(() => paymentSettingsApi.toggle(m.id, enable), enable ? "Method enabled" : "Method disabled");
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...methods];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    setMethods(next);
    action.run(() => paymentSettingsApi.reorder(next.map((x) => x.id)), "Order saved");
  };

  return (
    <div className="space-y-5" data-testid="payment-methods-settings">
      <header>
        <h2 className="text-xl font-extrabold flex items-center gap-2"><Settings2 className="h-5 w-5 text-primary" /> Payment Methods &amp; Settings</h2>
        <p className="text-sm text-muted-foreground">Card values below are local drafts. Status comes from Backend Core only — nothing here is live until it's connected.</p>
      </header>
      <HonestNotice text={action.notice} />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {methods.map((m, i) => {
          const Icon = icon(m);
          return (
            <article key={m.id} data-testid={`method-card-${m.id}`} className="rounded-2xl border-2 border-muted p-4 space-y-3 bg-card">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon className="h-6 w-6 text-primary" />
                  <div>
                    <h3 className="font-extrabold">{m.name}</h3>
                    <div className="flex flex-wrap gap-1 mt-1">
                      <Badge variant="outline">{m.kind === "manual" ? "Manual payment" : "Payment gateway"}</Badge>
                      <Badge variant={m.enabled ? "default" : "secondary"}>{m.enabled ? "Enabled" : "Disabled"}</Badge>
                      {m.mode && <Badge variant="outline">{m.mode === "live" ? "Live" : "Test"} mode</Badge>}
                    </div>
                  </div>
                </div>
                <div className="flex flex-col">
                  <Button size="icon" variant="ghost" aria-label={`Move ${m.name} up`} onClick={() => move(i, -1)}><ArrowUp className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`Move ${m.name} down`} onClick={() => move(i, 1)}><ArrowDown className="h-4 w-4" /></Button>
                </div>
              </div>
              <dl className="text-xs grid grid-cols-2 gap-1">
                <dt className="text-muted-foreground">Currencies</dt><dd>{m.currencies.join(", ") || "—"}</dd>
                <dt className="text-muted-foreground">Countries</dt><dd>{m.countries.join(", ") || "All"}</dd>
                <dt className="text-muted-foreground">Connection</dt><dd data-testid="connection-status">{statusLabel(m.connection)}</dd>
                {m.webhook && (<><dt className="text-muted-foreground">Webhook</dt><dd>{statusLabel(m.webhook)}</dd></>)}
                <dt className="text-muted-foreground">Last check</dt><dd>{m.lastCheckAt ?? "Not reported"}</dd>
                {m.gatewayFeatures?.map((g) => (<Fragment key={g.label}><dt className="text-muted-foreground">{g.label}</dt><dd>{g.available === null ? "Not reported" : g.available ? "Available" : "Unavailable"}</dd></Fragment>))}
              </dl>
              {m.type === "future_gateway" ? (
                <ConnectionRequired text="Not supported yet — requires a new backend integration" />
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setConfiguring(m)}>Configure</Button>
                  <Button size="sm" variant="outline" disabled={action.busy} onClick={() => (m.enabled ? setDisableTarget(m) : toggle(m, true))}>{m.enabled ? "Disable" : "Enable"}</Button>
                  <Button size="sm" variant="outline" onClick={() => setPreviewing(m)}><Eye className="h-3.5 w-3.5 me-1" />Preview Customer Instructions</Button>
                  {m.kind === "gateway" && (m.testEndpointAvailable
                    ? <Button size="sm" onClick={() => action.run(() => paymentSettingsApi.testConnection(m.id), "Connection OK")}>Test Connection</Button>
                    : <ConnectionRequired text="Backend Connection Required" />)}
                </div>
              )}
            </article>
          );
        })}
      </div>

      <PaymentOps />

      <ConfigureDialog method={configuring} onClose={() => setConfiguring(null)} onDraft={replace} />
      <PreviewDialog method={previewing} onClose={() => setPreviewing(null)} />
      <AlertDialog open={!!disableTarget} onOpenChange={(o) => !o && setDisableTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable {disableTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>New checkouts won't offer this method. Existing payments and orders are kept unchanged.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (disableTarget) toggle(disableTarget, false); setDisableTarget(null); }}>Disable</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
