import React from 'react';
import { Search, Users, UserPlus, ShieldCheck, type LucideIcon } from 'lucide-react';
import { translateText } from '../../i18n/index.ts';

const cards: { label: string; value: string; icon: LucideIcon }[] = [
  { label: 'Colaboradores ativos', value: '—', icon: Users },
  { label: 'Setores cadastrados', value: '—', icon: ShieldCheck },
  { label: 'Aguardando acesso', value: '—', icon: UserPlus },
];

export const CollaboratorsView: React.FC = () => (
  <main className="mx-auto w-full max-w-7xl space-y-6">
    <header className="rounded-2xl border border-[#DCE3EB] bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#B77D08]">Flash Engenharia</p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-[#263548]">{translateText('Colaboradores')}</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">Cadastro, setores, permissões e acompanhamento dos colaboradores da operação.</p>
        </div>
        <button type="button" className="inline-flex items-center gap-2 rounded-xl bg-[#FFAA00] px-4 py-2.5 text-sm font-bold text-[#263548] shadow-sm transition hover:bg-[#F2A000]">
          <UserPlus size={16} /> Novo colaborador
        </button>
      </div>
    </header>
    <section className="grid gap-4 md:grid-cols-3">
      {cards.map(({ label, value, icon: Icon }) => (
        <div key={label} className="rounded-2xl border border-[#DCE3EB] bg-white p-5 shadow-sm">
          <Icon className="h-5 w-5 text-[#B77D08]" />
          <p className="mt-4 text-xs font-medium text-slate-500">{label}</p>
          <strong className="mt-1 block text-2xl text-[#263548]">{value}</strong>
        </div>
      ))}
    </section>
    <section className="rounded-2xl border border-[#DCE3EB] bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="font-bold text-[#263548]">Diretório de colaboradores</h2><p className="mt-1 text-xs text-slate-500">A base será integrada aos setores e perfis de acesso.</p></div>
        <label className="flex items-center gap-2 rounded-xl border border-[#DCE3EB] px-3 py-2 text-sm text-slate-500"><Search size={15} /><input className="w-44 bg-transparent outline-none" placeholder="Buscar colaborador" /></label>
      </div>
      <div className="mt-5 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-8 text-center text-sm text-slate-500">Nenhum colaborador foi cadastrado nesta base ainda.</div>
    </section>
  </main>
);
