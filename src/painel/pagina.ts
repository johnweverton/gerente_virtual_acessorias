/** Página do painel (Stories 3.1 e 3.2): sem dependências. Todo texto vindo dos dados entra por `textContent`. */

export const ESTILO = `
:root{--fundo:#f5f6f8;--card:#fff;--texto:#172033;--suave:#5d6779;--linha:#e3e7ee;--acao:#1b64be;--sobre-acao:#fff;--ok:#157f3c;--alerta:#b42318;
--f0:#84b9f3;--f1:#519ced;--f2:#2370cd;--f3:#0f4a96;--f4:#a3abb9}
@media (prefers-color-scheme:dark){:root{--fundo:#0f1319;--card:#171d26;--texto:#e8ebf1;--suave:#9aa4b6;--linha:#2a3342;--acao:#6aabf1;--sobre-acao:#0b1220;--ok:#3ecf8e;--alerta:#ff8a80;
--f0:#1757ac;--f1:#338ced;--f2:#6aabf1;--f3:#b6d5f8;--f4:#4b5567}}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--fundo);color:var(--texto);font:15px/1.5 system-ui,Segoe UI,sans-serif}
header{background:var(--card);border-bottom:1px solid var(--linha);position:sticky;top:0;z-index:2}
.largura{max-width:1100px;margin:0 auto;padding:0 16px}.topo{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding-top:14px}
h1{margin:0;font-size:20px}h2{font-size:16px;margin:0 0 4px}.suave{color:var(--suave);font-size:13px;margin:0}
nav{display:flex;gap:4px;overflow-x:auto;margin-top:8px}nav a{padding:10px 14px;color:var(--suave);text-decoration:none;font-weight:600;border-bottom:3px solid transparent;white-space:nowrap}
nav a[aria-current=page]{color:var(--texto);border-bottom-color:var(--acao)}
main{padding-bottom:48px}.card{background:var(--card);border:1px solid var(--linha);border-radius:12px;padding:18px;margin-top:16px;overflow-x:auto}
.numeros{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:16px}
.numero{background:var(--card);border:1px solid var(--linha);border-radius:12px;padding:16px}.numero b{display:block;font-size:30px;line-height:1.2}
button,input,select{font:inherit;color:inherit}input,select{background:var(--card);border:1px solid var(--linha);border-radius:8px;padding:8px 10px;min-height:40px;max-width:100%}
button{font-weight:600;border:1px solid var(--linha);border-radius:8px;padding:8px 18px;min-height:40px;cursor:pointer;background:var(--card)}
button.principal{background:var(--acao);border-color:var(--acao);color:var(--sobre-acao)}button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:3px solid var(--acao);outline-offset:2px}
.estado{display:inline-flex;gap:8px;align-items:center;font-weight:600}.estado::before{content:"";width:10px;height:10px;border-radius:50%;background:var(--suave)}.estado.on::before{background:var(--ok)}
table{border-collapse:collapse;width:100%}table.pessoas td select{width:100%}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--linha);vertical-align:middle}
th{color:var(--suave);font-size:12px;font-weight:600}td.n,th.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.barra{display:flex;gap:2px;height:12px;min-width:120px}.barra span{border-radius:2px;min-width:3px}
.f0{background:var(--f0)}.f1{background:var(--f1)}.f2{background:var(--f2)}.f3{background:var(--f3)}.f4{background:var(--f4)}
.legenda{display:flex;flex-wrap:wrap;gap:14px;margin:8px 0;font-size:13px;color:var(--suave)}.legenda i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px}
.faixas{display:grid;grid-template-columns:max-content 1fr max-content;gap:8px 12px;align-items:center;margin-top:12px}
.trilho{height:14px}.trilho span{display:block;height:100%;border-radius:0 4px 4px 0;min-width:2px}
.acoes{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:16px}.aviso{margin:0}.aviso.erro{color:var(--alerta)}.aviso.ok{color:var(--ok)}
.campos{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-top:12px}.campos label{display:grid;gap:4px;font-weight:600;font-size:13px}
.chave{display:flex;gap:8px;align-items:center;white-space:nowrap}.chave input{width:20px;height:20px;min-height:0}
pre{white-space:pre-wrap;font:13px/1.5 system-ui,sans-serif;margin:8px 0 0;max-width:60ch}summary{cursor:pointer;color:var(--acao)}
#erro{color:var(--alerta)}
@media (max-width:760px){table.pessoas thead{display:none}table.pessoas tr{display:grid;gap:6px;padding:12px 0;border-bottom:1px solid var(--linha)}table.pessoas td{border:0;padding:0}table.pessoas td input,table.pessoas td select{width:100%}}
`;

