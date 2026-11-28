import { describe, expect, it } from 'vitest';
import { SAIDA, main, type FetchCli } from '#src/cli/index.js';

const ENV = { ZAPPY_BASE_URL: 'https://api-exemplo.zapcontabil.chat', ZAPPY_API_KEY: 'zk-ficticia-cli-0000' };

function fetchCom(corpo: unknown, status = 200) {
  const urls: string[] = [];
  const fn: FetchCli = (url) => {
    urls.push(url);
    return Promise.resolve({ status, ok: status < 300, text: () => Promise.resolve(JSON.stringify(corpo)) });
  };
  return { fn, urls };
}

async function rodar(argv: string[], fetch: FetchCli, env: Record<string, string | undefined> = ENV) {
  let stdout = '';
  let stderr = '';
  const codigo = await main(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t), env, fetch });
  return { codigo, stdout, stderr };
}

describe('gerente-virtual zappy (Story 2.1 AC 7)', () => {
  it('conexoes imprime uma tabela', async () => {
    const f = fetchCom([{ id: 4, name: 'Time', status: 'CONNECTED', platform: 'whatsapp', number: '5511999', isDefault: true }]);
    const r = await rodar(['zappy', 'conexoes'], f.fn);
    expect(r.codigo).toBe(SAIDA.ok);
    expect(f.urls).toEqual(['https://api-exemplo.zapcontabil.chat/api/connections']);
    expect(r.stdout).toContain('ID  Nome  Status');
    expect(r.stdout).toMatch(/4\s+Time\s+CONNECTED\s+whatsapp\s+5511999\s+sim/);
  });

  it('templates exige --conexao numérica e imprime uma tabela', async () => {
    const f = fetchCom([{ id: 1, name: 'guia_disponivel', status: 'approved', language: 'pt_BR', variables: ['nome'] }]);
    const r = await rodar(['zappy', 'templates', '--conexao', '7'], f.fn);
    expect(r.codigo).toBe(SAIDA.ok);
    expect(f.urls).toEqual(['https://api-exemplo.zapcontabil.chat/api/connections/7/templates']);
    expect(r.stdout).toMatch(/1\s+guia_disponivel\s+approved\s+pt_BR\s+nome/);
    expect((await rodar(['zappy', 'templates'], f.fn)).codigo).toBe(SAIDA.argumentos);
    expect((await rodar(['zappy', 'templates', '--conexao', 'x'], f.fn)).codigo).toBe(SAIDA.argumentos);
  });

  it('listas vazias têm mensagem própria', async () => {
    expect((await rodar(['zappy', 'conexoes'], fetchCom([]).fn)).stdout).toBe('Nenhuma conexão encontrada.\n');
    expect((await rodar(['zappy', 'templates', '--conexao', '1'], fetchCom([]).fn)).stdout).toBe(
      'Nenhum template encontrado para esta conexão.\n',
    );
  });

  it('argumentos inválidos → código 2', async () => {
    const f = fetchCom([]);
    for (const argv of [['zappy'], ['zappy', 'outro'], ['zappy', 'conexoes', 'extra'], ['zappy', 'conexoes', '--conexao', '1']]) {
      expect((await rodar(argv, f.fn)).codigo, argv.join(' ')).toBe(SAIDA.argumentos);
    }
    expect((await rodar(['preview', '--fixtures', 'x', '--data', '2026-11-28', '--conexao', '1'], f.fn)).codigo).toBe(
      SAIDA.argumentos,
    );
    expect(f.urls).toEqual([]);
  });

  it('configuração ausente e falha de autenticação → código 4, sem expor a chave', async () => {
    const semEnv = await rodar(['zappy', 'conexoes'], fetchCom([]).fn, {});
    expect(semEnv.codigo).toBe(SAIDA.integracao);
    expect(semEnv.stderr).toContain('ZAPPY_BASE_URL, ZAPPY_API_KEY');
    const negado = await rodar(['zappy', 'conexoes'], fetchCom({ error: 'unauthorized' }, 401).fn);
    expect(negado.codigo).toBe(SAIDA.integracao);
    expect(negado.stderr).toContain('Verifique a ZAPPY_API_KEY');
    expect(negado.stderr + negado.stdout).not.toContain(ENV.ZAPPY_API_KEY);
  });

  it('a ajuda documenta o comando e o código 4', async () => {
    const r = await rodar(['--help'], fetchCom([]).fn);
    expect(r.stdout).toContain('gerente-virtual zappy templates --conexao <id>');
    expect(r.stdout).toContain('4  falha de integração');
  });
});
