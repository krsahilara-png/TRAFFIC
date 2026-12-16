import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  role: text('role').notNull().default('operator'), // 'admin' | 'operator'
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const roadClosures = pgTable(
  'road_closures',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    segmentId: text('segment_id').notNull(),
    reason: text('reason').notNull(),
    severity: text('severity').notNull().default('full'), // 'full' | 'partial'
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('road_closures_user_active_created_idx').on(table.userId, table.active, table.createdAt),
    index('road_closures_user_segment_active_idx').on(table.userId, table.segmentId, table.active),
  ],
);

export const signalOverrides = pgTable(
  'signal_overrides',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    intersectionId: text('intersection_id').notNull(),
    controlMode: text('control_mode').notNull().default('adaptive'),
    greenNsSeconds: integer('green_ns_seconds').notNull().default(30),
    greenEwSeconds: integer('green_ew_seconds').notNull().default(30),
    spillbackGuard: boolean('spillback_guard').notNull().default(true),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('signal_overrides_user_intersection_uidx').on(
      table.userId,
      table.intersectionId,
    ),
    index('signal_overrides_user_updated_idx').on(table.userId, table.updatedAt),
  ],
);

export const emergencyDispatches = pgTable(
  'emergency_dispatches',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    unitCode: text('unit_code').notNull(),
    vehicleType: text('vehicle_type').notNull(), // 'ambulance' | 'fire_tender' | 'police_escort'
    originId: text('origin_id').notNull(),
    destinationId: text('destination_id').notNull(),
    routeIntersectionIds: jsonb('route_intersection_ids').$type<string[]>().notNull(),
    estimatedEtaSeconds: doublePrecision('estimated_eta_seconds').notNull(),
    status: text('status').notNull().default('active'), // 'active' | 'completed' | 'cancelled'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('emergency_dispatches_user_created_idx').on(table.userId, table.createdAt),
  ],
);

export const benchmarkRuns = pgTable(
  'benchmark_runs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    name: text('name').notNull(),
    seed: integer('seed').notNull(),
    demandMultiplier: doublePrecision('demand_multiplier').notNull(),
    steps: integer('steps').notNull(),
    fixedAvgWaitSec: doublePrecision('fixed_avg_wait_sec').notNull(),
    adaptiveAvgWaitSec: doublePrecision('adaptive_avg_wait_sec').notNull(),
    fixedThroughput: integer('fixed_throughput').notNull(),
    adaptiveThroughput: integer('adaptive_throughput').notNull(),
    fixedMaxQueue: integer('fixed_max_queue').notNull(),
    adaptiveMaxQueue: integer('adaptive_max_queue').notNull(),
    waitReductionPct: doublePrecision('wait_reduction_pct').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('benchmark_runs_user_created_idx').on(table.userId, table.createdAt),
  ],
);

export const cameraSources = pgTable(
  'camera_sources',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    cameraCode: text('camera_code').notNull(),
    intersectionId: text('intersection_id').notNull(),
    direction: text('direction').notNull(), // 'N' | 'S' | 'E' | 'W'
    sourceType: text('source_type').notNull().default('local_video_upload'),
    streamUrlPlaceholder: text('stream_url_placeholder'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('camera_sources_user_created_idx').on(table.userId, table.createdAt),
    index('camera_sources_user_code_idx').on(table.userId, table.cameraCode),
  ],
);

/**
 * Stores ONLY video metadata and aggregated CV processing summaries (never raw video frames or blobs).
 */
