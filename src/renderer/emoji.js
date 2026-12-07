'use strict';
/* Emoji picker. A built-in list (no network), searchable by keyword, with a
 * "recent" row. Sticks to emoji old enough to render on Windows 10 and Linux. */

const EMOJI_DATA = [
  ['Smileys', '😀', `😀 grin happy smile|😃 smiley happy|😄 smile happy laugh|😁 beam grin|😆 laughing lol|😅 sweat smile phew|🤣 rofl rolling laugh|😂 joy tears laugh lol|🙂 slight smile|🙃 upside down|😉 wink|😊 blush smile|😇 angel halo innocent|🥰 love hearts|😍 heart eyes love|🤩 star struck wow|😘 kiss blow|😗 kiss|😚 kiss closed|😙 kiss smile|😋 yum tasty|😛 tongue|😜 wink tongue crazy|🤪 zany crazy|😝 squint tongue|🤑 money|🤗 hug|🤭 oops giggle|🤫 shush quiet|🤔 thinking hmm|🤐 zipper quiet|🤨 raised eyebrow sus|😐 neutral|😑 expressionless|😶 no mouth|😏 smirk|😒 unamused meh|🙄 eye roll|😬 grimace awkward|🤥 lying|😌 relieved|😔 pensive sad|😪 sleepy|🤤 drool|😴 sleeping zzz|😷 mask sick|🤒 thermometer sick|🤕 hurt bandage|🤢 nauseated sick|🤮 vomit puke|🤧 sneeze|🥵 hot|🥶 cold freezing|🥴 woozy drunk|😵 dizzy|🤯 mind blown|🤠 cowboy|🥳 party celebrate|😎 cool sunglasses|🤓 nerd|🧐 monocle|😕 confused|😟 worried|🙁 frown|☹️ frowning|😮 open mouth wow|😯 hushed|😲 astonished shocked|😳 flushed embarrassed|🥺 pleading puppy eyes|😦 frowning open|😧 anguished|😨 fearful scared|😰 anxious sweat|😥 sad relieved|😢 cry tear sad|😭 sob crying|😱 scream fear|😖 confounded|😣 persevere|😞 disappointed|😓 downcast sweat|😩 weary|😫 tired|🥱 yawn bored|😤 triumph huff|😡 angry pout rage|😠 angry mad|🤬 cursing swear|😈 devil smiling|👿 imp devil|💀 skull dead|☠️ skull crossbones|💩 poop|🤡 clown|👹 ogre|👺 goblin|👻 ghost|👽 alien|👾 space invader game|🤖 robot|😺 cat smile|😸 cat grin|😹 cat joy|😻 cat heart eyes|😼 cat smirk|😽 cat kiss|🙀 cat weary|😿 cat cry|😾 cat pout|🙈 see no evil monkey|🙉 hear no evil|🙊 speak no evil`],
  ['People', '👋', `👋 wave hi hello bye|🤚 raised back hand|🖐️ hand fingers|✋ raised hand stop|🖖 vulcan|👌 ok perfect|🤏 pinch small|✌️ peace victory|🤞 crossed fingers luck|🤟 love you|🤘 rock horns metal|🤙 call me shaka|👈 point left|👉 point right|👆 point up|🖕 middle finger|👇 point down|☝️ index up|👍 thumbs up yes like|👎 thumbs down no dislike|✊ fist raised|👊 punch fist bump|🤛 left fist|🤜 right fist|👏 clap applause|🙌 raised hands hooray|👐 open hands|🤲 palms up|🤝 handshake deal|🙏 pray please thanks|✍️ writing|💅 nail polish|🤳 selfie|💪 muscle strong flex|🦾 robot arm|🧠 brain smart|👀 eyes look|👁️ eye|👅 tongue|👄 mouth lips|💋 kiss lips|👶 baby|🧒 child|👦 boy|👧 girl|🧑 person|👱 blond|👨 man|🧔 beard|👩 woman|🧓 older person|👴 old man|👵 old woman|🙍 frowning person|🙎 pouting person|🙅 no gesture|🙆 ok gesture|💁 tipping hand|🙋 raising hand|🙇 bow|🤦 facepalm|🤷 shrug idk|👮 police|🕵️ detective|💂 guard|👷 construction worker|🤴 prince|👸 princess|👳 turban|🤵 tuxedo|👰 bride|🤰 pregnant|🎅 santa christmas|🤶 mrs claus|🦸 superhero|🦹 supervillain|🧙 mage wizard|🧚 fairy|🧛 vampire|🧜 merperson|🧝 elf|🧞 genie|🧟 zombie|💆 massage|💇 haircut|🚶 walking|🏃 running|💃 dancing woman|🕺 dancing man|👯 bunny dancers|🧖 sauna|🧗 climbing|🛀 bath|🛌 bed sleep|👭 women holding hands|👫 couple|👬 men holding hands|💏 kiss couple|💑 couple heart|👪 family|🗣️ speaking head|👤 silhouette|👥 silhouettes|👣 footprints`],
  ['Hearts', '❤️', `❤️ red heart love|🧡 orange heart|💛 yellow heart|💚 green heart|💙 blue heart|💜 purple heart|🤎 brown heart|🖤 black heart|🤍 white heart|💔 broken heart|❣️ heart exclamation|💕 two hearts|💞 revolving hearts|💓 beating heart|💗 growing heart|💖 sparkling heart|💘 cupid arrow|💝 heart ribbon gift|💟 heart decoration|💌 love letter|💯 hundred 100 perfect|💢 anger|💥 boom collision|💫 dizzy star|💦 sweat droplets|💨 dash fast|🕳️ hole|💬 speech bubble|👁️‍🗨️ eye bubble|🗨️ left speech|🗯️ anger bubble|💭 thought bubble|💤 zzz sleep`],
  ['Animals', '🐶', `🐶 dog puppy|🐱 cat kitten|🐭 mouse|🐹 hamster|🐰 rabbit bunny|🦊 fox|🐻 bear|🐼 panda|🐨 koala|🐯 tiger|🦁 lion|🐮 cow|🐷 pig|🐽 pig nose|🐸 frog|🐵 monkey|🐒 monkey|🐔 chicken|🐧 penguin|🐦 bird|🐤 chick|🦆 duck|🦅 eagle|🦉 owl|🦇 bat|🐺 wolf|🐗 boar|🐴 horse|🦄 unicorn|🐝 bee|🐛 bug|🦋 butterfly|🐌 snail|🐞 ladybug|🐜 ant|🦟 mosquito|🕷️ spider|🦂 scorpion|🐢 turtle|🐍 snake|🦎 lizard|🦖 t-rex dinosaur|🦕 dinosaur|🐙 octopus|🦑 squid|🦐 shrimp|🦞 lobster|🦀 crab|🐡 blowfish|🐠 tropical fish|🐟 fish|🐬 dolphin|🐳 whale|🐋 whale|🦈 shark|🐊 crocodile|🐅 tiger|🐆 leopard|🦓 zebra|🦍 gorilla|🐘 elephant|🦛 hippo|🦏 rhino|🐪 camel|🦒 giraffe|🦘 kangaroo|🐃 buffalo|🐄 cow|🐎 horse racing|🐖 pig|🐏 ram|🐑 sheep|🦙 llama|🐐 goat|🦌 deer|🐕 dog|🐩 poodle|🐈 cat|🐓 rooster|🦃 turkey|🦚 peacock|🦜 parrot|🦢 swan|🕊️ dove peace|🐇 rabbit|🦝 raccoon|🦨 skunk|🦡 badger|🦦 otter|🦥 sloth|🐁 mouse|🐀 rat|🐿️ chipmunk|🦔 hedgehog|🐾 paw prints|🐉 dragon|🐲 dragon face|🌵 cactus|🎄 christmas tree|🌲 evergreen tree|🌳 tree|🌴 palm tree|🌱 seedling|🌿 herb|☘️ shamrock|🍀 four leaf clover luck|🍁 maple leaf|🍂 fallen leaves autumn|🍃 leaves wind|🍄 mushroom|🌾 rice|💐 bouquet flowers|🌷 tulip|🌹 rose|🥀 wilted flower|🌺 hibiscus|🌸 cherry blossom|🌼 blossom|🌻 sunflower`],
  ['Food', '🍕', `🍏 green apple|🍎 apple|🍐 pear|🍊 orange tangerine|🍋 lemon|🍌 banana|🍉 watermelon|🍇 grapes|🍓 strawberry|🍈 melon|🍒 cherries|🍑 peach|🥭 mango|🍍 pineapple|🥥 coconut|🥝 kiwi|🍅 tomato|🍆 eggplant|🥑 avocado|🥦 broccoli|🥬 leafy greens|🥒 cucumber|🌶️ hot pepper chili|🌽 corn|🥕 carrot|🧄 garlic|🧅 onion|🥔 potato|🍠 sweet potato|🥐 croissant|🥯 bagel|🍞 bread|🥖 baguette|🧀 cheese|🥚 egg|🍳 cooking fried egg|🥞 pancakes|🧇 waffle|🥓 bacon|🥩 steak meat|🍗 chicken leg|🍖 meat bone|🌭 hot dog|🍔 burger hamburger|🍟 fries|🍕 pizza|🥪 sandwich|🌮 taco|🌯 burrito|🥙 pita|🧆 falafel|🥗 salad|🥘 paella|🍝 spaghetti pasta|🍜 ramen noodles|🍲 stew pot|🍛 curry|🍣 sushi|🍱 bento|🥟 dumpling|🍤 fried shrimp|🍙 rice ball|🍚 rice|🍘 rice cracker|🍥 fish cake|🥮 moon cake|🍢 oden|🍡 dango|🍧 shaved ice|🍨 ice cream|🍦 soft serve|🥧 pie|🧁 cupcake|🍰 cake slice|🎂 birthday cake|🍮 custard pudding|🍭 lollipop|🍬 candy|🍫 chocolate|🍿 popcorn|🍩 donut|🍪 cookie|🌰 chestnut|🥜 peanuts|🍯 honey|🥛 milk|🍼 baby bottle|☕ coffee|🍵 tea|🧃 juice box|🥤 soda cup|🍶 sake|🍺 beer|🍻 beers cheers|🥂 champagne toast|🍷 wine|🥃 whiskey|🍸 cocktail|🍹 tropical drink|🧉 mate|🍾 champagne bottle|🧊 ice|🥄 spoon|🍴 fork knife|🍽️ plate|🥢 chopsticks|🧂 salt`],
  ['Activities', '⚽', `⚽ soccer football|🏀 basketball|🏈 american football|⚾ baseball|🥎 softball|🎾 tennis|🏐 volleyball|🏉 rugby|🥏 frisbee|🎱 8 ball pool|🏓 ping pong|🏸 badminton|🏒 hockey|🥅 goal|⛳ golf|🏹 bow arrow|🎣 fishing|🤿 diving|🥊 boxing|🥋 martial arts|🎽 running shirt|🛹 skateboard|🛷 sled|⛸️ ice skate|🥌 curling|🎿 ski|⛷️ skier|🏂 snowboard|🏋️ weight lifting gym|🤼 wrestling|🤸 cartwheel|🤺 fencing|🏇 horse racing|🧘 yoga|🏄 surfing|🏊 swimming|🚴 cycling|🏆 trophy win|🥇 gold medal first|🥈 silver medal|🥉 bronze medal|🏅 medal|🎖️ military medal|🎗️ ribbon|🎫 ticket|🎟️ tickets|🎪 circus|🎭 theater masks|🎨 art palette|🎬 movie clapper|🎤 microphone karaoke|🎧 headphones|🎼 music score|🎹 piano keyboard|🥁 drum|🎷 saxophone|🎺 trumpet|🎸 guitar|🎻 violin|🎲 dice game|♟️ chess|🎯 bullseye target|🎳 bowling|🎮 video game controller|🕹️ joystick arcade|🧩 puzzle|🎰 slot machine|🎉 party popper tada|🎊 confetti|🎈 balloon|🎁 gift present|🎀 ribbon bow|🎃 pumpkin halloween|🎆 fireworks|🎇 sparkler|✨ sparkles|🎄 christmas|🧨 firecracker`],
  ['Travel', '🚗', `🚗 car|🚕 taxi|🚙 suv|🚌 bus|🏎️ race car|🚓 police car|🚑 ambulance|🚒 fire engine|🚐 minibus|🚚 truck|🚜 tractor|🛴 scooter|🚲 bicycle bike|🛵 motor scooter|🏍️ motorcycle|🚨 siren|🚔 police|🚍 bus|🚘 car|🚖 taxi|🚡 tram|🚠 cable car|🚃 railway car|🚋 tram|🚝 monorail|🚄 bullet train|🚅 train|🚈 light rail|🚂 locomotive|🚆 train|🚇 metro subway|✈️ airplane plane|🛫 departure|🛬 arrival|🚀 rocket launch|🛸 ufo|🚁 helicopter|🛶 canoe|⛵ sailboat|🚤 speedboat|🛳️ ship|⛴️ ferry|🚢 ship|⚓ anchor|⛽ fuel gas|🚧 construction|🚦 traffic light|🗺️ map|🗿 moai|🗽 statue liberty|🗼 tower|🏰 castle|🏯 japanese castle|🏟️ stadium|🎡 ferris wheel|🎢 roller coaster|🎠 carousel|⛲ fountain|⛱️ umbrella beach|🏖️ beach|🏝️ island|🏜️ desert|🌋 volcano|⛰️ mountain|🏔️ snow mountain|🗻 fuji|🏕️ camping|⛺ tent|🏠 house home|🏡 house garden|🏘️ houses|🏢 office building|🏬 department store|🏣 post office|🏥 hospital|🏦 bank|🏨 hotel|🏪 store|🏫 school|💒 wedding|⛪ church|🕌 mosque|🌁 foggy|🌃 night stars|🏙️ cityscape|🌄 sunrise mountains|🌅 sunrise|🌆 dusk city|🌇 sunset|🌉 bridge night|🌌 milky way|🌠 shooting star|🎇 sparkler|🌍 earth globe|🌙 crescent moon|🌕 full moon|🌑 new moon|⭐ star|🌟 glowing star|☀️ sun|⛅ partly cloudy|☁️ cloud|🌧️ rain|⛈️ thunderstorm|🌩️ lightning|❄️ snowflake|☃️ snowman|⛄ snowman|🔥 fire lit|💧 droplet|🌊 wave ocean|🌈 rainbow|☔ umbrella rain|⚡ lightning zap|🌪️ tornado|🌫️ fog`],
  ['Objects', '💡', `⌚ watch|📱 phone mobile|💻 laptop computer|⌨️ keyboard|🖥️ desktop computer|🖨️ printer|🖱️ mouse|💽 disk|💾 floppy save|💿 cd|📀 dvd|📷 camera|📸 camera flash photo|📹 video camera|🎥 movie camera|📞 telephone|☎️ phone|📺 tv television|📻 radio|🎙️ studio mic|⏰ alarm clock|⌛ hourglass|⏳ hourglass flowing|🔋 battery|🔌 plug|💡 bulb idea|🔦 flashlight|🕯️ candle|🧯 extinguisher|🛢️ oil drum|💸 money wings|💵 dollar|💴 yen|💶 euro|💷 pound|💰 money bag|💳 credit card|💎 gem diamond|⚖️ scale|🧰 toolbox|🔧 wrench|🔨 hammer|🛠️ tools|⛏️ pick|🔩 nut bolt|⚙️ gear|🧱 brick|⛓️ chains|🧲 magnet|🔫 water pistol|💣 bomb|🔪 knife|🗡️ dagger|⚔️ swords|🛡️ shield|🚬 cigarette|⚰️ coffin|🔮 crystal ball|📿 beads|🧿 nazar|💈 barber|⚗️ alembic|🔭 telescope|🔬 microscope|💊 pill|💉 syringe|🧬 dna|🦠 microbe|🧪 test tube|🌡️ thermometer|🧹 broom|🧺 basket|🧻 toilet paper|🚽 toilet|🚿 shower|🛁 bathtub|🧼 soap|🧽 sponge|🔑 key|🗝️ old key|🚪 door|🛋️ couch|🛏️ bed|🧸 teddy bear|🖼️ picture frame|🛍️ shopping bags|🛒 cart|🎁 gift|✉️ envelope mail|📩 incoming mail|📦 package box|📫 mailbox|📜 scroll|📄 page document|📊 bar chart|📈 chart up stonks|📉 chart down|📅 calendar|📆 calendar|🗑️ trash|📁 folder|📂 open folder|📰 newspaper|📓 notebook|📕 book closed|📖 open book read|📚 books|🔖 bookmark|🔗 link|📎 paperclip|📐 ruler triangle|📏 ruler|📌 pushpin|📍 pin location|✂️ scissors|🖊️ pen|✏️ pencil|📝 memo note|🔍 search magnifier|🔒 lock|🔓 unlocked|🔔 bell|🔕 no bell mute|📣 megaphone|📢 loudspeaker|🎵 music note|🎶 notes music`],
  ['Symbols', '✅', `✅ check done yes|☑️ check box|✔️ check mark|❌ cross no wrong|❎ cross box|➕ plus|➖ minus|➗ divide|✖️ multiply|❓ question|❔ white question|❗ exclamation|❕ white exclamation|‼️ double exclamation|⁉️ interrobang|⚠️ warning|🚫 prohibited no|⛔ no entry|🔞 18|📵 no phones|🔇 muted|🔈 speaker|🔉 speaker medium|🔊 loud|♻️ recycle|🔱 trident|⚜️ fleur de lis|🔰 beginner|⭕ circle|🛑 stop sign|💠 diamond dot|🔴 red circle|🟠 orange circle|🟡 yellow circle|🟢 green circle|🔵 blue circle|🟣 purple circle|⚫ black circle|⚪ white circle|🟥 red square|🟧 orange square|🟨 yellow square|🟩 green square|🟦 blue square|🟪 purple square|⬛ black square|⬜ white square|🔶 orange diamond|🔷 blue diamond|🔺 red triangle up|🔻 red triangle down|▶️ play|⏸️ pause|⏹️ stop|⏺️ record|⏭️ next|⏮️ previous|⏩ fast forward|⏪ rewind|🔀 shuffle|🔁 repeat|🔂 repeat one|⬆️ up arrow|⬇️ down arrow|⬅️ left arrow|➡️ right arrow|↗️ up right|↘️ down right|↙️ down left|↖️ up left|↕️ up down|↔️ left right|🔄 counterclockwise refresh|🔃 clockwise|🆗 ok button|🆕 new|🆒 cool|🆓 free|🆙 up|🆘 sos help|🔝 top|🔜 soon|💲 dollar sign|💱 currency|©️ copyright|®️ registered|™️ trademark|#️⃣ hash|*️⃣ asterisk|0️⃣ zero|1️⃣ one|2️⃣ two|3️⃣ three|4️⃣ four|5️⃣ five|6️⃣ six|7️⃣ seven|8️⃣ eight|9️⃣ nine|🔟 ten|♈ aries|♉ taurus|♊ gemini|♋ cancer|♌ leo|♍ virgo|♎ libra|♏ scorpio|♐ sagittarius|♑ capricorn|♒ aquarius|♓ pisces|☮️ peace|✝️ cross|☪️ star crescent|☯️ yin yang|✡️ star of david|🔯 six pointed star|♾️ infinity|🏳️ white flag|🏴 black flag|🏁 checkered flag race|🚩 red flag|🏳️‍🌈 rainbow flag pride|🏴‍☠️ pirate flag`],
];

