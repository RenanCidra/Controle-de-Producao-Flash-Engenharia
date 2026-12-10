import React from 'react';
import {
  ArrowUpRight,
  Ban,
  ChevronDown,
  Circle,
  Minus,
  Smile,
  Square,
  Trash2,
} from 'lucide-react';
import { translateText } from '../i18n/index.ts';

export type ShapeSubTool = 'rect' | 'circle' | 'line' | 'arrow' | 'emoji';

export const PEN_COLOR_PALETTE: string[] = [
  '#000000', '#FFFFFF', '#D1D5DB', '#9CA3AF', '#6B7280', '#4B5563',
  '#B91C5C', '#EF4444', '#F97316', '#FFAA00', '#FACC15', '#FDE047',
  '#84CC16', '#22C55E', '#059669', '#06B6D4', '#2563EB', '#4338CA',
  '#7C3AED', '#6B21A8', '#FED7AA', '#C49A6C', '#9A5B25', '#5C3A21',
  '#F472B6', '#FBBF24', '#FDE68A', '#86EFAC', '#7DD3FC', '#C4B5FD',
];

export const HIGHLIGHTER_PALETTE: Array<{ hex: string; label: string }> = [
  { hex: '#FDE047', label: 'Amarelo' },
  { hex: '#4ADE80', label: 'Verde' },
  { hex: '#38BDF8', label: 'Azul' },
  { hex: '#EC4899', label: 'Rosa' },
  { hex: '#FB923C', label: 'Laranja' },
  { hex: '#A855F7', label: 'Roxo' },
];

export const SHAPE_PALETTE: string[] = [
  '#EF4444', '#FFAA00', '#FACC15', '#22C55E', '#06B6D4', '#2563EB',
  '#7C3AED', '#EC4899', '#FFFFFF', '#9CA3AF', '#4B5563', '#000000',
];

export const SHAPE_EMOJI_STAMPS: string[] = [
  '👍', '✅', '⚠️', '❌', '🔥', '👀', '💡', '🛠️', '📌', '🔴', '🟡', '🟢',
];

const StrokePreviewWave: React.FC<{
  color: string;
  widthPx: number;
  opacity?: number;
}> = ({ color, widthPx, opacity = 1 }) => (
  <svg
    viewBox="0 0 188 44"
    className="h-11 w-full"
    aria-hidden="true"
  >
    <path
      d="M 14 23 C 42 5, 70 40, 96 22 C 122 4, 148 39, 174 21"
      fill="none"
      stroke={color === 'transparent' ? '#94A3B8' : color}
      strokeOpacity={opacity}
      strokeWidth={Math.max(2, Math.min(26, widthPx))}
      strokeLinecap="round"
    />
  </svg>
);

export const PenConfigPopover: React.FC<{
  color: string;
  widthNorm: number;
  onSelectColor: (hex: string) => void;
  onChangeWidth: (next: number) => void;
}> = ({ color, widthNorm, onSelectColor, onChangeWidth }) => {
  const previewPx = Math.max(2.5, Math.min(22, widthNorm * 900));
  return (
    <div
      data-presend-popover
      onPointerDown={(e) => e.stopPropagation()}
      className="w-[244px] rounded-xl border border-[#CBD5E1] bg-white p-3.5 text-[#263548] shadow-2xl"
    >
      <p className="mb-2 text-xs font-semibold">{translateText('Cores')}</p>
      <div className="grid grid-cols-6 gap-2">
        {PEN_COLOR_PALETTE.map((hex) => {
          const selected = color.toUpperCase() === hex.toUpperCase();
          return (
            <button
              key={hex}
              type="button"
              onClick={() => onSelectColor(hex)}
              aria-label={hex}
              style={{ backgroundColor: hex }}
              className={`h-7 w-7 rounded-full border transition-transform hover:scale-110 ${
                selected
                  ? 'scale-110 border-[#263548] ring-2 ring-[#FFAA00]'
                  : hex === '#FFFFFF'
                    ? 'border-slate-300'
                    : 'border-black/15'
              }`}
            />
          );
        })}
      </div>

      <div className="mt-3.5 border-t border-[#E2E8F0] pt-3">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-xs font-semibold">{translateText('Tamanho')}</p>
          <span className="text-[11px] tabular-nums text-slate-500">{Math.round(widthNorm * 1000)} pt</span>
        </div>
        <div className="mb-1.5 rounded-lg bg-slate-100/80 px-2 py-0.5">
          <StrokePreviewWave color={color} widthPx={previewPx} />
        </div>
        <input
          type="range"
          min={0.002}
          max={0.022}
          step={0.001}
          value={widthNorm}
          onChange={(e) => onChangeWidth(Number(e.target.value))}
          aria-label={translateText('Tamanho')}
          className="w-full accent-[#FFAA00]"
        />
      </div>
    </div>
  );
};

