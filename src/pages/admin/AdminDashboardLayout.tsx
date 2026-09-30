import { useEffect } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  LayoutDashboard,
  BookOpen,
  Video,
  FileText,
  Languages,
  Settings,
  Loader2,
  ArrowLeft,
  LogOut,
  Sparkles,
  CreditCard,
  Wallet,
  ShoppingBag,
  Package,
  PackageCheck,
  Webhook,
  Crown,
  Bot,
  Activity,
  Volume2,
  Inbox,
  Receipt,
  ToggleRight,
  Gauge,
  FileType2,
  ShieldCheck,
  ScrollText,
  Download,
  Wrench,
  Brain,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/hooks/useAuth";
import { useTheme } from "@/hooks/useTheme";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import ThemeToggle from "@/components/ThemeToggle";
import { useAdminSession, adminSignOut } from "@/hooks/useAdminSession";

const navItems: Array<{
  titleKey: string;
  url: string;
  icon: typeof LayoutDashboard;
  gradient: string;
  labelFallback: string;
  permission?: string;
}> = [
  { titleKey: "admin_dashboard.nav.dashboard", url: "/admin/dashboard", icon: LayoutDashboard, gradient: "from-primary to-primary-glow", labelFallback: "Dashboard" },
  { titleKey: "admin_dashboard.nav.stories", url: "/admin/dashboard/stories", icon: BookOpen, gradient: "from-kids-pink to-kids-purple", labelFallback: "Stories", permission: "manage_stories" },
  { titleKey: "admin_dashboard.nav.story_engine", url: "/admin/dashboard/story-engine", icon: Sparkles, gradient: "from-fuchsia-500 to-violet-500", labelFallback: "Story Engine", permission: "manage_stories" },
  { titleKey: "admin_dashboard.nav.ai_models", url: "/admin/dashboard/ai-models", icon: Bot, gradient: "from-violet-500 to-indigo-500", labelFallback: "AI Models", permission: "manage_ai_settings" },
  { titleKey: "admin_dashboard.nav.illustration_analytics", url: "/admin/dashboard/illustration-analytics", icon: Activity, gradient: "from-sky-500 to-cyan-500", labelFallback: "Illustration Analytics", permission: "view_analytics" },
  { titleKey: "admin_dashboard.nav.illustration_diagnostics", url: "/admin/dashboard/illustration-diagnostics", icon: Wrench, gradient: "from-amber-500 to-red-500", labelFallback: "Illustration Diagnostics", permission: "admin_only" },
  { titleKey: "admin_dashboard.nav.ai_usage", url: "/admin/dashboard/ai-usage", icon: Activity, gradient: "from-emerald-500 to-teal-500", labelFallback: "AI Usage", permission: "view_analytics" },
  { titleKey: "admin_dashboard.nav.audio", url: "/admin/dashboard/audio", icon: Volume2, gradient: "from-pink-500 to-rose-500", labelFallback: "Audio & Narration", permission: "generate_audio" },
  { titleKey: "admin_dashboard.nav.videos", url: "/admin/dashboard/videos", icon: Video, gradient: "from-kids-blue to-accent", labelFallback: "Videos", permission: "manage_videos" },
  { titleKey: "admin_dashboard.nav.blog", url: "/admin/dashboard/blog", icon: FileText, gradient: "from-kids-purple to-kids-pink", labelFallback: "Blog", permission: "manage_blog" },
  { titleKey: "admin_dashboard.nav.products", url: "/admin/dashboard/products", icon: ShoppingBag, gradient: "from-amber-400 to-orange-500", labelFallback: "Products", permission: "manage_products" },
  { titleKey: "admin_dashboard.nav.commerce", url: "/admin/dashboard/commerce", icon: PackageCheck, gradient: "from-emerald-500 to-sky-500", labelFallback: "Commerce & Fulfillment", permission: "admin_only" },
  { titleKey: "admin_dashboard.nav.payment_methods", url: "/admin/dashboard/commerce?tab=payment-methods", icon: Wallet, gradient: "from-amber-500 to-emerald-500", labelFallback: "Payment Methods", permission: "admin_only" },
  { titleKey: "admin_dashboard.nav.orders", url: "/admin/dashboard/orders", icon: Package, gradient: "from-rose-500 to-orange-500", labelFallback: "Orders", permission: "manage_orders" },
  { titleKey: "admin_dashboard.nav.payments", url: "/admin/dashboard/payments", icon: CreditCard, gradient: "from-emerald-500 to-teal-500", labelFallback: "Payments", permission: "manage_payments" },
  { titleKey: "admin_dashboard.nav.subscriptions", url: "/admin/dashboard/subscriptions", icon: Activity, gradient: "from-teal-500 to-cyan-500", labelFallback: "Subscriptions Status", permission: "manage_payments" },
  { titleKey: "admin_dashboard.nav.webhook_logs", url: "/admin/dashboard/webhook-logs", icon: Webhook, gradient: "from-indigo-500 to-violet-500", labelFallback: "Webhook Logs", permission: "view_audit_logs" },
  { titleKey: "admin_dashboard.nav.payment_logs", url: "/admin/dashboard/payment-logs", icon: Receipt, gradient: "from-emerald-500 to-green-600", labelFallback: "Payment Logs", permission: "manage_payments" },
  { titleKey: "admin_dashboard.nav.contact_inbox", url: "/admin/dashboard/contact-inbox", icon: Inbox, gradient: "from-rose-500 to-pink-500", labelFallback: "Contact Inbox", permission: "manage_settings" },
  { titleKey: "admin_dashboard.nav.payment_settings", url: "/admin/dashboard/payment-settings", icon: Wallet, gradient: "from-amber-500 to-orange-500", labelFallback: "Payment Settings", permission: "manage_payments" },
  { titleKey: "admin_dashboard.nav.plans", url: "/admin/dashboard/plans", icon: Crown, gradient: "from-fuchsia-500 to-pink-500", labelFallback: "Subscription Plans", permission: "manage_payments" },
  { titleKey: "admin_dashboard.nav.languages", url: "/admin/dashboard/languages", icon: Languages, gradient: "from-kids-green to-kids-blue", labelFallback: "Languages", permission: "manage_settings" },
  { titleKey: "admin_dashboard.nav.settings", url: "/admin/dashboard/settings", icon: Settings, gradient: "from-kids-orange to-kids-yellow", labelFallback: "Settings", permission: "manage_settings" },
  { titleKey: "admin_dashboard.nav.ai_agents", url: "/admin/dashboard/ai/agents", icon: Bot, gradient: "from-violet-500 to-fuchsia-500", labelFallback: "AI Agents", permission: "manage_agents" },
  { titleKey: "admin_dashboard.nav.ai_prompts", url: "/admin/dashboard/ai/prompts", icon: FileText, gradient: "from-fuchsia-500 to-pink-500", labelFallback: "Prompts", permission: "manage_prompts" },
  { titleKey: "admin_dashboard.nav.ai_features", url: "/admin/dashboard/ai/features", icon: ToggleRight, gradient: "from-emerald-500 to-cyan-500", labelFallback: "Feature Toggles", permission: "manage_feature_toggles" },
  { titleKey: "admin_dashboard.nav.ai_limits", url: "/admin/dashboard/ai/limits", icon: Gauge, gradient: "from-amber-500 to-orange-500", labelFallback: "Usage Limits", permission: "manage_usage_limits" },
  { titleKey: "admin_dashboard.nav.ai_analytics", url: "/admin/dashboard/ai/analytics", icon: Activity, gradient: "from-sky-500 to-indigo-500", labelFallback: "AI Analytics", permission: "view_analytics" },
  { titleKey: "admin_dashboard.nav.ai_learning", url: "/admin/dashboard/ai/learning-center", icon: Brain, gradient: "from-violet-500 to-sky-500", labelFallback: "AI Learning Center", permission: "admin_only" },
  { titleKey: "admin_dashboard.nav.ai_pdf", url: "/admin/dashboard/ai/pdf-templates", icon: FileType2, gradient: "from-rose-500 to-red-500", labelFallback: "PDF Templates", permission: "manage_pdf_templates" },
  { titleKey: "admin_dashboard.nav.ai_voices", url: "/admin/dashboard/ai/voices", icon: Volume2, gradient: "from-pink-500 to-rose-500", labelFallback: "Voice Profiles", permission: "manage_voices" },
  { titleKey: "admin_dashboard.nav.ai_rbac", url: "/admin/dashboard/ai/rbac", icon: ShieldCheck, gradient: "from-teal-500 to-emerald-500", labelFallback: "RBAC", permission: "manage_rbac" },
  { titleKey: "admin_dashboard.nav.ai_audit", url: "/admin/dashboard/ai/audit", icon: ScrollText, gradient: "from-slate-500 to-zinc-600", labelFallback: "Audit Logs", permission: "view_audit_logs" },
  { titleKey: "admin_dashboard.nav.downloads", url: "/admin/dashboard/downloads", icon: Download, gradient: "from-blue-500 to-indigo-500", labelFallback: "Downloads" },
  { titleKey: "admin_dashboard.nav.n8n", url: "/admin/dashboard/integrations/n8n", icon: Webhook, gradient: "from-fuchsia-500 to-purple-600", labelFallback: "n8n Integration" },
];

