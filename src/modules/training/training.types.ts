export type TrainingPlanStatus = 'active' | 'archived';
export type TrainingItemStatus = 'pending' | 'done' | 'skipped';

export interface TrainingPlanItem {
  id: string;
  planId: string;
  problemIdentity: string;
  contestId: number;
  problemIndex: string;
  title: string;
  rating: number | null;
  tags: string[];
  reason: string;
  status: TrainingItemStatus;
  completedAt: string | null;
  skippedAt: string | null;
  createdAt: string;
}

export interface TrainingPlan {
  id: string;
  userId: string;
  analysisId: string | null;
  handle: string;
  status: TrainingPlanStatus;
  weekStart: string;
  summary: string;
  createdAt: string;
  archivedAt: string | null;
  lastSyncedAt: string | null;
  items: TrainingPlanItem[];
}

export interface TrainingHistoryEntry {
  id: string;
  weekStart: string;
  createdAt: string;
  archivedAt: string | null;
  totalItems: number;
  doneItems: number;
}

export interface TrainingStats {
  totalItems: number;
  doneItems: number;
  skippedItems: number;
  pendingItems: number;
  completionRatio: number;
  weeklyStreak: number;
}

export interface TrainingPlanResult {
  plan: TrainingPlan | null;
  stats: TrainingStats;
  history: TrainingHistoryEntry[];
}

export interface CreateTrainingPlanItemInput {
  problemIdentity: string;
  contestId: number;
  problemIndex: string;
  title: string;
  rating: number | null;
  tags: string[];
  reason: string;
}

export interface CreateTrainingPlanInput {
  userId: string;
  analysisId: string | null;
  handle: string;
  weekStart: string;
  summary: string;
  items: CreateTrainingPlanItemInput[];
}

export interface CreateTrainingPlanOptions {
  onlyIfNewer?: boolean;
}

export interface TrainingSourceAnalysis {
  id: string;
  codeforcesUsername: string;
  fullContent: unknown;
}

export interface SyncedTrainingItem {
  problemIdentity: string;
  completedAtSeconds: number;
}

export interface TrainingRepository {
  findActivePlan(userId: string): Promise<TrainingPlan | null>;
  createActivePlan(input: CreateTrainingPlanInput, options?: CreateTrainingPlanOptions): Promise<TrainingPlan>;
  updateItemStatus(userId: string, itemId: string, status: 'done' | 'skipped'): Promise<TrainingPlan | null>;
  markSynced(
    userId: string,
    planId: string,
    completed: SyncedTrainingItem[],
  ): Promise<TrainingPlan | null>;
  listHistory(userId: string, limit: number): Promise<TrainingHistoryEntry[]>;
  listCompletedWeeks(userId: string): Promise<string[]>;
  findCompletedAnalysis(
    userId: string,
    analysisId?: string,
    handle?: string,
  ): Promise<TrainingSourceAnalysis | null>;
  findSavedHandle(userId: string): Promise<string | null>;
}

export interface TrainingPlanGenerator {
  generateForAnalysis(userId: string, analysisId: string): Promise<void>;
}
