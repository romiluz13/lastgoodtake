const lamp = ({ shade = '#F3C97B', shadeEdge = '#D99A45', metal = '#C9A66B', light = '#FFDf9B', glow = 0.9, extra = '', below = '' } = {}) => `
<svg viewBox="0 0 400 520" class="lamp" aria-hidden="true">
  <defs>
    <radialGradient id="glow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="${light}" stop-opacity="${glow}"/><stop offset=".45" stop-color="${light}" stop-opacity="${glow * 0.28}"/><stop offset="1" stop-color="${light}" stop-opacity="0"/></radialGradient>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${shadeEdge}"/><stop offset=".55" stop-color="${shade}"/><stop offset="1" stop-color="#FFF3D2"/></linearGradient>
    <linearGradient id="metal" x1="0" x2="1"><stop offset="0" stop-color="${metal}"/><stop offset=".35" stop-color="#FFF" stop-opacity=".75"/><stop offset=".6" stop-color="${metal}"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></linearGradient>
  </defs>
  <ellipse cx="200" cy="230" rx="330" ry="330" fill="url(#glow)"/>
  ${below}
  <path d="M190 236h20l4 210h-28z" fill="${metal}"/><path d="M190 236h20l4 210h-28z" fill="url(#metal)" opacity=".6"/>
  <path d="M112 470c0-24 40-34 88-34s88 10 88 34v14H112z" fill="${metal}"/><path d="M112 470c0-24 40-34 88-34s88 10 88 34v14H112z" fill="url(#metal)" opacity=".45"/>
  <path d="M200 66c92 0 150 66 158 164 1 10-6 16-16 16H58c-10 0-17-6-16-16C50 132 108 66 200 66z" fill="url(#shade)"/>
  <ellipse cx="200" cy="244" rx="150" ry="9" fill="#FFF8E4"/>
  ${extra}
</svg>`

const eyes = (look = 6) => `
  <g class="eyes"><circle cx="152" cy="160" r="30" fill="#fff" stroke="#222" stroke-width="5"/><circle cx="248" cy="160" r="30" fill="#fff" stroke="#222" stroke-width="5"/>
  <circle cx="${152 + look}" cy="${160 + look}" r="14" fill="#222"/><circle cx="${248 + look}" cy="${160 + look}" r="14" fill="#222"/><circle cx="${148 + look}" cy="${154 + look}" r="4" fill="#fff"/><circle cx="${244 + look}" cy="${154 + look}" r="4" fill="#fff"/></g>
  <path d="M150 205q50 42 100 0" fill="none" stroke="#222" stroke-width="7" stroke-linecap="round"/>`

const arms = `<g fill="none" stroke="#222" stroke-width="8" stroke-linecap="round"><path d="M188 320q-130 20-172-60"/><path d="M212 320q100 30 130-50"/></g>
  <g fill="#fff" stroke="#222" stroke-width="5"><circle cx="14" cy="252" r="19"/><circle cx="344" cy="262" r="19"/></g>`

const burst = (text, style) => {
  const points = 16
  const path = Array.from({ length: points * 2 }, (_, index) => {
    const angle = (index / (points * 2)) * Math.PI * 2
    const radius = index % 2 ? 76 : 100
    return `${(100 + radius * Math.sin(angle)).toFixed(1)},${(100 - radius * Math.cos(angle)).toFixed(1)}`
  }).join(' ')
  return `<div class="burst" style="${style}"><svg viewBox="0 0 200 200"><polygon points="${path}"/></svg><b>${text}</b></div>`
}

const leaf = (x, y, size, turn, tone = '#2FA84F') => `<svg viewBox="0 0 100 160" style="position:absolute;left:${x}px;top:${y}px;width:${size}px;transform:rotate(${turn}deg);transform-origin:50% 100%"><path d="M50 160C-10 110 0 40 50 0c50 40 60 110 0 160z" fill="${tone}"/><path d="M50 160V20M50 60l24-20M50 60 26 40M50 95l30-24M50 95 20 71" stroke="#fff" stroke-opacity=".5" stroke-width="4" fill="none"/></svg>`