export const HighlighterConfigPopover: React.FC<{
  color: string;
  widthNorm: number;
  onSelectColor: (hex: string) => void;
  onChangeWidth: (next: number) => void;
}> = ({ color, widthNorm, onSelectColor, onChangeWidth }) => {
  const previewPx = Math.max(8, Math.min(26, widthNorm * 520));
  return (
    <div
      data-presend-popover
      onPointerDown={(e) => e.stopPropagation()}
      className="w-[244px] rounded-xl border border-[#CBD5E1] bg-white p-3.5 text-[#263548] shadow-2xl"
    >
      <p className="mb-2 text-xs font-semibold">{translateText('Cores')}</p>
      <div className="flex items-center justify-between gap-2">
        {HIGHLIGHTER_PALETTE.map((swatch) => {
          const selected = color.toUpperCase() === swatch.hex.toUpperCase();
          return (
            <button
              key={swatch.hex}
              type="button"
              onClick={() => onSelectColor(swatch.hex)}
              title={translateText(swatch.label)}
              aria-label={translateText(swatch.label)}
              style={{ backgroundColor: swatch.hex }}
              className={`h-7 w-7 rounded-full border transition-transform hover:scale-110 ${
                selected ? 'scale-110 border-[#263548] ring-2 ring-[#FFAA00]' : 'border-black/15'
              }`}
            />
          );
        })}
      </div>

      <div className="mt-3.5 border-t border-[#E2E8F0] pt-3">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-xs font-semibold">{translateText('Tamanho')}</p>
          <span className="text-[11px] tabular-nums text-slate-500">{Math.round(widthNorm * 1000)} pt</span>
        </div>
        <div className="mb-1.5 rounded-lg bg-slate-100/80 px-2 py-0.5">
          <StrokePreviewWave color={color} widthPx={previewPx} opacity={0.48} />
        </div>
        <input
          type="range"
          min={0.014}
          max={0.056}
          step={0.002}
          value={widthNorm}
          onChange={(e) => onChangeWidth(Number(e.target.value))}
          aria-label={translateText('Tamanho')}
          className="w-full accent-[#FFAA00]"
        />
      </div>
    </div>
  );
};

export const EraserPopover: React.FC<{
  hasStrokes: boolean;
  onClearAll: () => void;
}> = ({ hasStrokes, onClearAll }) => (
  <div
    data-presend-popover
    onPointerDown={(e) => e.stopPropagation()}
    className="w-[244px] rounded-xl border border-[#CBD5E1] bg-white p-2 text-[#263548] shadow-2xl"
  >
    <button
      type="button"
      disabled={!hasStrokes}
      onClick={onClearAll}
      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-rose-600 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40"
    >
      <Trash2 size={15} />
      <span>{translateText('Apagar todas as marcações')}</span>
    </button>
    <p className="mt-1 px-3 pb-1 text-[11px] leading-4 text-slate-500">
      {translateText('Ou clique/arraste diretamente sobre um traço para apagar.')}
    </p>
  </div>
);

