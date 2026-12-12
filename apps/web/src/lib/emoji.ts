// Emoji del selettore, con parole italiane per la ricerca. Elenco nostro, scelto per i suoni: niente librerie.
export interface EmojiGroup {
  id: string;
  icon: string;
  label: string;
  list: [emoji: string, words: string][];
}

const parse = (s: string): [string, string][] =>
  s
    .trim()
    .split('\n')
    .map((l) => {
      const [e = '', ...w] = l.trim().split(' ');
      return [e, w.join(' ')];
    });

export const EMOJI: EmojiGroup[] = [
  {
    id: 'facce',
    icon: '😂',
    label: 'Facce',
    list: parse(`
😂 risata ridere lacrime
🤣 risata ridere rotolarsi
😀 sorriso felice
😅 sudore imbarazzo
😇 angelo santo
😎 figo occhiali sole
🤓 nerd secchione
🥸 travestimento baffi
😏 malizioso furbo
😍 innamorato cuori
🥰 amore affetto
😘 bacio
😜 linguaccia scemo
🤪 pazzo matto
🤑 soldi avido
🤔 pensare dubbio
🤨 sospetto sopracciglio
😐 neutro serio
🙄 occhi uffa
😬 imbarazzo denti
🤥 bugia bugiardo pinocchio
😴 dormire sonno
🤤 bava fame
😋 buono gustoso
🤢 nausea schifo
🤮 vomito schifo
🤧 starnuto raffreddore
🥵 caldo
🥶 freddo
🥴 ubriaco stordito
😵‍💫 stordito confuso
🤯 esplodere testa shock
🥳 festa compleanno
😢 triste lacrima
😭 pianto piangere
🥺 supplica cucciolo
😱 urlo paura terrore
😨 paura
😡 arrabbiato rabbia
🤬 parolacce bestemmia insulto
😤 sbuffo rabbia
😈 diavolo cattivo
👿 diavolo arrabbiato
💀 teschio morto
☠️ teschio pirata morte
👻 fantasma
👽 alieno
🤖 robot
🤡 pagliaccio clown
👹 mostro orco
💩 cacca merda
🫠 sciogliersi
🤫 silenzio zitto
🫡 saluto militare signorsì
🤐 zitto bocca chiusa
🙈 scimmia non vedo
🙉 scimmia non sento
🙊 scimmia non parlo`),
  },
  {
    id: 'persone',
    icon: '👋',
    label: 'Persone e gesti',
    list: parse(`
👋 ciao saluto
👍 pollice bene ok
👎 pollice male no
👌 ok perfetto
🤌 dita italiano ma che vuoi
✌️ vittoria pace
🤞 dita incrociate fortuna
🤘 rock corna
🤙 chiamami
🖕 dito medio
👏 applauso bravo
🙌 evviva mani
🙏 preghiera grazie ti prego
💪 muscolo forza
👊 pugno
🤝 stretta mano accordo
🫵 tu indicare
👀 occhi guardare
👁️ occhio
👂 orecchio
👃 naso
👅 lingua
👄 bocca
🦵 gamba calcio
🦶 piede
🧠 cervello
👶 bambino neonato
🧓 anziano
👴 nonno vecchio
👵 nonna vecchia
👮 polizia carabinieri
🥷 ninja
🤴 principe re
👸 principessa regina
🧙 mago
🧟 zombie
🧛 vampiro
🦸 supereroe
🎅 babbo natale
🤷 boh non so
🤦 mano faccia disperazione
🙅 no vietato
🙋 presente mano alzata
🏃 correre scappare
🚶 camminare
💃 ballare ballerina
🕺 ballare disco
🗣️ parlare voce urlare
🧔 barba`),
  },
  {
    id: 'animali',
    icon: '🐔',
    label: 'Animali e natura',
    list: parse(`
🐔 gallina pollo
🐓 gallo
🐷 maiale porco
🐖 maiale porco
🐮 mucca
🐄 mucca
🐂 toro bue
🐶 cane
🐕 cane
🐱 gatto
🐈 gatto
🐭 topo
🐹 criceto
🐰 coniglio
🦊 volpe
🐻 orso
🐼 panda
🐨 koala
🐯 tigre
🦁 leone
🐵 scimmia
🐒 scimmia
🦍 gorilla
🐴 cavallo
🫏 asino somaro
🦄 unicorno
🐑 pecora
🐐 capra
🦌 cervo
🐘 elefante
🦣 mammut gigante
🦏 rinoceronte
🐊 coccodrillo
🐍 serpente
🐢 tartaruga
🐸 rana
🦖 dinosauro tirannosauro
🐉 drago
🦆 anatra papera
🦅 aquila
🦉 gufo
🦇 pipistrello
🐧 pinguino
🐝 ape
🪰 mosca
🦟 zanzara
🕷️ ragno
🐟 pesce
🦈 squalo
🐳 balena
🐙 polpo
🦀 granchio
☀️ sole
🌙 luna notte
⭐ stella
🌈 arcobaleno
⚡ fulmine elettricità
🔥 fuoco
❄️ neve ghiaccio
💨 vento scoreggia aria
🌪️ tornado
🌊 onda mare
🌵 cactus
🌹 rosa fiore`),
  },
  {
    id: 'cibo',
    icon: '🍕',
    label: 'Cibo',
    list: parse(`
🍕 pizza
🍝 pasta spaghetti
🍔 hamburger panino
🌭 hot dog
🍟 patatine
🥩 carne bistecca
🍗 pollo coscia
🥓 pancetta
🧀 formaggio
🥚 uovo
🍞 pane
🥖 baguette pane
🥗 insalata
🍣 sushi
🌶️ peperoncino piccante
🧅 cipolla
🧄 aglio
🥔 patata
🍆 melanzana
🥒 cetriolo
🥕 carota
🍌 banana
🍑 pesca culo
🍎 mela
🍉 anguria
🍋 limone
🍒 ciliegie
🍰 torta
🎂 torta compleanno
🍩 ciambella
🍪 biscotto
🍫 cioccolato
🍦 gelato
🍿 popcorn
☕ caffè
🍺 birra
🍻 birre brindisi
🍷 vino
🥂 brindisi spumante
🍾 spumante champagne
🥃 whisky
🥤 bibita`),
  },
  {
    id: 'giochi',
    icon: '🎮',
    label: 'Giochi, musica e sport',
    list: parse(`
🎮 gioco videogioco controller
🕹️ joystick arcade
🎯 bersaglio centro
🎲 dado
🎰 slot
🃏 jolly carte
♟️ scacchi
🏆 coppa vittoria
🥇 oro primo
🎖️ medaglia
⚽ calcio pallone
🏀 basket
🏐 pallavolo
🎾 tennis
🥊 boxe pugno
🏎️ formula uno corsa
🎳 bowling
🎣 pesca
🎵 nota musica
🎶 note musica
🎤 microfono cantare
🎧 cuffie
🎸 chitarra
🎹 piano tastiera
🥁 batteria tamburo
🎺 tromba
🎷 sassofono
🎻 violino
🪗 fisarmonica
🎬 ciak film
🎉 festa
🎊 coriandoli festa
🎁 regalo
🎄 natale albero
🎃 zucca halloween
🎆 fuochi artificio`),
  },
  {
    id: 'oggetti',
    icon: '💣',
    label: 'Oggetti e simboli',
    list: parse(`
🔊 altoparlante volume suono
🔇 muto silenzio
📢 megafono annuncio
📣 megafono
🔔 campana notifica
🚨 sirena allarme
⏰ sveglia
💣 bomba
💥 esplosione botto boom
🧨 petardo
🔫 pistola
🔪 coltello
🗡️ spada pugnale
⚔️ spade battaglia
🛡️ scudo
🏹 arco freccia
⛏️ piccone
🔨 martello
🪓 ascia
🪚 sega
🪤 trappola
🧲 magnete
💊 pillola
💉 siringa
🚬 sigaretta
⚰️ bara morte
🚽 gabinetto bagno
🧻 carta igienica
🚪 porta entra esci
🔑 chiave
💰 soldi
💸 soldi volano
💎 diamante
📱 telefono
☎️ telefono
💻 computer
📺 televisione
📷 foto
💡 idea lampadina
🚗 auto macchina
🏍️ moto
🚜 trattore
🚌 autobus
🚂 treno
🚁 elicottero
✈️ aereo
🚀 razzo
🛸 ufo
🚢 nave
🪂 paracadute
❤️ cuore amore
💔 cuore spezzato
💯 cento
✅ fatto giusto sì
❌ no sbagliato
❓ domanda
❗ esclamazione
⚠️ attenzione pericolo
🚫 vietato
☢️ radioattivo
🆘 sos aiuto
🆗 ok
🔝 top
💤 dormire
🏴‍☠️ pirata bandiera
🏁 traguardo
🇮🇹 italia
👑 corona re`),
  },
];

