const RV = /^[^аеиоуыэюя]*[аеиоуыэюя](.*)$/;
const PERFECTIVE = /(ившись|ывшись|ивши|ывши|ив|ыв|(?<=[ая])(?:вшись|вши|в))$/;
const REFLEXIVE = /с[яь]$/;
const ADJECTIVE =
  /(ими|ыми|его|ого|ему|ому|ее|ие|ые|ое|ей|ий|ый|ой|ем|им|ым|ом|их|ых|ую|юю|ая|яя|ою|ею)$/;
const PARTICIPLE = /(ивш|ывш|ующ|(?<=[ая])(?:ем|нн|вш|ющ|щ))$/;
const VERB =
  /(ейте|уйте|ила|ыла|ена|ите|или|ыли|ило|ыло|ено|ует|уют|ены|ить|ыть|ишь|ей|уй|ил|ыл|им|ым|ен|ят|ит|ыт|ую|ю|(?<=[ая])(?:ете|йте|ешь|нно|ла|на|ли|ло|но|ет|ют|ны|ть|й|л|ем|н))$/;
const NOUN =
  /(иями|ями|ами|ией|иям|ием|иях|ев|ов|ие|ье|еи|ии|ей|ой|ий|ям|ем|ам|ом|ах|ях|ию|ью|ия|ья|а|е|и|й|о|у|ы|ь|ю|я)$/;
const DERIVATIONAL = /[аеиоуыэюя][^аеиоуыэюя]+[аеиоуыэюя]+[^аеиоуыэюя].*(ость|ост)$/;

const FLEETING = /([^аеиоуыэюя])[ое]к$/;
const ROOT = 5;

function russian(word: string): string {
  if (/пис(ь|и|ью|ей|ям|ями|ях)$/.test(word)) return word.replace(/(ь|и|ью|ей|ям|ями|ях)$/, '');
  const rv = RV.exec(word)?.[1];
  if (!rv) return word;
  const head = word.slice(0, word.length - rv.length);
  let tail = rv.replace(PERFECTIVE, '');
  if (tail === rv) {
    tail = tail.replace(REFLEXIVE, '');
    const adjective = tail.replace(ADJECTIVE, '');
    if (adjective !== tail) tail = adjective.replace(PARTICIPLE, '');
    else {
      const verb = tail.replace(VERB, '');
      tail = verb !== tail ? verb : tail.replace(NOUN, '');
    }
  }
  tail = tail.replace(/и$/, '');
  if (DERIVATIONAL.test(tail)) tail = tail.replace(/ость?$/, '');
  if (/нн$/.test(tail)) tail = tail.slice(0, -1);
  else tail = tail.replace(/(ейше|ейш)$/, '').replace(/ь$/, '');
  return (head + tail).replace(FLEETING, '$1к');
}

function english(word: string): string {
  if (word.length < 5) return word.replace(/(?<=[a-z]{2}[^s])s$/, '');
  const cut = word
    .replace(/ies$/, 'y')
    .replace(/(sses|shes|ches|xes)$/, (m) => m.slice(0, -2))
    .replace(/(?<=[^s])s$/, '')
    .replace(/(ing|ed|ly)$/, '');
  const root = cut.length < 3 ? word : cut;
  return root.replace(/([^aeiouls])\1$/, '$1').replace(/e$/, '');
}

const STOP = new Set(
  'и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по ее мне было вот от меня о из ему теперь когда даже ну ли если уже или ни быть был него до вас там потом себя ей они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж кто этот того потому этого какой ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя свою этой перед иногда лучше чуть том такой им более всегда это the a an of to in is are was be and or for on with as at by it this that from not'.split(
    ' ',
  ),
);

export const rootOf = (stem: string): string | null =>
  stem.length >= ROOT && /^[а-я]/.test(stem) ? `~${stem.slice(0, ROOT)}` : null;

export function tokens(text: string): string[] {
  const words = text
    .replace(/([a-zа-я0-9])([A-ZА-Я])/g, '$1 $2')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .match(/[a-z]+|[а-я]+|\d+/g);
  const out: string[] = [];
  for (const word of words ?? []) {
    if (word.length < 2 || STOP.has(word)) continue;
    out.push(/[а-я]/.test(word) ? russian(word) : /[a-z]/.test(word) ? english(word) : word);
  }
  return out;
}
