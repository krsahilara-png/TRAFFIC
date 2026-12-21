import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { getSafePostgresErrorSummary } from './config.ts';
import { db } from './index.ts';
import {
  alertThresholdConfigs,
  auditLogs,
  benchmarkRuns,
  calibrationExperiments,
  cameraSources,
  coordinationPlans,
  corridorOptimizations,
  cvAnalysisSessions,
  emergencyCorridorPlans,
  emergencyDispatches,
  networkOptimizationExperiments,
  networkStateSnapshots,
  operationalAlerts,
  operationalErrors,
  optimizationExperiments,
  optimizationParameterConfigs,
  pilotConfigs,
  pilotReports,
  predictionEvaluations,
  recommendationReviews,
  roadClosures,
  shadowModeRecords,
  signalDecisionExplanations,
  signalOverrides,
  trafficDatasets,
  trafficIncidents,
  users,
} from './schema.ts';
import {
  sanitizeOperationalMetadata,
  sanitizeOperationalText,
} from '../operations/telemetryMonitor.ts';
import type { CvSessionSummaryPayload } from '../cv/types.ts';
import type {
  ControllerParameters,
  FourWayBenchmarkResult,
  OptimizationCandidateResult,
  SignalDecisionExplanation,
} from '../explainability/types.ts';

export type UserRole = 'admin' | 'operator';

export interface DbActor {
  id: number;
  uid: string;
  email: string;
  role: UserRole;
}

export async function probeDatabaseConnectivity(): Promise<boolean> {
  try {
    await db.execute(sql`SELECT 1`);
    return true;
  } catch (error) {
    console.error('Database connectivity probe failed:', getSafePostgresErrorSummary(error));
    return false;
  }
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string,
): Promise<DbActor> {
  try {
    const adminEmail = process.env['ADMIN_EMAIL']?.trim().toLowerCase();
    const isAdminEmail = Boolean(adminEmail && email.trim().toLowerCase() === adminEmail);

    const existing = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    if (existing[0]) {
      const nextRole: UserRole =
        isAdminEmail || existing[0].role === 'admin' ? 'admin' : 'operator';
      const updated = await db
        .update(users)
        .set({
          email,
          displayName: displayName ?? existing[0].displayName,
          role: nextRole,
        })
        .where(eq(users.id, existing[0].id))
        .returning();
      return {
        id: updated[0].id,
        uid: updated[0].uid,
        email: updated[0].email,
        role: updated[0].role === 'admin' ? 'admin' : 'operator',
      };
    }

    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName: displayName ?? null,
        role: isAdminEmail ? 'admin' : 'operator',
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, displayName: displayName ?? null },
      })
      .returning();

    return {
      id: result[0].id,
      uid: result[0].uid,
      email: result[0].email,
      role: result[0].role === 'admin' ? 'admin' : 'operator',
    };
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}

export async function listRoadClosures(actor: DbActor) {
  try {
    const filter =
      actor.role === 'admin'
        ? eq(roadClosures.active, true)
        : and(eq(roadClosures.active, true), eq(roadClosures.userId, actor.id));

    return await db
      .select({
        id: roadClosures.id,
        userId: roadClosures.userId,
        segmentId: roadClosures.segmentId,
        reason: roadClosures.reason,
        severity: roadClosures.severity,
        active: roadClosures.active,
        createdAt: roadClosures.createdAt,
      })
      .from(roadClosures)
      .where(filter)
      .orderBy(desc(roadClosures.createdAt));
  } catch (error) {
    console.error('Database listRoadClosures failed:', error);
    throw new Error('Failed to load road closures.', { cause: error });
  }
}

export async function createRoadClosure(
  actor: DbActor,
  segmentId: string,
  reason: string,
  severity: 'full' | 'partial',
) {
  try {
    return await db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(roadClosures)
        .where(
          and(
            eq(roadClosures.userId, actor.id),
            eq(roadClosures.segmentId, segmentId),
            eq(roadClosures.active, true),
          ),
        )
        .limit(1);

      if (existing[0]) {
        const updated = await tx
          .update(roadClosures)
          .set({ reason, severity, active: true })
          .where(eq(roadClosures.id, existing[0].id))
          .returning();
        return updated[0];
      }

      const result = await tx
        .insert(roadClosures)
        .values({ userId: actor.id, segmentId, reason, severity, active: true })
        .returning();
      return result[0];
    });
  } catch (error) {
    console.error('Database createRoadClosure failed:', error);
    throw new Error('Failed to save road closure.', { cause: error });
  }
}

/**
 * Enforces ownership directly inside the SQL WHERE clause so users cannot modify another user's closure.
 */
export async function deactivateRoadClosure(closureId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(roadClosures.id, closureId)
        : and(eq(roadClosures.id, closureId), eq(roadClosures.userId, actor.id));

    const result = await db
      .update(roadClosures)
      .set({ active: false })
      .where(whereClause)
      .returning();

    return result[0] ?? null;
  } catch (error) {
    console.error('Database deactivateRoadClosure failed:', error);
    throw new Error('Failed to update road closure.', { cause: error });
  }
}

export async function listSignalOverrides(actor: DbActor) {
  try {
    const base = db.select().from(signalOverrides);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(signalOverrides.userId, actor.id));
    return await filtered.orderBy(desc(signalOverrides.updatedAt));
  } catch (error) {
    console.error('Database listSignalOverrides failed:', error);
    throw new Error('Failed to load signal overrides.', { cause: error });
  }
}

/**
 * Scoped per (userId, intersectionId) composite unique constraint so operators cannot overwrite each other's overrides.
 */