interface ShapesSubbarProps {
  shapeTool: ShapeSubTool;
  emojiStamp: string;
  fillColor: string;
  outlineColor: string;
  outlineWidth: number;
  openDropdown: 'emoji' | 'fill' | 'outline' | null;
  onSelectShape: (shape: ShapeSubTool) => void;
  onSelectEmoji: (emoji: string) => void;
  onToggleDropdown: (which: 'emoji' | 'fill' | 'outline') => void;
  onChangeFill: (color: string) => void;
  onChangeOutline: (color: string) => void;
  onChangeOutlineWidth: (width: number) => void;
}

export const ShapesSubbar: React.FC<ShapesSubbarProps> = ({
  shapeTool,
  emojiStamp,
  fillColor,
  outlineColor,
  outlineWidth,
  openDropdown,
  onSelectShape,
  onSelectEmoji,
  onToggleDropdown,
  onChangeFill,
  onChangeOutline,
  onChangeOutlineWidth,
}) => {
  const supportsFill = shapeTool === 'rect' || shapeTool === 'circle';
  const shapeButtons: Array<{ id: ShapeSubTool; label: string; icon: React.ReactNode }> = [
    { id: 'rect', label: 'Retângulo', icon: <Square size={15} /> },
    { id: 'circle', label: 'Círculo', icon: <Circle size={15} /> },
    { id: 'line', label: 'Linha', icon: <Minus size={16} className="-rotate-45" /> },
    { id: 'arrow', label: 'Seta', icon: <ArrowUpRight size={16} /> },
  ];

  return (
    <div
      data-presend-subtoolbar
      onPointerDown={(e) => e.stopPropagation()}
      className="relative z-30 flex flex-wrap items-center justify-center gap-1.5 border-b border-[#DCE3EB] bg-white/95 px-3 py-1.5"
    >
      {/* Emoji stamp tool */}
      <div className="relative">
        <button
          type="button"
          onClick={() => {
            if (shapeTool === 'emoji') {
              onToggleDropdown('emoji');
            } else {
              onSelectShape('emoji');
              onToggleDropdown('emoji');
            }
          }}
          aria-pressed={shapeTool === 'emoji'}
          title={translateText('Carimbo de emoji')}
          aria-label={translateText('Carimbo de emoji')}
          className={`flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium transition ${
            shapeTool === 'emoji'
              ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
              : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
          }`}
        >
          {shapeTool === 'emoji' ? (
            <span className="text-sm leading-none">{emojiStamp}</span>
          ) : (
            <Smile size={15} />
          )}
          <ChevronDown size={11} />
        </button>

        {openDropdown === 'emoji' && (
          <div
            data-presend-popover
            className="absolute left-0 top-[calc(100%+6px)] z-50 w-52 rounded-xl border border-[#CBD5E1] bg-white p-2.5 shadow-2xl"
          >
            <div className="grid grid-cols-6 gap-1">
              {SHAPE_EMOJI_STAMPS.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => {
                    onSelectEmoji(em);
                    onSelectShape('emoji');
                  }}
                  className={`flex h-7 w-7 items-center justify-center rounded-md text-base transition hover:bg-slate-100 ${
                    emojiStamp === em && shapeTool === 'emoji' ? 'bg-amber-100 ring-1 ring-[#FFAA00]' : ''
                  }`}
                >
                  {em}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="mx-0.5 h-5 w-px bg-[#DCE3EB]" aria-hidden="true" />

      {shapeButtons.map((btn) => {
        const active = shapeTool === btn.id;
        return (
          <button
            key={btn.id}
            type="button"
            onClick={() => onSelectShape(btn.id)}
            aria-pressed={active}
            title={translateText(btn.label)}
            aria-label={translateText(btn.label)}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
              active
                ? 'bg-[#FFAA00] text-[#151C25] shadow-sm'
                : 'text-slate-600 hover:bg-slate-200/70 hover:text-[#263548]'
            }`}
          >
            {btn.icon}
          </button>
        );
      })}

      <div className="mx-0.5 h-5 w-px bg-[#DCE3EB]" aria-hidden="true" />

      {/* Preencher (Fill) */}
      <div className="relative">
        <button
          type="button"
          disabled={!supportsFill}
          onClick={() => onToggleDropdown('fill')}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-transparent px-2 text-xs font-medium text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {fillColor === 'transparent' ? (
            <Ban size={14} className="text-slate-500" />
          ) : (
            <span
              className="inline-block h-3.5 w-3.5 rounded-full border border-black/20"
              style={{ backgroundColor: fillColor }}
            />
          )}
          <span>{translateText('Preencher')}</span>
          <ChevronDown size={11} />
        </button>

        {openDropdown === 'fill' && supportsFill && (
          <div
            data-presend-popover
            className="absolute right-0 top-[calc(100%+6px)] z-50 w-56 rounded-xl border border-[#CBD5E1] bg-white p-3 text-[#263548] shadow-2xl sm:left-0 sm:right-auto"
          >
            <button
              type="button"
              onClick={() => onChangeFill('transparent')}
              className={`mb-2.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                fillColor === 'transparent'
                  ? 'bg-amber-50 text-[#76530B] ring-1 ring-[#FFAA00]'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Ban size={13} />
              <span>{translateText('Sem preenchimento')}</span>
            </button>
            <div className="grid grid-cols-6 gap-1.5">
              {SHAPE_PALETTE.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => onChangeFill(hex)}
                  aria-label={hex}
                  style={{ backgroundColor: hex }}
                  className={`h-6 w-6 rounded-full border transition-transform hover:scale-110 ${
                    fillColor.toUpperCase() === hex.toUpperCase()
                      ? 'scale-110 border-[#263548] ring-2 ring-[#FFAA00]'
                      : hex === '#FFFFFF'
                        ? 'border-slate-300'
                        : 'border-black/15'
                  }`}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Contorno (Outline) */}
      <div className="relative">
        <button
          type="button"
          onClick={() => onToggleDropdown('outline')}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-transparent px-2 text-xs font-medium text-slate-700 transition hover:bg-slate-200/70"
        >
          {outlineColor === 'transparent' ? (
            <Ban size={14} className="text-slate-500" />
          ) : (
            <span
              className="inline-block h-3.5 w-3.5 rounded-full border-[3px]"
              style={{ borderColor: outlineColor }}
            />
          )}
          <span>{translateText('Contorno')}</span>
          <ChevronDown size={11} />
        </button>

        {openDropdown === 'outline' && (
          <div
            data-presend-popover
            className="absolute right-0 top-[calc(100%+6px)] z-50 w-56 rounded-xl border border-[#CBD5E1] bg-white p-3 text-[#263548] shadow-2xl"
          >
            {supportsFill && (
              <button
                type="button"
                disabled={fillColor === 'transparent'}
                onClick={() => onChangeOutline('transparent')}
                className={`mb-2.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  outlineColor === 'transparent'
                    ? 'bg-amber-50 text-[#76530B] ring-1 ring-[#FFAA00]'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Ban size={13} />
                <span>{translateText('Sem contorno')}</span>
              </button>
            )}
            <div className="grid grid-cols-6 gap-1.5">
              {SHAPE_PALETTE.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => onChangeOutline(hex)}
                  aria-label={hex}
                  style={{ backgroundColor: hex }}
                  className={`h-6 w-6 rounded-full border transition-transform hover:scale-110 ${
                    outlineColor.toUpperCase() === hex.toUpperCase()
                      ? 'scale-110 border-[#263548] ring-2 ring-[#FFAA00]'
                      : hex === '#FFFFFF'
                        ? 'border-slate-300'
                        : 'border-black/15'
                  }`}
                />
              ))}
            </div>
            <div className="mt-3 border-t border-[#E2E8F0] pt-2.5">
              <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-600">
                <span>{translateText('Espessura')}</span>
                <span className="tabular-nums">{Math.round(outlineWidth * 1000)} pt</span>
              </div>
              <input
                type="range"
                min={0.002}
                max={0.018}
                step={0.001}
                value={outlineWidth}
                onChange={(e) => onChangeOutlineWidth(Number(e.target.value))}
                aria-label={translateText('Espessura')}
                className="w-full accent-[#FFAA00]"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
