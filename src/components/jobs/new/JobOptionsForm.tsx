import { Field } from '../../ui/Field';
import {
  DISCOVERY_OPTIONS,
  type OptionChoice,
  PRESET_OPTIONS,
  REASONING_OPTIONS,
  REFRAME_OPTIONS,
  RENDER_POLICY_OPTIONS,
  SUBTITLE_OPTIONS,
} from './jobFormOptions';

function OptionGrid<T extends string>({
  options,
  value,
  onChange,
  cols = 'sm:grid-cols-3',
  selectedTag,
}: {
  options: OptionChoice<T>[];
  value: T;
  onChange: (next: T) => void;
  cols?: string;
  selectedTag?: string;
}) {
  return (
    <div className={`grid ${cols} gap-2`}>
      {options.map(opt => (
        <button
          key={opt.key}
          type="button"
          onClick={() => onChange(opt.key)}
          className={`text-left p-3 rounded-lg border transition-colors ${
            value === opt.key
              ? 'bg-[#131d0f] border-[var(--color-accent)]'
              : 'bg-[#0d1016] border-[#1f2430] hover:border-[#2f3545]'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="text-[var(--color-ink)] text-sm">{opt.label}</span>
            {opt.badge && <span className="mono text-[10px] text-[var(--color-accent)]">{opt.badge}</span>}
            {selectedTag && value === opt.key && (
              <span className="mono text-[10px] text-[var(--color-accent)]">{selectedTag}</span>
            )}
          </div>
          <div className="text-xs text-[var(--color-ink-mute)] mt-1">{opt.desc}</div>
        </button>
      ))}
    </div>
  );
}

export function JobOptionsForm({
  preset,
  onPresetChange,
  reframeMode,
  onReframeModeChange,
  subtitleStyle,
  onSubtitleStyleChange,
  showHookBanner,
  onShowHookBannerChange,
  hermesReasoning,
  onHermesReasoningChange,
  discoveryMode,
  onDiscoveryModeChange,
  minScore,
  onMinScoreChange,
  count,
  onCountChange,
  renderPolicy,
  onRenderPolicyChange,
  renderTopN,
  onRenderTopNChange,
}: {
  preset: string;
  onPresetChange: (v: string) => void;
  reframeMode: 'blur_fit' | 'center_crop' | 'split_screen';
  onReframeModeChange: (v: 'blur_fit' | 'center_crop' | 'split_screen') => void;
  subtitleStyle: 'karaoke' | 'bold' | 'clean';
  onSubtitleStyleChange: (v: 'karaoke' | 'bold' | 'clean') => void;
  showHookBanner: boolean;
  onShowHookBannerChange: (v: boolean) => void;
  hermesReasoning: 'low' | 'medium' | 'high';
  onHermesReasoningChange: (v: 'low' | 'medium' | 'high') => void;
  discoveryMode: 'all_best' | 'fixed';
  onDiscoveryModeChange: (v: 'all_best' | 'fixed') => void;
  minScore: number;
  onMinScoreChange: (v: number) => void;
  count: number;
  onCountChange: (v: number) => void;
  renderPolicy: 'top_n' | 'on_demand' | 'all';
  onRenderPolicyChange: (v: 'top_n' | 'on_demand' | 'all') => void;
  renderTopN: number;
  onRenderTopNChange: (v: number) => void;
}) {
  return (
    <>
      <Field label="Content preset">
        <OptionGrid options={PRESET_OPTIONS} value={preset} onChange={onPresetChange} cols="sm:grid-cols-2" selectedTag="selected" />
      </Field>

      <Field label="Vertical 9:16 reframing">
        <OptionGrid options={REFRAME_OPTIONS} value={reframeMode} onChange={onReframeModeChange} />
      </Field>

      <Field label="Captions & hook overlay" hint="ASS styling burned into MP4">
        <div className="space-y-2.5">
          <OptionGrid options={SUBTITLE_OPTIONS} value={subtitleStyle} onChange={onSubtitleStyleChange} />
          {subtitleStyle !== 'clean' && (
            <label className="flex items-center gap-2 text-xs text-[var(--color-ink-dim)] cursor-pointer">
              <input
                type="checkbox"
                className="accent-[var(--color-accent)]"
                checked={showHookBanner}
                onChange={e => onShowHookBannerChange(e.target.checked)}
              />
              <span>Burn top hook banner during first 2.8s</span>
            </label>
          )}
        </div>
      </Field>

      <Field label="Hermes selection depth" hint="Peak precision vs speed">
        <OptionGrid options={REASONING_OPTIONS} value={hermesReasoning} onChange={onHermesReasoningChange} />
      </Field>

      <Field label="Discovery scope" hint="Unbounded or fixed batch">
        <OptionGrid options={DISCOVERY_OPTIONS} value={discoveryMode} onChange={onDiscoveryModeChange} cols="grid-cols-2" />
      </Field>

      {discoveryMode === 'all_best' ? (
        <Field label={`Minimum reel score: ${minScore}/100`} hint="Filters weak filler while keeping all strong highlights">
          <input
            type="range"
            min={40}
            max={80}
            step={5}
            value={minScore}
            onChange={e => onMinScoreChange(parseInt(e.target.value, 10))}
            className="w-full accent-[var(--color-accent)]"
          />
        </Field>
      ) : (
        <Field label={`Batch size: ${count} clips`} hint="2–50 per batch · add more batches on job page">
          <input
            type="range"
            min={2}
            max={50}
            value={count}
            onChange={e => onCountChange(parseInt(e.target.value, 10))}
            className="w-full accent-[var(--color-accent)]"
          />
        </Field>
      )}

      <Field label="Rendering strategy" hint="Save FFmpeg time on long VODs">
        <OptionGrid options={RENDER_POLICY_OPTIONS} value={renderPolicy} onChange={onRenderPolicyChange} />
      </Field>

      {renderPolicy === 'top_n' && (
        <Field label={`Render Top ${renderTopN} upfront`} hint="1–20 MP4s upfront; rest one-click">
          <input
            type="range"
            min={1}
            max={20}
            value={renderTopN}
            onChange={e => onRenderTopNChange(parseInt(e.target.value, 10))}
            className="w-full accent-[var(--color-accent)]"
          />
        </Field>
      )}
    </>
  );
}
