#!/usr/bin/env node
import {readFileSync} from 'node:fs';
import {Connection} from '@solana/web3.js';
import {actions,display,json,runAction} from './agent.mjs';

const [action,...options] = process.argv.slice(2);
if (!action || action === '--help') {
  console.log('magpi ACTION [--json] < request.json\n' + actions.join(', ') + '\nSee docs/agent.md for inputs. All plans are unsigned.');
} else {
  try {
    if (!actions.includes(action) || options.some(o => o !== '--json')) throw new Error('Unknown command or option. Use --help');
    const request = JSON.parse(readFileSync(0,'utf8'));
    if (!process.env.MAGPI_RPC_URL) throw new Error('Set MAGPI_RPC_URL for chain reads');
    const {Magpi} = await import('@magpi/sdk');
    const result = await runAction(new Magpi(new Connection(process.env.MAGPI_RPC_URL,'confirmed')),action,request);
    console.log(options.includes('--json') ? json(result) : display(result));
  } catch (error) {
    const message = String(error.message).replaceAll(process.env.MAGPI_RPC_URL || '\0','[RPC]').replace(/https?:\S+/gi,'[endpoint]');
    console.error(json({error:message}));
    process.exitCode = 1;
  }
}