export async function upsertSignalOverride(
  actor: DbActor,
  params: {
    intersectionId: string;
    controlMode: string;
    greenNsSeconds: number;
    greenEwSeconds: number;
    spillbackGuard: boolean;
  },
) {
  try {
    const result = await db
      .insert(signalOverrides)
      .values({
        userId: actor.id,
        intersectionId: params.intersectionId,
        controlMode: params.controlMode,
        greenNsSeconds: params.greenNsSeconds,
        greenEwSeconds: params.greenEwSeconds,
        spillbackGuard: params.spillbackGuard,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [signalOverrides.userId, signalOverrides.intersectionId],
        set: {
          controlMode: params.controlMode,
          greenNsSeconds: params.greenNsSeconds,
          greenEwSeconds: params.greenEwSeconds,
          spillbackGuard: params.spillbackGuard,
          updatedAt: new Date(),
        },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database upsertSignalOverride failed:', error);
    throw new Error('Failed to save signal override.', { cause: error });
  }
}

export async function deleteSignalOverride(overrideId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(signalOverrides.id, overrideId)
        : and(eq(signalOverrides.id, overrideId), eq(signalOverrides.userId, actor.id));
    const result = await db.delete(signalOverrides).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteSignalOverride failed:', error);
    throw new Error('Failed to delete signal override.', { cause: error });
  }
}

export async function listEmergencyDispatches(actor: DbActor, limit = 20) {
  try {
    const base = db.select().from(emergencyDispatches);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(emergencyDispatches.userId, actor.id));
    return await filtered.orderBy(desc(emergencyDispatches.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listEmergencyDispatches failed:', error);
    throw new Error('Failed to load emergency dispatches.', { cause: error });
  }
}

export async function createEmergencyDispatch(
  actor: DbActor,
  params: {
    unitCode: string;
    vehicleType: string;
    originId: string;
    destinationId: string;
    routeIntersectionIds: string[];
    estimatedEtaSeconds: number;
  },
) {
  try {
    const result = await db
      .insert(emergencyDispatches)
      .values({
        userId: actor.id,
        ...params,
        status: 'active',
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createEmergencyDispatch failed:', error);
    throw new Error('Failed to log emergency dispatch.', { cause: error });
  }
}

export async function updateEmergencyDispatchStatus(
  dispatchId: number,
  actor: DbActor,
  status: 'active' | 'completed' | 'cancelled',
) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(emergencyDispatches.id, dispatchId)
        : and(eq(emergencyDispatches.id, dispatchId), eq(emergencyDispatches.userId, actor.id));
    const result = await db
      .update(emergencyDispatches)
      .set({ status })
      .where(whereClause)
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database updateEmergencyDispatchStatus failed:', error);
    throw new Error('Failed to update emergency dispatch.', { cause: error });
  }
}

export async function listBenchmarkRuns(actor: DbActor, limit = 20) {
  try {
    const base = db.select().from(benchmarkRuns);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(benchmarkRuns.userId, actor.id));
    return await filtered.orderBy(desc(benchmarkRuns.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listBenchmarkRuns failed:', error);
    throw new Error('Failed to load benchmark runs.', { cause: error });
  }
}

export async function createBenchmarkRun(
  actor: DbActor,
  params: {
    name: string;
    seed: number;
    demandMultiplier: number;
    steps: number;
    fixedAvgWaitSec: number;
    adaptiveAvgWaitSec: number;
    fixedThroughput: number;
    adaptiveThroughput: number;
    fixedMaxQueue: number;
    adaptiveMaxQueue: number;
    waitReductionPct: number;
  },
) {
  try {
    const result = await db
      .insert(benchmarkRuns)
      .values({ userId: actor.id, ...params })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createBenchmarkRun failed:', error);
    throw new Error('Failed to persist benchmark run.', { cause: error });
  }
}

export async function deleteBenchmarkRun(benchmarkId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(benchmarkRuns.id, benchmarkId)
        : and(eq(benchmarkRuns.id, benchmarkId), eq(benchmarkRuns.userId, actor.id));
    const result = await db.delete(benchmarkRuns).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteBenchmarkRun failed:', error);
    throw new Error('Failed to delete benchmark run.', { cause: error });
  }
}

export async function listCameraSources(actor: DbActor) {
  try {
    const base = db.select().from(cameraSources);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(cameraSources.userId, actor.id));
    return await filtered.orderBy(desc(cameraSources.createdAt));
  } catch (error) {
    console.error('Database listCameraSources failed:', error);
    throw new Error('Failed to load camera sources.', { cause: error });
  }
}

export async function createCameraSource(
  actor: DbActor,
  params: {
    cameraCode: string;
    intersectionId: string;
    direction: string;
    sourceType: string;
    streamUrlPlaceholder?: string;
  },
) {
  try {
    return await db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(cameraSources)
        .where(
          and(
            eq(cameraSources.userId, actor.id),
            eq(cameraSources.cameraCode, params.cameraCode),
          ),
        )
        .limit(1);

      if (existing[0]) {
        const updated = await tx
          .update(cameraSources)
          .set({
            intersectionId: params.intersectionId,
            direction: params.direction,
            sourceType: params.sourceType,
            streamUrlPlaceholder: params.streamUrlPlaceholder ?? null,
            active: true,
          })
          .where(eq(cameraSources.id, existing[0].id))
          .returning();
        return updated[0];
      }

      const result = await tx
        .insert(cameraSources)
        .values({
          userId: actor.id,
          cameraCode: params.cameraCode,
          intersectionId: params.intersectionId,
          direction: params.direction,
          sourceType: params.sourceType,
          streamUrlPlaceholder: params.streamUrlPlaceholder ?? null,
          active: true,
        })
        .returning();
      return result[0];
    });
  } catch (error) {
    console.error('Database createCameraSource failed:', error);
    throw new Error('Failed to save camera source.', { cause: error });
  }
}

export async function deleteCameraSource(cameraId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(cameraSources.id, cameraId)
        : and(eq(cameraSources.id, cameraId), eq(cameraSources.userId, actor.id));
    const result = await db.delete(cameraSources).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteCameraSource failed:', error);
    throw new Error('Failed to delete camera source.', { cause: error });
  }
}

