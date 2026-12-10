import React from 'react';

type SharedButtonProps = {
  label: string;
  tone?: 'neutral' | 'accent' | 'danger';
  selected?: boolean;
  className?: string;
};

type IconButtonProps = SharedButtonProps & React.ButtonHTMLAttributes<HTMLButtonElement> & {
  iconOnly: true;
  children: React.ReactNode;
};

type LabeledButtonProps = SharedButtonProps & React.ButtonHTMLAttributes<HTMLButtonElement> & {
  iconOnly?: false;
  children: React.ReactNode;
};

export type CommunicationActionButtonProps = IconButtonProps | LabeledButtonProps;

const toneClasses = {
  neutral: 'text-slate-200 hover:bg-white/10 hover:text-white disabled:hover:bg-transparent',
  accent: 'text-[#FFAA00] hover:bg-[#FFAA00]/15 hover:text-amber-200 disabled:hover:bg-transparent',
  danger: 'text-rose-300 hover:bg-rose-500/15 hover:text-rose-200 disabled:hover:bg-transparent',
} as const;

/** Shared accessible control for communication toolbars and contextual actions. */
export const CommunicationActionButton: React.FC<CommunicationActionButtonProps> = ({
  label,
  tone = 'neutral',
  selected = false,
  iconOnly = false,
  className = '',
  children,
  title,
  ...buttonProps
}) => (
  <button
    {...buttonProps}
    type={buttonProps.type || 'button'}
    aria-label={iconOnly ? label : buttonProps['aria-label']}
    aria-pressed={buttonProps['aria-pressed'] ?? (selected ? true : undefined)}
    title={title || label}
    className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFAA00] focus-visible:ring-offset-2 focus-visible:ring-offset-[#161B22] disabled:cursor-not-allowed disabled:opacity-40 ${
      iconOnly ? 'h-9 w-9' : 'min-h-9 px-2.5 py-1.5 text-xs'
    } ${selected ? 'bg-[#FFAA00] text-[#151C25] hover:bg-amber-300' : toneClasses[tone]} ${className}`}
  >
    {children}
    {!iconOnly && <span>{label}</span>}
  </button>
);
