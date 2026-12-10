import React, { useEffect, useState } from 'react';
import { Smile } from 'lucide-react';
import { translateText } from '../i18n/index.ts';

const EMOJIS = ['😀','😁','😂','🤣','😊','😍','🥰','😎','🤔','😮','😢','🙏','👍','👎','👏','💪','✅','⚠️','🔥','🎉','❤️','👀','📦','🏭','🛠️','🚀'];

export const EmojiPicker: React.FC<{
  onSelect: (emoji: string) => void;
  label?: string;
  buttonClassName?: string;
  menuAlign?: 'left' | 'right';
  dark?: boolean;
  icon?: React.ReactNode;
}> = ({ onSelect, label = 'Inserir emoji', buttonClassName = '', menuAlign = 'left', dark = false, icon }) => {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return <div className="relative shrink-0">
    <button type="button" onClick={() => setOpen(value => !value)} title={label} aria-label={label} aria-expanded={open} className={`flex h-10 w-10 items-center justify-center rounded-xl border border-[#DCE3EB] bg-white text-slate-500 hover:border-[#FFAA00] hover:text-[#916B19] ${buttonClassName}`}>{icon ?? <Smile size={18}/>}</button>
    {open && <><button type="button" aria-label={translateText('Fechar seletor de emojis')} className="fixed inset-0 z-20 cursor-default" onClick={() => setOpen(false)}/><div role="group" aria-label={translateText('Emojis')} className={`absolute bottom-12 z-30 grid w-64 grid-cols-8 gap-1 rounded-xl border p-2 shadow-xl ${dark ? 'border-white/15 bg-[#1E252E]' : 'border-[#DCE3EB] bg-white'} ${menuAlign === 'right' ? 'right-0' : 'left-0'}`}>{EMOJIS.map(emoji => <button key={emoji} type="button" onClick={() => { onSelect(emoji); setOpen(false); }} className={`rounded-md p-1.5 text-xl ${dark ? 'hover:bg-white/10' : 'hover:bg-amber-50'}`} aria-label={emoji}>{emoji}</button>)}</div></>}
  </div>;
};
