import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Info, Loader2, Sparkles } from 'lucide-react';
import { JobOptionsForm } from '../components/jobs/new/JobOptionsForm';
import { JobSourceForm } from '../components/jobs/new/JobSourceForm';
import { errMsg, uploadVideoFile } from '../lib/api';
import { createJobRequest } from '../lib/jobsApi';

export default function NewJob() {
  const nav = useNavigate();
  const [sourceType, setSourceType] = useState<'file' | 'url'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [url, setUrl] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [title, setTitle] = useState('');
  const [preset, setPreset] = useState('podcast');
  const [reframeMode, setReframeMode] = useState<'blur_fit' | 'center_crop' | 'split_screen'>('blur_fit');
  const [discoveryMode, setDiscoveryMode] = useState<'all_best' | 'fixed'>('all_best');
  const [renderPolicy, setRenderPolicy] = useState<'top_n' | 'on_demand' | 'all'>('top_n');
  const [hermesReasoning, setHermesReasoning] = useState<'low' | 'medium' | 'high'>('medium');
  const [subtitleStyle, setSubtitleStyle] = useState<'karaoke' | 'bold' | 'clean'>('karaoke');
  const [showHookBanner, setShowHookBanner] = useState(true);
  const [renderTopN, setRenderTopN] = useState(6);
  const [minScore, setMinScore] = useState(55);
  const [count, setCount] = useState(6);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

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
          preset={preset}
          onPresetChange={setPreset}
          reframeMode={reframeMode}
          onReframeModeChange={setReframeMode}
          subtitleStyle={subtitleStyle}
          onSubtitleStyleChange={setSubtitleStyle}
          showHookBanner={showHookBanner}
          onShowHookBannerChange={setShowHookBanner}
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