export async function listCvAnalysisSessions(actor: DbActor, limit = 20) {
  try {
    const base = db.select().from(cvAnalysisSessions);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(cvAnalysisSessions.userId, actor.id));
    return await filtered.orderBy(desc(cvAnalysisSessions.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listCvAnalysisSessions failed:', error);
    throw new Error('Failed to load CV analysis sessions.', { cause: error });
  }
}

export async function createCvAnalysisSession(
  actor: DbActor,
  params: CvSessionSummaryPayload,
) {
  try {
    const result = await db
      .insert(cvAnalysisSessions)
      .values({
        userId: actor.id,
        intersectionId: params.intersectionId,
        videoFileName: params.videoFileName,
        videoMimeType: params.videoMimeType,
        videoFileSizeBytes: params.videoFileSizeBytes,
        videoDurationSec: params.videoDurationSec,
        videoWidth: params.videoWidth,
        videoHeight: params.videoHeight,
        modelName: params.modelName,
        executionProvider: params.executionProvider,
        processedFrames: params.processedFrames,
        avgProcessingFps: params.avgProcessingFps,
        meanConfidence: params.meanConfidence,
        totalCrossings: params.totalCrossings,
        directionCounts: params.directionCounts,
        classCounts: params.classCounts,
        calibrated: params.calibrated,
        calibratedAvgSpeedKmh: params.calibrated ? params.calibratedAvgSpeedKmh : null,
        maxQueueCount: params.maxQueueCount,
        congestionLevel: params.congestionLevel,
        measuredAtIso: params.measuredAtIso,
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createCvAnalysisSession failed:', error);
    throw new Error('Failed to save CV analysis summary.', { cause: error });
  }
}

export async function deleteCvAnalysisSession(sessionId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(cvAnalysisSessions.id, sessionId)
        : and(eq(cvAnalysisSessions.id, sessionId), eq(cvAnalysisSessions.userId, actor.id));
    const result = await db.delete(cvAnalysisSessions).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteCvAnalysisSession failed:', error);
    throw new Error('Failed to delete CV analysis session.', { cause: error });
  }
}

// ── Module 6: Explainable AI, Parameter Config Versioning/Rollback, Experiments & Evaluations ──

export async function listParameterConfigs(actor: DbActor, limit = 30) {
  try {
    const base = db.select().from(optimizationParameterConfigs);
    const filtered =
      actor.role === 'admin'
        ? base
        : base.where(eq(optimizationParameterConfigs.userId, actor.id));
    return await filtered.orderBy(desc(optimizationParameterConfigs.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listParameterConfigs failed:', error);
    throw new Error('Failed to load optimization parameter configurations.', { cause: error });
  }
}

export async function createParameterConfig(
  actor: DbActor,
  params: {
    versionLabel: string;
    name: string;
    parameters: ControllerParameters;
    activate?: boolean;
    notes?: string | null;
  },
) {
  try {
    return await db.transaction(async (tx) => {
      if (params.activate) {
        await tx
          .update(optimizationParameterConfigs)
          .set({ isActive: false })
          .where(eq(optimizationParameterConfigs.userId, actor.id));
      }

      const result = await tx
        .insert(optimizationParameterConfigs)
        .values({
          userId: actor.id,
          versionLabel: params.versionLabel,
          name: params.name,
          parameters: params.parameters as unknown as Record<string, number>,
          isActive: Boolean(params.activate),
          rolledBackFromId: null,
          notes: params.notes ?? null,
        })
        .returning();
      return result[0];
    });
  } catch (error) {
    console.error('Database createParameterConfig failed:', error);
    throw new Error('Failed to save parameter configuration.', { cause: error });
  }
}

export async function activateOrRollbackParameterConfig(
  configId: number,
  actor: DbActor,
  isRollback = false,
) {
  try {
    return await db.transaction(async (tx) => {
      const whereClause =
        actor.role === 'admin'
          ? eq(optimizationParameterConfigs.id, configId)
          : and(
              eq(optimizationParameterConfigs.id, configId),
              eq(optimizationParameterConfigs.userId, actor.id),
            );

      const existing = await tx
        .select()
        .from(optimizationParameterConfigs)
        .where(whereClause)
        .limit(1);
      const target = existing[0];
      if (!target) return null;

      // Identify currently active config for the target config's owner (for rollback audit trail)
      const activeRows = await tx
        .select()
        .from(optimizationParameterConfigs)
        .where(
          and(
            eq(optimizationParameterConfigs.userId, target.userId),
            eq(optimizationParameterConfigs.isActive, true),
          ),
        )
        .limit(1);
      const previousActiveId = activeRows[0]?.id ?? null;

      await tx
        .update(optimizationParameterConfigs)
        .set({ isActive: false })
        .where(eq(optimizationParameterConfigs.userId, target.userId));

      const updated = await tx
        .update(optimizationParameterConfigs)
        .set({
          isActive: true,
          rolledBackFromId:
            isRollback && previousActiveId && previousActiveId !== target.id
              ? previousActiveId
              : target.rolledBackFromId,
        })
        .where(whereClause)
        .returning();

      return updated[0] ?? null;
    });
  } catch (error) {
    console.error('Database activateOrRollbackParameterConfig failed:', error);
    throw new Error('Failed to activate parameter configuration.', { cause: error });
  }
}

export async function deleteParameterConfig(configId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(optimizationParameterConfigs.id, configId)
        : and(
            eq(optimizationParameterConfigs.id, configId),
            eq(optimizationParameterConfigs.userId, actor.id),
          );
    const result = await db
      .delete(optimizationParameterConfigs)
      .where(whereClause)
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteParameterConfig failed:', error);
    throw new Error('Failed to delete parameter configuration.', { cause: error });
  }
}

export async function listOptimizationExperiments(actor: DbActor, limit = 20) {
  try {
    const base = db.select().from(optimizationExperiments);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(optimizationExperiments.userId, actor.id));
    return await filtered.orderBy(desc(optimizationExperiments.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listOptimizationExperiments failed:', error);
    throw new Error('Failed to load optimization experiments.', { cause: error });
  }
}

export async function createOptimizationExperiment(
  actor: DbActor,
  params: {
    name: string;
    seed: number;
    demandMultiplier: number;
    steps: number;
    telemetrySource: string;
    configVersion: string;
    baselineConfigVersion: string;
    bestParameters: ControllerParameters;
    fourWayResults?: FourWayBenchmarkResult | null;
    candidateSummaries: OptimizationCandidateResult[];
    safetyViolations: number;
    assessment: string;
  },
) {
  try {
    const result = await db
      .insert(optimizationExperiments)
      .values({
        userId: actor.id,
        name: params.name,
        seed: params.seed,
        demandMultiplier: params.demandMultiplier,
        steps: params.steps,
        telemetrySource: params.telemetrySource,
        configVersion: params.configVersion,
        baselineConfigVersion: params.baselineConfigVersion,
        bestParameters: params.bestParameters as unknown as Record<string, number>,
        fourWayResults: (params.fourWayResults ?? null) as unknown as Record<string, unknown> | null,
        candidateSummaries: params.candidateSummaries as unknown as Array<Record<string, unknown>>,
        safetyViolations: params.safetyViolations,
        assessment: params.assessment,
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createOptimizationExperiment failed:', error);
    throw new Error('Failed to persist optimization experiment.', { cause: error });
  }
}

export async function deleteOptimizationExperiment(experimentId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(optimizationExperiments.id, experimentId)
        : and(
            eq(optimizationExperiments.id, experimentId),
            eq(optimizationExperiments.userId, actor.id),
          );
    const result = await db.delete(optimizationExperiments).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteOptimizationExperiment failed:', error);
    throw new Error('Failed to delete optimization experiment.', { cause: error });
  }
}

export async function listPredictionEvaluations(actor: DbActor, limit = 30) {
  try {
    const base = db.select().from(predictionEvaluations);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(predictionEvaluations.userId, actor.id));
    return await filtered.orderBy(desc(predictionEvaluations.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listPredictionEvaluations failed:', error);
    throw new Error('Failed to load prediction evaluations.', { cause: error });
  }
}

export async function createPredictionEvaluation(
  actor: DbActor,
  params: {
    experimentId?: number | null;
    intersectionId: string;
    approach: string;
    horizonSec: number;
    dataSource: string;
    matchedSamples: number;
    mae: number | null;
    rmse: number | null;
    mapePct: number | null;
    bias: number | null;
    excludedZeroActuals: number;
    evaluatedAtIso: string;
  },
) {
  try {
    const result = await db
      .insert(predictionEvaluations)
      .values({
        userId: actor.id,
        experimentId: params.experimentId ?? null,
        intersectionId: params.intersectionId,
        approach: params.approach,
        horizonSec: params.horizonSec,
        dataSource: params.dataSource,
        matchedSamples: params.matchedSamples,
        mae: params.mae,
        rmse: params.rmse,
        mapePct: params.mapePct,
        bias: params.bias,
        excludedZeroActuals: params.excludedZeroActuals,
        evaluatedAtIso: params.evaluatedAtIso,
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createPredictionEvaluation failed:', error);
    throw new Error('Failed to persist prediction evaluation.', { cause: error });
  }
}

export async function deletePredictionEvaluation(evaluationId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(predictionEvaluations.id, evaluationId)
        : and(
            eq(predictionEvaluations.id, evaluationId),
            eq(predictionEvaluations.userId, actor.id),
          );
    const result = await db.delete(predictionEvaluations).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deletePredictionEvaluation failed:', error);
    throw new Error('Failed to delete prediction evaluation.', { cause: error });
  }
}

export async function listSignalDecisionExplanations(actor: DbActor, limit = 30) {
  try {
    const base = db.select().from(signalDecisionExplanations);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(signalDecisionExplanations.userId, actor.id));
    return await filtered.orderBy(desc(signalDecisionExplanations.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listSignalDecisionExplanations failed:', error);
    throw new Error('Failed to load signal decision explanations.', { cause: error });
  }
}

export async function createSignalDecisionExplanation(
  actor: DbActor,
  explanation: SignalDecisionExplanation,
) {
  try {
    const result = await db
      .insert(signalDecisionExplanations)
      .values({
        userId: actor.id,
        intersectionId: explanation.intersectionId,
        approachAxis: explanation.approachAxis,
        signalPhase: explanation.signalPhase,
        controlMode: explanation.controlMode,
        activeSource: explanation.activeSource,
        selectedGreenSec: explanation.calculation.selectedGreenSec,
        queuePressure: explanation.inputs.estimatedQueuePressure,
        predictedArrivals: explanation.inputs.predictedArrivalsInHorizon,
        downstreamCapacityPct: explanation.inputs.downstreamReceivingCapacityPct,
        cameraConfidence: explanation.inputs.cameraConfidence,
        telemetryAgeSec: explanation.inputs.telemetryFreshnessSec,
        constraintsApplied: explanation.constraintsApplied,
        explanationSummary: explanation.summary,
        decisionPayload: explanation as unknown as Record<string, unknown>,
        recordedAtIso: explanation.recordedAtIso,
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createSignalDecisionExplanation failed:', error);
    throw new Error('Failed to persist signal decision explanation.', { cause: error });
  }
}

export async function deleteSignalDecisionExplanation(explanationId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(signalDecisionExplanations.id, explanationId)
        : and(
            eq(signalDecisionExplanations.id, explanationId),
            eq(signalDecisionExplanations.userId, actor.id),
          );
    const result = await db
      .delete(signalDecisionExplanations)
      .where(whereClause)
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteSignalDecisionExplanation failed:', error);
    throw new Error('Failed to delete signal decision explanation.', { cause: error });
  }
}

// ── Module 7: Multi-Intersection Cooperative Intelligence Cloud SQL Persistence ──

export async function listCoordinationPlans(actor: DbActor, limit = 20) {
  try {
    const base = db.select().from(coordinationPlans);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(coordinationPlans.userId, actor.id));
    return await filtered.orderBy(desc(coordinationPlans.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listCoordinationPlans failed:', error);
    throw new Error('Failed to load coordination plans.', { cause: error });
  }
}

export async function createCoordinationPlan(
  actor: DbActor,
  params: {
    name: string;
    overallStatus: string;
    participatingIntersections: string[];
    corridorCount: number;
    confidence: number;
    uncertaintyPct: number;
    safetyConstraints: string[];
    planPayload: Record<string, unknown>;
    recordedAtIso: string;
  },
) {
  try {
    const result = await db
      .insert(coordinationPlans)
      .values({ userId: actor.id, ...params })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createCoordinationPlan failed:', error);
    throw new Error('Failed to persist coordination plan.', { cause: error });
  }
}

export async function deleteCoordinationPlan(planId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(coordinationPlans.id, planId)
        : and(eq(coordinationPlans.id, planId), eq(coordinationPlans.userId, actor.id));
    const result = await db.delete(coordinationPlans).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteCoordinationPlan failed:', error);
    throw new Error('Failed to delete coordination plan.', { cause: error });
  }
}

export async function listCorridorOptimizations(actor: DbActor, limit = 25) {
  try {
    const base = db.select().from(corridorOptimizations);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(corridorOptimizations.userId, actor.id));
    return await filtered.orderBy(desc(corridorOptimizations.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listCorridorOptimizations failed:', error);
    throw new Error('Failed to load corridor optimizations.', { cause: error });
  }
}

export async function createCorridorOptimization(
  actor: DbActor,
  params: {
    corridorId: string;
    corridorName: string;
    dominantDirection: string;
    sharedCycleSec: number;
    status: string;
    progressionIndexPct: number;
    corridorTravelSec: number;
    fallbackToIndividual: boolean;
    signalTimings: Array<Record<string, unknown>>;
    recordedAtIso: string;
  },
) {
  try {
    const result = await db
      .insert(corridorOptimizations)
      .values({ userId: actor.id, ...params })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createCorridorOptimization failed:', error);
    throw new Error('Failed to persist corridor optimization.', { cause: error });
  }
}

export async function deleteCorridorOptimization(recordId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(corridorOptimizations.id, recordId)
        : and(eq(corridorOptimizations.id, recordId), eq(corridorOptimizations.userId, actor.id));
    const result = await db.delete(corridorOptimizations).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteCorridorOptimization failed:', error);
    throw new Error('Failed to delete corridor optimization.', { cause: error });
  }
}

export async function listNetworkStateSnapshots(actor: DbActor, limit = 25) {
  try {
    const base = db.select().from(networkStateSnapshots);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(networkStateSnapshots.userId, actor.id));
    return await filtered.orderBy(desc(networkStateSnapshots.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listNetworkStateSnapshots failed:', error);
    throw new Error('Failed to load network state snapshots.', { cause: error });
  }
}

export async function createNetworkStateSnapshot(
  actor: DbActor,
  params: {
    tick: number;
    overallStatus: string;
    networkRiskLevel: string;
    networkRiskScore: number;
    spatialImbalancePct: number;
    propagatingEdgeCount: number;
    activeClosures: number;
    activeEmergencies: number;
    summaryPayload: Record<string, unknown>;
    recordedAtIso: string;
  },
) {
  try {
    const result = await db
      .insert(networkStateSnapshots)
      .values({ userId: actor.id, ...params })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createNetworkStateSnapshot failed:', error);
    throw new Error('Failed to persist network state snapshot.', { cause: error });
  }
}

export async function deleteNetworkStateSnapshot(snapshotId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(networkStateSnapshots.id, snapshotId)
        : and(
            eq(networkStateSnapshots.id, snapshotId),
            eq(networkStateSnapshots.userId, actor.id),
          );
    const result = await db.delete(networkStateSnapshots).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteNetworkStateSnapshot failed:', error);
    throw new Error('Failed to delete network state snapshot.', { cause: error });
  }
}

export async function listEmergencyCorridorPlans(actor: DbActor, limit = 20) {
  try {
    const base = db.select().from(emergencyCorridorPlans);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(emergencyCorridorPlans.userId, actor.id));
    return await filtered.orderBy(desc(emergencyCorridorPlans.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listEmergencyCorridorPlans failed:', error);
    throw new Error('Failed to load emergency corridor plans.', { cause: error });
  }
}

export async function createEmergencyCorridorPlan(
  actor: DbActor,
  params: {
    unitCode: string;
    vehicleType: string;
    originId: string;
    destinationId: string;
    replanned: boolean;
    conflictsResolvedCount: number;
    totalRemainingEtaSec: number;
    safetyVerified: boolean;
    scheduleSteps: Array<Record<string, unknown>>;
    recordedAtIso: string;
  },
) {
  try {
    const result = await db
      .insert(emergencyCorridorPlans)
      .values({ userId: actor.id, ...params })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createEmergencyCorridorPlan failed:', error);
    throw new Error('Failed to persist emergency corridor plan.', { cause: error });
  }
}

export async function deleteEmergencyCorridorPlan(planId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(emergencyCorridorPlans.id, planId)
        : and(
            eq(emergencyCorridorPlans.id, planId),
            eq(emergencyCorridorPlans.userId, actor.id),
          );
    const result = await db.delete(emergencyCorridorPlans).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteEmergencyCorridorPlan failed:', error);
    throw new Error('Failed to delete emergency corridor plan.', { cause: error });
  }
}

export async function listNetworkOptimizationExperiments(actor: DbActor, limit = 20) {
  try {
    const base = db.select().from(networkOptimizationExperiments);
    const filtered =
      actor.role === 'admin'
        ? base
        : base.where(eq(networkOptimizationExperiments.userId, actor.id));
    return await filtered.orderBy(desc(networkOptimizationExperiments.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listNetworkOptimizationExperiments failed:', error);
    throw new Error('Failed to load network optimization experiments.', { cause: error });
  }
}

export async function createNetworkOptimizationExperiment(
  actor: DbActor,
  params: {
    name: string;
    seeds: number[];
    demandLevels: number[];
    steps: number;
    totalSafetyViolations: number;
    aggregates: Record<string, unknown>;
    runsSummary: Array<Record<string, unknown>>;
    assessment: string;
  },
) {
  try {
    const result = await db
      .insert(networkOptimizationExperiments)
      .values({ userId: actor.id, ...params })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createNetworkOptimizationExperiment failed:', error);
    throw new Error('Failed to persist network optimization experiment.', { cause: error });
  }
}

export async function deleteNetworkOptimizationExperiment(experimentId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(networkOptimizationExperiments.id, experimentId)
        : and(
            eq(networkOptimizationExperiments.id, experimentId),
            eq(networkOptimizationExperiments.userId, actor.id),
          );
    const result = await db
      .delete(networkOptimizationExperiments)
      .where(whereClause)
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteNetworkOptimizationExperiment failed:', error);
    throw new Error('Failed to delete network optimization experiment.', { cause: error });
  }
}

// ── Module 9: Digital Twin Datasets, Calibration Experiments & Shadow Mode Records ──

export async function listTrafficDatasets(actor: DbActor, limit = 25) {
  try {
    const base = db.select().from(trafficDatasets);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(trafficDatasets.userId, actor.id));
    return await filtered.orderBy(desc(trafficDatasets.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listTrafficDatasets failed:', error);
    throw new Error('Failed to load imported traffic datasets.', { cause: error });
  }
}

export async function getTrafficDatasetById(datasetId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(trafficDatasets.id, datasetId)
        : and(eq(trafficDatasets.id, datasetId), eq(trafficDatasets.userId, actor.id));
    const rows = await db.select().from(trafficDatasets).where(whereClause).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database getTrafficDatasetById failed:', error);
    throw new Error('Failed to load traffic dataset.', { cause: error });
  }
}

export async function createTrafficDataset(
  actor: DbActor,
  params: {
    name: string;
    format: string;
    sourceAttribution: string;
    versionLabel: string;
    recordCount: number;
    rejectedCount: number;
    duplicateCount: number;
    uncalibratedCount: number;
    qualityScore: number;
    intersectionIds: string[];
    records: Array<Record<string, unknown>>;
    validationSummary: Record<string, unknown>;
  },
) {
  try {
    const result = await db
      .insert(trafficDatasets)
      .values({ userId: actor.id, ...params })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database createTrafficDataset failed:', error);
    throw new Error('Failed to save traffic dataset.', { cause: error });
  }
}

export async function deleteTrafficDataset(datasetId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(trafficDatasets.id, datasetId)
        : and(eq(trafficDatasets.id, datasetId), eq(trafficDatasets.userId, actor.id));
    const result = await db.delete(trafficDatasets).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteTrafficDataset failed:', error);
    throw new Error('Failed to delete traffic dataset.', { cause: error });
  }
}

export async function listCalibrationExperiments(actor: DbActor, limit = 25) {
  try {
    const base = db.select().from(calibrationExperiments);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(calibrationExperiments.userId, actor.id));
    return await filtered.orderBy(desc(calibrationExperiments.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listCalibrationExperiments failed:', error);
    throw new Error('Failed to load calibration experiments.', { cause: error });
  }
}

export async function createCalibrationExperiment(
  actor: DbActor,
  params: {
    datasetId?: number | null;
    name: string;
    configVersion: string;
    baselineConfigVersion: string;
    baselineParameters: Record<string, unknown>;
    calibratedParameters: Record<string, unknown>;
    baselineMetrics: Record<string, unknown>;
    calibratedMetrics: Record<string, unknown>;
    driftDetected: boolean;
    safetyViolations: number;
    activate?: boolean;
    assessment: string;
  },
) {
  try {
    return await db.transaction(async (tx) => {
      if (params.activate) {
        await tx
          .update(calibrationExperiments)
          .set({ isActive: false })
          .where(eq(calibrationExperiments.userId, actor.id));
      }

      const result = await tx
        .insert(calibrationExperiments)
        .values({
          userId: actor.id,
          datasetId: params.datasetId ?? null,
          name: params.name,
          configVersion: params.configVersion,
          baselineConfigVersion: params.baselineConfigVersion,
          baselineParameters: params.baselineParameters,
          calibratedParameters: params.calibratedParameters,
          baselineMetrics: params.baselineMetrics,
          calibratedMetrics: params.calibratedMetrics,
          driftDetected: params.driftDetected,
          safetyViolations: params.safetyViolations,
          isActive: Boolean(params.activate),
          rolledBackFromId: null,
          assessment: params.assessment,
        })
        .returning();
      return result[0];
    });
  } catch (error) {
    console.error('Database createCalibrationExperiment failed:', error);
    throw new Error('Failed to persist calibration experiment.', { cause: error });
  }
}

export async function activateOrRollbackCalibrationExperiment(
  experimentId: number,
  actor: DbActor,
  isRollback = false,
) {
  try {
    return await db.transaction(async (tx) => {
      const whereClause =
        actor.role === 'admin'
          ? eq(calibrationExperiments.id, experimentId)
          : and(
              eq(calibrationExperiments.id, experimentId),
              eq(calibrationExperiments.userId, actor.id),
            );
      const existing = await tx
        .select()
        .from(calibrationExperiments)
        .where(whereClause)
        .limit(1);
      const target = existing[0];
      if (!target) return null;

      const activeRows = await tx
        .select()
        .from(calibrationExperiments)
        .where(
          and(
            eq(calibrationExperiments.userId, target.userId),
            eq(calibrationExperiments.isActive, true),
          ),
        )
        .limit(1);
      const prevActiveId = activeRows[0]?.id ?? null;

      await tx
        .update(calibrationExperiments)
        .set({ isActive: false })
        .where(eq(calibrationExperiments.userId, target.userId));

      const updated = await tx
        .update(calibrationExperiments)
        .set({
          isActive: true,
          rolledBackFromId:
            isRollback && prevActiveId && prevActiveId !== target.id
              ? prevActiveId
              : target.rolledBackFromId,
        })
        .where(whereClause)
        .returning();
      return updated[0] ?? null;
    });
  } catch (error) {
    console.error('Database activateOrRollbackCalibrationExperiment failed:', error);
    throw new Error('Failed to activate calibration configuration.', { cause: error });
  }
}

export async function deleteCalibrationExperiment(experimentId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(calibrationExperiments.id, experimentId)
        : and(
            eq(calibrationExperiments.id, experimentId),
            eq(calibrationExperiments.userId, actor.id),
          );
    const result = await db.delete(calibrationExperiments).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteCalibrationExperiment failed:', error);
    throw new Error('Failed to delete calibration experiment.', { cause: error });
  }
}

export async function listShadowModeRecords(actor: DbActor, limit = 50) {
  try {
    const base = db.select().from(shadowModeRecords);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(shadowModeRecords.userId, actor.id));
    return await filtered.orderBy(desc(shadowModeRecords.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listShadowModeRecords failed:', error);
    throw new Error('Failed to load shadow-mode records.', { cause: error });
  }
}

export async function createShadowModeRecordsBatch(
  actor: DbActor,
  datasetId: number | null,
  records: Array<{
    intersectionId: string;
    corridorId: string | null;
    observedAtIso: string;
    observedSource: string;
    recommendedAction: string;
    reason: string;
    expectedOutcome: string;
    confidence: number;
    observedVehicleCount: number;
    observedQueueEstimate: number;
    simulatedQueueEstimate: number;
    agreesWithObservedNeeds: boolean;
  }>,
) {
  try {
    if (records.length === 0) return [];
    const values = records.slice(0, 50).map((r) => ({
      userId: actor.id,
      datasetId,
      ...r,
    }));
    return await db.insert(shadowModeRecords).values(values).returning();
  } catch (error) {
    console.error('Database createShadowModeRecordsBatch failed:', error);
    throw new Error('Failed to persist shadow-mode records.', { cause: error });
  }
}

export async function deleteShadowModeRecord(recordId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(shadowModeRecords.id, recordId)
        : and(eq(shadowModeRecords.id, recordId), eq(shadowModeRecords.userId, actor.id));
    const result = await db.delete(shadowModeRecords).where(whereClause).returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database deleteShadowModeRecord failed:', error);
    throw new Error('Failed to delete shadow-mode record.', { cause: error });
  }
}

// ── Module 10: Operations, Error Tracking (Scrubbed), Alerting & Role-Scoped Audit Logs ──

export async function recordOperationalError(input: {
  userId?: number | null;
  severity: 'warning' | 'error' | 'critical';
  component: string;
  errorCode: string;
  message: string;
  correlationId?: string | null;
  endpoint?: string | null;
  httpMethod?: string | null;
  statusCode?: number | null;
}) {
  try {
    const cleanMsg = sanitizeOperationalText(input.message, 420);
    const cleanEndpoint = input.endpoint ? sanitizeOperationalText(input.endpoint, 140) : null;
    const cleanCode = sanitizeOperationalText(input.errorCode, 64);

    // Deduplicate identical unresolved error signatures by incrementing occurrenceCount
    const existing = await db
      .select()
      .from(operationalErrors)
      .where(
        and(
          eq(operationalErrors.component, input.component),
          eq(operationalErrors.errorCode, cleanCode),
          eq(operationalErrors.resolved, false),
        ),
      )
      .orderBy(desc(operationalErrors.createdAt))
      .limit(1);

    if (existing[0] && existing[0].message === cleanMsg) {
      const updated = await db
        .update(operationalErrors)
        .set({
          occurrenceCount: existing[0].occurrenceCount + 1,
          lastOccurredAt: new Date(),
          correlationId: input.correlationId ?? existing[0].correlationId,
        })
        .where(eq(operationalErrors.id, existing[0].id))
        .returning();
      return updated[0];
    }

    const inserted = await db
      .insert(operationalErrors)
      .values({
        userId: input.userId ?? null,
        severity: input.severity,
        component: input.component,
        errorCode: cleanCode,
        message: cleanMsg,
        correlationId: input.correlationId ?? null,
        endpoint: cleanEndpoint,
        httpMethod: input.httpMethod ?? null,
        statusCode: input.statusCode ?? null,
      })
      .returning();
    return inserted[0];
  } catch (error) {
    console.error('Database recordOperationalError failed:', error);
    return null;
  }
}

export async function listOperationalErrors(actor: DbActor, limit = 50) {
  try {
    const base = db.select().from(operationalErrors);
    const filtered =
      actor.role === 'admin'
        ? base
        : base.where(eq(operationalErrors.userId, actor.id));
    return await filtered.orderBy(desc(operationalErrors.lastOccurredAt)).limit(limit);
  } catch (error) {
    console.error('Database listOperationalErrors failed:', error);
    throw new Error('Failed to load operational errors.', { cause: error });
  }
}

export async function resolveOperationalError(errorId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(operationalErrors.id, errorId)
        : and(eq(operationalErrors.id, errorId), eq(operationalErrors.userId, actor.id));
    const updated = await db
      .update(operationalErrors)
      .set({ resolved: true, resolvedAt: new Date() })
      .where(whereClause)
      .returning();
    return updated[0] ?? null;
  } catch (error) {
    console.error('Database resolveOperationalError failed:', error);
    throw new Error('Failed to resolve operational error.', { cause: error });
  }
}

export async function listOperationalAlerts(actor: DbActor, limit = 50) {
  try {
    const base = db.select().from(operationalAlerts);
    const filtered =
      actor.role === 'admin'
        ? base
        : base.where(eq(operationalAlerts.userId, actor.id));
    return await filtered.orderBy(desc(operationalAlerts.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listOperationalAlerts failed:', error);
    throw new Error('Failed to load operational alerts.', { cause: error });
  }
}

export async function upsertOperationalAlert(input: {
  userId?: number | null;
  ruleKey: string;
  severity: 'info' | 'warning' | 'critical';
  component: string;
  title: string;
  message: string;
  measuredValue: number | null;
  thresholdValue: number | null;
}) {
  try {
    const userFilter =
      input.userId !== undefined && input.userId !== null
        ? eq(operationalAlerts.userId, input.userId)
        : isNull(operationalAlerts.userId);
    const existing = await db
      .select()
      .from(operationalAlerts)
      .where(
        and(
          userFilter,
          eq(operationalAlerts.ruleKey, input.ruleKey),
          sql`${operationalAlerts.status} IN ('open', 'acknowledged')`,
        ),
      )
      .orderBy(desc(operationalAlerts.createdAt))
      .limit(1);

    if (existing[0]) {
      const updated = await db
        .update(operationalAlerts)
        .set({
          message: sanitizeOperationalText(input.message, 400),
          measuredValue: input.measuredValue,
          thresholdValue: input.thresholdValue,
          updatedAt: new Date(),
        })
        .where(eq(operationalAlerts.id, existing[0].id))
        .returning();
      return updated[0];
    }

    const inserted = await db
      .insert(operationalAlerts)
      .values({
        userId: input.userId ?? null,
        ruleKey: input.ruleKey,
        severity: input.severity,
        status: 'open',
        component: input.component,
        title: sanitizeOperationalText(input.title, 160),
        message: sanitizeOperationalText(input.message, 400),
        measuredValue: input.measuredValue,
        thresholdValue: input.thresholdValue,
      })
      .returning();
    return inserted[0];
  } catch (error) {
    console.error('Database upsertOperationalAlert failed:', error);
    return null;
  }
}

export async function transitionOperationalAlert(
  alertId: number,
  actor: DbActor,
  nextStatus: 'acknowledged' | 'resolved',
) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(operationalAlerts.id, alertId)
        : and(eq(operationalAlerts.id, alertId), eq(operationalAlerts.userId, actor.id));

    const patch =
      nextStatus === 'acknowledged'
        ? {
            status: 'acknowledged',
            acknowledgedByUid: actor.uid,
            acknowledgedByEmail: actor.email,
            acknowledgedAt: new Date(),
            updatedAt: new Date(),
          }
        : {
            status: 'resolved',
            resolvedByUid: actor.uid,
            resolvedAt: new Date(),
            updatedAt: new Date(),
          };

    const updated = await db
      .update(operationalAlerts)
      .set(patch)
      .where(whereClause)
      .returning();
    return updated[0] ?? null;
  } catch (error) {
    console.error('Database transitionOperationalAlert failed:', error);
    throw new Error('Failed to update operational alert.', { cause: error });
  }
}

export async function getLatestAlertThresholdConfig() {
  try {
    const rows = await db
      .select()
      .from(alertThresholdConfigs)
      .orderBy(desc(alertThresholdConfigs.updatedAt))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database getLatestAlertThresholdConfig failed:', error);
    return null;
  }
}

export async function saveAlertThresholdConfig(
  actor: DbActor,
  config: {
    maxDbLatencyMs: number;
    maxWsDisconnectsPerMinute: number;
    maxStaleTelemetryRatioPct: number;
    maxPredictionMae: number;
    maxSimTickDurationMs: number;
    maxApiErrorRatePct: number;
    cvErrorTriggerCount: number;
  },
) {
  try {
    const rows = await db
      .insert(alertThresholdConfigs)
      .values({
        updatedByUserId: actor.id,
        ...config,
      })
      .returning();
    return rows[0];
  } catch (error) {
    console.error('Database saveAlertThresholdConfig failed:', error);
    throw new Error('Failed to save alert threshold configuration.', { cause: error });
  }
}

export async function recordAuditLog(input: {
  actor: DbActor;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  summary: string;
  details?: Record<string, unknown>;
  correlationId?: string | null;
}) {
  try {
    const inserted = await db
      .insert(auditLogs)
      .values({
        actorUserId: input.actor.id,
        actorUid: input.actor.uid,
        actorEmail: input.actor.email,
        actorRole: input.actor.role,
        action: input.action,
        entityType: input.entityType,
        entityId:
          input.entityId !== undefined && input.entityId !== null
            ? String(input.entityId)
            : null,
        summary: sanitizeOperationalText(input.summary, 320),
        details: sanitizeOperationalMetadata(input.details),
        correlationId: input.correlationId ?? null,
      })
      .returning();
    return inserted[0];
  } catch (error) {
    console.error('Database recordAuditLog failed:', error);
    return null;
  }
}

export async function listAuditLogs(actor: DbActor, limit = 80) {
  try {
    const base = db.select().from(auditLogs);
    const filtered =
      actor.role === 'admin'
        ? base
        : base.where(eq(auditLogs.actorUserId, actor.id));
    return await filtered.orderBy(desc(auditLogs.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listAuditLogs failed:', error);
    throw new Error('Failed to load audit logs.', { cause: error });
  }
}

// ── Module 11: Traffic Incidents, Recommendation Reviews, Pilot Configs & Reports ──

export async function listTrafficIncidents(actor: DbActor, limit = 60) {
  try {
    const base = db.select().from(trafficIncidents);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(trafficIncidents.userId, actor.id));
    return await filtered.orderBy(desc(trafficIncidents.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listTrafficIncidents failed:', error);
    throw new Error('Failed to load traffic incidents.', { cause: error });
  }
}

export async function createTrafficIncident(
  actor: DbActor,
  input: {
    title: string;
    description: string;
    category: string;
    severity: string;
    intersectionId: string | null;
    corridorId: string | null;
    assignedToEmail: string | null;
  },
) {
  try {
    const rows = await db
      .insert(trafficIncidents)
      .values({
        userId: actor.id,
        title: input.title,
        description: input.description,
        category: input.category,
        severity: input.severity,
        status: 'open',
        intersectionId: input.intersectionId,
        corridorId: input.corridorId,
        assignedToEmail: input.assignedToEmail,
      })
      .returning();
    return rows[0];
  } catch (error) {
    console.error('Database createTrafficIncident failed:', error);
    throw new Error('Failed to create traffic incident.', { cause: error });
  }
}

export async function updateTrafficIncident(
  incidentId: number,
  actor: DbActor,
  patch: {
    status?: 'open' | 'investigating' | 'resolved';
    assignedToEmail?: string | null;
    resolutionNotes?: string | null;
  },
) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(trafficIncidents.id, incidentId)
        : and(eq(trafficIncidents.id, incidentId), eq(trafficIncidents.userId, actor.id));

    const updateFields: Record<string, unknown> = {
      updatedAt: new Date(),
    };
    if (patch.status !== undefined) {
      updateFields.status = patch.status;
      if (patch.status === 'resolved') {
        updateFields.resolvedAt = new Date();
      }
    }
    if (patch.assignedToEmail !== undefined) {
      updateFields.assignedToEmail = patch.assignedToEmail;
    }
    if (patch.resolutionNotes !== undefined) {
      updateFields.resolutionNotes = patch.resolutionNotes;
    }

    const updated = await db
      .update(trafficIncidents)
      .set(updateFields)
      .where(whereClause)
      .returning();
    return updated[0] ?? null;
  } catch (error) {
    console.error('Database updateTrafficIncident failed:', error);
    throw new Error('Failed to update traffic incident.', { cause: error });
  }
}

export async function deleteTrafficIncident(incidentId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(trafficIncidents.id, incidentId)
        : and(eq(trafficIncidents.id, incidentId), eq(trafficIncidents.userId, actor.id));
    const deleted = await db.delete(trafficIncidents).where(whereClause).returning();
    return deleted[0] ?? null;
  } catch (error) {
    console.error('Database deleteTrafficIncident failed:', error);
    throw new Error('Failed to delete traffic incident.', { cause: error });
  }
}

export async function listRecommendationReviews(actor: DbActor, limit = 60) {
  try {
    const base = db.select().from(recommendationReviews);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(recommendationReviews.userId, actor.id));
    return await filtered.orderBy(desc(recommendationReviews.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listRecommendationReviews failed:', error);
    throw new Error('Failed to load recommendation reviews.', { cause: error });
  }
}

export async function createRecommendationReview(
  actor: DbActor,
  input: {
    sourceModule: string;
    candidateKey: string;
    intersectionId: string | null;
    corridorId: string | null;
    recommendationTitle: string;
    rationale: string;
    decision: 'approved_shadow_mode' | 'approved_simulation' | 'rejected' | 'deferred';
    reviewerNotes: string | null;
  },
) {
  try {
    const rows = await db
      .insert(recommendationReviews)
      .values({
        userId: actor.id,
        sourceModule: input.sourceModule,
        candidateKey: input.candidateKey,
        intersectionId: input.intersectionId,
        corridorId: input.corridorId,
        recommendationTitle: input.recommendationTitle,
        rationale: input.rationale,
        decision: input.decision,
        reviewerEmail: actor.email,
        reviewerNotes: input.reviewerNotes,
        physicalControlBlocked: true,
      })
      .returning();
    return rows[0];
  } catch (error) {
    console.error('Database createRecommendationReview failed:', error);
    throw new Error('Failed to save recommendation review.', { cause: error });
  }
}

export async function listPilotConfigs() {
  try {
    return await db.select().from(pilotConfigs).orderBy(desc(pilotConfigs.createdAt)).limit(20);
  } catch (error) {
    console.error('Database listPilotConfigs failed:', error);
    throw new Error('Failed to load pilot configurations.', { cause: error });
  }
}

export async function createPilotConfig(
  actor: DbActor,
  input: {
    pilotName: string;
    corridorIds: string[];
    intersectionIds: string[];
    operatingMode: 'shadow_mode' | 'simulation_only';
    startDateIso: string;
    endDateIso: string;
    notes: string | null;
    isActive: boolean;
  },
) {
  try {
    return await db.transaction(async (tx) => {
      if (input.isActive) {
        await tx.update(pilotConfigs).set({ isActive: false, updatedAt: new Date() });
      }
      const rows = await tx
        .insert(pilotConfigs)
        .values({
          createdByUserId: actor.id,
          pilotName: input.pilotName,
          corridorIds: input.corridorIds,
          intersectionIds: input.intersectionIds,
          operatingMode: input.operatingMode,
          physicalHardwareLocked: true,
          startDateIso: input.startDateIso,
          endDateIso: input.endDateIso,
          notes: input.notes,
          isActive: input.isActive,
        })
        .returning();
      return rows[0];
    });
  } catch (error) {
    console.error('Database createPilotConfig failed:', error);
    throw new Error('Failed to save pilot configuration.', { cause: error });
  }
}

export async function listPilotReports(actor: DbActor, limit = 30) {
  try {
    const base = db.select().from(pilotReports);
    const filtered =
      actor.role === 'admin' ? base : base.where(eq(pilotReports.userId, actor.id));
    return await filtered.orderBy(desc(pilotReports.createdAt)).limit(limit);
  } catch (error) {
    console.error('Database listPilotReports failed:', error);
    throw new Error('Failed to load pilot reports.', { cause: error });
  }
}

export async function createPilotReport(
  actor: DbActor,
  input: {
    pilotConfigId: number | null;
    title: string;
    periodLabel: string;
    reportData: Record<string, unknown>;
    markdownSummary: string;
  },
) {
  try {
    const rows = await db
      .insert(pilotReports)
      .values({
        userId: actor.id,
        pilotConfigId: input.pilotConfigId,
        title: input.title,
        periodLabel: input.periodLabel,
        reportData: input.reportData,
        markdownSummary: input.markdownSummary,
      })
      .returning();
    return rows[0];
  } catch (error) {
    console.error('Database createPilotReport failed:', error);
    throw new Error('Failed to persist pilot report.', { cause: error });
  }
}

export async function deletePilotReport(reportId: number, actor: DbActor) {
  try {
    const whereClause =
      actor.role === 'admin'
        ? eq(pilotReports.id, reportId)
        : and(eq(pilotReports.id, reportId), eq(pilotReports.userId, actor.id));
    const deleted = await db.delete(pilotReports).where(whereClause).returning();
    return deleted[0] ?? null;
  } catch (error) {
    console.error('Database deletePilotReport failed:', error);
    throw new Error('Failed to delete pilot report.', { cause: error });
  }
}