export const cvAnalysisSessions = pgTable(
  'cv_analysis_sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    intersectionId: text('intersection_id').notNull(),
    videoFileName: text('video_file_name').notNull(),
    videoMimeType: text('video_mime_type').notNull(),
    videoFileSizeBytes: integer('video_file_size_bytes').notNull(),
    videoDurationSec: doublePrecision('video_duration_sec').notNull(),
    videoWidth: integer('video_width').notNull(),
    videoHeight: integer('video_height').notNull(),
    modelName: text('model_name').notNull(),
    executionProvider: text('execution_provider').notNull(),
    processedFrames: integer('processed_frames').notNull(),
    avgProcessingFps: doublePrecision('avg_processing_fps').notNull(),
    meanConfidence: doublePrecision('mean_confidence').notNull(),
    totalCrossings: integer('total_crossings').notNull(),
    directionCounts: jsonb('direction_counts').$type<Record<string, number>>().notNull(),
    classCounts: jsonb('class_counts').$type<Record<string, number>>().notNull(),
    calibrated: boolean('calibrated').notNull().default(false),
    calibratedAvgSpeedKmh: doublePrecision('calibrated_avg_speed_kmh'),
    maxQueueCount: integer('max_queue_count').notNull().default(0),
    congestionLevel: text('congestion_level').notNull().default('free'),
    measuredAtIso: text('measured_at_iso').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('cv_analysis_sessions_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 6: Versioned, safety-bounded adaptive controller parameter configurations with active & rollback tracking.
 */
export const optimizationParameterConfigs = pgTable(
  'optimization_parameter_configs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    versionLabel: text('version_label').notNull(),
    name: text('name').notNull(),
    parameters: jsonb('parameters').$type<Record<string, number>>().notNull(),
    isActive: boolean('is_active').notNull().default(false),
    rolledBackFromId: integer('rolled_back_from_id'),
    notes: text('notes'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('opt_param_configs_user_created_idx').on(table.userId, table.createdAt),
    index('opt_param_configs_user_active_idx').on(table.userId, table.isActive),
  ],
);

/**
 * Module 6: Controlled optimization & 4-way benchmark experiment metadata and results (never stores raw video frames).
 */
export const optimizationExperiments = pgTable(
  'optimization_experiments',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    name: text('name').notNull(),
    seed: integer('seed').notNull(),
    demandMultiplier: doublePrecision('demand_multiplier').notNull(),
    steps: integer('steps').notNull(),
    telemetrySource: text('telemetry_source').notNull(),
    configVersion: text('config_version').notNull(),
    baselineConfigVersion: text('baseline_config_version').notNull(),
    bestParameters: jsonb('best_parameters').$type<Record<string, number>>().notNull(),
    fourWayResults: jsonb('four_way_results').$type<Record<string, unknown> | null>(),
    candidateSummaries: jsonb('candidate_summaries').$type<Array<Record<string, unknown>>>().notNull(),
    safetyViolations: integer('safety_violations').notNull().default(0),
    assessment: text('assessment').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('opt_experiments_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 6: Observed-vs-predicted traffic prediction accuracy evaluations.
 */
export const predictionEvaluations = pgTable(
  'prediction_evaluations',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    experimentId: integer('experiment_id').references(() => optimizationExperiments.id, {
      onDelete: 'set null',
    }),
    intersectionId: text('intersection_id').notNull(),
    approach: text('approach').notNull(),
    horizonSec: integer('horizon_sec').notNull(),
    dataSource: text('data_source').notNull(),
    matchedSamples: integer('matched_samples').notNull(),
    mae: doublePrecision('mae'),
    rmse: doublePrecision('rmse'),
    mapePct: doublePrecision('mape_pct'),
    bias: doublePrecision('bias'),
    excludedZeroActuals: integer('excluded_zero_actuals').notNull().default(0),
    evaluatedAtIso: text('evaluated_at_iso').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('prediction_evals_user_created_idx').on(table.userId, table.createdAt),
    index('prediction_evals_experiment_idx').on(table.experimentId),
  ],
);

/**
 * Module 6: Persisted transparent signal decision explanation records.
 */
export const signalDecisionExplanations = pgTable(
  'signal_decision_explanations',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    intersectionId: text('intersection_id').notNull(),
    approachAxis: text('approach_axis').notNull(), // 'NS' | 'EW'
    signalPhase: text('signal_phase').notNull(),
    controlMode: text('control_mode').notNull(),
    activeSource: text('active_source').notNull(),
    selectedGreenSec: integer('selected_green_sec').notNull(),
    queuePressure: doublePrecision('queue_pressure').notNull(),
    predictedArrivals: doublePrecision('predicted_arrivals').notNull(),
    downstreamCapacityPct: doublePrecision('downstream_capacity_pct').notNull(),
    cameraConfidence: doublePrecision('camera_confidence'),
    telemetryAgeSec: doublePrecision('telemetry_age_sec'),
    constraintsApplied: jsonb('constraints_applied').$type<string[]>().notNull(),
    explanationSummary: text('explanation_summary').notNull(),
    decisionPayload: jsonb('decision_payload').$type<Record<string, unknown>>().notNull(),
    recordedAtIso: text('recorded_at_iso').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('signal_explanations_user_created_idx').on(table.userId, table.createdAt),
    index('signal_explanations_user_intersection_idx').on(table.userId, table.intersectionId),
  ],
);

/**
 * Module 7: Persisted multi-intersection cooperative coordination plans & explanations (no video frames).
 */
export const coordinationPlans = pgTable(
  'coordination_plans',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    name: text('name').notNull(),
    overallStatus: text('overall_status').notNull(),
    participatingIntersections: jsonb('participating_intersections').$type<string[]>().notNull(),
    corridorCount: integer('corridor_count').notNull(),
    confidence: doublePrecision('confidence').notNull(),
    uncertaintyPct: doublePrecision('uncertainty_pct').notNull(),
    safetyConstraints: jsonb('safety_constraints').$type<string[]>().notNull(),
    planPayload: jsonb('plan_payload').$type<Record<string, unknown>>().notNull(),
    recordedAtIso: text('recorded_at_iso').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('coordination_plans_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 7: Persisted corridor green-wave optimization results.
 */
export const corridorOptimizations = pgTable(
  'corridor_optimizations',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    corridorId: text('corridor_id').notNull(),
    corridorName: text('corridor_name').notNull(),
    dominantDirection: text('dominant_direction').notNull(),
    sharedCycleSec: integer('shared_cycle_sec').notNull(),
    status: text('status').notNull(),
    progressionIndexPct: doublePrecision('progression_index_pct').notNull(),
    corridorTravelSec: doublePrecision('corridor_travel_sec').notNull(),
    fallbackToIndividual: boolean('fallback_to_individual').notNull().default(false),
    signalTimings: jsonb('signal_timings').$type<Array<Record<string, unknown>>>().notNull(),
    recordedAtIso: text('recorded_at_iso').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('corridor_opts_user_created_idx').on(table.userId, table.createdAt),
    index('corridor_opts_user_corridor_idx').on(table.userId, table.corridorId),
  ],
);

/**
 * Module 7: Persisted city-wide network state & congestion propagation snapshots.
 */
export const networkStateSnapshots = pgTable(
  'network_state_snapshots',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    tick: integer('tick').notNull(),
    overallStatus: text('overall_status').notNull(),
    networkRiskLevel: text('network_risk_level').notNull(),
    networkRiskScore: doublePrecision('network_risk_score').notNull(),
    spatialImbalancePct: doublePrecision('spatial_imbalance_pct').notNull(),
    propagatingEdgeCount: integer('propagating_edge_count').notNull(),
    activeClosures: integer('active_closures').notNull().default(0),
    activeEmergencies: integer('active_emergencies').notNull().default(0),
    summaryPayload: jsonb('summary_payload').$type<Record<string, unknown>>().notNull(),
    recordedAtIso: text('recorded_at_iso').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('network_snapshots_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 7: Persisted cooperative emergency corridor plans & conflict resolutions.
 */
export const emergencyCorridorPlans = pgTable(
  'emergency_corridor_plans',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    unitCode: text('unit_code').notNull(),
    vehicleType: text('vehicle_type').notNull(),
    originId: text('origin_id').notNull(),
    destinationId: text('destination_id').notNull(),
    replanned: boolean('replanned').notNull().default(false),
    conflictsResolvedCount: integer('conflicts_resolved_count').notNull().default(0),
    totalRemainingEtaSec: doublePrecision('total_remaining_eta_sec').notNull(),
    safetyVerified: boolean('safety_verified').notNull().default(true),
    scheduleSteps: jsonb('schedule_steps').$type<Array<Record<string, unknown>>>().notNull(),
    recordedAtIso: text('recorded_at_iso').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('emergency_corridor_plans_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 7: Persisted multi-seed, multi-demand network optimization benchmark experiments.
 */
export const networkOptimizationExperiments = pgTable(
  'network_optimization_experiments',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    name: text('name').notNull(),
    seeds: jsonb('seeds').$type<number[]>().notNull(),
    demandLevels: jsonb('demand_levels').$type<number[]>().notNull(),
    steps: integer('steps').notNull(),
    totalSafetyViolations: integer('total_safety_violations').notNull().default(0),
    aggregates: jsonb('aggregates').$type<Record<string, unknown>>().notNull(),
    runsSummary: jsonb('runs_summary').$type<Array<Record<string, unknown>>>().notNull(),
    assessment: text('assessment').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('network_experiments_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 9: Validated external CSV/GeoJSON traffic observation datasets for Digital Twin verification.
 */
export const trafficDatasets = pgTable(
  'traffic_datasets',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    name: text('name').notNull(),
    format: text('format').notNull(), // 'csv' | 'geojson'
    sourceAttribution: text('source_attribution').notNull(),
    versionLabel: text('version_label').notNull(),
    recordCount: integer('record_count').notNull(),
    rejectedCount: integer('rejected_count').notNull().default(0),
    duplicateCount: integer('duplicate_count').notNull().default(0),
    uncalibratedCount: integer('uncalibrated_count').notNull().default(0),
    qualityScore: doublePrecision('quality_score').notNull(),
    intersectionIds: jsonb('intersection_ids').$type<string[]>().notNull(),
    records: jsonb('records').$type<Array<Record<string, unknown>>>().notNull(),
    validationSummary: jsonb('validation_summary').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('traffic_datasets_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 9: Bounded Digital Twin calibration experiments with active/rollback versioning.
 */
export const calibrationExperiments = pgTable(
  'calibration_experiments',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    datasetId: integer('dataset_id').references(() => trafficDatasets.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    configVersion: text('config_version').notNull(),
    baselineConfigVersion: text('baseline_config_version').notNull(),
    baselineParameters: jsonb('baseline_parameters').$type<Record<string, unknown>>().notNull(),
    calibratedParameters: jsonb('calibrated_parameters').$type<Record<string, unknown>>().notNull(),
    baselineMetrics: jsonb('baseline_metrics').$type<Record<string, unknown>>().notNull(),
    calibratedMetrics: jsonb('calibrated_metrics').$type<Record<string, unknown>>().notNull(),
    driftDetected: boolean('drift_detected').notNull().default(false),
    safetyViolations: integer('safety_violations').notNull().default(0),
    isActive: boolean('is_active').notNull().default(false),
    rolledBackFromId: integer('rolled_back_from_id'),
    assessment: text('assessment').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('calibration_exps_user_created_idx').on(table.userId, table.createdAt),
    index('calibration_exps_user_active_idx').on(table.userId, table.isActive),
  ],
);

/**
 * Module 9: Non-actuating Shadow Mode decision records evaluated against external observations.
 */
export const shadowModeRecords = pgTable(
  'shadow_mode_records',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    datasetId: integer('dataset_id').references(() => trafficDatasets.id, {
      onDelete: 'set null',
    }),
    intersectionId: text('intersection_id').notNull(),
    corridorId: text('corridor_id'),
    observedAtIso: text('observed_at_iso').notNull(),
    observedSource: text('observed_source').notNull(),
    recommendedAction: text('recommended_action').notNull(),
    reason: text('reason').notNull(),
    expectedOutcome: text('expected_outcome').notNull(),
    confidence: doublePrecision('confidence').notNull(),
    observedVehicleCount: doublePrecision('observed_vehicle_count').notNull(),
    observedQueueEstimate: doublePrecision('observed_queue_estimate').notNull(),
    simulatedQueueEstimate: doublePrecision('simulated_queue_estimate').notNull(),
    agreesWithObservedNeeds: boolean('agrees_with_observed_needs').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('shadow_mode_user_created_idx').on(table.userId, table.createdAt),
    index('shadow_mode_user_intersection_idx').on(table.userId, table.intersectionId),
  ],
);

/**
 * Module 10: Scrubbed structured operational error logs (tokens/credentials strictly stripped).
 */
export const operationalErrors = pgTable(
  'operational_errors',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    severity: text('severity').notNull().default('error'), // 'warning' | 'error' | 'critical'
    component: text('component').notNull(),
    errorCode: text('error_code').notNull(),
    message: text('message').notNull(),
    correlationId: text('correlation_id'),
    endpoint: text('endpoint'),
    httpMethod: text('http_method'),
    statusCode: integer('status_code'),
    occurrenceCount: integer('occurrence_count').notNull().default(1),
    resolved: boolean('resolved').notNull().default(false),
    resolvedAt: timestamp('resolved_at'),
    lastOccurredAt: timestamp('last_occurred_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('operational_errors_resolved_created_idx').on(table.resolved, table.createdAt),
    index('operational_errors_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 10: Configurable operational alerts with acknowledge and resolve lifecycle.
 */
export const operationalAlerts = pgTable(
  'operational_alerts',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    ruleKey: text('rule_key').notNull(),
    severity: text('severity').notNull().default('warning'), // 'info' | 'warning' | 'critical'
    status: text('status').notNull().default('open'), // 'open' | 'acknowledged' | 'resolved'
    component: text('component').notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    measuredValue: doublePrecision('measured_value'),
    thresholdValue: doublePrecision('threshold_value'),
    acknowledgedByUid: text('acknowledged_by_uid'),
    acknowledgedByEmail: text('acknowledged_by_email'),
    acknowledgedAt: timestamp('acknowledged_at'),
    resolvedByUid: text('resolved_by_uid'),
    resolvedAt: timestamp('resolved_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('operational_alerts_status_created_idx').on(table.status, table.createdAt),
    index('operational_alerts_user_status_idx').on(table.userId, table.status),
  ],
);

/**
 * Module 10: Admin-configured operational alert thresholds.
 */
export const alertThresholdConfigs = pgTable(
  'alert_threshold_configs',
  {
    id: serial('id').primaryKey(),
    updatedByUserId: integer('updated_by_user_id')
      .references(() => users.id)
      .notNull(),
    maxDbLatencyMs: doublePrecision('max_db_latency_ms').notNull().default(750),
    maxWsDisconnectsPerMinute: integer('max_ws_disconnects_per_minute').notNull().default(25),
    maxStaleTelemetryRatioPct: doublePrecision('max_stale_telemetry_ratio_pct').notNull().default(50),
    maxPredictionMae: doublePrecision('max_prediction_mae').notNull().default(6.5),
    maxSimTickDurationMs: doublePrecision('max_sim_tick_duration_ms').notNull().default(250),
    maxApiErrorRatePct: doublePrecision('max_api_error_rate_pct').notNull().default(10),
    cvErrorTriggerCount: integer('cv_error_trigger_count').notNull().default(1),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('alert_threshold_updated_idx').on(table.updatedAt),
  ],
);

/**
 * Module 10: Role-scoped immutable operational & governance audit logs.
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorUid: text('actor_uid').notNull(),
    actorEmail: text('actor_email').notNull(),
    actorRole: text('actor_role').notNull(), // 'admin' | 'operator'
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    summary: text('summary').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    correlationId: text('correlation_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('audit_logs_actor_created_idx').on(table.actorUserId, table.createdAt),
    index('audit_logs_entity_created_idx').on(table.entityType, table.createdAt),
  ],
);

/**
 * Module 11: Traffic operational incident tracking lifecycle.
 */
export const trafficIncidents = pgTable(
  'traffic_incidents',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    category: text('category').notNull(), // congestion_surge | camera_outage | road_closure | emergency_corridor | spillback_risk | manual_override
    severity: text('severity').notNull().default('medium'), // low | medium | high | critical
    status: text('status').notNull().default('open'), // open | investigating | resolved
    intersectionId: text('intersection_id'),
    corridorId: text('corridor_id'),
    assignedToEmail: text('assigned_to_email'),
    resolutionNotes: text('resolution_notes'),
    resolvedAt: timestamp('resolved_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('traffic_incidents_user_status_idx').on(table.userId, table.status),
    index('traffic_incidents_created_idx').on(table.createdAt),
  ],
);

/**
 * Module 11: Human-in-the-loop operator review decisions (strictly non-actuating physical signals).
 */
export const recommendationReviews = pgTable(
  'recommendation_reviews',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    sourceModule: text('source_module').notNull(), // explainable_ai | cooperative_coordination
    candidateKey: text('candidate_key').notNull(),
    intersectionId: text('intersection_id'),
    corridorId: text('corridor_id'),
    recommendationTitle: text('recommendation_title').notNull(),
    rationale: text('rationale').notNull(),
    decision: text('decision').notNull(), // approved_shadow_mode | approved_simulation | rejected | deferred
    reviewerEmail: text('reviewer_email').notNull(),
    reviewerNotes: text('reviewer_notes'),
    physicalControlBlocked: boolean('physical_control_blocked').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('recommendation_reviews_user_created_idx').on(table.userId, table.createdAt),
  ],
);

/**
 * Module 11: Admin-governed pilot deployment scope & safety lock configurations.
 */
export const pilotConfigs = pgTable(
  'pilot_configs',
  {
    id: serial('id').primaryKey(),
    createdByUserId: integer('created_by_user_id')
      .references(() => users.id)
      .notNull(),
    pilotName: text('pilot_name').notNull(),
    corridorIds: jsonb('corridor_ids').$type<string[]>().notNull(),
    intersectionIds: jsonb('intersection_ids').$type<string[]>().notNull(),
    operatingMode: text('operating_mode').notNull().default('shadow_mode'), // shadow_mode | simulation_only
    physicalHardwareLocked: boolean('physical_hardware_locked').notNull().default(true),
    startDateIso: text('start_date_iso').notNull(),
    endDateIso: text('end_date_iso').notNull(),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('pilot_configs_active_idx').on(table.isActive, table.createdAt),
  ],
);

/**
 * Module 11: Automated pilot evaluation reports with strict provenance separation.
 */
export const pilotReports = pgTable(
  'pilot_reports',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    pilotConfigId: integer('pilot_config_id').references(() => pilotConfigs.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    periodLabel: text('period_label').notNull(),
    reportData: jsonb('report_data').$type<Record<string, unknown>>().notNull(),
    markdownSummary: text('markdown_summary').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('pilot_reports_user_created_idx').on(table.userId, table.createdAt),
  ],
);

export const usersRelations = relations(users, ({ many }) => ({
  roadClosures: many(roadClosures),
  signalOverrides: many(signalOverrides),
  emergencyDispatches: many(emergencyDispatches),
  benchmarkRuns: many(benchmarkRuns),
  cameraSources: many(cameraSources),
  cvAnalysisSessions: many(cvAnalysisSessions),
  optimizationParameterConfigs: many(optimizationParameterConfigs),
  optimizationExperiments: many(optimizationExperiments),
  predictionEvaluations: many(predictionEvaluations),
  signalDecisionExplanations: many(signalDecisionExplanations),
  coordinationPlans: many(coordinationPlans),
  corridorOptimizations: many(corridorOptimizations),
  networkStateSnapshots: many(networkStateSnapshots),
  emergencyCorridorPlans: many(emergencyCorridorPlans),
  networkOptimizationExperiments: many(networkOptimizationExperiments),
  trafficDatasets: many(trafficDatasets),
  calibrationExperiments: many(calibrationExperiments),
  shadowModeRecords: many(shadowModeRecords),
  operationalErrors: many(operationalErrors),
  operationalAlerts: many(operationalAlerts),
  auditLogs: many(auditLogs),
  trafficIncidents: many(trafficIncidents),
  recommendationReviews: many(recommendationReviews),
  pilotConfigs: many(pilotConfigs),
  pilotReports: many(pilotReports),
}));