const AdminSidebar = () => {
  const { t } = useTranslation();
  const { state } = useSidebar();
  const location = useLocation();
  const { hasPermission, isAdmin } = useAuth();
  const collapsed = state === "collapsed";
  const labelFor = (item: { titleKey: string; labelFallback?: string }) => {
    return t(item.titleKey, item.labelFallback ?? "");
  };
  const visibleItems = navItems.filter(
    (i) => isAdmin || !i.permission || hasPermission(i.permission)
  );


  return (
    <Sidebar collapsible="icon" className="border-r-2 border-kids-softPurple/60 dark:border-primary/20">
      <SidebarContent className="bg-gradient-to-b from-white/95 to-kids-softPurple/40 dark:from-card/95 dark:to-background/80 backdrop-blur">
        <div className="flex items-center gap-2 px-4 pt-5 pb-3">
          <div className="h-10 w-10 rounded-2xl bg-magic flex items-center justify-center text-primary-foreground font-bold shadow-glow animate-pop">
            <Sparkles className="h-5 w-5" />
          </div>
          {!collapsed && (
            <span className="font-bold bg-magic bg-clip-text text-transparent text-lg">
              {t("admin_dashboard.brand")}
            </span>
          )}
        </div>
        <SidebarGroup>
          <SidebarGroupLabel className="font-bold text-muted-foreground/80">
            {t("admin_dashboard.nav.section")}
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu className="gap-1.5">
              {visibleItems.map((item) => {
                const [itemPath, itemQuery] = item.url.split("?");
                const onPaymentMethods = new URLSearchParams(location.search).get("tab") === "payment-methods";
                const active = itemQuery
                  ? location.pathname === itemPath && location.search.includes(itemQuery)
                  : (location.pathname === itemPath ||
                      (itemPath !== "/admin/dashboard" && location.pathname.startsWith(itemPath))) &&
                    !(itemPath === "/admin/dashboard/commerce" && onPaymentMethods);
                return (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton
                      asChild
                      isActive={active}
                      tooltip={labelFor(item)}
                      className={`rounded-xl transition-all duration-300 ${
                        active
                          ? `bg-gradient-to-r ${item.gradient} text-white shadow-soft hover:opacity-90`
                          : "hover:bg-kids-softPurple/40 dark:hover:bg-primary/10 hover:translate-x-1"
                      }`}
                    >
                      <NavLink to={item.url} end={item.url === "/admin/dashboard"}>
                        <item.icon className={`h-4 w-4 ${active ? "animate-bounce-gentle" : ""}`} />
                        {!collapsed && <span className="font-semibold">{labelFor(item)}</span>}
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
};

export default function AdminDashboardLayout() {
  const { t } = useTranslation();
  const { isStaff, isAdmin, isEditor, loading, session } = useAuth();
  const { theme } = useTheme();
  const navigate = useNavigate();

  // Enforce session timeout + remember-me + idle auto-logout for admin.
  useAdminSession();

  useEffect(() => {
    if (!loading && !session) {
      navigate("/admin/auth", { replace: true });
    }
  }, [loading, session, navigate]);

  if (loading) {
    return (
      <div className="min-h-svh flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (!isStaff) {
    return (
      <div className="min-h-svh flex items-center justify-center px-4">
        <div className="max-w-md text-center space-y-4">
          <h1 className="text-2xl font-bold">{t("admin_dashboard.no_access_title")}</h1>
          <p className="text-muted-foreground">{t("admin_dashboard.no_access_desc")}</p>
          <Button onClick={() => navigate("/admin")}>
            {t("admin_dashboard.go_to_admin")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <SidebarProvider>
      <div
        dir="ltr"
        className={`min-h-svh flex w-full font-comic relative overflow-hidden transition-colors duration-500 ${
          theme === "dark"
            ? "bg-gradient-to-br from-[hsl(240,60%,6%)] via-[hsl(260,55%,10%)] to-[hsl(220,60%,8%)]"
            : "bg-gradient-to-br from-kids-softPurple/40 via-background to-kids-softBlue/30"
        }`}
      >
        {theme === "dark" && <div className="starry-sky fixed inset-0 -z-10" />}
        <AdminSidebar />
        <div dir="ltr" className="flex-1 flex flex-col min-w-0 relative z-10">
          <header className="h-16 border-b-2 border-kids-softPurple/40 dark:border-primary/20 bg-white/80 dark:bg-card/70 backdrop-blur flex items-center gap-3 px-4 sticky top-0 z-20 shadow-soft">
            <SidebarTrigger className="hover:bg-kids-softPurple/50 dark:hover:bg-primary/10 rounded-full" />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate("/")}
              className="gap-2 rounded-full"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">{t("admin_dashboard.back_to_site")}</span>
            </Button>
            <div className="flex-1" />
            <Badge
              variant={isAdmin ? "default" : "secondary"}
              className={`rounded-full px-3 py-1 ${
                isAdmin
                  ? "bg-magic text-primary-foreground border-0 shadow-soft"
                  : ""
              }`}
            >
              {isAdmin
                ? t("admin_dashboard.role.admin")
                : t("admin_dashboard.role.editor")}
            </Badge>
            <ThemeToggle />
            <LanguageSwitcher />
            <Button
              variant="outline"
              size="sm"
              onClick={() => adminSignOut(navigate)}
              className="gap-2 rounded-full border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">{t("nav.sign_out", "Sign out")}</span>
            </Button>
          </header>
          <main className="flex-1 p-4 md:p-6 lg:p-8 overflow-x-hidden overflow-y-auto animate-fade-in">
            <Outlet context={{ isAdmin, isEditor }} />
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