export const SCRIPT = `
const $ = (id) => document.getElementById(id);
function el(tag, texto, classe) { const e = document.createElement(tag); if (texto !== undefined) e.textContent = texto; if (classe) e.className = classe; return e; }
function tabela(alvo, colunas, linhas, vazio) {
  const caixa = $(alvo); caixa.replaceChildren();
  if (linhas.length === 0) { caixa.append(el('p', vazio, 'suave')); return; }
  const t = el('table'), cab = el('tr');
  for (const c of colunas) cab.append(el('th', c.nome, c.numero ? 'n' : ''));
  t.append(cab);
  for (const l of linhas) { const tr = el('tr'); for (const c of colunas) { const td = el('td', undefined, c.numero ? 'n' : ''); const v = c.valor(l); td.append(v instanceof Node ? v : String(v)); tr.append(td); } t.append(tr); }
  caixa.append(t);
}
async function api(caminho, corpo) {
  const r = await fetch(caminho, corpo === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-gerente-virtual': '1' }, body: JSON.stringify(corpo) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.erro);
  return j;
}
function aviso(id, texto, tipo) { const a = $(id); a.textContent = texto; a.className = 'aviso ' + (tipo || ''); }
const numero = (n) => n.toLocaleString('pt-BR');
const data = (iso) => iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }) : '—';
const ETAPAS = { manha: 'Cobrança da manhã', meio_dia: 'Conferência', respostas: 'Leitura de respostas' };
const TIPOS = { cobranca: 'Cobrança', retorno: 'Retorno', reconhecimento: 'Reconhecimento', aviso_lider: 'Aviso à liderança', devolutiva: 'Devolutiva' };
let painel = null, faixas = [], agrupamento = 'pessoas';
const abertas = new Set();

function barra(l) {
  const b = el('div', undefined, 'barra');
  b.style.width = Math.max(8, 100 * l.total / l.maximo) + '%';
  l.faixas.forEach((v, i) => { if (!v) return; const s = el('span', undefined, 'f' + i); s.style.flexGrow = v; s.title = faixas[i].nome + ': ' + v; b.append(s); });
  return b;
}
function desenharGrupos() {
  const linhas = painel[agrupamento], maximo = Math.max(1, ...linhas.map((l) => l.total));
  const titulo = { pessoas: 'Pessoa', setores: 'Setor', empresas: 'Empresa' }[agrupamento];
  tabela('grupos', [
    { nome: titulo, valor: (l) => l.nome },
    { nome: 'Distribuição por atraso', valor: (l) => barra({ ...l, maximo }) },
    { nome: 'Total', numero: true, valor: (l) => numero(l.total) },
    ...faixas.map((f, i) => ({ nome: f.nome, numero: true, valor: (l) => l.faixas[i] || '·' })),
  ], linhas, 'Sem pendências.');
  for (const b of $('abas-grupo').children) b.className = b.dataset.grupo === agrupamento ? 'principal' : '';
}
function texto(m) {
  const chave = m.para + m.tipo + m.quando + m.status, x = el('details');
  x.open = abertas.has(chave);
  x.addEventListener('toggle', () => { if (x.open) abertas.add(chave); else abertas.delete(chave); });
  x.append(el('summary', 'Ver texto'), el('pre', m.corpo));
  return x;
}
function desenhar(d) {
  painel = d; faixas = d.totais.faixas;
  $('foto').textContent = d.foto ? 'Dados da Acessórias de ' + data(d.foto.atualizadaEm) : 'Ainda não há coleta da Acessórias.';
  const on = d.rotina.ligada;
  $('estado').textContent = on ? 'Rotina ligada' : 'Rotina desligada'; $('estado').className = 'estado' + (on ? ' on' : '');
  $('chave').textContent = on ? 'Desligar' : 'Ligar'; $('chave').className = on ? '' : 'principal'; $('chave').disabled = false;
  const n = $('numeros'); n.replaceChildren();
  const antigas = faixas[3].total;
  for (const [valor, rotulo] of [[d.totais.pendencias, 'pendências abertas'], [antigas, 'com mais de 90 dias de atraso'], [d.totais.enviadasHoje, 'mensagens enviadas hoje'], [d.discordancias.filter((x) => x.situacao === 'aberta').length, 'itens contestados aguardando decisão']]) {
    const c = el('div', undefined, 'numero'); c.append(el('b', numero(valor)), el('span', rotulo, 'suave')); n.append(c);
  }
  const maximo = Math.max(1, ...faixas.map((f) => f.total));
  $('faixas').replaceChildren(...faixas.flatMap((f, i) => {
    const trilho = el('div', undefined, 'trilho'), s = el('span', undefined, 'f' + i);
    s.style.width = (100 * f.total / maximo) + '%'; s.hidden = f.total === 0; trilho.append(s); trilho.title = f.nome + ': ' + f.total;
    return [el('span', f.nome), trilho, el('b', numero(f.total))];
  }));
  $('legenda').replaceChildren(...faixas.map((f, i) => { const x = el('span'); x.append(el('i', undefined, 'f' + i), f.nome); return x; }));
  desenharGrupos();
  tabela('mensagens', [
    { nome: 'Para', valor: (m) => m.para }, { nome: 'Tipo', valor: (m) => TIPOS[m.tipo] || m.tipo }, { nome: 'Situação', valor: (m) => m.status },
    { nome: 'Enviada em', valor: (m) => data(m.quando) }, { nome: 'Mensagem', valor: texto },
  ], d.mensagens, 'Nenhuma mensagem ainda.');
  tabela('discordancias', [{ nome: 'Quem', valor: (x) => x.quem }, { nome: 'Situação', valor: (x) => x.situacao }, { nome: 'Argumento', valor: (x) => x.argumento }], d.discordancias, 'Ninguém contestou pendências.');
  tabela('execucoes', [{ nome: 'Etapa', valor: (x) => ETAPAS[x.etapa] || x.etapa }, { nome: 'Quando', valor: (x) => data(x.quando) }, { nome: 'Resultado', valor: (x) => x.status }, { nome: 'Detalhe', valor: (x) => x.detalhe }], d.execucoes, 'A rotina ainda não rodou.');
}
async function carregar() {
  try { desenhar(await api('/api/painel')); $('erro').textContent = ''; }
  catch (e) { $('erro').textContent = 'Não foi possível carregar o painel: ' + e.message; }
}

let equipe = [], sujo = false;
function marcar(mudou) { sujo = mudou; $('salvar-equipe').disabled = !mudou; if (mudou) aviso('aviso-equipe', 'Há alterações não salvas.'); }
function campoEquipe(rotulo, controle) { const td = el('td'); controle.setAttribute('aria-label', rotulo); td.append(controle); return td; }
function desenharEquipe() {
  const t = el('table', undefined, 'pessoas'), cab = el('thead'), tr = el('tr'), corpo = el('tbody');
  for (const n of ['Pessoa', 'WhatsApp (com DDD)', 'Líder', 'Recebe cobranças']) tr.append(el('th', n));
  cab.append(tr); t.append(cab, corpo);
  for (const p of equipe) {
    const linha = el('tr'); linha.dataset.nome = p.nome.toLowerCase();
    const nome = el('td'); nome.append(el('b', p.nome), el('p', p.setor, 'suave'));
    const fone = el('input'); fone.type = 'tel'; fone.inputMode = 'tel'; fone.value = p.whatsapp; fone.placeholder = 'DDD + número';
    fone.addEventListener('input', () => { p.whatsapp = fone.value; marcar(true); });
    const lider = el('select'); lider.append(new Option('Sem líder', ''));
    for (const o of equipe) if (o.id !== p.id) lider.append(new Option(o.nome, o.id));
    lider.value = p.liderId; lider.addEventListener('change', () => { p.liderId = lider.value; marcar(true); });
    const rotulo = el('label', undefined, 'chave'), caixa = el('input'), estado = el('span', p.recebe ? 'Sim' : 'Não');
    caixa.type = 'checkbox'; caixa.checked = p.recebe;
    caixa.addEventListener('change', () => { p.recebe = caixa.checked; estado.textContent = p.recebe ? 'Sim' : 'Não'; marcar(true); });
    rotulo.append(caixa, estado);
    const ultima = el('td'); caixa.setAttribute('aria-label', 'Recebe cobranças: ' + p.nome); ultima.append(rotulo);
    linha.append(nome, campoEquipe('WhatsApp de ' + p.nome, fone), campoEquipe('Líder de ' + p.nome, lider), ultima);
    corpo.append(linha);
  }
  $('equipe').replaceChildren(t); filtrar();
}
function filtrar() { const q = $('busca').value.trim().toLowerCase(); for (const l of document.querySelectorAll('#equipe tbody tr')) l.hidden = !l.dataset.nome.includes(q); }
let recebiam = new Set();
async function carregarEquipe() {
  try { equipe = (await api('/api/equipe')).pessoas; recebiam = new Set(equipe.filter((p) => p.recebe).map((p) => p.id)); desenharEquipe(); marcar(false); aviso('aviso-equipe', ''); }
  catch (e) { aviso('aviso-equipe', e.message, 'erro'); }
}
async function salvarEquipe() {
  const semFone = equipe.filter((p) => p.recebe && !p.whatsapp.trim()).map((p) => p.nome);
  if (semFone.length) { aviso('aviso-equipe', 'Sem WhatsApp não há como receber: ' + semFone.join(', ') + '.', 'erro'); return; }
  const novos = equipe.filter((p) => p.recebe && !recebiam.has(p.id)).map((p) => p.nome);
  if (painel && painel.rotina.ligada && novos.length && !confirm('A rotina está ligada. ' + novos.join(', ') + ' passará a receber cobranças sem aprovação. Salvar?')) return;
  try {
    await api('/api/equipe', { pessoas: equipe.map((p) => ({ id: p.id, whatsapp: p.whatsapp, liderId: p.liderId, recebe: p.recebe })) });
    await carregarEquipe(); aviso('aviso-equipe', 'Cadastro salvo.', 'ok'); await carregar();
  } catch (e) { aviso('aviso-equipe', e.message, 'erro'); }
}

async function carregarAjustes() {
  try {
    const a = await api('/api/ajustes');
    $('h-manha').value = a.horarios.manha; $('h-meio').value = a.horarios.meio_dia; $('h-respostas').value = a.horarios.respostas.join(', ');
    $('limite').value = a.max_mensagens_dia; $('feriados').value = a.feriados.map((f) => f.split('-').reverse().join('/')).join(', ');
  } catch (e) { aviso('aviso-ajustes', e.message, 'erro'); }
}
const lista = (v) => v.split(/[,;\\s]+/).filter(Boolean);
async function salvarAjustes(ev) {
  ev.preventDefault();
  try {
    await api('/api/ajustes', {
      horarios: { manha: $('h-manha').value, meio_dia: $('h-meio').value, respostas: lista($('h-respostas').value) },
      max_mensagens_dia: Number($('limite').value),
      feriados: lista($('feriados').value).map((f) => f.split('/').reverse().join('-')),
    });
    await carregarAjustes(); aviso('aviso-ajustes', 'Ajustes salvos.', 'ok'); await carregar();
  } catch (e) { aviso('aviso-ajustes', e.message, 'erro'); }
}

const TELAS = ['visao', 'equipe', 'mensagens', 'rotina'];
function navegar() {
  const tela = TELAS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'visao';
  for (const t of TELAS) $('tela-' + t).hidden = t !== tela;
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', false);
  document.querySelector('nav a[href="#' + tela + '"]').setAttribute('aria-current', 'page');
  // Formulários só recarregam ao entrar na tela, para não apagar o que está sendo digitado.
  if (tela === 'equipe' && !sujo) carregarEquipe();
  if (tela === 'rotina') carregarAjustes();
}
$('chave').addEventListener('click', async () => {
  const on = painel.rotina.ligada, quem = painel.rotina.recebem.join(', ') || 'ninguém';
  if (!on && !confirm('Ligar a rotina? As mensagens passam a ser enviadas sozinhas, sem aprovação, para: ' + quem + '.')) return;
  try { await api('/api/rotina', { ligada: !on }); await carregar(); }
  catch (e) { $('erro').textContent = 'Não foi possível mudar a rotina: ' + e.message; }
});
for (const b of $('abas-grupo').children) b.addEventListener('click', () => { agrupamento = b.dataset.grupo; desenharGrupos(); });
$('busca').addEventListener('input', filtrar);
$('salvar-equipe').addEventListener('click', salvarEquipe);
$('ajustes').addEventListener('submit', salvarAjustes);
window.addEventListener('hashchange', navegar);
window.addEventListener('beforeunload', (e) => { if (sujo) e.preventDefault(); });
carregar().then(navegar); setInterval(carregar, 60000);
`;

