import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Info, Loader2, Sparkles } from 'lucide-react';
import { JobOptionsForm } from '../components/jobs/new/JobOptionsForm';
import { JobSourceForm } from '../components/jobs/new/JobSourceForm';
import {
  DEFAULT_JOB_FORM_VALUES,
  estimateVodDiskText,
  pickClosestReasoning,
  resolveModelEfforts,
  type JobFormValues,
} from '../components/jobs/new/jobFormOptions';
import {
  createJobRequest,
  errMsg,
  fetchAllStorage,
  fetchHealth,
  formatBytes,
  uploadVideoFile,
  type HealthInfo,
} from '../lib/api';

export default function NewJob() {
  const nav = useNavigate();
  const [sourceType, setSourceType] = useState<'file' | 'url'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [url, setUrl] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [title, setTitle] = useState('');
  const [values, setValues] = useState<JobFormValues>(DEFAULT_JOB_FORM_VALUES);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [diskFreeBytes, setDiskFreeBytes] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const patchValues = (patch: Partial<JobFormValues>) => setValues(prev => ({ ...prev, ...patch }));

  useEffect(() => {
    fetchHealth().then(h => {
      setHealth(h);
      const initialEfforts = h?.hermes?.reasoningCaps?.supportedEfforts;
      if (initialEfforts?.length) {
        setValues(prev => ({ ...prev, hermesReasoning: pickClosestReasoning(initialEfforts, prev.hermesReasoning) }));
      }
    }).catch(() => {});
    fetchAllStorage().then(s => setDiskFreeBytes(s.diskFreeBytes)).catch(() => {});
  }, []);

  function handleModelChange(nextModel: string) {
    const { efforts } = resolveModelEfforts(health, nextModel);
    setValues(prev => ({
      ...prev,
      hermesModel: nextModel,
      hermesReasoning: pickClosestReasoning(efforts, prev.hermesReasoning),
    }));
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
        setStatusMsg(`Uploading ${file.name}…`);
        const up = await uploadVideoFile(file, pct => setUploadPct(pct));
        sourcePath = up.file_path;
      }
      setStatusMsg('Queuing job & starting local worker…');
      const { id } = await createJobRequest({
        source_type: sourceType,
        stream_url: sourceType === 'url' ? url.trim() : `local://${file?.name}`,
        source_path: sourcePath,
        authorized: sourceType === 'url' ? authorized : undefined,
        title: title.trim() || (file ? file.name.replace(/\.[^.]+$/, '') : 'Untitled stream'),
        preset: values.preset,
        reframe_mode: values.reframeMode,
        discovery_mode: values.discoveryMode,
        render_policy: values.renderPolicy,
        render_top_n: values.renderTopN,
        min_score: values.minScore,
        hermes_reasoning: values.hermesReasoning,
        hermes_model: values.hermesModel || null,
        source_quality: values.sourceQuality,
        subtitle_style: values.subtitleStyle,
        show_hook_banner: values.showHookBanner,
        auto_delete_source: sourceType === 'url' ? values.autoDeleteSource : false,
        vocabulary_prompt: values.vocabularyPrompt.trim() || null,
        source_language: values.sourceLanguage === 'auto' ? null : values.sourceLanguage,
        target_count: values.count,
      });
      nav(`/jobs/${id}`);
    } catch (e: unknown) {
      setErr(errMsg(e));
      setStatusMsg(null);
    } finally {
      setBusy(false);
    }
  }

  const lowDiskWarning =
    (sourceType === 'url' && values.sourceQuality === '1080' && values.renderPolicy === 'all') ||
    (diskFreeBytes != null && diskFreeBytes < 15 * 1024 ** 3);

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

      <form onSubmit={submit} className="card p-4 sm:p-6 space-y-5">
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
          autoDeleteSource={values.autoDeleteSource}
          onAutoDeleteSourceChange={autoDeleteSource => patchValues({ autoDeleteSource })}
          title={title}
          onTitleChange={setTitle}
        />

        <JobOptionsForm
          sourceType={sourceType}
          values={values}
          health={health}
          onChange={patchValues}
          onModelChange={handleModelChange}
        />

        <div className="card p-3 bg-[#10141c] border-[#252c3d] text-xs mono text-[var(--color-ink-dim)] space-y-1">
          <div>
            <strong className="text-[var(--color-ink)]">Disk estimate:</strong>{' '}
            {sourceType === 'url'
              ? estimateVodDiskText(values.sourceQuality)
              : file
                ? `Selected file is ${formatBytes(file.size)}; reserve ~2x source size for audio/MP4 outputs.`
                : 'Reserve ~2x source size when rendering many 1080×1920 MP4 clips.'}
            {diskFreeBytes != null && ` Free space: ${formatBytes(diskFreeBytes)}.`}
          </div>
          {lowDiskWarning && (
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

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button className="btn btn-primary" disabled={busy} type="submit">
            {busy ? <><Loader2 size={14} className="animate-spin" /> starting…</> : <><Sparkles size={14} /> Start pipeline</>}
          </button>
          <span className="text-xs text-[var(--color-ink-mute)] mono">Local job · zero cloud charges</span>
        </div>
      </form>
    </div>
  );
}
