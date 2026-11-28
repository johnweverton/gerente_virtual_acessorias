#!/usr/bin/env node
/** CLI `gerente-virtual`: o comando `preview` chega na Story 1.6. */
import { pathToFileURL } from 'node:url';

export const MODULO = 'cli';

export function main(): number {
  process.stdout.write('gerente-virtual: nenhum comando disponível ainda (ver Story 1.6).\n');
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = main();
}