const butterfly = (x, y, size, turn, tone) => `<svg viewBox="0 0 120 100" style="position:absolute;left:${x}px;top:${y}px;width:${size}px;transform:rotate(${turn}deg)"><g fill="${tone}" stroke="#3B2140" stroke-width="4"><path d="M58 50C40 0 0 0 6 34c3 18 30 22 52 18zM62 50C80 0 120 0 114 34c-3 18-30 22-52 18z"/><path d="M58 54C30 56 14 72 28 90c12 12 30-10 30-34zM62 54c28 2 44 18 30 36-12 12-30-10-30-34z"/></g><path d="M60 34v44" stroke="#3B2140" stroke-width="7" stroke-linecap="round"/></svg>`

const spark = (x, y, size, tone = '#fff') => `<svg viewBox="0 0 100 100" style="position:absolute;left:${x}px;top:${y}px;width:${size}px"><path d="M50 0c5 34 16 45 50 50-34 5-45 16-50 50-5-34-16-45-50-50C34 45 45 34 50 0z" fill="${tone}"/></svg>`

const confetti = (count, seed) => {
  let state = seed
  const next = () => (state = (state * 16807) % 2147483647) / 2147483647
  const tones = ['#FF3B6B', '#FFD400', '#19C3FF', '#3DDC55', '#A44BFF', '#FF8A00']
  return Array.from({ length: count }, () => `<i style="position:absolute;left:${(next() * 1200).toFixed()}px;top:${(next() * 800).toFixed()}px;width:${(10 + next() * 14).toFixed()}px;height:${(8 + next() * 22).toFixed()}px;background:${tones[Math.floor(next() * 6)]};transform:rotate(${(next() * 180).toFixed()}deg)"></i>`).join('')
}

const bouncing = [...'dimble'].map((letter, index) => `<span style="color:${['#FF3B6B', '#FF8A00', '#19A9FF', '#2FBF4A', '#A44BFF', '#FF3B6B'][index]};transform:translateY(${[10, 46, 0, 40, 6, 34][index]}px) rotate(${[-12, 9, -7, 11, -9, 14][index]}deg)">${letter}</span>`).join('')

const page = (css, body) => `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}body{width:1200px;height:800px;overflow:hidden;position:relative;font-family:"Avenir Next",Avenir,"Helvetica Neue",sans-serif;-webkit-font-smoothing:antialiased}
.lamp{position:absolute;overflow:visible}nav{position:absolute;display:flex;align-items:center}h1,p,button,.logo{position:absolute}button{border:0;font:inherit}
.burst{position:absolute;width:190px;height:190px;display:grid;place-items:center}.burst svg{position:absolute;inset:0;width:100%}.burst b{position:relative;text-align:center;line-height:.95}
${css}</style>${body}`

const modern = `
body{background:radial-gradient(700px 500px at 80% 10%,#7B2CFF99,transparent),radial-gradient(800px 600px at 10% 90%,#00C2FF55,transparent),#0C0620;color:#fff}
.pill{position:absolute;padding:10px 22px;border-radius:99px;border:1px solid #ffffff55;background:#ffffff1c;font-size:20px;font-weight:600}
.card{position:absolute;border-radius:26px;border:1px solid #ffffff44;background:linear-gradient(140deg,#ffffff30,#ffffff0a);padding:26px;font-size:20px;line-height:1.3;color:#d9ccff}.card b{display:block;font-size:34px;color:#fff;margin-bottom:6px}
.grad{background:linear-gradient(90deg,#FF7AE0,#9B7BFF 50%,#4FE3FF);-webkit-background-clip:text;color:transparent}`

const neonLamp = { shade: '#B98BFF', shadeEdge: '#6B2BFF', metal: '#7C6BB8', light: '#C06BFF' }

const life = `
body{background:linear-gradient(#7FD4FF,#CFF3FF 62%,#8ADB5E 62%,#4FB53C)}
.logo{left:-22px;top:120px;font-size:400px;font-weight:800;letter-spacing:-.07em;line-height:1;color:#7B2CFF;-webkit-text-stroke:10px #fff;paint-order:stroke fill}
.say{position:absolute;background:#fff;border-radius:40px;padding:22px 34px;font-size:46px;font-weight:700;color:#2b5d1c}`

