/* The book in the first screen. The words are ordinary editable text. The turning page and the gold dust are drawn in WebGL, and only while something moves. */
{
  const book = $('#demo'), tilt = $('.tilt', book), fields = [$('#b-h'), $('#b-p')], canvas = $('canvas', book), cover = $('.cover', book);
  const diff = $('#b-diff'), say = $('#b-say'), pub = $('#b-pub'), undo = $('#b-undo'), lit = $('#lit'), log = $('#b-log'), empty = $('#b-empty');
  const calm = matchMedia('(prefers-reduced-motion: reduce)'), tags = ['h1', 'p'];
  const words = el => el.textContent.replace(/\s+/g, ' ').trim();
  const published = fields.map(words), past = [];
  const seen = new Set();
  const count = name => { if (name !== 'demo-publish' && seen.has(name)) return; seen.add(name); try { window.umami?.track(name, { from: '/#hero' }); } catch {} };
  const changed = () => fields.flatMap((el, i) => words(el) && words(el) !== published[i] ? [i] : []);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  let mine = false, busy = false;

  /* Only the letters that differ turn gold */
  const mark = (name, el, was) => {
    if (!window.Highlight || !CSS.highlights) return;
    const node = el.firstChild, now = el.textContent, all = CSS.highlights.get(name) || new Highlight();
    if (!node || node.nodeType !== 3 || now === was) return;
    let a = 0, b = 0;
    while (a < now.length && now[a] === was[a]) a++;
    while (b < now.length - a && b < was.length - a && now.at(-1 - b) === was.at(-1 - b)) b++;
    while (a && /\S/.test(now[a - 1])) a--;
    while (b && /\S/.test(now[now.length - b])) b--;
    if (now.length - b <= a) return;
    const r = new Range(); r.setStart(node, a); r.setEnd(node, now.length - b); all.add(r); CSS.highlights.set(name, all);
    return r;
  };
  const row = (kind, sign, i, text) => { const d = document.createElement('div'); d.className = kind; d.textContent = `${sign} <${tags[i]}>${text}</${tags[i]}>`; return d; };
  const note = text => { const d = document.createElement('div'); d.className = 'same'; d.textContent = text; return d; };
  /* A long heading wraps, so the pop-up picture makes room for it */
  const pop = $('.pop', book), next = $('#b-next');
  const fit = () => { const low = fields[1].offsetTop + fields[1].offsetHeight, k = (pop.offsetTop + pop.offsetHeight - low) / pop.offsetHeight; pop.style.transform = k < .97 ? `scale(${Math.max(.3, k).toFixed(3)})` : ''; };
  const offer = on => { next.hidden = !on; undo.hidden = pub.hidden = on; };
  addEventListener('resize', fit); document.fonts?.ready.then(fit);
  function draw(msg) {
    const list = changed(); fit(); offer(false);
    CSS.highlights?.delete('ink');
    for (const i of list) mark('ink', fields[i], published[i]);
    diff.replaceChildren(...(list.length ? list.flatMap(i => [row('old', '-', i, published[i]), row('new', '+', i, words(fields[i]))]) : [note('index.html'), row('same', ' ', 0, published[0])]));
    pub.disabled = busy || !list.length; undo.disabled = busy || !past.length;
    say.textContent = msg || (list.length ? (list.length === 1 ? 'One line will change' : 'Two lines will change') : 'Click the heading to change it');
    if (lit) lit.textContent = `      <h1>${words(fields[0]) || published[0]}</h1>`;
  }

  const entries = [];
  const ledger = () => {
    empty.hidden = entries.length > 0;
    log.replaceChildren(...entries.slice(-3).reverse().map(list => { const li = document.createElement('li'); for (const [was, now] of list) { const d = document.createElement('del'); d.textContent = was; li.append(d, now); } return li; }));
  };
  /* The words that differ, with their neighbours cut away */
  const short = (was, now) => { const a = was.split(' '), b = now.split(' '); while (a.length > 1 && b.length > 1 && a[0] === b[0]) { a.shift(); b.shift(); } while (a.length > 1 && b.length > 1 && a.at(-1) === b.at(-1)) { a.pop(); b.pop(); } return [a, b].map(x => x.join(' ')).map(x => x.length > 60 ? x.slice(0, 59).trimEnd() + '…' : x); };

  /* WebGL: one bending sheet and some points */
  const W = 1672, H = 941, X0 = -.06 * W, Y0 = -.12 * H, CW = 1.12 * W, CH = 1.24 * H, NU = 36, NV = 10;
  const topR = [[465, 140], [520, 92], [600, 67], [740, 59], [1490, 52]], botR = [[445, 860], [495, 803], [560, 777], [700, 764], [1505, 750]];
  const topL = [[465, 140], [420, 94], [340, 57], [240, 43], [175, 48]], botL = [[445, 860], [395, 795], [310, 745], [200, 713], [76, 745]];
  const at = (pts, u) => { const x = pts[0][0] + (pts[4][0] - pts[0][0]) * u; for (let i = 1; i < 5; i++) { const [a, b] = [pts[i - 1], pts[i]]; if (i === 4 || Math.abs(x - pts[0][0]) <= Math.abs(b[0] - pts[0][0])) return [x, a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])]; } };
  const mix = (a, b, t) => a + (b - a) * t, point = (t, b, u, v) => { const p = at(t, u), q = at(b, u); return [mix(p[0], q[0], v), mix(p[1], q[1], v)]; };
  let gl, sheet, dots, tex, buf, motes = [], running = false, leafAt = -1;
  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p); return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
  }
  function ready() {
    if (gl !== undefined) return gl;
    gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true }) || null;
    if (!gl) return gl;
    sheet = program('attribute vec3 p;attribute vec2 f,b;attribute float s;varying vec2 F,B;varying float S;void main(){F=f;B=b;S=s;gl_Position=vec4(p,1.);}',
      'precision mediump float;uniform sampler2D t;uniform float shadow;varying vec2 F,B;varying float S;void main(){if(shadow>0.){gl_FragColor=vec4(.1,.04,0.,1.)*shadow;gl_FragColor.rgb*=shadow;return;}vec4 c=texture2D(t,S>0.?F:B);float l=abs(S);gl_FragColor=vec4(c.rgb*l+vec3(.10,.055,0.)*max(0.,1.-l)*c.rgb,1.);}');
    dots = program('attribute vec4 p;varying float A;void main(){A=p.w;gl_Position=vec4(p.xy,0.,1.);gl_PointSize=p.z;}',
      'precision mediump float;varying float A;void main(){float d=length(gl_PointCoord-.5)*2.;float a=A*(smoothstep(1.,.0,d)*.55+smoothstep(.35,.0,d));gl_FragColor=vec4(vec3(1.,.74,.2)*a,a*.35);}');
    if (!sheet || !dots) return gl = null;
    buf = gl.createBuffer(); tex = gl.createTexture();
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); gl = null; canvas.style.display = 'none'; });
    return gl;
  }
  const clip = (x, y) => [(x - X0) / CW * 2 - 1, 1 - (y - Y0) / CH * 2];
  function leaf(t) {
    const grid = [];
    for (let i = 0; i <= NU; i++) for (let j = 0; j <= NV; j++) {
      const u = i / NU, v = j / NV, k = Math.min(1, Math.max(0, t * 1.45 - .45 * u - .06 * (1 - v) * u * Math.sin(t * Math.PI))), a = Math.PI * k * k * (3 - 2 * k);
      const r = point(topR, botR, u, v), l = point(topL, botL, u, v), s = point(topR, botR, 0, v), c = Math.cos(a), z = Math.sin(a) * u;
      const e = c > 0 ? r : l, w = Math.abs(c); let x = mix(s[0], e[0], w), y = mix(s[1], e[1], w) - z * 70 * (1 - v * .6);
      const g = 1 + z * .3; x = 900 + (x - 900) * g; y = 470 + (y - 470) * g;
      const da = Math.sin(a), light = c > 0 ? 1 - .34 * da : .96 - .30 * da;
      grid.push({ p: [...clip(x, y), -z * .5], q: [...clip(mix(s[0], e[0], w) + z * 60, mix(s[1], e[1], w) + z * 26), .5], f: [r[0] / W, r[1] / H], b: [l[0] / W, l[1] / H], s: c > 0 ? light : -light });
    }
    const quad = (key) => { const o = []; for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) { const n = i * (NV + 1) + j, m = n + NV + 1, side = Math.sign(grid[n].s + grid[m].s) || 1; for (const g of [n, m, n + 1, n + 1, m, m + 1]) { const G = grid[g]; o.push(...G[key], ...G.f, ...G.b, side * Math.abs(G.s)); } } return new Float32Array(o); };
    gl.useProgram(sheet); gl.bindTexture(gl.TEXTURE_2D, tex); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const pass = (key, shade) => {
      const d = quad(key); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); gl.uniform1f(gl.getUniformLocation(sheet, 'shadow'), shade);
      for (const [n, size, off] of [['p', 3, 0], ['f', 2, 12], ['b', 2, 20], ['s', 1, 28]]) { const q = gl.getAttribLocation(sheet, n); if (q < 0) continue; gl.enableVertexAttribArray(q); gl.vertexAttribPointer(q, size, gl.FLOAT, false, 32, off); }
      gl.drawArrays(gl.TRIANGLES, 0, d.length / 8);
    };
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST);
    if (t > .01 && t < .99) pass('q', .26 * Math.sin(t * Math.PI));
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); pass('p', 0); gl.disable(gl.DEPTH_TEST);
  }
  let last = 0;
  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000 || .016); last = now;
    const ratio = canvas.width / CW;
    gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (leafAt >= 0) leaf(leafAt);
    motes = motes.filter(m => (m.age += dt) < m.life);
    if (motes.length) {
      const d = new Float32Array(motes.flatMap(m => { m.vy += 46 * dt; m.vx *= 1 - 1.6 * dt; m.x += m.vx * dt; m.y += m.vy * dt; const k = m.age / m.life; return [...clip(m.x, m.y), m.size * ratio * (1 - k * .6), m.age < 0 ? 0 : (1 - k) * Math.min(1, m.age * 14)]; }));
      gl.useProgram(dots); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW);
      for (let i = 0; i < 4; i++) gl.disableVertexAttribArray(i);
      const q = gl.getAttribLocation(dots, 'p'); gl.enableVertexAttribArray(q); gl.vertexAttribPointer(q, 4, gl.FLOAT, false, 0, 0);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.drawArrays(gl.POINTS, 0, motes.length);
      gl.disableVertexAttribArray(q);
    }
    if (gl && (motes.length || leafAt >= 0)) requestAnimationFrame(frame);
    else { running = false; canvas.style.display = 'none'; }
  }
  function run() {
    if (running) return; running = true; canvas.style.display = 'block';
    const box = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr); last = performance.now(); requestAnimationFrame(frame);
  }
  const place = r => { const b = book.getBoundingClientRect(), s = W / b.width; return { x: (r.left - b.left) * s, y: (r.top - b.top) * s, w: r.width * s, h: r.height * s, s }; };
  function dust(range, n, up = 1) {
    if (calm.matches || !range || !ready()) return;
    const r = place(range.getBoundingClientRect()), rnd = (a, b) => a + Math.random() * (b - a);
    for (let i = 0; i < n && motes.length < 220; i++) motes.push({ x: r.x + Math.random() * r.w, y: r.y + r.h * rnd(.3, .9), vx: rnd(-50, 50) * up, vy: rnd(-120, -30) * up, age: -rnd(0, .12), life: rnd(.5, 1.15), size: rnd(7, 20) });
    run();
  }
  /* A picture of the page as it will look, for the sheet that turns */
  function photograph() {
    const c = document.createElement('canvas'), k = Math.min(1, Math.max(.6, book.clientWidth * Math.min(devicePixelRatio || 1, 1.75) / W)); c.width = W * k; c.height = H * k;
    const g = c.getContext('2d'); g.scale(k, k); g.drawImage(cover, 0, 0, W, H);
    for (const img of $$('.pop img', book)) { const r = place(img.getBoundingClientRect()); g.shadowColor = '#2a170055'; g.shadowBlur = 6; g.drawImage(img, r.x, r.y, r.w, r.h); }
    g.shadowColor = 'transparent'; g.textBaseline = 'alphabetic';
    const walk = document.createTreeWalker($('.log', book), NodeFilter.SHOW_TEXT), old = []; while (walk.nextNode()) if (walk.currentNode.parentElement.offsetParent) old.push(walk.currentNode);
    for (const node of [$('.site', book), ...fields].map(el => el.firstChild).concat(old)) {
      if (!node) continue; const css = getComputedStyle(node.parentElement);
      const lines = [], r = new Range();
      for (let i = 0; i < node.length; i++) { r.setStart(node, i); r.setEnd(node, i + 1); const q = r.getClientRects()[0]; if (!q) continue; const l = lines.at(-1); if (l && Math.abs(l.q.top - q.top) < 3) l.t += node.data[i]; else lines.push({ q, t: node.data[i] }); }
      for (const { q, t } of lines) {
        const p = place(q), size = parseFloat(css.fontSize) * p.s; g.font = `${css.fontWeight} ${size}px ${css.fontFamily}`; g.fillStyle = css.color; if ('letterSpacing' in g) g.letterSpacing = (parseFloat(css.letterSpacing) || 0) * p.s + 'px';
        const m = g.measureText('x'); const base = p.y + (p.h - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent; g.fillText(t.trimEnd(), p.x, base);
        if (css.textDecorationLine.includes('line-through')) g.fillRect(p.x, base - size * .27, g.measureText(t.trimEnd()).width, Math.max(1, size / 16));
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, a, b);
  }
  const level = () => { const off = ['--rx', '--ry'].some(k => parseFloat(tilt.style.getPropertyValue(k))); tilt.style.setProperty('--rx', '0deg'); tilt.style.setProperty('--ry', '0deg'); return off ? wait(370) : 0; };
  async function turnBack(values) {
    const now = fields.map(el => el.textContent), set = list => fields.forEach((el, i) => { el.textContent = list[i]; });
    if (calm.matches || !ready() || !cover.complete) { entries.pop(); ledger(); return set(values); }
    await level(); CSS.highlights?.clear(); set(values);
    try { photograph(); } catch { entries.pop(); ledger(); return; }
    set(now); entries.pop(); ledger(); leafAt = 1; run();
    await new Promise(done => {
      const start = performance.now(), step = t => { const k = Math.min(1, (t - start) / 1150); leafAt = 1 - (k < .5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2); k < 1 && gl ? requestAnimationFrame(step) : done(); };
      requestAnimationFrame(step);
    });
    set(values); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); leafAt = -1;
  }

  /* Editing */
  const take = () => { if (mine) return; mine = true; fields.forEach(el => el.classList.remove('ghost')); if (script) { fields[0].textContent = script; script = ''; } draw(); };
  let script = '';
  book.addEventListener('pointerdown', take, true);
  for (const [i, el] of fields.entries()) {
    try { el.contentEditable = 'plaintext-only'; } catch {}
    el.addEventListener('focus', () => { take(); count('demo-start'); level(); });
    el.addEventListener('blur', () => { if (!words(el)) { el.textContent = published[i]; draw('Text can’t be empty, so the old words are back'); } });
    el.addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\s+/g, ' ').slice(0, 120)); });
    el.addEventListener('drop', e => e.preventDefault());
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); el.blur(); if (e.key === 'Enter' && !pub.disabled) pub.focus(); } });
    el.addEventListener('beforeinput', e => { if (e.data && !e.isComposing && el.textContent.length > 90 && getSelection().isCollapsed) e.preventDefault(); });
    el.addEventListener('input', e => {
      draw(); count('demo-edit');
      const s = getSelection(); if (e.data && s.rangeCount && s.focusNode?.nodeType === 3 && s.focusOffset) { const r = new Range(); r.setStart(s.focusNode, s.focusOffset - 1); r.setEnd(s.focusNode, s.focusOffset); dust(r, 5, .6); }
    });
  }
  pub.onclick = () => {
    const list = changed(); if (!list.length || busy) return; take();
    past.push([...published]); entries.push(list.map(i => short(published[i], words(fields[i])))); ledger(); CSS.highlights?.delete('dry');
    const rows = list.map(i => { dust(mark('dry', fields[i], published[i]), 46); const d = row('new', '+', i, words(fields[i])); published[i] = words(fields[i]); return d; });
    count('demo-publish'); draw(list.length === 1 ? 'Published. One line changed.' : 'Published. Two lines changed.');
    diff.replaceChildren(note('index.html'), ...rows);
    if (!calm.matches) { book.classList.remove('flare'); void book.offsetWidth; book.classList.add('flare'); }
    setTimeout(() => CSS.highlights?.delete('dry'), 1400); undo.focus({ preventScroll: true });
  };
  undo.onclick = async () => {
    if (busy || !past.length) return; busy = true; const was = past.pop(); draw('Turning back the page');
    await turnBack(was); was.forEach((w, i) => { published[i] = w; }); busy = false; count('demo-undo'); draw('Undone. The old words are back.');
    if (past.length) undo.focus({ preventScroll: true }); else { offer(true); next.focus({ preventScroll: true }); }
  };
  draw();

  /* Until somebody touches it, the book writes one change by itself and leaves Publish for the visitor */
  if (!calm.matches) {
    if (matchMedia('(hover: hover) and (min-width: 961px)').matches) $('.hero').addEventListener('pointermove', e => {
      if (leafAt >= 0 || busy || fields.includes(document.activeElement)) return;
      tilt.style.setProperty('--ry', ((e.clientX / innerWidth - .5) * 7).toFixed(2) + 'deg'); tilt.style.setProperty('--rx', ((.5 - e.clientY / innerHeight) * 5).toFixed(2) + 'deg');
    });
    const look = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting) return; look.disconnect();
      const el = fields[0], keep = 'Geysers, granite and ', was = 'sandstone', now = 'red rock', put = t => { el.textContent = t; draw(); };
      await wait(2100); if (mine) return; script = keep + now; el.classList.add('ghost');
      await wait(500);
      for (let n = was.length; n >= 0; n--) { if (mine) return; put(keep + was.slice(0, n)); await wait(38); }
      for (let n = 1; n <= now.length; n++) { if (mine) return; put(keep + now.slice(0, n)); const r = new Range(); r.setStart(el.firstChild, keep.length + n - 1); r.setEnd(el.firstChild, keep.length + n); dust(r, 7); await wait(95); }
      await wait(500); if (mine) return; script = ''; el.classList.remove('ghost'); draw('Your turn. Press Publish.');
    }, { threshold: .35 });
    look.observe(fields[0]);
  }
}
