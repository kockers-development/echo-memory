import { scan, shown } from './core/scan.ts';

const { added, lost } = scan();
console.log(added.length, lost.map(shown).join(', '));
