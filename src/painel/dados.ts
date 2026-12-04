/**
 * Dados do painel (Story 3.1): visão de leitura sobre a última foto da Acessórias e o Store.
 * Reflete o que está cadastrado na Acessórias; não expõe telefones.
 */
import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { lerFixtures } from '#src/cli/fixtures.js';
import type { Mask } from '#src/privacy/index.js';
import { listarDiscordancias } from '#src/rodada/index.js';
import { avaliarElegibilidade, type Regras } from '#src/rules/index.js';
import { diaDeRotina, horarios, lerRotina, relogioSaoPaulo, ultimaFoto } from '#src/rotina/index.js';
import { FileStore, aplicarCadastro, lerCadastroTime } from '#src/store/index.js';

export const FAIXAS = ['1 a 7 dias', '8 a 30 dias', '31 a 90 dias', 'mais de 90 dias', 'sem prazo'] as const;

function faixa(dias: number | null): number {
  if (dias === null) return 4;
  if (dias <= 7) return 0;
  if (dias <= 30) return 1;
  return dias <= 90 ? 2 : 3;
}

export interface Linha {
  nome: string;
  total: number;
  faixas: number[];
  maiorAtraso: number;
}

interface Pendencia {
  empresa: string;
  responsaveis: { nome: string; setor: string }[];
  dias: number | null;
}

function agrupar(itens: readonly Pendencia[], chaves: (p: Pendencia) => string[]): Linha[] {
  const linhas = new Map<string, Linha>();
  for (const p of itens) {
    for (const nome of new Set(chaves(p))) {
      const l = linhas.get(nome) ?? { nome, total: 0, faixas: FAIXAS.map(() => 0), maiorAtraso: 0 };
      l.total++;
      const f = faixa(p.dias);
      l.faixas[f] = (l.faixas[f] ?? 0) + 1;
      l.maiorAtraso = Math.max(l.maiorAtraso, p.dias ?? 0);
      linhas.set(nome, l);
    }
  }
  return [...linhas.values()].sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome, 'pt-BR'));
}

export async function montarPainel(o: { dados: string; regras: Regras; agora: Date; mask: Mask }) {
  const config = await lerRotina(o.dados);
  const { dia } = relogioSaoPaulo(o.agora);
  const store = await FileStore.abrir(o.dados, o.mask);
  const cadastro = (await lerCadastroTime(o.dados)) ?? [];
  const foto = await ultimaFoto(o.dados);

  const nomePorId = new Map<string, string>();
  const pendencias: Pendencia[] = [];
  if (foto !== null) {
    const f = await lerFixtures(foto, o.mask);
    const empresas = new Map(f.empresas.map((e) => [e.id, e.nome]));
    const setores = new Map(f.departamentos.map((d) => [d.id, d.nome]));
    const pessoas = new Map(aplicarCadastro(f.colaboradores, cadastro).map((c) => [c.id, c]));
    for (const c of pessoas.values()) nomePorId.set(c.id, c.nome);
    const incluir = (item: { prazo: string | null; status: string; empresa_id: string | null }, encerrados: readonly string[], ids: (string | null)[]) => {
      const e = avaliarElegibilidade(item, dia, encerrados);
      if (!e.elegivel) return;
      const responsaveis = ids
        .filter((i): i is string => i !== null)
        .map((i) => ({ nome: nomePorId.get(i) ?? `colaborador ${i}`, setor: setores.get(pessoas.get(i)?.departamento_id ?? '') ?? 'Sem setor' }));
      pendencias.push({
        empresa: o.mask(empresas.get(item.empresa_id ?? '') ?? 'Sem empresa'),
        responsaveis: responsaveis.length > 0 ? responsaveis : [{ nome: 'Sem responsável', setor: 'Sem setor' }],
        dias: e.diasAtraso,
      });
    };
    for (const s of f.solicitacoes) incluir(s, o.regras.status_encerrados.solicitacao, s.responsaveis_ids ?? [s.responsavel_id]);
    for (const p of f.processos) incluir(p, o.regras.status_encerrados.processo, [p.responsavel_id]);
  }
  const nomeDe = (id: string) => nomePorId.get(id) ?? `colaborador ${id}`;

  const outbox = (await store.outbox.listar()).filter((m) => m.status !== 'descartada');
  const mensagens = outbox
    .sort((a, b) => (b.enviada_em ?? b.gerada_em ?? '').localeCompare(a.enviada_em ?? a.gerada_em ?? ''))
    .slice(0, 50)
    .map((m) => ({ para: nomeDe(m.destinatario), tipo: m.template ?? 'cobranca', status: m.status, quando: m.enviada_em, corpo: o.mask(m.corpo) }));

  return {
    hoje: dia,
    foto: foto === null ? null : { data: basename(foto), atualizadaEm: (await stat(join(foto, 'processes.json'))).mtime.toISOString() },
    rotina: {
      ligada: config.ligada,
      diaUtil: diaDeRotina(dia, config.feriados),
      horarios: horarios(config),
      maxMensagensDia: config.max_mensagens_dia,
      recebem: cadastro.filter((e) => e.modo_envio === 'assistido' && e.whatsapp !== null).map((e) => nomeDe(e.acessorias_user_id)),
    },
    totais: {
      pendencias: pendencias.length,
      faixas: FAIXAS.map((nome, i) => ({ nome, total: pendencias.filter((p) => faixa(p.dias) === i).length })),
      enviadasHoje: outbox.filter((m) => m.enviada_em !== null && relogioSaoPaulo(new Date(m.enviada_em)).dia === dia).length,
    },
    pessoas: agrupar(pendencias, (p) => p.responsaveis.map((r) => r.nome)),
    setores: agrupar(pendencias, (p) => p.responsaveis.map((r) => r.setor)),
    empresas: agrupar(pendencias, (p) => [p.empresa]).slice(0, 20),
    mensagens,
    discordancias: (await listarDiscordancias(store)).map((d) => ({
      quem: d.quem === null ? '—' : nomeDe(d.quem),
      situacao: d.situacao,
      argumento: d.argumento === null ? '' : o.mask(d.argumento),
    })),
    execucoes: (await store.execucoes.listar())
      .filter((e) => e.comando.startsWith('rotina:'))
      .slice(-10)
      .reverse()
      .map((e) => ({
        etapa: e.comando.slice('rotina:'.length),
        quando: e.fim,
        status: e.status,
        detalhe: typeof e.detalhes.detalhe === 'string' ? e.detalhes.detalhe : '',
      })),
  };
}
