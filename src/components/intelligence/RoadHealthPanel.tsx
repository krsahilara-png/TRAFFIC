import { useMemo, useState } from 'react';
import { Map as MapIcon, Plus, Trash2, Wrench } from 'lucide-react';
import {
  BUTTON_GHOST,
  BUTTON_PRIMARY,
  DataTableContainer,
  EmptyState,
  INPUT_CLS,
  KpiCard,
  NoticeBanner,
  ProvenanceChip,
  SectionCard,
  SELECT_CLS,
  StatusBadge,
  TABLE_HEAD_CLS,
  TABLE_TD_CLS,
  TABLE_TH_CLS,
  TABLE_TR_CLS,
} from '../ui/ControlRoomPrimitives.tsx';
import { useToast } from '../ui/ToastProvider.tsx';
import {
  buildRoadHealthSummary,
  loadManualRoadIssues,
  saveManualRoadIssues,
  type ManualRoadIssue,
  type RoadIssueCategory,
} from '../../intelligence/roadHealth.ts';
import type {
  BhopalNetworkGraph,
  NavSectionId,
  RoadClosureRecord,
  RoutePrediction,
  SimulationSnapshot,
} from '../../types/traffic.ts';

interface RoadHealthPanelProps {
  network: BhopalNetworkGraph;
  snapshot: SimulationSnapshot | null;
  persistedClosures: RoadClosureRecord[];
  onShowRouteOnMap: (route: RoutePrediction) => void;
  onNavigate: (section: NavSectionId) => void;
}

const CATEGORY_LABELS: Record<RoadIssueCategory, string> = {
  pothole_surface: 'Surface / Pothole',
  scheduled_maintenance: 'Scheduled Maintenance',
  waterlogging: 'Waterlogging',
  utility_work: 'Utility / Trench Work',
  construction_barricade: 'Construction Barricade',
};