export const takes = [
  {
    prompt: 'A page for our lamp.',
    alt: 'A calm page in deep green. A small lamp glows on a bedside table next to the words: A small lamp for reading in bed.',
    html: page(`
body{background:radial-gradient(760px 640px at 905px 330px,#5E7F5F 0,#2F5A4C 42%,#1D3F38 78%,#18362F);color:#F4EBD3}
.table{position:absolute;left:0;right:0;bottom:0;height:112px;background:linear-gradient(#7A4E30,#55341F);box-shadow:inset 0 5px 0 #A1704A}
.logo{left:72px;top:54px;font-size:34px;font-weight:600;letter-spacing:-.02em}
nav{right:72px;top:62px;gap:38px;font-size:21px;font-weight:500;opacity:.82}
h1{left:68px;top:176px;width:640px;font-size:104px;line-height:.98;font-weight:500;letter-spacing:-.045em}
p{left:74px;top:520px;font-size:27px;line-height:1.4;width:440px;opacity:.86}
button{left:72px;top:624px;height:0;opacity:0}`, `
<div class="table"></div>
<svg viewBox="0 0 300 90" style="position:absolute;left:640px;top:626px;width:250px"><g><rect x="14" y="44" width="250" height="26" rx="4" fill="#C8553D"/><rect x="22" y="49" width="242" height="16" fill="#F1E3C6"/><rect x="30" y="16" width="226" height="28" rx="4" fill="#E0B354"/><rect x="38" y="22" width="218" height="16" fill="#F6EBD2"/></g></svg>
${lamp().replace('class="lamp"', 'class="lamp" style="left:752px;top:206px;width:390px"')}
<div class="logo">Dimble</div><nav><span>The lamp</span><span>Colours</span><span>Care</span></nav>
<h1>A small lamp<br>for reading<br>in bed.</h1><p>Bright enough for one more chapter. Dim enough to sleep through the next.</p>`),
  },
  {
    prompt: 'Make it pop.',
    alt: 'The same page in screaming yellow and pink, with starbursts, thick outlines and the words: The lamp that pops!',
    html: page(`
body{background:repeating-conic-gradient(from 0deg at 72% 52%,#FFE600 0 10deg,#FFB800 10deg 20deg);color:#fff}
.logo{left:52px;top:34px;font-size:56px;font-weight:900;color:#E6007A;-webkit-text-stroke:8px #fff;paint-order:stroke fill}
h1{left:44px;top:128px;width:720px;font-size:150px;line-height:.86;font-weight:900;letter-spacing:-.05em;color:#FF1F5A;-webkit-text-stroke:16px #fff;paint-order:stroke fill;filter:drop-shadow(10px 12px 0 #5B00C9);transform:rotate(-4deg)}
button{left:60px;top:636px;padding:24px 46px;border-radius:99px;background:linear-gradient(#FF5A3C,#D80032);color:#fff;font-size:46px;font-weight:900;border:7px solid #fff;box-shadow:0 14px 0 #7A0020}
.burst polygon{fill:#00B4FF;stroke:#fff;stroke-width:7}.burst b{font-size:46px;font-weight:900}`, `
${lamp({ shade: '#FF4FA3', shadeEdge: '#E6007A', metal: '#6A00F4', light: '#FFFFFF' }).replace('class="lamp"', 'class="lamp" style="left:700px;top:150px;width:480px"')}
<div class="logo">Dimble</div><h1>The lamp that pops!</h1><button>Buy it now!</button>
${burst('NEW!', 'left:985px;top:24px;transform:rotate(14deg)')}${burst('So<br>bright', 'left:600px;top:560px;width:220px;height:220px;transform:rotate(-12deg)')}`),
  },
  {
    prompt: 'More modern.',
    alt: 'The same page in dark purple with glass cards, gradient text and the words: Illuminate your workflow.',
    html: page(`${modern}
.logo{left:64px;top:44px;font-size:34px;font-weight:700}
h1{left:60px;top:190px;width:760px;font-size:122px;line-height:.98;font-weight:700;letter-spacing:-.05em}
.burst{left:1010px;top:26px;width:150px;height:150px}.burst polygon{fill:#ffffff22;stroke:#fff;stroke-width:2}.burst b{font-size:32px}`, `
${lamp(neonLamp).replace('class="lamp"', 'class="lamp" style="left:812px;top:120px;width:330px"')}
<div class="logo">dimble</div><div class="pill" style="left:62px;top:122px">Introducing Dimble 2.0</div>${burst('NEW!', '')}
<h1 class="grad">Illuminate your workflow.</h1>
<div class="card" style="left:60px;top:590px;width:340px;height:160px"><b>10x dimmer</b>Darkness that scales with your team.</div>
<div class="card" style="left:424px;top:590px;width:340px;height:160px"><b>Bed-native</b>Built for the modern mattress.</div>
<div class="card" style="left:788px;top:590px;width:340px;height:160px"><b>One switch</b>Two powerful states.</div>`),
  },
  {
    prompt: 'Bigger logo.',
    alt: 'The purple page again, but the word dimble is so large that it covers everything and runs off both sides.',
    html: page(`${modern}
.logo{left:-34px;top:96px;font-size:424px;font-weight:800;letter-spacing:-.075em;line-height:1;white-space:nowrap}
h1{left:62px;top:556px;font-size:27px;font-weight:600}`, `
${lamp(neonLamp).replace('class="lamp"', 'class="lamp" style="left:530px;top:40px;width:120px"')}
<div class="logo">dimble</div><h1 class="grad">Illuminate your workflow.</h1>
<div class="card" style="left:60px;top:640px;width:340px;height:220px"><b>10x dimmer</b>Darkness that scales with your team.</div>
<div class="card" style="left:424px;top:640px;width:340px;height:220px"><b>Bed-native</b>Built for the modern mattress.</div>
<div class="card" style="left:788px;top:640px;width:340px;height:220px"><b>One switch</b>Two powerful states.</div>`),
  },
  {
    prompt: 'Can you add some life?',
    alt: 'The huge logo now stands on a lawn with leaves, butterflies and a sun. The lamp has a face and waves.',
    html: page(`${life}`, `
<svg viewBox="0 0 200 200" style="position:absolute;left:-60px;top:-60px;width:300px"><g stroke="#FFC400" stroke-width="12" stroke-linecap="round">${Array.from({ length: 12 }, (_, index) => `<path d="M100 20v-14" transform="rotate(${index * 30} 100 100)"/>`).join('')}</g><circle cx="100" cy="100" r="66" fill="#FFD93B"/><path d="M76 108q24 26 48 0" stroke="#A86400" stroke-width="7" fill="none" stroke-linecap="round"/><circle cx="82" cy="88" r="7" fill="#A86400"/><circle cx="118" cy="88" r="7" fill="#A86400"/></svg>
<div class="logo">dimble</div>
${[[20, 380, 90, -30], [90, 400, 110, 10, '#1E8B43'], [170, 420, 80, 38], [1010, 380, 120, -14, '#1E8B43'], [1090, 400, 100, 26], [950, 430, 80, -40], [420, 440, 70, -20], [470, 440, 80, 20, '#1E8B43']].map((entry) => leaf(...entry)).join('')}
${lamp({ shade: '#FFB13B', shadeEdge: '#FF7A00', metal: '#7B2CFF', extra: eyes(), below: arms }).replace('class="lamp"', 'class="lamp" style="left:560px;top:312px;width:350px"')}
<div class="say" style="left:210px;top:628px">Hello, sleepyhead!</div>
${butterfly(330, 40, 150, -14, '#FF6FB5')}${butterfly(1010, 60, 120, 18, '#FFB13B')}${butterfly(690, 60, 90, -30, '#A58BFF')}${butterfly(60, 640, 110, 20, '#FF6FB5')}`),
  },
  {
    prompt: 'Make it more fun.',
    alt: 'Rainbow comic letters bounce around a prize wheel. The lamp wears a party hat. There is confetti everywhere.',
    html: page(`
body{background:linear-gradient(120deg,#FF9AD5,#FFE45C 35%,#7CF0B0 65%,#6FC8FF);font-family:"Comic Sans MS","Chalkboard SE",cursive}
.logo{left:20px;top:0;font-size:300px;font-weight:700;line-height:1.1;white-space:nowrap}.logo span{display:inline-block;-webkit-text-stroke:14px #fff;paint-order:stroke fill;margin-right:-.05em}
.wheel{position:absolute;left:54px;top:352px;width:420px;height:420px;border-radius:50%;border:16px solid #fff;box-shadow:0 14px 0 #0003;background:conic-gradient(#FF3B6B 0 60deg,#FFD400 0 120deg,#19C3FF 0 180deg,#3DDC55 0 240deg,#A44BFF 0 300deg,#FF8A00 0)}
.wheel b{position:absolute;left:50%;top:50%;font-size:30px;color:#fff;width:190px;height:30px;transform-origin:0 50%;text-align:right;padding-right:14px;line-height:30px;margin-top:-15px;white-space:nowrap}
.hub{position:absolute;left:204px;top:502px;width:120px;height:120px;border-radius:50%;background:#fff;display:grid;place-items:center;font-size:34px;font-weight:700;color:#FF3B6B}
.say{position:absolute;background:#fff;border-radius:44px;padding:20px 34px;font-size:52px;font-weight:700;color:#FF3B6B;transform:rotate(-5deg)}`, `
${confetti(110, 77)}
<div class="logo">${bouncing}</div>
<div class="wheel">${['10%', 'Lamp', 'Nope', 'Socks', 'Again!', 'Lamp?'].map((prize, index) => `<b style="transform:rotate(${index * 60 - 60}deg)">${prize}</b>`).join('')}</div><div class="hub">SPIN</div>
<svg viewBox="0 0 60 60" style="position:absolute;left:234px;top:322px;width:60px"><path d="M4 4h52L30 58z" fill="#222"/></svg>
${lamp({ shade: '#FFE45C', shadeEdge: '#FF8A00', metal: '#FF3B6B', extra: `${eyes(-8)}<path d="M150 82 200-52l50 134z" fill="#A44BFF"/><path d="m166 42 60-22M156 68l84-32" stroke="#FFD400" stroke-width="10"/><circle cx="200" cy="-54" r="20" fill="#FF3B6B"/>`, below: arms }).replace('class="lamp"', 'class="lamp" style="left:560px;top:352px;width:330px"')}
<div class="say" style="left:850px;top:560px;width:300px;text-align:center;line-height:1.05">Spin to win a lamp!</div>`),
  },
  {
    prompt: 'Can we add AI?',
    alt: 'Three chat windows cover the party page. The largest one says: I can’t switch on the lamp, but I can write a poem about it.',
    html: page(`
body{background:linear-gradient(120deg,#FF9AD5,#FFE45C 35%,#7CF0B0 65%,#6FC8FF);font-family:"Avenir Next",sans-serif}
.logo{left:20px;top:-10px;font-family:"Comic Sans MS","Chalkboard SE",cursive;font-size:300px;font-weight:700;line-height:1.1;white-space:nowrap}.logo span{display:inline-block;-webkit-text-stroke:14px #fff;paint-order:stroke fill;margin-right:-.05em}
.chat{position:absolute;background:#fff;border-radius:30px;box-shadow:0 26px 60px #2a0a6655,0 0 0 7px #8A5BFF;overflow:hidden;color:#241344}
.bar{background:linear-gradient(90deg,#6A3BFF,#E04BFF);color:#fff;font-weight:700;padding:18px 28px 18px 74px;font-size:32px}
.said{margin:24px 26px 0;background:#EFE8FF;border-radius:26px 26px 26px 6px;padding:20px 26px;font-size:42px;line-height:1.16;font-weight:600}
.ask{margin:20px 26px 0;border:3px solid #C9B6FF;border-radius:99px;padding:14px 26px;font-size:26px;color:#8674ad}
.chip{position:absolute;padding:16px 28px 16px 62px;border-radius:99px;background:linear-gradient(90deg,#6A3BFF,#E04BFF);color:#fff;font-size:30px;font-weight:700;box-shadow:0 10px 24px #2a0a6655}`, `
${confetti(80, 77)}
<div class="logo">${bouncing}</div>
${lamp({ shade: '#FFE45C', shadeEdge: '#FF8A00', metal: '#FF3B6B', extra: eyes(8) }).replace('class="lamp"', 'class="lamp" style="left:20px;top:380px;width:310px"')}
<div class="chat" style="left:330px;top:206px;width:640px;height:470px"><div class="bar">Dimble AI</div><div class="said">Hi! I can’t switch on the lamp, but I can write a poem about it.</div><div class="ask">Ask the lamp anything</div><div class="ask">Summarise this lamp</div></div>${spark(352, 220, 40)}
<div class="chat" style="left:842px;top:462px;width:330px;height:262px"><div class="bar" style="font-size:24px;padding-left:28px">Another chat</div><div class="said" style="font-size:30px;margin:18px">Are you still in bed?</div></div>
<div class="chip" style="left:60px;top:700px">Chat with this button</div>${spark(80, 716, 30)}<div class="chip" style="left:846px;top:150px;transform:rotate(4deg)">Lamp, but smart</div>${spark(866, 162, 30)}
${spark(1040, 270, 110, '#8A5BFF')}${spark(250, 300, 80, '#E04BFF')}${spark(1110, 380, 60, '#E04BFF')}`),
  },
]
