import React from 'react';
import { CalendarDays, Clock3, Factory, Plus, type LucideIcon } from 'lucide-react';
import { translateText } from '../../i18n/index.ts';

const cards: { label: string; value: string; icon: LucideIcon }[] = [
  { label: 'Programações da semana', value: '—', icon: CalendarDays },
  { label: 'Ordens em fila', value: '—', icon: Clock3 },
  { label: 'Linhas disponíveis', value: '—', icon: Factory },
];

export const PmpView: React.FC = () => (
  <main className="mx-auto w-full max-w-7xl space-y-6">
    <header className="rounded-2xl border border-[#DCE3EB] bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><p className="text-xs font-bold uppercase tracking-[0.18em] text-[#B77D08]">Planejamento industrial</p><h1 className="mt-2 text-2xl font-bold tracking-tight text-[#263548]">{translateText('PMP · Mestre da Produção')}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">Organize a capacidade, prioridades e sequência de produção em uma visão dedicada.</p></div>
        <button type="button" className="inline-flex items-center gap-2 rounded-xl bg-[#FFAA00] px-4 py-2.5 text-sm font-bold text-[#263548] shadow-sm transition hover:bg-[#F2A000]"><Plus size={16} /> Nova programação</button>
      </div>
    </header>
    <section className="grid gap-4 md:grid-cols-3">
      {cards.map(({ label, value, icon: Icon }) => <div key={label} className="rounded-2xl border border-[#DCE3EB] bg-white p-5 shadow-sm"><Icon className="h-5 w-5 text-[#B77D08]" /><p className="mt-4 text-xs font-medium text-slate-500">{label}</p><strong className="mt-1 block text-2xl text-[#263548]">{value}</strong></div>)}
    </section>
    <section className="rounded-2xl border border-[#DCE3EB] bg-white p-5 shadow-sm"><h2 className="font-bold text-[#263548]">Mestre da produção</h2><p className="mt-1 text-xs text-slate-500">A programação será carregada após a conexão com as ordens e capacidades do Protheus.</p><div className="mt-5 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-8 text-center text-sm text-slate-500">Nenhuma programação disponível para o período selecionado.</div></section>
  </main>
);