export const PAGINA = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Gerente Virtual</title><link rel="stylesheet" href="/painel.css"></head><body>
<header><div class="largura">
<div class="topo"><div><h1>Gerente Virtual</h1><p class="suave" id="foto">Carregando…</p></div>
<div class="acoes"><span class="estado" id="estado">…</span><button id="chave" type="button" disabled>…</button></div></div>
<nav aria-label="Seções"><a href="#visao">Visão geral</a><a href="#equipe">Equipe</a><a href="#mensagens">Mensagens</a><a href="#rotina">Rotina</a></nav>
</div></header>
<main class="largura"><p id="erro" role="alert"></p>
<div id="tela-visao">
<div class="numeros" id="numeros"></div>
<section class="card"><h2>Há quanto tempo estão atrasadas</h2><div class="faixas" id="faixas"></div></section>
<section class="card"><h2>Onde estão as pendências</h2>
<div class="acoes" id="abas-grupo"><button type="button" data-grupo="pessoas">Por pessoa</button><button type="button" data-grupo="setores">Por setor</button><button type="button" data-grupo="empresas">Por empresa (20 maiores)</button></div>
<div class="legenda" id="legenda"></div><div id="grupos"></div></section>
</div>
<div id="tela-equipe" hidden>
<section class="card"><h2>Equipe</h2><p class="suave">Os nomes vêm da Acessórias. Aqui você define o WhatsApp, o líder e quem recebe cobranças.</p>
<div class="acoes"><input id="busca" type="search" placeholder="Buscar pessoa" aria-label="Buscar pessoa"></div>
<div id="equipe"></div>
<div class="acoes"><button class="principal" id="salvar-equipe" type="button" disabled>Salvar cadastro</button><p class="aviso" id="aviso-equipe" role="status"></p></div></section>
</div>
<div id="tela-mensagens" hidden>
<section class="card"><h2>Mensagens</h2><div id="mensagens"></div></section>
<section class="card"><h2>Contestações</h2><div id="discordancias"></div></section>
</div>
<div id="tela-rotina" hidden>
<section class="card"><h2>Horários e limites</h2><p class="suave">Valem nos dias úteis, enquanto o computador da rotina estiver ligado.</p>
<form id="ajustes"><div class="campos">
<label>Cobrança da manhã<input id="h-manha" type="time" required></label>
<label>Conferência do meio-dia<input id="h-meio" type="time" required></label>
<label>Leitura de respostas<input id="h-respostas" placeholder="10:00, 15:00"></label>
<label>Máximo de mensagens por dia<input id="limite" type="number" min="1" max="100" required></label>
<label>Feriados (dd/mm/aaaa)<input id="feriados" placeholder="25/12/2026, 01/01/2027"></label>
</div><div class="acoes"><button class="principal" type="submit">Salvar ajustes</button><p class="aviso" id="aviso-ajustes" role="status"></p></div></form></section>
<section class="card"><h2>Últimas execuções</h2><div id="execucoes"></div></section>
</div>
</main><script src="/painel.js"></script></body></html>
`;
