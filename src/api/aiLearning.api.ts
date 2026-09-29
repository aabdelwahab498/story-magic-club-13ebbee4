/**
 * AI Learning Center — future NestJS API contract (Backend Core /api/v2).
 *
 * NONE of these endpoints exist yet. Every entry is marked `implemented: false`
 * and the client functions refuse to call the network until the backend ships
 * them, so the UI never fabricates data or triggers 404 noise.
 * See docs/frontend/ai-learning-center-api-contract.md.
 */
import { apiClient } from "./client";

export type ReviewStatus = "pending" | "approved" | "flagged";
export type CorrectionStatus = "proposed" | "approved" | "rejected";
export type DatasetStatus = "candidate" | "approved" | "excluded";

export type ReviewCriterion =
  | "story_image_accuracy"
  | "character_consistency"
  | "character_presence"
  | "scene_location"
  | "object_state_chronology"
  | "premium_2d_style";

export type CorrectionCategory =
  | "wrong_character"
  | "missing_character"
  | "wrong_scene"
  | "wrong_action"
  | "object_state"
  | "chronology"
  | "style"
  | "other";

export interface LearningOverview {
  pendingReviews: number;
  reviewedIllustrations: number;
  approvedCorrections: number;
  trainingReadyExamples: number;
  engineVersion: string | null;
}

export interface IllustrationReviewItem {
  id: string;
  storyId: string;
  pageNumber: number;
  pageTextEn: string;
  imageUrl: string | null;
  characters: string[];
  scene: string | null;
  prompt: string | null;
  engineVersion: string | null;
  status: ReviewStatus;
}

export interface ReviewDecision {
  reviewId: string;
  decision: "approve" | "flag";
  scores: Partial<Record<ReviewCriterion, 1 | 2 | 3 | 4 | 5>>;
  notes?: string;
}

export interface CorrectionInput {
  reviewId: string;
  category: CorrectionCategory;
  explanation: string;
  expectedCharacters: string[];
  incorrectOrMissingCharacters: string[];
  expectedSceneAction: string;
  correctedSceneDescription: string;
  adminNotes?: string;
}

export interface Correction extends CorrectionInput {
  id: string;
  status: CorrectionStatus;
  createdAt: string;
}

export interface DatasetExample {
  id: string;
  status: DatasetStatus;
  sourceStoryId: string;
  sourcePageNumber: number;
  correctionIds: string[];
  engineVersion: string | null;
  approvedAt: string | null;
}

export const AI_LEARNING_ENDPOINTS = {
  overview: { method: "GET", path: "/admin/ai-learning/overview", implemented: false },
  listReviews: { method: "GET", path: "/admin/ai-learning/reviews", implemented: false },
  submitReview: { method: "POST", path: "/admin/ai-learning/reviews/:id/decision", implemented: false },
  listCorrections: { method: "GET", path: "/admin/ai-learning/corrections", implemented: false },
  createCorrection: { method: "POST", path: "/admin/ai-learning/corrections", implemented: false },
  approveCorrection: { method: "POST", path: "/admin/ai-learning/corrections/:id/approve", implemented: false },
  listDataset: { method: "GET", path: "/admin/ai-learning/dataset", implemented: false },
} as const;

export class EndpointNotConnectedError extends Error {
  constructor(path: string) {
    super(`Backend endpoint not connected yet: ${path}`);
    this.name = "EndpointNotConnectedError";
  }
}

type EndpointKey = keyof typeof AI_LEARNING_ENDPOINTS;

async function call<T>(key: EndpointKey, path?: string, body?: unknown): Promise<T> {
  const ep = AI_LEARNING_ENDPOINTS[key];
  if (!ep.implemented) throw new EndpointNotConnectedError(ep.path);
  return apiClient<T>(path ?? ep.path, {
    method: ep.method,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const isConnected = (key: EndpointKey) => AI_LEARNING_ENDPOINTS[key].implemented;

export const aiLearningApi = {
  getOverview: () => call<LearningOverview>("overview"),
  listReviews: () => call<IllustrationReviewItem[]>("listReviews"),
  submitReview: (d: ReviewDecision) =>
    call<void>("submitReview", `/admin/ai-learning/reviews/${d.reviewId}/decision`, d),
  listCorrections: () => call<Correction[]>("listCorrections"),
  createCorrection: (c: CorrectionInput) => call<Correction>("createCorrection", undefined, c),
  approveCorrection: (id: string) =>
    call<Correction>("approveCorrection", `/admin/ai-learning/corrections/${id}/approve`),
  listDataset: () => call<DatasetExample[]>("listDataset"),
};
