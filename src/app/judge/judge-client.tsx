'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  getJudgeOverviewAction,
  getJudgeSubmissionDownloadUrlAction,
  getJudgeIntegrityReportAction,
  triggerJudgeIntegrityScanAction,
} from '@/app/actions/judge';
import {
  getEvaluationSheetAction,
  saveEvaluationDraftAction,
  submitScoreSheetAction,
  finalizeEvaluationAction,
  recuseJudgeAction,
} from '@/app/actions/scoring';
import {
  JudgeDeskOverview,
  JudgeRoundAssignment,
  AssignedTeamItem,
  IntegrityReport,
} from '@/server/dal/judge';

interface CriterionScoreState {
  scoreAwarded: number | '';
  notes: string;
}

export default function JudgeDeskClient({ user }: { user?: any }) {
  // 1. Overview and Queue State
  const [overview, setOverview] = useState<JudgeDeskOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState<boolean>(true);
  const [selectedRoundId, setSelectedRoundId] = useState<string>('');
  const [selectedTeamId, setSelectedTeamId] = useState<string>('');

  // 2. Evaluation Sheet State
  const [evaluationSheet, setEvaluationSheet] = useState<any | null>(null);
  const [loadingSheet, setLoadingSheet] = useState<boolean>(false);
  const [scores, setScores] = useState<Record<string, CriterionScoreState>>({});
  const [feedback, setFeedback] = useState<string>('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [isDirty, setIsDirty] = useState<boolean>(false);

  // 3. Action Progress State
  const [isSavingDraft, setIsSavingDraft] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isFinalizing, setIsFinalizing] = useState<boolean>(false);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);
  const [notification, setNotification] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  // 4. Modals
  const [showRecusalModal, setShowRecusalModal] = useState<boolean>(false);
  const [recusalReason, setRecusalReason] = useState<string>('');
  const [isRecusing, setIsRecusing] = useState<boolean>(false);
  const [showFinalizeModal, setShowFinalizeModal] = useState<boolean>(false);
  const [showIntegrityModal, setShowIntegrityModal] = useState<boolean>(false);
  const [integrityReport, setIntegrityReport] = useState<IntegrityReport | null>(null);
  const [loadingIntegrity, setLoadingIntegrity] = useState<boolean>(false);
  const [scanningIntegrity, setScanningIntegrity] = useState<boolean>(false);

  // Load Judge Overview
  const loadOverview = useCallback(
    async (preferredTeamId?: string, preferredRoundId?: string) => {
      setLoadingOverview(true);
      try {
        const res = await getJudgeOverviewAction();
        if (res.success && res.data) {
          setOverview(res.data);
          const assignments = res.data.assignments;
          if (assignments.length > 0) {
            const roundToSelect =
              preferredRoundId && assignments.some((a) => a.roundId === preferredRoundId)
                ? preferredRoundId
                : selectedRoundId && assignments.some((a) => a.roundId === selectedRoundId)
                ? selectedRoundId
                : assignments[0].roundId;
            setSelectedRoundId(roundToSelect);

            const currentAssignment =
              assignments.find((a) => a.roundId === roundToSelect) || assignments[0];
            if (currentAssignment.teams.length > 0) {
              const teamToSelect =
                preferredTeamId && currentAssignment.teams.some((t) => t.teamId === preferredTeamId)
                  ? preferredTeamId
                  : selectedTeamId && currentAssignment.teams.some((t) => t.teamId === selectedTeamId)
                  ? selectedTeamId
                  : currentAssignment.teams[0].teamId;
              setSelectedTeamId(teamToSelect);
            } else {
              setSelectedTeamId('');
            }
          }
        } else {
          setNotification({
            type: 'error',
            message: res.error || 'Failed to load judge assignments',
          });
        }
      } catch (err: any) {
        setNotification({
          type: 'error',
          message: err.message || 'Error loading judge assignments',
        });
      } finally {
        setLoadingOverview(false);
      }
    },
    [selectedRoundId, selectedTeamId]
  );

  useEffect(() => {
    loadOverview();
  }, []);

  // Load Evaluation Sheet for Selected Team & Round
  const loadSheet = useCallback(async (teamId: string, roundId: string) => {
    if (!teamId || !roundId) {
      setEvaluationSheet(null);
      return;
    }
    setLoadingSheet(true);
    setFieldErrors({});
    try {
      const res = await getEvaluationSheetAction(teamId, roundId);
      if (res.success && res.data) {
        setEvaluationSheet(res.data);
        const initialScores: Record<string, CriterionScoreState> = {};
        const savedScoresMap = new Map<string, any>(
          (res.data.criterionScores || []).map((cs: any) => [cs.criterionId, cs])
        );

        for (const crit of res.data.scoringRule.criteria) {
          const existing = savedScoresMap.get(crit.id);
          initialScores[crit.id] = {
            scoreAwarded: existing ? existing.scoreAwarded : '',
            notes: existing?.notes || '',
          };
        }
        setScores(initialScores);
        setFeedback(res.data.judgeFeedback || '');
        setIsDirty(false);
      } else {
        setEvaluationSheet(null);
        if (!res.error?.includes('No accepted submission')) {
          setNotification({
            type: 'error',
            message: res.error || 'Failed to load evaluation sheet',
          });
        }
      }
    } catch (err: any) {
      setEvaluationSheet(null);
      setNotification({
        type: 'error',
        message: err.message || 'Error loading evaluation sheet',
      });
    } finally {
      setLoadingSheet(false);
    }
  }, []);

  // When selected round or team changes, load the sheet
  useEffect(() => {
    if (selectedTeamId && selectedRoundId) {
      // Check if team is recused or has no submission
      const currentRoundAssignment = overview?.assignments.find((a) => a.roundId === selectedRoundId);
      const currentTeam = currentRoundAssignment?.teams.find((t) => t.teamId === selectedTeamId);

      if (currentTeam?.status === 'RECUSED' || !currentTeam?.hasSubmission) {
        setEvaluationSheet(null);
        setLoadingSheet(false);
      } else {
        loadSheet(selectedTeamId, selectedRoundId);
      }
    } else {
      setEvaluationSheet(null);
    }
  }, [selectedTeamId, selectedRoundId, overview, loadSheet]);

  // Team Navigation with Unsaved Changes Guard
  const handleSelectTeam = (newTeamId: string) => {
    if (newTeamId === selectedTeamId) return;
    if (isDirty) {
      const confirmSwitch = window.confirm(
        'You have unsaved changes in this evaluation. Discard changes and switch teams?'
      );
      if (!confirmSwitch) return;
    }
    setSelectedTeamId(newTeamId);
    setIsDirty(false);
    setFieldErrors({});
    setNotification(null);
  };

  // Round Navigation with Unsaved Changes Guard
  const handleSelectRound = (newRoundId: string) => {
    if (newRoundId === selectedRoundId) return;
    if (isDirty) {
      const confirmSwitch = window.confirm(
        'You have unsaved changes in this evaluation. Discard changes and switch rounds?'
      );
      if (!confirmSwitch) return;
    }
    setSelectedRoundId(newRoundId);
    setIsDirty(false);
    setFieldErrors({});
    setNotification(null);
    const assign = overview?.assignments.find((a) => a.roundId === newRoundId);
    if (assign && assign.teams.length > 0) {
      setSelectedTeamId(assign.teams[0].teamId);
    } else {
      setSelectedTeamId('');
    }
  };

  // Handle Score Input Change
  const handleScoreChange = (criterionId: string, valStr: string, maxMarks: number) => {
    setIsDirty(true);
    const numVal = valStr === '' ? '' : parseFloat(valStr);
    setScores((prev) => ({
      ...prev,
      [criterionId]: {
        ...prev[criterionId],
        scoreAwarded: numVal,
      },
    }));

    // Inline field validation
    if (numVal !== '' && (numVal < 0 || numVal > maxMarks || isNaN(numVal))) {
      setFieldErrors((prev) => ({
        ...prev,
        [criterionId]: `Score must be between 0 and ${maxMarks}`,
      }));
    } else {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[criterionId];
        return next;
      });
    }
  };

  // Handle Notes Input Change
  const handleNotesChange = (criterionId: string, notes: string) => {
    setIsDirty(true);
    setScores((prev) => ({
      ...prev,
      [criterionId]: {
        ...prev[criterionId],
        notes,
      },
    }));
  };

  // Live Weighted Aggregate Preview
  const calculateAggregatePreview = (): string => {
    if (!evaluationSheet?.scoringRule?.criteria) return '—';
    const criteriaList = evaluationSheet.scoringRule.criteria;
    const aggregation = evaluationSheet.scoringRule.criterionAggregation;

    let totalWeight = 0;
    let weightedSum = 0;
    let rawSum = 0;
    let count = 0;

    for (const crit of criteriaList) {
      const item = scores[crit.id];
      const val = typeof item?.scoreAwarded === 'number' ? item.scoreAwarded : 0;
      const weight = Number(crit.weight) || 1.0;

      rawSum += val;
      weightedSum += val * weight;
      totalWeight += weight;
      count++;
    }

    if (count === 0) return '0.00';

    if (aggregation === 'SUM') {
      return rawSum.toFixed(evaluationSheet.scoringRule.roundingDecimals || 2);
    } else if (aggregation === 'AVERAGE') {
      return (rawSum / count).toFixed(evaluationSheet.scoringRule.roundingDecimals || 2);
    } else {
      const denom = totalWeight > 0 ? totalWeight : count;
      return (weightedSum / denom).toFixed(evaluationSheet.scoringRule.roundingDecimals || 2);
    }
  };

  // Field Completeness & Range Validation
  const validateAllCriteria = (): boolean => {
    if (!evaluationSheet?.scoringRule?.criteria) return false;
    const errors: Record<string, string> = {};
    let valid = true;

    for (const crit of evaluationSheet.scoringRule.criteria) {
      const item = scores[crit.id];
      if (item?.scoreAwarded === '' || item?.scoreAwarded === undefined || item?.scoreAwarded === null) {
        errors[crit.id] = `Score is required for "${crit.name}"`;
        valid = false;
      } else if (item.scoreAwarded < 0 || item.scoreAwarded > crit.maxMarks) {
        errors[crit.id] = `Score must be between 0 and ${crit.maxMarks}`;
        valid = false;
      }
    }

    setFieldErrors(errors);
    if (!valid) {
      setNotification({
        type: 'error',
        message: 'Please complete all required scoring criteria within valid rubric bounds.',
      });
    }
    return valid;
  };

  // Action: Save Draft
  const handleSaveDraft = async () => {
    if (!selectedTeamId || !selectedRoundId) return;
    setIsSavingDraft(true);
    setNotification(null);

    const scoresPayload: Array<{ criterionId: string; scoreAwarded: number; notes?: string }> = [];
    for (const [criterionId, item] of Object.entries(scores)) {
      if (typeof item.scoreAwarded === 'number') {
        scoresPayload.push({
          criterionId,
          scoreAwarded: item.scoreAwarded,
          notes: item.notes || undefined,
        });
      }
    }

    try {
      const res = await saveEvaluationDraftAction(
        selectedTeamId,
        selectedRoundId,
        scoresPayload.length > 0 ? scoresPayload : undefined,
        feedback.trim() || undefined
      );

      if (res.success && res.data) {
        setNotification({
          type: 'success',
          message: 'Evaluation draft saved successfully. You can return and resume anytime.',
        });
        setIsDirty(false);
        await Promise.all([
          loadSheet(selectedTeamId, selectedRoundId),
          loadOverview(selectedTeamId, selectedRoundId),
        ]);
      } else {
        setNotification({
          type: 'error',
          message: res.error || 'Failed to save evaluation draft',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Error saving evaluation draft',
      });
    } finally {
      setIsSavingDraft(false);
    }
  };

  // Action: Submit Evaluation
  const handleSubmitEvaluation = async () => {
    if (!validateAllCriteria()) return;
    if (!evaluationSheet?.evaluationId) {
      setNotification({ type: 'error', message: 'No active evaluation sheet found.' });
      return;
    }

    setIsSubmitting(true);
    setNotification(null);

    const scoresPayload = evaluationSheet.scoringRule.criteria.map((crit: any) => ({
      criterionId: crit.id,
      scoreAwarded: Number(scores[crit.id]?.scoreAwarded ?? 0),
      notes: scores[crit.id]?.notes || undefined,
    }));

    try {
      const res = await submitScoreSheetAction(
        evaluationSheet.evaluationId,
        scoresPayload,
        feedback.trim() || undefined,
        selectedTeamId
      );

      if (res.success && res.data) {
        setNotification({
          type: 'success',
          message: `Evaluation submitted! Status: SUBMITTED | Recorded score: ${res.data.totalScore}. You can now finalize to freeze ordinary editing.`,
        });
        setIsDirty(false);
        await Promise.all([
          loadSheet(selectedTeamId, selectedRoundId),
          loadOverview(selectedTeamId, selectedRoundId),
        ]);
      } else {
        setNotification({
          type: 'error',
          message: res.error || 'Failed to submit evaluation',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Error submitting evaluation',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Action: Finalize Evaluation
  const handleFinalizeEvaluation = async () => {
    if (!validateAllCriteria()) return;
    if (!evaluationSheet?.evaluationId) {
      setNotification({ type: 'error', message: 'No active evaluation sheet found.' });
      return;
    }

    setIsFinalizing(true);
    setNotification(null);
    setShowFinalizeModal(false);

    const scoresPayload = evaluationSheet.scoringRule.criteria.map((crit: any) => ({
      criterionId: crit.id,
      scoreAwarded: Number(scores[crit.id]?.scoreAwarded ?? 0),
      notes: scores[crit.id]?.notes || undefined,
    }));

    try {
      const res = await finalizeEvaluationAction(
        evaluationSheet.evaluationId,
        scoresPayload,
        feedback.trim() || undefined,
        selectedTeamId
      );

      if (res.success && res.data) {
        setNotification({
          type: 'success',
          message: `Evaluation officially finalized! Status: FINALIZED | Score: ${res.data.totalScore} committed to cryptographic audit ledger. Ordinary editing is locked.`,
        });
        setIsDirty(false);
        await Promise.all([
          loadSheet(selectedTeamId, selectedRoundId),
          loadOverview(selectedTeamId, selectedRoundId),
        ]);
      } else {
        setNotification({
          type: 'error',
          message: res.error || 'Failed to finalize evaluation',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Error finalizing evaluation',
      });
    } finally {
      setIsFinalizing(false);
    }
  };

  // Action: Deliverable Download
  const handleDownloadDeliverable = async (submissionVersionId: string) => {
    if (!submissionVersionId) return;
    setIsDownloading(true);
    setNotification(null);
    try {
      const res = await getJudgeSubmissionDownloadUrlAction(submissionVersionId);
      if (res.success && res.data?.downloadUrl) {
        window.open(res.data.downloadUrl, '_blank');
      } else {
        setNotification({
          type: 'error',
          message: res.error || 'Failed to generate deliverable download link',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Error downloading deliverable',
      });
    } finally {
      setIsDownloading(false);
    }
  };

  // Action: Open AI Integrity Breakdown Modal
  const handleOpenIntegrityModal = async (submissionVersionId: string) => {
    if (!submissionVersionId) return;
    setShowIntegrityModal(true);
    setLoadingIntegrity(true);
    setIntegrityReport(null);
    try {
      const res = await getJudgeIntegrityReportAction(submissionVersionId);
      if (res.success && res.data) {
        setIntegrityReport(res.data);
      } else {
        setNotification({
          type: 'error',
          message: res.error || 'Failed to load AI integrity report',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Error loading AI integrity report',
      });
    } finally {
      setLoadingIntegrity(false);
    }
  };

  // Action: Trigger / Retry AI Integrity Scan
  const handleTriggerIntegrityScan = async (submissionVersionId: string) => {
    if (!submissionVersionId) return;
    setScanningIntegrity(true);
    try {
      const res = await triggerJudgeIntegrityScanAction(submissionVersionId);
      if (res.success && res.data) {
        setIntegrityReport(res.data);
        await loadOverview(selectedTeamId, selectedRoundId);
      } else {
        setNotification({
          type: 'error',
          message: res.error || 'Failed to run AI integrity scan',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Error running AI integrity scan',
      });
    } finally {
      setScanningIntegrity(false);
    }
  };

  // Action: Recusal
  const handleRecuse = async () => {
    if (!recusalReason.trim()) {
      alert('Please enter a valid conflict of interest reason (e.g. prior mentorship, shared institution).');
      return;
    }
    const currentAssignment = overview?.assignments.find((a) => a.roundId === selectedRoundId);
    if (!currentAssignment || !selectedTeamId) return;

    setIsRecusing(true);
    setNotification(null);

    try {
      const res = await recuseJudgeAction(currentAssignment.id, selectedTeamId, recusalReason.trim());
      if (res.success) {
        setShowRecusalModal(false);
        setRecusalReason('');
        setNotification({
          type: 'success',
          message: 'Conflict of interest registered. You have been successfully recused from evaluating this team.',
        });
        setIsDirty(false);
        await loadOverview();
      } else {
        setNotification({
          type: 'error',
          message: res.error || 'Failed to register recusal',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Error processing recusal',
      });
    } finally {
      setIsRecusing(false);
    }
  };

  // Helper resolvers for current context
  const currentRoundAssignment: JudgeRoundAssignment | undefined =
    overview?.assignments.find((a) => a.roundId === selectedRoundId);
  const currentTeamItem: AssignedTeamItem | undefined =
    currentRoundAssignment?.teams.find((t) => t.teamId === selectedTeamId);

  const isLocked =
    currentTeamItem?.status === 'RECUSED' ||
    evaluationSheet?.status === 'FINALIZED';

  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Header Banner */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#1e293b', padding: '20px 24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', background: '#7c3aed', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
              BLIND JUDGE DESK
            </span>
            <span style={{ fontSize: '11px', background: '#064e3b', color: '#a7f3d0', padding: '2px 6px', borderRadius: '4px', fontWeight: '600' }}>
              Double-Blind Projection
            </span>
            {isDirty && (
              <span style={{ fontSize: '11px', background: '#78350f', color: '#fde68a', padding: '2px 6px', borderRadius: '4px', fontWeight: '600' }}>
                ● Unsaved Changes
              </span>
            )}
          </div>
          <h2 style={{ margin: '8px 0 4px 0', fontSize: '22px' }}>
            {currentTeamItem ? `Evaluating: ${currentTeamItem.teamCode}` : 'Judge Workspace'}
          </h2>
          <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
            Evaluator: <strong style={{ color: '#f8fafc' }}>{user?.fullName || user?.username || 'Judge'}</strong> | Blinded evaluation with strict cross-judge score confidentiality.
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>AGGREGATE PREVIEW</div>
          <div style={{ fontSize: '28px', fontWeight: 'bold', color: '#a78bfa' }}>
            {calculateAggregatePreview()}
          </div>
          <div style={{ fontSize: '11px', color: '#64748b' }}>Banker&apos;s Rounding (PL/pgSQL)</div>
        </div>
      </div>

      {/* Notifications */}
      {notification && (
        <div
          style={{
            padding: '14px 18px',
            borderRadius: '8px',
            fontSize: '14px',
            background:
              notification.type === 'success'
                ? '#064e3b'
                : notification.type === 'info'
                ? '#1e3a8a'
                : '#7f1d1d',
            color:
              notification.type === 'success'
                ? '#a7f3d0'
                : notification.type === 'info'
                ? '#bfdbfe'
                : '#fecaca',
            border: `1px solid ${
              notification.type === 'success'
                ? '#059669'
                : notification.type === 'info'
                ? '#2563eb'
                : '#dc2626'
            }`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{notification.message}</span>
          <button
            onClick={() => setNotification(null)}
            style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: '16px' }}
          >
            ✕
          </button>
        </div>
      )}

      {/* ASSIGNED WORK QUEUE */}
      <div style={{ background: '#1e293b', padding: '20px 24px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 'bold', color: '#f8fafc' }}>
            Assigned Judging Queue
          </h3>
          <button
            onClick={() => loadOverview(selectedTeamId, selectedRoundId)}
            disabled={loadingOverview}
            style={{ background: '#334155', border: 'none', color: '#cbd5e1', padding: '6px 12px', borderRadius: '6px', fontSize: '12px', cursor: 'pointer', fontWeight: '600' }}
          >
            {loadingOverview ? 'Refreshing...' : '🔄 Refresh Queue'}
          </button>
        </div>

        {/* Round Selection Tabs */}
        {loadingOverview && !overview ? (
          <div style={{ padding: '20px', textAlign: 'center', color: '#94a3b8' }}>Loading assignments...</div>
        ) : overview?.assignments.length === 0 ? (
          <div style={{ padding: '24px', textAlign: 'center', color: '#94a3b8', background: '#0f172a', borderRadius: '8px' }}>
            No competition rounds or teams currently assigned to your judge account.
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '4px' }}>
              {overview?.assignments.map((assignment) => (
                <button
                  key={assignment.roundId}
                  onClick={() => handleSelectRound(assignment.roundId)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px',
                    border: 'none',
                    background: selectedRoundId === assignment.roundId ? '#7c3aed' : '#0f172a',
                    color: selectedRoundId === assignment.roundId ? '#fff' : '#94a3b8',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Round {assignment.roundNumber}: {assignment.roundTitle} ({assignment.teams.length} teams)
                </button>
              ))}
            </div>

            {/* Team Queue Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '12px' }}>
              {currentRoundAssignment?.teams.map((t) => {
                const isSelected = selectedTeamId === t.teamId;
                const isRecused = t.status === 'RECUSED';
                const statusBadgeBg =
                  isRecused
                    ? '#7f1d1d'
                    : t.evaluationStatus === 'FINALIZED'
                    ? '#064e3b'
                    : t.evaluationStatus === 'SUBMITTED'
                    ? '#1e3a8a'
                    : t.evaluationStatus === 'REOPENED'
                    ? '#581c87'
                    : t.evaluationStatus === 'DRAFT'
                    ? '#78350f'
                    : '#334155';

                const statusBadgeColor =
                  isRecused
                    ? '#fecaca'
                    : t.evaluationStatus === 'FINALIZED'
                    ? '#a7f3d0'
                    : t.evaluationStatus === 'SUBMITTED'
                    ? '#93c5fd'
                    : t.evaluationStatus === 'REOPENED'
                    ? '#f5d0fe'
                    : t.evaluationStatus === 'DRAFT'
                    ? '#fde68a'
                    : '#94a3b8';

                return (
                  <div
                    key={t.teamId}
                    onClick={() => handleSelectTeam(t.teamId)}
                    style={{
                      background: isSelected ? '#1e1b4b' : '#0f172a',
                      padding: '14px',
                      borderRadius: '8px',
                      border: isSelected ? '2px solid #7c3aed' : '1px solid #334155',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 'bold', fontSize: '15px', color: '#38bdf8' }}>
                        {t.teamCode}
                      </span>
                      <span
                        style={{
                          fontSize: '11px',
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontWeight: 'bold',
                          background: statusBadgeBg,
                          color: statusBadgeColor,
                        }}
                      >
                        {isRecused ? 'RECUSED' : t.evaluationStatus}
                      </span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: '#94a3b8' }}>
                      <span>
                        {t.hasSubmission ? (
                          <span style={{ color: '#34d399' }}>● Deliverable Ready</span>
                        ) : (
                          <span style={{ color: '#f87171' }}>○ No Deliverable</span>
                        )}
                      </span>
                      {t.totalScore !== null && (
                        <span style={{ fontWeight: 'bold', color: '#a78bfa' }}>
                          Score: {t.totalScore}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* EVALUATION SHEET & DELIVERABLE INSPECTION */}
      {loadingSheet ? (
        <div style={{ background: '#1e293b', padding: '40px', borderRadius: '12px', textAlign: 'center', color: '#94a3b8', border: '1px solid #334155' }}>
          Loading scoring criteria and evaluation records...
        </div>
      ) : !currentTeamItem ? (
        <div style={{ background: '#1e293b', padding: '40px', borderRadius: '12px', textAlign: 'center', color: '#94a3b8', border: '1px solid #334155' }}>
          Select an assigned team from the queue above to open the evaluation sheet.
        </div>
      ) : currentTeamItem.status === 'RECUSED' ? (
        <div style={{ background: '#1e293b', padding: '32px', borderRadius: '12px', border: '1px solid #7f1d1d', textAlign: 'center' }}>
          <div style={{ fontSize: '36px', marginBottom: '12px' }}>⚠️</div>
          <h3 style={{ margin: '0 0 8px 0', color: '#fca5a5' }}>Conflict of Interest Recusal Active</h3>
          <p style={{ margin: '0 0 16px 0', fontSize: '14px', color: '#cbd5e1' }}>
            You have recused yourself from evaluating <strong>{currentTeamItem.teamCode}</strong>.
          </p>
          {currentTeamItem.recusalReason && (
            <div style={{ display: 'inline-block', background: '#450a0a', padding: '10px 18px', borderRadius: '8px', color: '#fca5a5', fontSize: '13px', border: '1px solid #991b1b' }}>
              Reason: &quot;{currentTeamItem.recusalReason}&quot;
            </div>
          )}
        </div>
      ) : !currentTeamItem.hasSubmission ? (
        <div style={{ background: '#1e293b', padding: '36px', borderRadius: '12px', border: '1px solid #334155', textAlign: 'center' }}>
          <div style={{ fontSize: '36px', marginBottom: '12px' }}>📁</div>
          <h3 style={{ margin: '0 0 8px 0', color: '#f8fafc' }}>Deliverable Not Submitted Yet</h3>
          <p style={{ margin: 0, fontSize: '14px', color: '#94a3b8', maxWidth: '500px', marginInline: 'auto' }}>
            Team <strong>{currentTeamItem.teamCode}</strong> has not submitted their deliverable for this round yet. Scoring criteria will automatically unlock once a submission is accepted.
          </p>
        </div>
      ) : (
        <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Deliverable Inspection Card */}
          <div style={{ background: '#0f172a', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: '12px', color: '#94a3b8', fontWeight: 'bold' }}>OFFICIAL TEAM DELIVERABLE:</div>
              <div style={{ fontSize: '15px', fontWeight: 'bold', color: '#f8fafc', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <span>📄 {currentTeamItem.submissionFileName || 'Accepted Submission Payload'}</span>
                {currentTeamItem.integrityCheck && currentTeamItem.integrityCheck.status === 'COMPLETED' && currentTeamItem.integrityCheck.aiProbability !== null && (
                  <span
                    style={{
                      fontSize: '12px',
                      padding: '3px 10px',
                      borderRadius: '999px',
                      fontWeight: 'bold',
                      background:
                        currentTeamItem.integrityCheck.aiProbability >= 75
                          ? '#7f1d1d'
                          : currentTeamItem.integrityCheck.aiProbability >= 50
                          ? '#78350f'
                          : '#064e3b',
                      color:
                        currentTeamItem.integrityCheck.aiProbability >= 75
                          ? '#fecaca'
                          : currentTeamItem.integrityCheck.aiProbability >= 50
                          ? '#fde68a'
                          : '#a7f3d0',
                      border: `1px solid ${
                        currentTeamItem.integrityCheck.aiProbability >= 75
                          ? '#ef4444'
                          : currentTeamItem.integrityCheck.aiProbability >= 50
                          ? '#f59e0b'
                          : '#10b981'
                      }`,
                    }}
                  >
                    AI Likely: {currentTeamItem.integrityCheck.aiProbability.toFixed(0)}%
                    {currentTeamItem.integrityCheck.flagged ? ' (Flagged)' : ''}
                  </span>
                )}
                {(!currentTeamItem.integrityCheck ||
                  currentTeamItem.integrityCheck.status === 'PENDING' ||
                  currentTeamItem.integrityCheck.status === 'PROCESSING') && (
                  <span style={{ fontSize: '12px', padding: '3px 10px', borderRadius: '999px', background: '#1e293b', color: '#94a3b8', border: '1px solid #475569' }}>
                    AI Scan: {currentTeamItem.integrityCheck?.status === 'PROCESSING' ? 'Analyzing...' : 'Pending'}
                  </span>
                )}
                {currentTeamItem.integrityCheck?.status === 'FAILED' && (
                  <span style={{ fontSize: '12px', padding: '3px 10px', borderRadius: '999px', background: '#450a0a', color: '#fca5a5', border: '1px solid #991b1b' }}>
                    AI Scan: Failed
                  </span>
                )}
              </div>
            </div>
            {currentTeamItem.submissionVersionId && (
              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <button
                  onClick={() => handleOpenIntegrityModal(currentTeamItem.submissionVersionId!)}
                  style={{
                    background: '#334155',
                    color: '#f8fafc',
                    border: '1px solid #475569',
                    padding: '8px 14px',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  🔍 View AI Breakdown
                </button>
                <button
                  onClick={() => handleDownloadDeliverable(currentTeamItem.submissionVersionId!)}
                  disabled={isDownloading}
                  style={{
                    background: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    padding: '8px 18px',
                    borderRadius: '6px',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: isDownloading ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  {isDownloading ? 'Opening...' : '📥 Open Deliverable'}
                </button>
              </div>
            )}
          </div>

          {/* Lifecycle Status Banners */}
          {evaluationSheet?.status === 'FINALIZED' && (
            <div style={{ background: '#064e3b', border: '1px solid #059669', color: '#a7f3d0', padding: '12px 16px', borderRadius: '8px', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>🔒</span>
              <div>
                <strong>Finalized & Locked:</strong> This evaluation has been committed to the cryptographic audit ledger. Ordinary edits are disabled unless authorized and reopened by an administrator.
              </div>
            </div>
          )}

          {evaluationSheet?.status === 'REOPENED' && (
            <div style={{ background: '#581c87', border: '1px solid #9333ea', color: '#f5d0fe', padding: '12px 16px', borderRadius: '8px', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>⚠️</span>
              <div>
                <strong>Evaluation Reopened:</strong> An administrator has formally reopened this evaluation for revision. You may update criteria scores and resubmit or finalize.
              </div>
            </div>
          )}

          {evaluationSheet?.status === 'SUBMITTED' && (
            <div style={{ background: '#1e3a8a', border: '1px solid #2563eb', color: '#bfdbfe', padding: '12px 16px', borderRadius: '8px', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>📋</span>
              <div>
                <strong>Evaluation Submitted:</strong> Scores are recorded in draft/submitted state. You may finalize to commit permanently to the audit ledger.
              </div>
            </div>
          )}

          {/* Dynamic Criteria List */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #334155', paddingBottom: '10px' }}>
            <h3 style={{ margin: 0, fontSize: '17px', color: '#f8fafc' }}>
              Scoring Rubric (Version v{evaluationSheet?.scoringRule?.versionNumber || 1})
            </h3>
            <span style={{ fontSize: '12px', color: '#94a3b8' }}>
              Aggregation Formula: <strong>{evaluationSheet?.scoringRule?.criterionAggregation}</strong>
            </span>
          </div>

          {evaluationSheet?.scoringRule?.criteria.map((crit: any) => {
            const currentScore = scores[crit.id]?.scoreAwarded ?? '';
            const currentNotes = scores[crit.id]?.notes || '';
            const errorMsg = fieldErrors[crit.id];

            return (
              <div
                key={crit.id}
                style={{
                  background: '#0f172a',
                  padding: '18px 20px',
                  borderRadius: '8px',
                  border: errorMsg ? '1px solid #ef4444' : '1px solid #334155',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <span style={{ fontWeight: 'bold', fontSize: '15px', color: '#f8fafc' }}>
                      {crit.name}
                    </span>
                    <span style={{ marginLeft: '10px', fontSize: '12px', color: '#94a3b8', background: '#1e293b', padding: '2px 8px', borderRadius: '4px' }}>
                      Weight: {crit.weight}x | Max: {crit.maxMarks} pts
                    </span>
                    {crit.description && (
                      <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#94a3b8' }}>
                        {crit.description}
                      </p>
                    )}
                  </div>
                  <div style={{ fontSize: '18px', fontWeight: 'bold', color: '#a78bfa', minWidth: '70px', textAlign: 'right' }}>
                    {currentScore !== '' ? currentScore : '—'} / {crit.maxMarks}
                  </div>
                </div>

                {/* Score Controls */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                  <input
                    type="range"
                    min="0"
                    max={crit.maxMarks}
                    step="0.5"
                    disabled={isLocked}
                    value={typeof currentScore === 'number' ? currentScore : 0}
                    onChange={(e) => handleScoreChange(crit.id, e.target.value, crit.maxMarks)}
                    style={{ flex: 1, accentColor: '#7c3aed', cursor: isLocked ? 'not-allowed' : 'pointer' }}
                  />
                  <input
                    type="number"
                    min="0"
                    max={crit.maxMarks}
                    step="0.5"
                    disabled={isLocked}
                    placeholder="0"
                    value={currentScore}
                    onChange={(e) => handleScoreChange(crit.id, e.target.value, crit.maxMarks)}
                    style={{
                      width: '74px',
                      padding: '8px',
                      borderRadius: '6px',
                      border: errorMsg ? '1px solid #ef4444' : '1px solid #475569',
                      background: isLocked ? '#1e293b' : '#0f172a',
                      color: isLocked ? '#94a3b8' : '#fff',
                      textAlign: 'center',
                      fontSize: '14px',
                      fontWeight: 'bold',
                    }}
                  />
                </div>

                {errorMsg && (
                  <div style={{ fontSize: '12px', color: '#ef4444', fontWeight: '500' }}>
                    ⚠️ {errorMsg}
                  </div>
                )}

                {/* Evaluator Notes */}
                <input
                  type="text"
                  placeholder="Criterion notes / justification..."
                  disabled={isLocked}
                  value={currentNotes}
                  onChange={(e) => handleNotesChange(crit.id, e.target.value)}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '8px 12px',
                    borderRadius: '6px',
                    border: '1px solid #334155',
                    background: isLocked ? '#1e293b' : '#0f172a',
                    color: isLocked ? '#94a3b8' : '#cbd5e1',
                    fontSize: '13px',
                  }}
                />
              </div>
            );
          })}

          {/* Qualitative Evaluation Feedback */}
          <div>
            <label style={{ display: 'block', fontSize: '14px', fontWeight: 'bold', marginBottom: '8px', color: '#cbd5e1' }}>
              Comprehensive Evaluator Feedback
            </label>
            <textarea
              rows={4}
              disabled={isLocked}
              placeholder="Provide structured qualitative feedback for this team's deliverable..."
              value={feedback}
              onChange={(e) => {
                setFeedback(e.target.value);
                setIsDirty(true);
              }}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '12px',
                borderRadius: '8px',
                border: '1px solid #475569',
                background: isLocked ? '#1e293b' : '#0f172a',
                color: isLocked ? '#94a3b8' : '#f8fafc',
                fontSize: '14px',
                lineHeight: '1.5',
              }}
            />
          </div>

          {/* Action Toolbar */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '16px', borderTop: '1px solid #334155' }}>
            <button
              onClick={() => setShowRecusalModal(true)}
              style={{
                padding: '10px 18px',
                borderRadius: '6px',
                border: '1px solid #991b1b',
                background: '#450a0a',
                color: '#fca5a5',
                fontSize: '13px',
                fontWeight: '600',
                cursor: 'pointer',
              }}
            >
              ⚠️ Conflict of Interest (Recuse)
            </button>

            {isLocked ? (
              <div style={{ fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>
                Evaluation locked. Ordinary editing is disabled.
              </div>
            ) : (
              <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                <button
                  onClick={handleSaveDraft}
                  disabled={isSavingDraft || isSubmitting || isFinalizing}
                  style={{
                    padding: '10px 20px',
                    borderRadius: '6px',
                    border: '1px solid #475569',
                    background: '#334155',
                    color: '#f8fafc',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: isSavingDraft ? 'not-allowed' : 'pointer',
                  }}
                >
                  {isSavingDraft ? 'Saving Draft...' : '💾 Save Draft'}
                </button>

                <button
                  onClick={handleSubmitEvaluation}
                  disabled={isSavingDraft || isSubmitting || isFinalizing}
                  style={{
                    padding: '10px 20px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#6366f1',
                    color: '#fff',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: isSubmitting ? 'not-allowed' : 'pointer',
                  }}
                >
                  {isSubmitting ? 'Submitting...' : '📤 Submit Evaluation'}
                </button>

                <button
                  onClick={() => {
                    if (validateAllCriteria()) {
                      setShowFinalizeModal(true);
                    }
                  }}
                  disabled={isSavingDraft || isSubmitting || isFinalizing}
                  style={{
                    padding: '10px 22px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#059669',
                    color: '#fff',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: isFinalizing ? 'not-allowed' : 'pointer',
                  }}
                >
                  {isFinalizing ? 'Finalizing...' : '🔒 Finalize Evaluation'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Recusal Modal */}
      {showRecusalModal && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0,0,0,0.8)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999,
          }}
        >
          <div style={{ background: '#1e293b', padding: '28px', borderRadius: '12px', border: '1px solid #475569', maxWidth: '480px', width: '90%' }}>
            <h3 style={{ margin: '0 0 12px 0', color: '#fca5a5' }}>Conflict of Interest Recusal</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', lineHeight: '1.5', margin: '0 0 16px 0' }}>
              Invoking recusal immediately transitions your judge assignment for <strong>{currentTeamItem?.teamCode}</strong> to <code>RECUSED</code>.
              Your evaluation will be excluded from official scoring quorum calculations, and coordinators will be notified to reassign the slot.
            </p>
            <textarea
              rows={3}
              placeholder="State conflict of interest reason (e.g. prior mentorship, same institution)..."
              value={recusalReason}
              onChange={(e) => setRecusalReason(e.target.value)}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px',
                borderRadius: '6px',
                border: '1px solid #64748b',
                background: '#0f172a',
                color: '#fff',
                fontSize: '13px',
                marginBottom: '20px',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
              <button
                onClick={() => setShowRecusalModal(false)}
                disabled={isRecusing}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#cbd5e1', cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                onClick={handleRecuse}
                disabled={isRecusing}
                style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#dc2626', color: '#fff', fontWeight: 'bold', cursor: isRecusing ? 'not-allowed' : 'pointer' }}
              >
                {isRecusing ? 'Recusing...' : 'Confirm Recusal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Finalize Confirmation Modal */}
      {showFinalizeModal && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0,0,0,0.8)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999,
          }}
        >
          <div style={{ background: '#1e293b', padding: '28px', borderRadius: '12px', border: '1px solid #059669', maxWidth: '480px', width: '90%' }}>
            <h3 style={{ margin: '0 0 12px 0', color: '#34d399' }}>🔒 Confirm Evaluation Finalization</h3>
            <p style={{ fontSize: '13px', color: '#cbd5e1', lineHeight: '1.5', margin: '0 0 16px 0' }}>
              Finalization will commit your evaluation score (aggregate: <strong>{calculateAggregatePreview()}</strong>) to the official cryptographic audit ledger.
            </p>
            <div style={{ background: '#0f172a', padding: '12px', borderRadius: '8px', border: '1px solid #334155', fontSize: '12px', color: '#94a3b8', marginBottom: '20px', lineHeight: '1.4' }}>
              ⚠️ <strong>Immutability Invariant:</strong> Once finalized, ordinary editing will be locked. Changes can only be made if an administrator formally reopens this evaluation sheet with an audit reason.
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
              <button
                onClick={() => setShowFinalizeModal(false)}
                disabled={isFinalizing}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#cbd5e1', cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                onClick={handleFinalizeEvaluation}
                disabled={isFinalizing}
                style={{ padding: '8px 18px', borderRadius: '6px', border: 'none', background: '#059669', color: '#fff', fontWeight: 'bold', cursor: isFinalizing ? 'not-allowed' : 'pointer' }}
              >
                {isFinalizing ? 'Finalizing...' : 'Confirm & Lock Evaluation'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI Integrity Breakdown Modal */}
      {showIntegrityModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div
            style={{
              background: '#1e293b',
              padding: '28px',
              borderRadius: '12px',
              border: '1px solid #475569',
              maxWidth: '780px',
              width: '92%',
              maxHeight: '85vh',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div>
                <h3 style={{ margin: 0, color: '#f8fafc' }}>🔍 AI Content Detection Breakdown</h3>
                <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '4px' }}>
                  {integrityReport?.fileName || currentTeamItem?.submissionFileName || 'Submission'}
                  {integrityReport?.provider ? ` • Engine: ${integrityReport.provider}` : ''}
                </div>
              </div>
              <button
                onClick={() => setShowIntegrityModal(false)}
                style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#cbd5e1', cursor: 'pointer' }}
              >
                Close
              </button>
            </div>

            {loadingIntegrity ? (
              <div style={{ padding: '32px', textAlign: 'center', color: '#94a3b8' }}>
                Loading AI integrity analysis...
              </div>
            ) : !integrityReport ? (
              <div style={{ padding: '24px', textAlign: 'center', color: '#fca5a5' }}>
                Unable to load AI integrity report.
              </div>
            ) : (
              <>
                {/* Summary Score Bar */}
                <div style={{ background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                  <div>
                    <div style={{ fontSize: '12px', color: '#94a3b8', fontWeight: 'bold' }}>OVERALL AI LIKELIHOOD</div>
                    <div style={{ fontSize: '26px', fontWeight: 'bold', color: integrityReport.aiProbability !== null && integrityReport.aiProbability >= 50 ? '#fca5a5' : '#6ee7b7', marginTop: '2px' }}>
                      {integrityReport.status === 'COMPLETED' && integrityReport.aiProbability !== null
                        ? `${integrityReport.aiProbability.toFixed(1)}%`
                        : integrityReport.status}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                    {currentTeamItem?.submissionVersionId && (
                      <button
                        onClick={() => handleTriggerIntegrityScan(currentTeamItem.submissionVersionId!)}
                        disabled={scanningIntegrity}
                        style={{
                          padding: '8px 14px',
                          borderRadius: '6px',
                          border: '1px solid #3b82f6',
                          background: '#1d4ed8',
                          color: '#fff',
                          fontSize: '13px',
                          fontWeight: 'bold',
                          cursor: scanningIntegrity ? 'not-allowed' : 'pointer',
                        }}
                      >
                        {scanningIntegrity
                          ? 'Scanning...'
                          : integrityReport.status === 'COMPLETED'
                          ? '↻ Re-run Scan'
                          : '▶ Run Scan Now'}
                      </button>
                    )}
                  </div>
                </div>

                {integrityReport.status === 'FAILED' && integrityReport.errorMessage && (
                  <div style={{ background: '#450a0a', border: '1px solid #991b1b', color: '#fecaca', padding: '12px', borderRadius: '8px', fontSize: '13px' }}>
                    <strong>Scan Error:</strong> {integrityReport.errorMessage}
                  </div>
                )}

                {integrityReport.status === 'PENDING' && (
                  <div style={{ background: '#0f172a', border: '1px solid #334155', color: '#cbd5e1', padding: '14px', borderRadius: '8px', fontSize: '13px' }}>
                    This submission is queued for background AI scanning. You can click <strong>Run Scan Now</strong> to analyze it immediately.
                  </div>
                )}

                {/* Highlighted Segments Viewer */}
                {integrityReport.segments && integrityReport.segments.length > 0 && (
                  <div style={{ overflowY: 'auto', flex: 1, background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ fontSize: '12px', color: '#94a3b8', display: 'flex', gap: '14px', flexWrap: 'wrap', marginBottom: '4px' }}>
                      <span>Legend:</span>
                      <span style={{ color: '#fecaca' }}>■ High AI (&ge; 75%)</span>
                      <span style={{ color: '#fde68a' }}>■ Moderate AI (50–74%)</span>
                      <span style={{ color: '#cbd5e1' }}>■ Likely Human (&lt; 50%)</span>
                    </div>
                    {integrityReport.segments.map((seg, idx) => {
                      const isHigh = seg.aiProbability >= 75;
                      const isMed = seg.aiProbability >= 50 && seg.aiProbability < 75;
                      return (
                        <div
                          key={idx}
                          style={{
                            padding: '10px 12px',
                            borderRadius: '6px',
                            background: isHigh ? 'rgba(153, 27, 27, 0.35)' : isMed ? 'rgba(146, 64, 14, 0.3)' : 'transparent',
                            borderLeft: `3px solid ${isHigh ? '#ef4444' : isMed ? '#f59e0b' : '#334155'}`,
                            color: '#e2e8f0',
                            fontSize: '13px',
                            lineHeight: '1.55',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                            <span style={{ fontSize: '11px', color: '#94a3b8' }}>Section {idx + 1}</span>
                            <span
                              style={{
                                fontSize: '11px',
                                fontWeight: 'bold',
                                padding: '2px 8px',
                                borderRadius: '999px',
                                background: isHigh ? '#7f1d1d' : isMed ? '#78350f' : '#1e293b',
                                color: isHigh ? '#fecaca' : isMed ? '#fde68a' : '#94a3b8',
                              }}
                            >
                              {seg.aiProbability.toFixed(0)}% AI
                            </span>
                          </div>
                          <div>{seg.text}</div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div style={{ fontSize: '11px', color: '#94a3b8', fontStyle: 'italic' }}>
                  Automated AI indicator for judge reference only. Always review the full deliverable before penalizing a team.
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
