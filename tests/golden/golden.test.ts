/**
 * Suíte de casos-ouro do motor de regras (AC 8). Cada `tests/golden/NN-*.json`
 * traz a entrada de um item e a situação/ação/destinatário esperados.
 * `_base.json` tem os colaboradores e departamentos comuns.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Colaborador, Departamento, Interacao, Processo, Situacao, Solicitacao } from '#src/domain/index.js';
import { avaliar, validarEstado, validarRegras } from '#src/rules/index.js';

interface Base {
  hoje: string;
  colaboradores: Colaborador[];
  departamentos: Departamento[];
}

interface Caso {
  descricao: string;
  hoje?: string;
  solicitacoes?: Solicitacao[];
  processos?: Processo[];
  interacoes?: Interacao[];
  estado?: unknown;
  esperado:
    | {
        elegivel: true;
        situacao: Situacao;
        acao: string;
        destinatarios: string[];
        publico: 'interno' | 'cliente' | null;
        protocolo?: string;
        aplicaveis?: Situacao[];
      }
    | { elegivel: false; motivo: string };
}

const dir = new URL('./', import.meta.url);
const ler = (nome: string): unknown => JSON.parse(readFileSync(new URL(nome, dir), 'utf8'));
const base = ler('_base.json') as Base;
const regras = validarRegras(JSON.parse(readFileSync(new URL('../../rules/regras.v1.json', import.meta.url), 'utf8')));
const arquivos = readdirSync(dir)
  .filter((f) => /^\d{2}-.*\.json$/.test(f))
  .sort();

describe('casos-ouro do motor de regras (regras.v1)', () => {
  it('há ao menos um caso por situação', () => {
    const situacoes = new Set(
      arquivos.map((f) => (ler(f) as Caso).esperado).flatMap((e) => (e.elegivel ? [e.situacao] : [])),
    );
    expect([...situacoes].sort()).toEqual(
      [
        'acompanhada',
        'depende_cliente',
        'depende_colega',
        'em_validacao',
        'grave',
        'orgao_publico_protocolo',
        'parada',
        'sem_retorno',
      ],
    );
  });

  it.each(arquivos)('%s', (arquivo) => {
    const caso = ler(arquivo) as Caso;
    const resultado = avaliar({
      runId: 'golden',
      hoje: caso.hoje ?? base.hoje,
      regras,
      solicitacoes: caso.solicitacoes ?? [],
      processos: caso.processos ?? [],
      interacoes: caso.interacoes ?? [],
      colaboradores: base.colaboradores,
      departamentos: base.departamentos,
      estado: validarEstado(caso.estado ?? { itens: [] }),
    });
    const esperado = caso.esperado;

    if (!esperado.elegivel) {
      expect(resultado.avaliacoes, caso.descricao).toEqual([]);
      expect(resultado.naoElegiveis.map((n) => n.motivo), caso.descricao).toEqual([esperado.motivo]);
      return;
    }

    expect(resultado.avaliacoes, caso.descricao).toHaveLength(1);
    const [av] = resultado.avaliacoes;
    expect(av?.decisao.situacao, caso.descricao).toBe(esperado.situacao);
    expect(av?.decisao.acao, caso.descricao).toBe(esperado.acao);
    expect(av?.destinatarios, caso.descricao).toEqual(esperado.destinatarios);
    expect(av?.decisao.destinatario_id, caso.descricao).toBe(esperado.destinatarios[0] ?? null);
    expect(av?.publico, caso.descricao).toBe(esperado.publico);
    expect(av?.decisao.regra_versao_id).toBe('regras.v1');
    expect(av?.decisao.justificativa).toContain(esperado.situacao);
    if (esperado.protocolo !== undefined) expect(av?.classificacao?.protocolo).toBe(esperado.protocolo);
    if (esperado.aplicaveis !== undefined) expect(av?.aplicaveis).toEqual(esperado.aplicaveis);
  });
});