export function RoadHealthPanel({
  network,
  snapshot,
  persistedClosures,
  onShowRouteOnMap,
  onNavigate,
}: RoadHealthPanelProps) {
  const { pushToast } = useToast();
  const [manualIssues, setManualIssues] = useState<ManualRoadIssue[]>(() =>
    loadManualRoadIssues(),
  );
  const [segmentId, setSegmentId] = useState(network.segments[0]?.id ?? 'seg-board-mpnagar');
  const [category, setCategory] = useState<RoadIssueCategory>('scheduled_maintenance');
  const [severity, setSeverity] = useState<'low' | 'medium' | 'high'>('medium');
  const [description, setDescription] = useState('');

  const summary = useMemo(
    () =>
      buildRoadHealthSummary({
        network,
        snapshot,
        persistedClosures,
        manualIssues,
      }),
    [network, snapshot, persistedClosures, manualIssues],
  );

  const handleAddIssue = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = description.trim();
    if (!trimmed) return;
    const next: ManualRoadIssue = {
      id: `issue-${Date.now()}`,
      segmentId,
      category,
      description: trimmed,
      severity,
      reportedAtIso: new Date().toISOString(),
      source: 'MANUAL',
    };
    const updated = [next, ...manualIssues];
    setManualIssues(updated);
    saveManualRoadIssues(updated);
    setDescription('');
    pushToast({ tone: 'success', title: 'Manual road issue recorded locally' });
  };

  const handleRemoveIssue = (id: string) => {
    const updated = manualIssues.filter((i) => i.id !== id);
    setManualIssues(updated);
    saveManualRoadIssues(updated);
  };

  return (
    <div className="space-y-5">
      <NoticeBanner tone="info">
        Municipal PWD / BMC maintenance feeds are <strong>UNCONFIGURED_FEED</strong>. Only active simulation closures, authenticated Cloud SQL closures, and operator-entered manual reports are shown below — no municipal maintenance records are fabricated.
      </NoticeBanner>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label="Open Segments"
          value={`${summary.openCount}/${summary.totalSegments}`}
          tone="good"
          subtext="Normal modeled capacity"
        />
        <KpiCard
          label="Active Closures"
          value={summary.fullClosuresCount + summary.partialClosuresCount}
          tone={summary.fullClosuresCount > 0 ? 'critical' : 'warning'}
          subtext={`${summary.fullClosuresCount} full · ${summary.partialClosuresCount} partial`}
        />
        <KpiCard
          label="Affected Corridors"
          value={summary.affectedCorridorNames.length}
          tone={summary.affectedCorridorNames.length > 0 ? 'warning' : 'default'}
          subtext="Impacted by closures/issues"
        />
        <KpiCard
          label="Manual Issue Reports"
          value={manualIssues.length}
          subtext="Stored locally (MANUAL)"
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Manual Issue Entry Form */}
        <SectionCard
          className="xl:col-span-4"
          title={
            <span className="flex items-center gap-2">
              <Wrench className="w-4 h-4 text-[var(--uf-warning-fg)]" />
              <span>Log Manual Road Issue</span>
            </span>
          }
          subtitle="Tagged MANUAL in local operator storage (not verified municipal PWD data)."
          right={<ProvenanceChip kind="MANUAL" />}
        >
          <form onSubmit={handleAddIssue} className="space-y-3 text-xs">
            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Road Segment</span>
              <select
                value={segmentId}
                onChange={(e) => setSegmentId(e.target.value)}
                className={SELECT_CLS}
              >
                {network.segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Category</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as RoadIssueCategory)}
                  className={SELECT_CLS}
                >
                  {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 block">
                <span className="text-[var(--uf-text-secondary)]">Severity</span>
                <select
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as 'low' | 'medium' | 'high')}
                  className={SELECT_CLS}
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </label>
            </div>
            <label className="space-y-1 block">
              <span className="text-[var(--uf-text-secondary)]">Issue Details</span>
              <input
                type="text"
                required
                maxLength={180}
                placeholder="e.g., Eastbound lane resurfacing near barrier"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={INPUT_CLS}
              />
            </label>
            <button type="submit" className={`${BUTTON_PRIMARY} w-full`}>
              <Plus className="w-3.5 h-3.5" />
              <span>Record Manual Issue</span>
            </button>
          </form>

          {manualIssues.length > 0 && (
            <div className="pt-3 border-t border-[var(--uf-border)] space-y-2 text-xs">
              <div className="text-[11px] font-medium text-[var(--uf-text-secondary)]">
                Recorded Manual Reports
              </div>
              {manualIssues.slice(0, 6).map((item) => {
                const segName =
                  network.segments.find((s) => s.id === item.segmentId)?.name ?? item.segmentId;
                return (
                  <div
                    key={item.id}
                    className="rounded-lg bg-[var(--uf-bg)] border border-[var(--uf-border)] p-2.5 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-medium text-[var(--uf-text-primary)] truncate">
                        {segName}
                      </div>
                      <div className="text-[11px] text-[var(--uf-text-secondary)]">
                        {CATEGORY_LABELS[item.category]} · {item.description}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveIssue(item.id)}
                      aria-label="Delete manual road report"
                      className={BUTTON_GHOST}
                    >
                      <Trash2 className="w-3.5 h-3.5 text-[var(--uf-error-fg)]" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </SectionCard>

        {/* Segment Health & Closure Impact Matrix */}
        <SectionCard
          className="xl:col-span-8"
          title="Bhopal Road Health & Corridor Impact Matrix"
          subtitle="Live closure status, capacity impact, provenance source, and estimated detour routes."
        >
          {summary.items.length === 0 ? (
            <EmptyState title="No segments loaded" description="Bhopal road graph is unavailable." />
          ) : (
            <DataTableContainer className="max-h-[480px] overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className={TABLE_HEAD_CLS}>
                    <th className={TABLE_TH_CLS}>Segment / Corridor</th>
                    <th className={TABLE_TH_CLS}>Status</th>
                    <th className={`${TABLE_TH_CLS} text-right`}>Cap Loss</th>
                    <th className={TABLE_TH_CLS}>Source</th>
                    <th className={TABLE_TH_CLS}>Detour</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.items.map((item) => (
                    <tr key={item.segmentId} className={TABLE_TR_CLS}>
                      <td className={TABLE_TD_CLS}>
                        <div className="font-medium text-[var(--uf-text-primary)]">
                          {item.segmentName}
                        </div>
                        <div className="text-[11px] text-[var(--uf-text-muted)]">
                          {item.corridorName}
                          {item.closureReason ? ` · ${item.closureReason}` : ''}
                        </div>
                      </td>
                      <td className={TABLE_TD_CLS}>
                        <StatusBadge
                          tone={
                            item.status === 'full_closure'
                              ? 'critical'
                              : item.status === 'partial_closure' || item.status === 'reported_issue'
                                ? 'warning'
                                : 'good'
                          }
                        >
                          {item.status === 'full_closure'
                            ? 'Full Closure'
                            : item.status === 'partial_closure'
                              ? 'Partial 50%'
                              : item.status === 'reported_issue'
                                ? `${item.issues.length} Issue${item.issues.length > 1 ? 's' : ''}`
                                : 'Open'}
                        </StatusBadge>
                      </td>
                      <td className={`${TABLE_TD_CLS} text-right font-mono tabular-nums`}>
                        {item.capacityReductionPct > 0 ? `-${item.capacityReductionPct}%` : '0%'}
                      </td>
                      <td className={TABLE_TD_CLS}>
                        <ProvenanceChip
                          kind={
                            item.dataSource === 'PERSISTED_DB'
                              ? 'DB'
                              : item.dataSource === 'MANUAL'
                                ? 'MANUAL'
                                : 'SIMULATED'
                          }
                        />
                      </td>
                      <td className={TABLE_TD_CLS}>
                        {item.alternativeRoute ? (
                          <button
                            type="button"
                            onClick={() => {
                              onShowRouteOnMap(item.alternativeRoute!);
                              onNavigate('map');
                            }}
                            className="inline-flex items-center gap-1 text-[var(--uf-accent-bright)] hover:underline whitespace-nowrap"
                          >
                            <MapIcon className="w-3 h-3" />
                            <span>
                              +{item.alternativeEtaDeltaSec ?? 0}s alt
                            </span>
                          </button>
                        ) : (
                          <span className="text-[var(--uf-text-muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableContainer>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