const Emoji = (() => {
  let parsed = null;
  let pop = null, target = null, anchor = null;
  const parse = () => parsed || (parsed = EMOJI_DATA.map(([name, icon, s]) => ({
    name, icon,
    list: s.split('|').map((e) => { const i = e.indexOf(' '); return { ch: e.slice(0, i), words: e.slice(i + 1) }; }),
  })));
  const recent = () => store.get('emojiRecent', []);
  function remember(ch) {
    const r = recent().filter((x) => x !== ch);
    r.unshift(ch);
    store.set('emojiRecent', r.slice(0, 24));
  }

  // `target` is a text box to type into, or a function that takes the emoji (reactions)
  function insert(ch) {
    if (!target) return;
    if (typeof target === 'function') { remember(ch); return target(ch); }
    const t = target;
    const a = t.selectionStart ?? t.value.length, b = t.selectionEnd ?? t.value.length;
    t.value = t.value.slice(0, a) + ch + t.value.slice(b);
    t.selectionStart = t.selectionEnd = a + ch.length;
    t.dispatchEvent(new Event('input', { bubbles: true }));
    remember(ch);
  }

  function build() {
    pop = document.createElement('div');
    pop.id = 'emoji-pop';
    pop.className = 'emoji-pop hidden';
    pop.innerHTML = `<input class="emoji-search" placeholder="Search emoji" autocomplete="off"><div class="emoji-tabs"></div><div class="emoji-grid"></div>`;
    document.body.appendChild(pop);
    pop.addEventListener('mousedown', (e) => { if (e.target.tagName !== 'INPUT') e.preventDefault(); }); // keep the text box focused
    const search = pop.querySelector('.emoji-search');
    search.oninput = () => draw(search.value.trim().toLowerCase());
    search.onkeydown = (e) => {
      if (e.key === 'Enter') { const first = pop.querySelector('.emoji-grid button'); if (first) { first.click(); e.preventDefault(); } }
      if (e.key === 'Escape') { close(); e.stopPropagation(); }
    };
    const tabs = pop.querySelector('.emoji-tabs');
    for (const cat of parse()) {
      const b = document.createElement('button');
      b.textContent = cat.icon; b.title = cat.name;
      b.onclick = () => {
        search.value = ''; draw('');
        const h = pop.querySelector(`.emoji-grid h4[data-cat="${cat.name}"]`);
        if (h) pop.querySelector('.emoji-grid').scrollTop = h.offsetTop - 4;
      };
      tabs.appendChild(b);
    }
    pop.querySelector('.emoji-grid').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-e]');
      if (!b) return;
      insert(b.dataset.e);
      if (!e.shiftKey) close(); // shift-click to pick several
    });
    document.addEventListener('mousedown', (e) => {
      if (!isOpen() || pop.contains(e.target) || (anchor && anchor.contains(e.target))) return;
      close();
    });
  }

  function draw(q) {
    const grid = pop.querySelector('.emoji-grid');
    let html = '';
    const btn = (ch, words = '') => `<button data-e="${ch}" title="${esc(words)}">${ch}</button>`;
    if (q) {
      const hits = [];
      for (const cat of parse()) for (const e of cat.list) if (e.words.includes(q)) hits.push(btn(e.ch, e.words));
      html = hits.length ? `<div class="emoji-row">${hits.join('')}</div>` : '<div class="emoji-none">No emoji found</div>';
    } else {
      const r = recent();
      if (r.length) html += `<h4 data-cat="Recent">Recent</h4><div class="emoji-row">${r.map((ch) => btn(ch)).join('')}</div>`;
      for (const cat of parse()) html += `<h4 data-cat="${cat.name}">${cat.name}</h4><div class="emoji-row">${cat.list.map((e) => btn(e.ch, e.words)).join('')}</div>`;
    }
    grid.innerHTML = html;
    grid.scrollTop = 0;
  }

  function open(btn, input) {
    if (!pop) build();
    if (isOpen() && target === input) return close();
    target = input; anchor = btn;
    pop.querySelector('.emoji-search').value = '';
    draw('');
    pop.classList.remove('hidden');
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
    pop.style.top = (r.top - h - 8 >= 8 ? r.top - h - 8 : Math.min(innerHeight - h - 8, r.bottom + 8)) + 'px';
    pop.querySelector('.emoji-search').focus();
  }
  function close() {
    if (!pop) return;
    pop.classList.add('hidden');
    if (target && target.focus) target.focus();
    target = anchor = null;
  }
  const isOpen = () => !!pop && !pop.classList.contains('hidden');

  // Messages made only of a few emoji are shown bigger
  const ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u;
  function isJumbo(text) {
    if (!text || text.length > 40 || !ONLY.test(text) || /^[\d#*\s]+$/.test(text)) return false;
    return [...new Intl.Segmenter().segment(text.replace(/\s/g, ''))].length <= 6;
  }

  return { open, close, isOpen, isJumbo, insert };
})();
