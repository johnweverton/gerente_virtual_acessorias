/**
 * Renderizadores da prévia (Story 1.6 AC 2 e 3).
 * O JSON tem chaves em ordem fixa e versão de formato (`gerente-virtual.preview.v1`).
 */
import { dataBr } from '#src/messaging/index.js';
import type { ItemResumo, ResultadoPreview } from './preview.js';

export const FRASE_SOMBRA = 'MODO SOMBRA: nada foi enviado';
export const FORMATO_JSON = 'gerente-virtual.preview.v1';

const NOME_TIPO = { solicitacao: 'solicitação', processo: 'processo' } as const;

function linhaItem(i: ItemResumo): string {
  return `- [${i.situacao}] ${i.empresa} — ${i.titulo} (${NOME_TIPO[i.item_tipo]} ${i.item_id})`;
}

function secao(titulo: string, itens: readonly ItemResumo[]): string[] {
  return [`== ${titulo} (${itens.length}) ==`, ...(itens.length === 0 ? ['(nenhum)'] : itens.map(linhaItem)), ''];
}

export function renderTexto(r: ResultadoPreview): string {
  const l: string[] = [
    'Gerente Virtual — prévia da cobrança da manhã',
    `run_id: ${r.runId}`,
    `Data de referência: ${dataBr(r.data)} (${r.data})`,
    `Regras: ${r.regras.versao}${r.regras.provisorio ? ' (provisórias)' : ''}`,
    r.estadoOrigem === 'dados'
      ? `Estado: pasta de dados com ${r.estadoItens ?? 0} item(ns)`
      : r.estadoItens === null
        ? 'Estado: estado.json ausente: estado padrão'
        : `Estado: estado.json com ${r.estadoItens} item(ns)`,
    ...(r.classificacao === undefined
      ? []
      : [`Classificação: ${Object.entries(r.classificacao).map(([k, v]) => `${k}=${v}`).join(', ')}`]),
    FRASE_SOMBRA,
    '',
    `== Mensagens (${r.mensagens.length}) ==`,
    '',
  ];
  if (r.mensagens.length === 0) l.push('(nenhuma mensagem de cobrança)', '');
  for (const m of r.mensagens) {
    const n = m.quantidadeItens;
    l.push(
      `--- Para: ${m.nome} (${m.mensagem.destinatario}) · ${n} ${n === 1 ? 'item' : 'itens'} · ${m.mensagem.id} · ${m.mensagem.status} ---`,
      m.mensagem.corpo,
      '',
    );
  }
  l.push(...secao('Não cobrados: acompanhamento, órgão público e em validação', r.naoCobrados));
  l.push(...secao('Dependem do cliente (reservado para a Fase 3)', r.dependeCliente));
  if (r.semDestinatario.length > 0) l.push(...secao('Sem destinatário no cadastro', r.semDestinatario));
  const porMotivo = new Map<string, number>();
  for (const n of r.naoElegiveis) porMotivo.set(n.motivo, (porMotivo.get(n.motivo) ?? 0) + 1);
  const motivos = [...porMotivo.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([m, q]) => `${m}: ${q}`);
  l.push(`Fora da cobrança hoje: ${r.naoElegiveis.length}${motivos.length > 0 ? ` (${motivos.join('; ')})` : ''}`);
  return `${l.join('\n')}\n`;
}

/** Estrutura estável (chaves em ordem fixa) para scripts. */
export function estruturaJson(r: ResultadoPreview): unknown {
  const item = (i: ItemResumo) => ({
    item_tipo: i.item_tipo,
    item_id: i.item_id,
    situacao: i.situacao,
    empresa: i.empresa,
    titulo: i.titulo,
  });
  return {
    formato: FORMATO_JSON,
    modo: 'sombra',
    enviadas: r.envios,
    run_id: r.runId,
    data: r.data,
    regras: { versao: r.regras.versao, provisorio: r.regras.provisorio },
    estado: { origem: r.estadoOrigem, itens: r.estadoItens ?? 0 },
    ...(r.classificacao === undefined ? {} : { classificacao: r.classificacao }),
    decisoes: r.decisoes.map((d) => ({
      id: d.decisao.id,
      item_tipo: d.decisao.item_tipo,
      item_id: d.decisao.item_id,
      situacao: d.decisao.situacao,
      acao: d.decisao.acao,
      destinatario_id: d.decisao.destinatario_id,
      destinatarios: d.destinatarios,
      publico: d.publico,
      regra_versao_id: d.decisao.regra_versao_id,
      justificativa: d.decisao.justificativa,
    })),
    mensagens: r.mensagens.map(({ mensagem: m, nome, quantidadeItens }) => ({
      id: m.id,
      run_id: m.run_id,
      destinatario: m.destinatario,
      nome,
      canal: m.canal,
      publico: m.publico,
      status: m.status,
      itens: quantidadeItens,
      decisao_ids: m.decisao_ids,
      regra_versao_id: m.regra_versao_id,
      chave_idempotencia: m.chave_idempotencia,
      corpo: m.corpo,
    })),
    nao_cobrados: r.naoCobrados.map(item),
    depende_cliente: r.dependeCliente.map(item),
    sem_destinatario: r.semDestinatario.map(item),
    nao_elegiveis: r.naoElegiveis.map((n) => ({ item_tipo: n.item_tipo, item_id: n.item_id, motivo: n.motivo })),
  };
}

export function renderJson(r: ResultadoPreview): string {
  return `${JSON.stringify(estruturaJson(r), null, 2)}\n`;
}
