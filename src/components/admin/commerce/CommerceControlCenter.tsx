import { Link } from "react-router-dom";
import { Wallet, ShieldCheck, Crown, GraduationCap, Send, Users, ArrowRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

const BASE = "/admin/dashboard/commerce";

export const COMMERCE_QUICK_ACTIONS = [
  { key: "payment-methods", title: "Manage Payment Methods", desc: "Configure bank transfers, ACH, Paymob, Paddle, currencies and payment instructions.", icon: Wallet, to: `${BASE}?tab=payment-methods` },
  { key: "verify", title: "Verify Payments", desc: "Review customer payment evidence, confirm payments and approve orders.", icon: ShieldCheck, to: `${BASE}?tab=payments` },
  { key: "subscription", title: "Activate Subscription", desc: "Find a customer, choose the purchased plan, review payment and activate it.", icon: Crown, to: `${BASE}?action=activate-subscription` },
  { key: "course", title: "Give Course Access", desc: "Grant a customer access to a purchased course or workbook.", icon: GraduationCap, to: `${BASE}?action=give-course` },
  { key: "invite", title: "Send Invitation", desc: "Invite a customer to create or claim their Najmah account.", icon: Send, to: `${BASE}?action=invite-customer` },
  { key: "customers", title: "Find Customer", desc: "Search customers and review subscriptions, courses, invitations and history.", icon: Users, to: `${BASE}?tab=customers` },
] as const;

const STATUS_CARDS = [
  { label: "Payments awaiting verification", to: `${BASE}?tab=payments` },
  { label: "Verified payments awaiting approval", to: `${BASE}?tab=payments` },
  { label: "Approved orders awaiting delivery", to: `${BASE}?tab=orders` },
  { label: "Failed service deliveries", to: `${BASE}?tab=orders` },
  { label: "Active subscriptions", to: `${BASE}?tab=subscriptions` },
  { label: "Invitations awaiting claim", to: `${BASE}?tab=invitations` },
];

/** Dashboard home section: quick links into the existing Commerce page. No data is fabricated. */
export default function CommerceControlCenter() {
  return (
    <section aria-labelledby="commerce-center-title" className="space-y-4">
      <div>
        <h2 id="commerce-center-title" className="text-2xl font-bold">Commerce &amp; Service Distribution</h2>
        <p className="text-muted-foreground text-sm">
          Manage customer payments, activate subscriptions, distribute courses, and send invitations.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {COMMERCE_QUICK_ACTIONS.map((a) => (
          <Link
            key={a.key}
            to={a.to}
            className="group rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Card className="h-full border-2 border-kids-softPurple/40 dark:border-primary/20 transition-all group-hover:shadow-glow group-hover:-translate-y-0.5">
              <CardContent className="p-5 space-y-2">
                <div className="h-11 w-11 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                  <a.icon className="h-5 w-5" aria-hidden />
                </div>
                <p className="font-bold text-lg flex items-center gap-1">
                  {a.title}
                  <ArrowRight className="h-4 w-4 opacity-0 group-hover:opacity-100 transition-opacity" aria-hidden />
                </p>
                <p className="text-sm text-muted-foreground">{a.desc}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
        {STATUS_CARDS.map((s) => (
          <Link key={s.label} to={s.to} className="rounded-xl border bg-card p-3 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <p className="text-xs font-semibold">{s.label}</p>
            <p className="text-xs text-muted-foreground mt-1">Not yet connected</p>
          </Link>
        ))}
      </div>
    </section>
  );
}
