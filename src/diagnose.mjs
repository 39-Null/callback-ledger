/** Human-readable triage with links to the exact Knolo receipt for each rule. */
import {readFileSync} from 'node:fs';
import {parseInput,replay} from './reconcile.mjs';

const evidence = file=>JSON.parse(readFileSync(new URL('../evidence/'+file,import.meta.url),'utf8'));
const explain = {
  post: ()=>'All parent amounts fit. Replace the previous candidate snapshot.',
  retry: f=>'Suppressed '+f.suppressed+' repeated deliveries.',
  collision: f=>(f.event?'Event '+f.event:'Operation '+f.operation)+' has '+f.claims.length+' incompatible claims.',
  currency: f=>'Separate currencies before replaying ('+f.observed.join(', ')+').',
  missing: f=>'Locate capture '+f.parent+' for '+f.refunds.join(', ')+'.',
  overdraw: f=>f.parent+' refunds total '+f.refunded+' against '+f.cap+
      ' (excess '+f.excess+'). Smallest witness: '+f.witness.join(' + ')+'.'
};
try {
  const [file,filter]=process.argv.slice(2);
  if (!file) throw new Error('Usage: node src/diagnose.mjs FILE [merchant/payment]');
  const report=replay(parseInput(readFileSync(file==='-'?0:file,'utf8')));
  const manifest=evidence('manifest.json');
  const rows=report.payments.filter(p=>!filter||p.merchant+'/'+p.payment===filter);
  if (filter && !rows.length) throw new Error('Payment not found');
  for (const payment of rows) {
    console.log(payment.merchant+'/'+payment.payment, payment.status,
                payment.net===null?'withheld':payment.currency+' '+payment.net+' minor units');
    for (const item of payment.evidence) {
      const rule=item.rule;
      console.log('  ['+rule+']',explain[rule](item));
      if (filter) {
        const card=manifest.cards[rule];
        const source=evidence(rule+'.cite.json');
        console.log('  Query "'+card.query+'"  |  '+card.receiptId);
        console.log('  '+source.bundleSha256+'  |  evidence/'+rule+'.receipt.json');
      }
    }
  }
  if (!filter) console.log('\nReady totals (minor units)',JSON.stringify(report.totals));
} catch (err) {
  console.error(err instanceof SyntaxError?'Invalid JSON':err.message);
  process.exitCode=1;
}
