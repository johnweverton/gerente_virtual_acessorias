/**
 * Servidor do painel (Stories 3.1 e 3.2). Escuta só em 127.0.0.1.
 * Confere o cabeçalho `Host` (DNS rebinding) e exige cabeçalho próprio nas alterações (CSRF).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Mask } from '#src/privacy/index.js';
import type { Regras } from '#src/rules/index.js';
import { definirLigada, definirRotina, lerRotina, SchemaAjustes } from '#src/rotina/index.js';
import { CadastroTimeError, FileStore, StoreError, comTrava } from '#src/store/index.js';
import { montarPainel } from './dados.js';
import { SchemaEquipe, listarEquipe, salvarEquipe } from './equipe.js';
import { ESTILO, PAGINA, SCRIPT } from './pagina.js';

export interface OpcoesPainel {
  dados: string;
  regras: Regras;
  agora: () => Date;
  mask: Mask;
}

const CABECALHOS = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
};

function responder(res: ServerResponse, status: number, tipo: string, corpo: string): void {
  res.writeHead(status, { ...CABECALHOS, 'content-type': `${tipo}; charset=utf-8` });
  res.end(corpo);
}

const json = (res: ServerResponse, status: number, valor: unknown) => {
  responder(res, status, 'application/json', JSON.stringify(valor));
};

async function lerCorpo(req: IncomingMessage): Promise<unknown> {
  let corpo = '';
  for await (const parte of req) {
    corpo += String(parte);
    if (corpo.length > 100_000) return undefined;
  }
  try {
    return JSON.parse(corpo) as unknown;
  } catch {
    return undefined;
  }
}

/** A auditoria é secundária: a alteração vale mesmo com a pasta travada por uma etapa. */
async function auditar(o: OpcoesPainel, acao: string): Promise<void> {
  try {
    const store = await FileStore.abrir(o.dados, o.mask);
    await comTrava(o.dados, () => store.auditoria.registrar({ em: o.agora().toISOString(), quem: 'painel', acao }));
  } catch {
    // pasta em uso
  }
}

async function alterar(o: OpcoesPainel, rota: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.headers['x-gerente-virtual'] !== '1') {
    json(res, 403, { erro: 'requisição não permitida' });
    return;
  }
  const corpo = await lerCorpo(req);
  const invalido = () => {
    json(res, 400, { erro: 'dados inválidos: confira os campos' });
  };
  if (rota === 'POST /api/rotina') {
    const ligada = (corpo as { ligada?: unknown } | undefined)?.ligada;
    if (typeof ligada !== 'boolean') {
      invalido();
      return;
    }
    await definirLigada(o.dados, ligada);
    await auditar(o, ligada ? 'rotina_ligada' : 'rotina_desligada');
  } else if (rota === 'POST /api/ajustes') {
    const ajustes = SchemaAjustes.safeParse(corpo);
    if (!ajustes.success) {
      invalido();
      return;
    }
    await definirRotina(o.dados, ajustes.data);
    await auditar(o, 'rotina_ajustada');
  } else {
    const equipe = SchemaEquipe.safeParse(corpo);
    if (!equipe.success) {
      invalido();
      return;
    }
    try {
      await salvarEquipe(o.dados, equipe.data, o.mask);
    } catch (erro) {
      if (erro instanceof CadastroTimeError) json(res, 400, { erro: erro.message });
      else if (erro instanceof StoreError) json(res, 409, { erro: 'A rotina está usando os dados agora. Tente salvar de novo em instantes.' });
      else throw erro;
      return;
    }
    await auditar(o, 'cadastro_alterado');
  }
  json(res, 200, { ok: true });
}

async function atender(o: OpcoesPainel, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = (req.headers.host ?? '').replace(/:\d+$/u, '');
  if (host !== '127.0.0.1' && host !== 'localhost') {
    json(res, 403, { erro: 'host não permitido' });
    return;
  }
  const rota = `${req.method ?? ''} ${(req.url ?? '/').split('?')[0] ?? '/'}`;
  if (rota === 'GET /') responder(res, 200, 'text/html', PAGINA);
  else if (rota === 'GET /painel.css') responder(res, 200, 'text/css', ESTILO);
  else if (rota === 'GET /painel.js') responder(res, 200, 'text/javascript', SCRIPT);
  else if (rota === 'GET /api/painel') json(res, 200, await montarPainel({ ...o, agora: o.agora() }));
  else if (rota === 'GET /api/equipe') json(res, 200, { pessoas: await listarEquipe(o.dados, o.mask) });
  else if (rota === 'GET /api/ajustes') {
    const c = await lerRotina(o.dados);
    json(res, 200, { horarios: c.horarios, max_mensagens_dia: c.max_mensagens_dia, feriados: c.feriados });
  } else if (rota === 'POST /api/rotina' || rota === 'POST /api/ajustes' || rota === 'POST /api/equipe') await alterar(o, rota, req, res);
  else json(res, 404, { erro: 'não encontrado' });
}

export function criarServidor(o: OpcoesPainel): Server {
  return createServer((req, res) => {
    atender(o, req, res).catch((erro: unknown) => {
      json(res, 500, { erro: o.mask(erro instanceof Error ? erro.message : String(erro)).slice(0, 200) });
    });
  });
}
