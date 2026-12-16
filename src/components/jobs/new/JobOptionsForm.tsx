import type { HealthInfo } from '../../../types/domain';
import { Field } from '../../ui/Field';
import { RangeField } from '../../ui/Primitives';
import {
  DISCOVERY_OPTIONS,
  PRESET_OPTIONS,
  REFRAME_OPTIONS,
  RENDER_POLICY_OPTIONS,
  SOURCE_QUALITY_OPTIONS,
  SUBTITLE_OPTIONS,
  buildReasoningOptions,
  formatModelOptionLabel,
  resolveModelEfforts,
  type JobFormValues,
  type OptionChoice,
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
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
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
  sourceType,
  values,
  health,
  onChange,
  onModelChange,
}: {
  sourceType: 'url' | 'file';
  values: JobFormValues;
  health: HealthInfo | null;
  onChange: (patch: Partial<JobFormValues>) => void;
  onModelChange: (modelId: string) => void;
}) {
  const availableModels = health?.hermes?.models || [];
  const activeHermesModel = health?.hermes?.model || null;
  const { efforts, mandatory } = resolveModelEfforts(health, values.hermesModel);
  const reasoningOpts = buildReasoningOptions(efforts, mandatory);
  const reasoningCols = reasoningOpts.length <= 1
    ? 'grid-cols-1'
    : reasoningOpts.length === 2
      ? 'sm:grid-cols-2'
      : reasoningOpts.length === 4
        ? 'sm:grid-cols-2 lg:grid-cols-4'
        : 'sm:grid-cols-3';

  return (
    <>
      {sourceType === 'url' && (
        <Field label="VOD download quality" hint="Speed vs resolution (all support 9:16 1080×1920)">
          <OptionGrid options={SOURCE_QUALITY_OPTIONS} value={values.sourceQuality} onChange={sourceQuality => onChange({ sourceQuality })} cols="sm:grid-cols-2" />
        </Field>
      )}

      <Field label="Content preset">
        <OptionGrid options={PRESET_OPTIONS} value={values.preset} onChange={preset => onChange({ preset })} cols="sm:grid-cols-2" selectedTag="selected" />
      </Field>

      <Field label="Vertical 9:16 reframing">
        <OptionGrid options={REFRAME_OPTIONS} value={values.reframeMode} onChange={reframeMode => onChange({ reframeMode })} cols="sm:grid-cols-2" />
      </Field>

      <Field label="Captions & hook overlay" hint="ASS styling burned into MP4">
        <div className="space-y-2.5">
          <OptionGrid options={SUBTITLE_OPTIONS} value={values.subtitleStyle} onChange={subtitleStyle => onChange({ subtitleStyle })} />
          {values.subtitleStyle !== 'clean' && (
            <label className="flex items-center gap-2 text-xs text-[var(--color-ink-dim)] cursor-pointer">
              <input
                type="checkbox"
                className="accent-[var(--color-accent)]"
                checked={values.showHookBanner}
                onChange={e => onChange({ showHookBanner: e.target.checked })}
              />
              <span>Burn top hook banner during first 2.8s</span>
            </label>
          )}
        </div>
      </Field>

      {availableModels.length > 0 && (
        <Field label="Hermes selection model" hint="Dynamically updates supported reasoning levels below">
          <select
            className="inp"
            aria-label="Hermes selection model"
            value={values.hermesModel}
            onChange={e => onModelChange(e.target.value)}
          >
            <option value="">
              {activeHermesModel ? `CLI default (${activeHermesModel})` : 'CLI default model'}
            </option>
            {availableModels.map(m => (
              <option key={m.id} value={m.id}>{formatModelOptionLabel(m)}</option>
            ))}
          </select>
        </Field>
      )}

      <Field
        label="Hermes selection depth"
        hint={`Supported by ${values.hermesModel || activeHermesModel || 'model'}: ${reasoningOpts.map(o => o.key).join(', ')}`}
      >
        <OptionGrid options={reasoningOpts} value={values.hermesReasoning} onChange={hermesReasoning => onChange({ hermesReasoning })} cols={reasoningCols} />
      </Field>

      <Field label="Discovery scope" hint="Unbounded or fixed batch">
        <OptionGrid options={DISCOVERY_OPTIONS} value={values.discoveryMode} onChange={discoveryMode => onChange({ discoveryMode })} cols="sm:grid-cols-2" />
      </Field>

      {values.discoveryMode === 'all_best' ? (
        <RangeField
          label={`Minimum reel score: ${values.minScore}/100`}
          hint="Filters weak filler while keeping all strong highlights"
          min={40}
          max={80}
          step={5}
          value={values.minScore}
          onChange={minScore => onChange({ minScore })}
        />
      ) : (
        <RangeField
          label={`Batch size: ${values.count} clips`}
          hint="2–50 per batch · add more batches on job page"
          min={2}
          max={50}
          value={values.count}
          onChange={count => onChange({ count })}
        />
      )}

      <Field label="Rendering strategy" hint="Save FFmpeg time on long VODs">
        <OptionGrid options={RENDER_POLICY_OPTIONS} value={values.renderPolicy} onChange={renderPolicy => onChange({ renderPolicy })} />
      </Field>

      {values.renderPolicy === 'top_n' && (
        <RangeField
          label={`Render Top ${values.renderTopN} upfront`}
          hint="1–20 MP4s upfront; rest one-click"
          min={1}
          max={20}
          value={values.renderTopN}
          onChange={renderTopN => onChange({ renderTopN })}
        />
      )}

      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Speech language" hint="Auto-detect or pin language for Whisper">
          <select
            className="inp text-sm"
            aria-label="Speech language"
            value={values.sourceLanguage}
            onChange={e => onChange({ sourceLanguage: e.target.value })}
          >
            <option value="auto">Auto-detect</option>
            <option value="en">English (en)</option>
            <option value="es">Spanish (es)</option>
            <option value="hi">Hindi (hi)</option>
            <option value="fr">French (fr)</option>
            <option value="de">German (de)</option>
            <option value="pt">Portuguese (pt)</option>
            <option value="ja">Japanese (ja)</option>
            <option value="ko">Korean (ko)</option>
          </select>
        </Field>
        <Field label="Custom vocabulary" hint="Optional names, game terms, or jargon">
          <input
            className="inp text-sm"
            placeholder="e.g. ClipSmith, Valorant, Debargha"
            value={values.vocabularyPrompt}
            maxLength={500}
            onChange={e => onChange({ vocabularyPrompt: e.target.value })}
          />
        </Field>
      </div>
    </>
  );
}
