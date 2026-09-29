import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  Brain, PlugZap, ClipboardCheck, CheckCircle2, Flag, Database, Cpu, ArrowRight, Clock, Loader2,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  aiLearningApi, isConnected, type CorrectionCategory, type ReviewCriterion,
} from "@/api/aiLearning.api";

const NotConnected = ({ endpoint }: { endpoint?: string }) => {
  const { t } = useTranslation();
  return (
    <div className="rounded-2xl border-2 border-dashed border-muted p-6 text-center space-y-2">
      <PlugZap className="h-6 w-6 mx-auto text-muted-foreground" />
      <p className="font-semibold">{t("ai_learning.not_connected", "Not connected yet")}</p>
      <p className="text-xs text-muted-foreground">
        {t("ai_learning.not_connected_desc", "The backend endpoint for this data is not available yet. No data is shown.")}
      </p>
      {endpoint && <code className="text-xs bg-muted/50 px-2 py-0.5 rounded">{endpoint}</code>}
    </div>
  );
};

const Overview = () => {
  const { t } = useTranslation();
  const connected = isConnected("overview");
  const { data, isLoading, isError } = useQuery({
    queryKey: ["ai-learning", "overview"],
    queryFn: aiLearningApi.getOverview,
    enabled: connected,
  });
  const metrics = [
    { key: "pendingReviews", label: t("ai_learning.pending", "Pending illustration reviews"), icon: Clock },
    { key: "reviewedIllustrations", label: t("ai_learning.reviewed", "Reviewed illustrations"), icon: ClipboardCheck },
    { key: "approvedCorrections", label: t("ai_learning.approved_corrections", "Approved corrections"), icon: CheckCircle2 },
    { key: "trainingReadyExamples", label: t("ai_learning.training_ready", "Training-ready examples"), icon: Database },
    { key: "engineVersion", label: t("ai_learning.engine_version", "Current engine version"), icon: Cpu },
  ] as const;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
      {metrics.map((m) => {
        const value = data?.[m.key];
        return (
          <Card key={m.key} className="border border-border/50 shadow-sm">
            <CardHeader className="flex flex-row items-center justify-between pb-2 space-y-0">
              <CardTitle className="text-xs font-semibold text-muted-foreground uppercase">{m.label}</CardTitle>
              <m.icon className="h-4 w-4 text-primary" />
            </CardHeader>
            <CardContent>
              {!connected ? (
                <Badge variant="outline">{t("ai_learning.not_connected", "Not connected yet")}</Badge>
              ) : isLoading ? (
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
              ) : isError ? (
                <Badge variant="destructive">{t("ai_learning.load_error", "Failed to load")}</Badge>
              ) : (
                <div className="text-2xl font-extrabold">{value ?? "—"}</div>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
};

const CRITERIA: { key: ReviewCriterion; label: string }[] = [
  { key: "story_image_accuracy", label: "Story-to-image accuracy" },
  { key: "character_consistency", label: "Character consistency" },
  { key: "character_presence", label: "Correct character presence" },
  { key: "scene_location", label: "Scene & location accuracy" },
  { key: "object_state_chronology", label: "Object states & chronological correctness" },
  { key: "premium_2d_style", label: "Premium 2D storybook style" },
];

const Reviews = () => {
  const { t } = useTranslation();
  const connected = isConnected("submitReview");
  const fields = [
    "Story & page reference", "Original English page text", "Generated illustration",
    "Character & scene metadata", "Illustration prompt & engine version", "Review status",
  ];
  return (
    <div className="grid lg:grid-cols-2 gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("ai_learning.review_queue", "Review queue")}</CardTitle>
          <CardDescription>{fields.join(" · ")}</CardDescription>
        </CardHeader>
        <CardContent><NotConnected endpoint="GET /admin/ai-learning/reviews" /></CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("ai_learning.review_criteria", "Review criteria")}</CardTitle>
          <CardDescription>{t("ai_learning.criteria_desc", "Score each criterion 1–5 once an item is selected.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {CRITERIA.map((c) => (
            <div key={c.key} className="flex items-center justify-between gap-2 text-sm">
              <span>{t(`ai_learning.criteria.${c.key}`, c.label)}</span>
              <div className="flex gap-1">
                {[1, 2, 3, 4, 5].map((n) => (
                  <Button key={n} size="sm" variant="outline" className="h-7 w-7 p-0" disabled>{n}</Button>
                ))}
              </div>
            </div>
          ))}
          <Textarea placeholder={t("ai_learning.review_notes", "Add review notes")} disabled />
          <div className="flex gap-2">
            <Button disabled className="gap-1"><CheckCircle2 className="h-4 w-4" />{t("ai_learning.approve", "Approve")}</Button>
            <Button disabled variant="outline" className="gap-1"><Flag className="h-4 w-4" />{t("ai_learning.flag", "Flag for correction")}</Button>
          </div>
          {!connected && (
            <p className="text-xs text-muted-foreground">
              {t("ai_learning.not_persisted", "Decisions are not saved until the backend review endpoint is available.")}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

const CATEGORIES: { key: CorrectionCategory; label: string }[] = [
  { key: "wrong_character", label: "Wrong character" },
  { key: "missing_character", label: "Missing character" },
  { key: "wrong_scene", label: "Wrong scene / location" },
  { key: "wrong_action", label: "Wrong visible action" },
  { key: "object_state", label: "Incorrect object state" },
  { key: "chronology", label: "Chronology error" },
  { key: "style", label: "Style deviation" },
  { key: "other", label: "Other" },
];

const Corrections = () => {
  const { t } = useTranslation();
  const connected = isConnected("createCorrection");
  const [category, setCategory] = useState<CorrectionCategory | "">("");
  const textFields = [
    ["explanation", "Explanation"],
    ["expected_scene_action", "Expected scene & visible action"],
    ["corrected_scene", "Corrected scene description"],
    ["admin_notes", "Admin notes"],
  ] as const;
  return (
    <div className="grid lg:grid-cols-3 gap-6">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>{t("ai_learning.new_correction", "New correction")}</CardTitle>
          <CardDescription>{t("ai_learning.correction_desc", "New corrections start as Proposed and need admin approval.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t("ai_learning.error_category", "Error category")}</Label>
            <Select value={category} onValueChange={(v) => setCategory(v as CorrectionCategory)}>
              <SelectTrigger><SelectValue placeholder={t("ai_learning.select_category", "Select a category")} /></SelectTrigger>
              <SelectContent>
                {CATEGORIES.map((c) => (
                  <SelectItem key={c.key} value={c.key}>{t(`ai_learning.categories.${c.key}`, c.label)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>{t("ai_learning.expected_characters", "Expected characters")}</Label>
              <Input placeholder={t("ai_learning.comma_separated", "Comma separated")} />
            </div>
            <div className="space-y-1.5">
              <Label>{t("ai_learning.incorrect_characters", "Incorrect or missing characters")}</Label>
              <Input placeholder={t("ai_learning.comma_separated", "Comma separated")} />
            </div>
          </div>
          {textFields.map(([k, label]) => (
            <div key={k} className="space-y-1.5">
              <Label>{t(`ai_learning.fields.${k}`, label)}</Label>
              <Textarea rows={2} />
            </div>
          ))}
          <Button disabled={!connected}>{t("ai_learning.submit_proposed", "Submit as proposed")}</Button>
          {!connected && (
            <p className="text-xs text-muted-foreground">
              {t("ai_learning.not_persisted_correction", "Saving is disabled until the corrections endpoint is available.")}
            </p>
          )}
        </CardContent>
      </Card>
      <div className="space-y-6">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Badge variant="secondary">{t("ai_learning.proposed", "Proposed")}</Badge></CardTitle></CardHeader>
          <CardContent><NotConnected /></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><Badge>{t("ai_learning.approved", "Approved")}</Badge></CardTitle></CardHeader>
          <CardContent><NotConnected /></CardContent>
        </Card>
      </div>
    </div>
  );
};

const Dataset = () => {
  const { t } = useTranslation();
  const cols = ["Status", "Source reference", "Correction history", "Engine version", "Approved at"];
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ai_learning.dataset", "Learning dataset")}</CardTitle>
        <CardDescription>
          {t("ai_learning.dataset_desc", "Only examples explicitly approved by an admin appear here. Customer stories and images are never included automatically; eligibility, consent, retention and access control are enforced by the backend.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-5 gap-2 text-xs font-semibold text-muted-foreground uppercase border-b pb-2">
          {cols.map((c) => <span key={c}>{c}</span>)}
        </div>
        <NotConnected endpoint="GET /admin/ai-learning/dataset" />
      </CardContent>
    </Card>
  );
};

const Training = () => {
  const { t } = useTranslation();
  const steps = ["Approved Dataset", "Offline Evaluation", "Candidate Model", "Comparison", "Admin Approval", "Controlled Deployment"];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t("ai_learning.training", "Model training")}
          <Badge variant="outline">{t("ai_learning.coming_later", "Coming later")}</Badge>
        </CardTitle>
        <CardDescription>
          {t("ai_learning.training_desc", "No training runs and no automatic model updates. This is the planned, admin-gated pipeline.")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center gap-2">
          {steps.map((s, i) => (
            <div key={s} className="flex items-center gap-2">
              <div className="rounded-xl border-2 border-dashed border-muted px-3 py-2 text-sm font-semibold opacity-70">{s}</div>
              {i < steps.length - 1 && <ArrowRight className="h-4 w-4 text-muted-foreground" />}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
};

export default function AdminAiLearningCenterPage() {
  const { t } = useTranslation();
  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center gap-3">
        <div className="h-11 w-11 rounded-2xl bg-magic flex items-center justify-center text-primary-foreground shadow-glow">
          <Brain className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-3xl font-bold">{t("ai_learning.title", "AI Learning Center")}</h1>
          <p className="text-muted-foreground mt-1">
            {t("ai_learning.subtitle", "Review illustrations, record corrections and prepare approved learning data.")}
          </p>
        </div>
      </div>
      <Tabs defaultValue="overview">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="overview">{t("ai_learning.tabs.overview", "Overview")}</TabsTrigger>
          <TabsTrigger value="reviews">{t("ai_learning.tabs.reviews", "Illustration Reviews")}</TabsTrigger>
          <TabsTrigger value="corrections">{t("ai_learning.tabs.corrections", "Corrections")}</TabsTrigger>
          <TabsTrigger value="dataset">{t("ai_learning.tabs.dataset", "Learning Dataset")}</TabsTrigger>
          <TabsTrigger value="training">{t("ai_learning.tabs.training", "Model Training")}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="mt-6"><Overview /></TabsContent>
        <TabsContent value="reviews" className="mt-6"><Reviews /></TabsContent>
        <TabsContent value="corrections" className="mt-6"><Corrections /></TabsContent>
        <TabsContent value="dataset" className="mt-6"><Dataset /></TabsContent>
        <TabsContent value="training" className="mt-6"><Training /></TabsContent>
      </Tabs>
    </div>
  );
}
