/** Relógio da rotina (Story 3.1): dispara cada horário vencido uma única vez por dia. */
import { FileStore, comTrava } from '#src/store/index.js';
import { marcador, vencidos, type Etapa } from './agenda.js';
import { lerRotina } from './config.js';

export async function passoDoAgendador(dados: string, agora: Date, executar: (etapa: Etapa) => Promise<unknown>): Promise<Etapa[]> {
  const { dia, devidos } = vencidos(await lerRotina(dados), agora);
  const rodadas: Etapa[] = [];
  for (const h of devidos) {
    const store = await FileStore.abrir(dados);
    const chave = marcador(dia, h);
    if ((await store.kv.obter(chave)) === true) continue;
    // Marca antes de executar: se cair no meio, não repete o envio sozinho.
    await comTrava(dados, () => store.kv.salvar(chave, true));
    await executar(h.etapa);
    rodadas.push(h.etapa);
  }
  return rodadas;
}