const KEY = 'brusio.emoji-recenti';
export function recentEmoji(): string[] {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]).slice(0, 16);
  } catch {
    return [];
  }
}
export function rememberEmoji(e: string) {
  localStorage.setItem(KEY, JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, 16)));
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
/** tutte le parole cercate devono essere l'inizio di una parola dell'emoji */
export function searchEmoji(q: string): string[] {
  const want = norm(q).split(/\s+/).filter(Boolean);
  if (!want.length) return [];
  return EMOJI.flatMap((g) => g.list)
    .filter(([, w]) => {
      const words = norm(w).split(' ');
      return want.every((x) => words.some((y) => y.startsWith(x)));
    })
    .map(([e]) => e);
}
/** emoji adatte al nome del suono (es. «helicopter chicken» non trova nulla, «gallina pazza» sì) */
export function suggestEmoji(name: string): string[] {
  const words = norm(name).split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  const out = EMOJI.flatMap((g) => g.list)
    .filter(([, w]) => norm(w).split(' ').some((y) => words.some((x) => y === x || (x.length >= 5 && y.slice(0, 5) === x.slice(0, 5)))))
    .map(([e]) => e);
  return [...new Set(out)].slice(0, 8);
}
/** la prima emoji scritta o incollata dall'utente; null se è solo testo */
export function firstEmoji(s: string): string | null {
  const seg = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter('it', { granularity: 'grapheme' }).segment(s)].map((x) => x.segment) : [...s];
  return seg.find((g) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(g)) ?? null;
}
