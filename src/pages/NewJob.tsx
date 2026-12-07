import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Info, Loader2, Sparkles } from 'lucide-react';
import { JobOptionsForm } from '../components/jobs/new/JobOptionsForm';
import { JobSourceForm } from '../components/jobs/new/JobSourceForm';
import { api, errMsg, uploadVideoFile, type HealthInfo, type HermesReasoningLevel } from '../lib/api';
import { createJobRequest } from '../lib/jobsApi';
import { fetchAllStorage, formatBytes } from '../lib/storageApi';

function pickClosestReasoning(efforts: HermesReasoningLevel[], current: HermesReasoningLevel): HermesReasoningLevel {
  if (efforts.length === 0) return 'medium';
  if (efforts.includes(current)) return current;
  if (efforts.includes('medium')) return 'medium';
  return efforts[Math.floor(efforts.length / 2)];
}

export default function NewJob() {
  const nav = useNavigate();
  const [sourceType, setSourceType] = useState<'file' | 'url'>('file');
  const [sourceQuality, setSourceQuality] = useState<'360' | '480' | '720' | '1080'>('1080');
  const [file, setFile] = useState<File | null>(null);
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [url, setUrl] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [title, setTitle] = useState('');
  const [preset, setPreset] = useState('podcast');
  const [reframeMode, setReframeMode] = useState<'dynamic_crop' | 'blur_fit' | 'center_crop' | 'split_screen'>('dynamic_crop');
  const [discoveryMode, setDiscoveryMode] = useState<'all_best' | 'fixed'>('all_best');
  const [renderPolicy, setRenderPolicy] = useState<'top_n' | 'on_demand' | 'all'>('top_n');
  const [hermesModel, setHermesModel] = useState('');
  const [hermesReasoning, setHermesReasoning] = useState<HermesReasoningLevel>('medium');
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [diskFreeBytes, setDiskFreeBytes] = useState<number | null>(null);
  const [subtitleStyle, setSubtitleStyle] = useState<'karaoke' | 'bold' | 'clean'>('karaoke');
  const [showHookBanner, setShowHookBanner] = useState(true);
  const [renderTopN, setRenderTopN] = useState(6);
  const [minScore, setMinScore] = useState(55);
  const [count, setCount] = useState(6);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const availableModels = health?.hermes?.models || [];
  const selectedModelMeta = hermesModel
    ? availableModels.find(m => m.id === hermesModel)
    : null;
  const supportedReasonings = selectedModelMeta?.supportedEfforts
    || health?.hermes?.reasoningCaps?.supportedEfforts
    || (['low', 'medium', 'high'] as HermesReasoningLevel[]);
  const reasoningMandatory = selectedModelMeta?.mandatory ?? health?.hermes?.reasoningCaps?.mandatory ?? false;

  useEffect(() => {
    api<HealthInfo>('/api/health').then(h => {
      setHealth(h);
      const initialEfforts = h?.hermes?.reasoningCaps?.supportedEfforts;
      if (initialEfforts?.length) {
        setHermesReasoning(prev => pickClosestReasoning(initialEfforts, prev));
      }
    }).catch(() => {});
    fetchAllStorage().then(s => setDiskFreeBytes(s.diskFreeBytes)).catch(() => {});
  }, []);

  function handleModelChange(nextModel: string) {
    setHermesModel(nextModel);
    const meta = nextModel ? availableModels.find(m => m.id === nextModel) : null;
    const efforts = meta?.supportedEfforts
      || health?.hermes?.reasoningCaps?.supportedEfforts
      || (['low', 'medium', 'high'] as HermesReasoningLevel[]);
    setHermesReasoning(prev => pickClosestReasoning(efforts, prev));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);

    if (sourceType === 'file' && !file) {
      setErr('Choose a local video file to process.');
      return;
    }
    if (sourceType === 'url') {
      if (!url.trim()) {
        setErr('Stream or VOD URL is required.');
        return;
      }
      if (!authorized) {
        setErr('Confirm that you own or are authorized to process this source URL.');
        return;
      }
    }

    setBusy(true);
    try {
      let sourcePath: string | null = null;
      if (sourceType === 'file' && file) {
        setStatusMsg('Uploading video to local workspace…');
        const uploaded = await uploadVideoFile(file, pct => setUploadPct(pct));
        sourcePath = uploaded.file_path;
      }

      setStatusMsg('Queueing local pipeline job…');
      const { id } = await createJobRequest({
        source_type: sourceType,
        stream_url: sourceType === 'url' ? url.trim() : '',
        source_path: sourcePath,
        authorized: sourceType === 'file' ? true : authorized,
        title: title.trim() || (file ? file.name.replace(/\.[^.]+$/, '') : 'Untitled stream'),
        preset,
        reframe_mode: reframeMode,
        discovery_mode: discoveryMode,
        render_policy: renderPolicy,
        render_top_n: renderTopN,
        min_score: minScore,
        hermes_reasoning: hermesReasoning,
        hermes_model: hermesModel || null,
        source_quality: sourceQuality,
        subtitle_style: subtitleStyle,
        show_hook_banner: showHookBanner,
        target_count: count,
      });
      nav(`/jobs/${id}`);
    } catch (e: unknown) {
      setErr(errMsg(e));
      setStatusMsg(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-6">
        <div className="mono text-[10px] uppercase tracking-[0.25em] text-[var(--color-ink-mute)]">step 01 · submit authorized source</div>
        <h1 className="serif text-4xl mt-2">New clip batch job</h1>
        <p className="text-[var(--color-ink-dim)] mt-2 text-sm">
          Upload an owned recording or paste a permitted VOD link. ClipSmith transcribes locally with faster-whisper, selects moments via Hermes CLI, burns captions, and renders 1080×1920 MP4s.
        </p>
      </div>

      <div className="card p-3 mb-6 flex items-start gap-3 bg-[#101815] border-[#1e3528]">
        <Info size={16} className="text-[var(--color-accent-2)] mt-0.5 shrink-0" />
        <div className="text-xs text-[var(--color-ink-dim)] leading-relaxed">
          <strong className="text-[var(--color-accent-2)]">Live streams note:</strong> ClipSmith downloads finished VODs/recordings and local video files. Active live streams must finish before clipping.
        </div>
      </div>

      <form onSubmit={submit} className="card p-6 space-y-5">
        <JobSourceForm
          sourceType={sourceType}
          onSourceTypeChange={setSourceType}
          file={file}
          onFileChange={f => {
            setFile(f);
            if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ''));
          }}
          url={url}
          onUrlChange={setUrl}
          authorized={authorized}
          onAuthorizedChange={setAuthorized}
          title={title}
          onTitleChange={setTitle}
        />

        <JobOptionsForm
          sourceType={sourceType}
          sourceQuality={sourceQuality}
          onSourceQualityChange={setSourceQuality}
          preset={preset}
          onPresetChange={setPreset}
          reframeMode={reframeMode}
          onReframeModeChange={setReframeMode}
          subtitleStyle={subtitleStyle}
          onSubtitleStyleChange={setSubtitleStyle}
          showHookBanner={showHookBanner}
          onShowHookBannerChange={setShowHookBanner}
          hermesModel={hermesModel}
          onHermesModelChange={handleModelChange}
          activeHermesModel={health?.hermes?.model || null}
          availableModels={availableModels}
          supportedReasonings={supportedReasonings}
          reasoningMandatory={reasoningMandatory}
          hermesReasoning={hermesReasoning}
          onHermesReasoningChange={setHermesReasoning}
          discoveryMode={discoveryMode}
          onDiscoveryModeChange={setDiscoveryMode}
          minScore={minScore}
          onMinScoreChange={setMinScore}
          count={count}
          onCountChange={setCount}
          renderPolicy={renderPolicy}
          onRenderPolicyChange={setRenderPolicy}
          renderTopN={renderTopN}
          onRenderTopNChange={setRenderTopN}
        />

        <div className="card p-3 bg-[#10141c] border-[#252c3d] text-xs mono text-[var(--color-ink-dim)] space-y-1">
          <div>
            <strong className="text-[var(--color-ink)]">Disk estimate:</strong>{' '}
            {sourceType === 'url'
              ? `${sourceQuality}p VOD averages ~${sourceQuality === '1080' ? '1.8–2.5' : sourceQuality === '720' ? '0.8–1.2' : sourceQuality === '480' ? '0.4–0.6' : '0.2–0.3'} GB/hr source (${sourceQuality === '1080' ? '18–25 GB' : sourceQuality === '480' ? '4–6 GB' : 'varies'} on 10h streams) + rendered clips.`
              : file
                ? `Selected file is ${formatBytes(file.size)}; reserve ~2x source size for audio/MP4 outputs.`
                : 'Reserve ~2x source size when rendering many 1080×1920 MP4 clips.'}
            {diskFreeBytes != null && ` Free space: ${formatBytes(diskFreeBytes)}.`}
          </div>
          {((sourceType === 'url' && sourceQuality === '1080' && renderPolicy === 'all') ||
            (diskFreeBytes != null && diskFreeBytes < 15 * 1024 ** 3)) && (
            <div className="text-[var(--color-warn)]">
              Warning: consider 480p preset + Top N / On-demand rendering on multi-hour VODs to avoid heavy disk usage.
            </div>
          )}
        </div>

        {busy && statusMsg && (
          <div className="text-xs mono text-[var(--color-accent-2)]">
            {statusMsg} {uploadPct > 0 && uploadPct < 100 ? `(${uploadPct}%)` : ''}
          </div>
        )}
        {err && <div className="text-sm text-[var(--color-danger)] mono">{err}</div>}

        <div className="flex items-center gap-3 pt-2">
          <button className="btn btn-primary" disabled={busy} type="submit">
            {busy ? <><Loader2 size={14} className="animate-spin" /> starting…</> : <><Sparkles size={14} /> Start pipeline</>}
          </button>
          <span className="text-xs mono text-[var(--color-ink-mute)]">Hermes CLI + learned memory weights</span>
        </div>
      </form>
    </div>
  );
}
