import { GalleryRuntime } from './runtime.js';
import { examples, defaults } from './metadata.js';

const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const canvas = $('#canvas');
const gl = canvas.getContext('webgl2',{alpha:false,antialias:false,preserveDrawingBuffer:true,powerPreference:'high-performance'});
const sourceManifest = await fetch(new URL('./examples/manifest.json',import.meta.url)).then(response => {
  if (!response.ok) throw new Error('找不到示例清单，请完整复制展示页目录。');
  return response.json();
});
let active = examples[0], runtime = null, controller = null, loadSerial = 0;
let controls = {}, time = 0, playing = true, dirty = true, visible = true;
let mouse = {pixel:[0,0,0,0],normalized:[0,0,0,0],dragX:0};
let pointer = null, previousNow = performance.now(), lastDraw = 0, fpsStart = previousNow, frameCount = 0;
let loading = false, currentSource = '', sourceText = '', panelVisible = true;
const pending = new Set();
const pageState = new Map();

function status(text, error = false) { $('#status').textContent = text; $('#status').classList.toggle('error',error); }
function loadingMessage(title, detail, failed = false) {
  $('#loading').hidden = false; $('#loading-title').textContent = title; $('#loading-detail').textContent = detail;
  $('#spinner').hidden = failed; $('#retry').hidden = !failed;
}
function setPlaying(value) { playing = value; $('#play').textContent = playing ? 'Ⅱ 暂停' : '▶ 播放'; dirty = true; }
function setTime(value, reset = true) {
  time = Math.max(0,Math.min(3600,Number(value)||0));
  $('#time').max = Math.max(240,Math.ceil(time)); $('#time').value = time;
  if (document.activeElement !== $('#time-value')) $('#time-value').value = time.toFixed(2);
  $('#time-label').textContent = `${time.toFixed(2)} s`;
  if (reset) runtime?.reset();
  dirty = true;
}
// id 对应原生目录，连续页号用于显示和 URL。
function pageId(example = active) { return String(examples.indexOf(example)+1).padStart(3,'0'); }
function hashExample() {
  const match = /^#(\d{3})$/.exec(location.hash);
  const example = match && examples[Number(match[1])-1];
  if (!example) history.replaceState(null,'','#001');
  return example || examples[0];
}
function sourceEntry() { return sourceManifest.examples.find(example => example.id === active.id); }

function resize() {
  if (!runtime) return;
  const rect = canvas.getBoundingClientRect();
  const scale = Number($('#quality').value);
  const width = Math.max(4,Math.floor(Math.min(active.cap,rect.width*scale)));
  const height = Math.max(4,Math.round(width*Math.max(1,rect.height)/Math.max(1,rect.width)));
  if (width !== canvas.width || height !== canvas.height) {
    canvas.width = width; canvas.height = height;
    runtime.resize(width,height); dirty = true;
  } else if (!runtime.width) runtime.resize(width,height);
  $('#stats').textContent = `${width}×${height} · 就绪`;
  fpsStart = performance.now(); frameCount = 0;
}

function slider(key,label,min,max,step,value,note = '') {
  return `<label class="control"><span>${label}<output>${Number(value).toFixed(step < .1 ? 2 : step < 1 ? 1 : 0)}</output></span><input type="range" data-control="${key}" min="${min}" max="${max}" step="${step}" value="${value}">${note ? `<p class="control-caption">${note}</p>` : ''}</label>`;
}
function check(key,label,value) { return `<label class="control check">${label}<input data-control="${key}" type="checkbox" ${value ? 'checked' : ''}></label>`; }
function renderControls() {
  let html = '';
  if (active.id === '008') {
    html += slider('sunElevation','太阳高度',4,18,.1,controls.sunElevation)+check('traffic','机动车与电车',controls.traffic)+check('pedestrians','行人',controls.pedestrians)+check('drift','镜头漂移',controls.drift);
  } else if (active.id === '009') {
    html += slider('sunlight','阳光',0,2,.01,controls.sunlight)+slider('haze','雾量',0,2,.01,controls.haze)+slider('flowers','蓝铃花密度',0,1,.01,controls.flowers)+slider('wind','风力',0,1,.01,controls.wind);
  } else html = '<p class="empty-controls">这个示例使用原有着色器参数。可通过播放、时间定位与鼠标观察画面。</p>';
  $('#demo-controls').innerHTML = html;
  $('#demo-controls').querySelectorAll('[data-control]').forEach(input => {
    input.addEventListener('input',() => {
      const key = input.dataset.control;
      const value = input.type === 'checkbox' ? input.checked : input.type === 'color' ? input.value : Number(input.value);
      controls[key] = value;
      const output = input.parentElement.querySelector('output');
      if (output) output.textContent = Number(value).toFixed(Number(input.step) < .1 ? 2 : Number(input.step) < 1 ? 1 : 0);
      runtime?.reset();
      dirty = true;
    });
  });
}

function header() {
  const index = examples.indexOf(active);
  document.title = `${pageId()} · ${active.title} / Shader Studies`;
  $('#demo-number').textContent = pageId(); $('#demo-title').textContent = active.title;
  $('#demo-subtitle').textContent = active.subtitle; $('#description').textContent = active.description;
  $('#pipeline-label').textContent = active.pipeline; $('#pipeline-detail').textContent = active.pipeline;
  $('#interaction').textContent = active.interaction; $('#source-directory').textContent = `src/shadertoy_${active.id}`;
  $('#page-count').textContent = `${String(index+1).padStart(2,'0')} / ${String(examples.length).padStart(2,'0')}`;
  $('#stage-hud').textContent = `${pageId()} / ${active.id === '009' ? 'GEOMETRY + IMAGE' : 'FRAGMENT'}`;
  $('#type-label').textContent = active.id === '009' ? 'GEOMETRY' : 'FRAGMENT';
  $('#previous').disabled = index === 0; $('#next').disabled = index === examples.length-1;
  $('#page-numbers').querySelectorAll('[data-page]').forEach(button => {
    if (button.dataset.page === active.id) button.setAttribute('aria-current','page'); else button.removeAttribute('aria-current');
  });
  $('#credit').hidden = !['006','007'].includes(active.id);
  $('#credit').innerHTML = active.id === '006' ? 'SDF 基元源文件包含 Inigo Quilez 的 MIT 署名和许可，查看源码可阅读完整声明。'
    : active.id === '007' ? '原文件署名为 Mountainous / David Hoskins。相关参考链接及注释随原 GLSL 一并保留。' : '';
  renderControls();
}

async function navigate(id) {
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
  const next = examples.find(example => example.id === id) || examples[0];
  if (runtime) pageState.set(active.id,{time,controls:structuredClone(controls),mouse:structuredClone(mouse),look:[...runtime.look],playing});
  const serial = ++loadSerial;
  controller?.abort(); controller = new AbortController();
  runtime?.dispose(); runtime = null; pointer = null;
  active = next;
  const remembered = pageState.get(active.id);
  controls = remembered ? structuredClone(remembered.controls) : structuredClone(defaults[active.id] || {});
  mouse = remembered ? structuredClone(remembered.mouse) : {pixel:[0,0,0,0],normalized:[0,0,0,0],dragX:0};
  setPlaying(remembered?.playing ?? true); setTime(remembered?.time ?? 0,false); header();
  loading = true;
  $('#loading-progress').hidden = true; $('#loading-progress').value = 0;
  loadingMessage(`正在准备 ${pageId()}`,active.id === '007' ? '编译着色器并预计算地形、立方体与体积纹理…' : active.id === '009' ? '编译着色器并生成地形、树木与花草…' : '加载原始 GLSL 并编译 WebGL 2 程序…');
  status(`加载示例 ${pageId()}…`);
  if (!gl) { loadingMessage('需要 WebGL 2','请使用支持 WebGL 2 的浏览器，并开启硬件加速。',true); loading = false; return; }
  if (!sourceEntry()?.available) { loadingMessage('此示例尚未包含在导出包中','请阅读原作声明及构建说明。其他分页仍可正常使用。',true); loading = false; return; }
  let candidate;
  try {
    // 先让加载状态完成一次绘制，再开始可能较重的着色器编译。
    await new Promise(resolve => requestAnimationFrame(resolve));
    if (serial !== loadSerial) return;
    candidate = new GalleryRuntime(gl,active.id,{signal:controller.signal,onProgress:progress => {
      if (serial !== loadSerial) return;
      $('#loading-progress').hidden = false;
      $('#loading-progress').value = progress.completed/progress.total;
      $('#loading-detail').textContent = `${progress.stage} · ${progress.completed} / ${progress.total}`;
    }});
    pending.add(candidate);
    await candidate.initialize();
    if (serial !== loadSerial || controller.signal.aborted) { candidate.dispose(); return; }
    runtime = candidate;
    if (remembered?.look) runtime.look = [...remembered.look];
    resize();
    runtime.draw(time,0,mouse,controls);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`首次绘制出现 WebGL 错误 ${error}。`);
    $('#loading').hidden = true; loading = false; dirty = true;
    status(`示例 ${pageId()} 已就绪 · 仅运行当前分页 · 原工程文件保持不变`);
    previousNow = performance.now();
  } catch (error) {
    candidate?.dispose();
    if (serial !== loadSerial || error.name === 'AbortError') return;
    runtime = null; loading = false;
    loadingMessage(`示例 ${pageId()} 未能运行`,error.message,true); status(error.message,true);
  } finally { if (candidate) pending.delete(candidate); }
}

function go(id) {
  if (active.id === id && !loading) return;
  const example = examples.find(example => example.id === id) || examples[0];
  const hash = '#'+pageId(example);
  if (location.hash !== hash) location.hash = hash; else navigate(example.id);
}
function step(amount) { const index = Math.max(0,Math.min(examples.length-1,examples.indexOf(active)+amount)); go(examples[index].id); }
function reset() {
  controls = structuredClone(defaults[active.id] || {});
  mouse = {pixel:[0,0,0,0],normalized:[0,0,0,0],dragX:0};
  if (runtime) runtime.look = [0,0];
  setTime(0); renderControls(); status(`已恢复示例 ${pageId()} 的默认参数。`);
}
function editable(target) { return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)); }
function pointerValues(event) {
  const rect = canvas.getBoundingClientRect();
  const nx = Math.max(0,Math.min(1,(event.clientX-rect.left)/Math.max(1,rect.width)));
  const ny = Math.max(0,Math.min(1,1-(event.clientY-rect.top)/Math.max(1,rect.height)));
  mouse.pixel[0] = nx*canvas.width; mouse.pixel[1] = ny*canvas.height;
  mouse.normalized[0] = nx; mouse.normalized[1] = ny;
  return [nx,ny];
}

$('#page-numbers').innerHTML = examples.map((example,index) => `<button data-page="${example.id}" aria-label="第 ${index+1} 个示例 ${esc(example.title)}" title="${esc(example.title)}">${String(index+1).padStart(2,'0')}</button>`).join('');
$('#page-numbers').querySelectorAll('[data-page]').forEach(button => button.onclick = () => go(button.dataset.page));
$('#previous').onclick = () => step(-1); $('#next').onclick = () => step(1);
$('#play').onclick = () => setPlaying(!playing); $('#reset').onclick = reset;
$('#time').oninput = event => { setPlaying(false); setTime(event.target.value); };
$('#time-value').onchange = event => { setPlaying(false); setTime(event.target.value); };
$('#quality').onchange = () => { resize(); dirty = true; };
$('#speed').onchange = () => { dirty = true; };
$('#retry').onclick = () => navigate(active.id);
$('#fullscreen').onclick = async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await $('#stage').requestFullscreen(); resize(); } catch { status('请在博客 iframe 上允许全屏，或使用独立页面。',true); } };
$('#about-open').onclick = () => $('#about-dialog').showModal();
document.querySelectorAll('[data-close]').forEach(button => button.onclick = () => $('#'+button.dataset.close).close());
document.querySelectorAll('dialog').forEach(dialog => dialog.onclick = event => { if (event.target === dialog) dialog.close(); });
$('#view-source').onclick = () => {
  const entry = sourceEntry();
  $('#source-file').innerHTML = (entry?.shaders || []).map(name => `<option>${esc(name)}</option>`).join('');
  $('#source-dialog').showModal(); loadSource();
};
async function loadSource() {
  const name = $('#source-file').value;
  if (!name) { $('#source-code').textContent = '当前包不包含此例的 GLSL。'; return; }
  currentSource = new URL(`./examples/${active.id}/shader/${name}`,import.meta.url).href;
  try { const response = await fetch(currentSource); if (!response.ok) throw new Error('源码加载失败。'); sourceText = await response.text(); $('#source-code').textContent = sourceText; }
  catch (error) { $('#source-code').textContent = error.message; }
}
$('#source-file').onchange = loadSource;
function download(blob,name) { const url = URL.createObjectURL(blob),anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url),1500); }
$('#download-source').onclick = async () => { try { if (currentSource) download(await fetch(currentSource).then(response => response.blob()),`shadertoy_${active.id}_${$('#source-file').value}`); } catch (error) { status(error.message,true); } };
$('#save-frame').onclick = () => { if (!runtime) return; runtime.draw(time,0,mouse,controls); canvas.toBlob(blob => { if (blob) download(blob,`shadertoy-${pageId()}.png`); }); };

canvas.addEventListener('pointerdown',event => {
  if (event.button !== 0) return;
  canvas.focus({preventScroll:true}); canvas.setPointerCapture(event.pointerId);
  const position = pointerValues(event);
  pointer = {id:event.pointerId,x:position[0],y:position[1]};
  mouse.pixel[2] = mouse.pixel[0]; mouse.pixel[3] = mouse.pixel[1];
  mouse.dragX = position[0]; dirty = true;
});
canvas.addEventListener('pointermove',event => {
  const position = pointerValues(event);
  if (pointer?.id === event.pointerId) {
    mouse.dragX = position[0];
    pointer.x = position[0]; pointer.y = position[1];
  }
  dirty = true;
});
const release = event => { if (pointer?.id !== event.pointerId) return; pointer = null; mouse.pixel[2] = -Math.abs(mouse.pixel[2]); mouse.pixel[3] = -Math.abs(mouse.pixel[3]); };
canvas.addEventListener('pointerup',release); canvas.addEventListener('pointercancel',release);
canvas.addEventListener('contextmenu',event => event.preventDefault());
window.addEventListener('keydown',event => {
  if (editable(event.target) || event.target.closest?.('.blog-header') || $('dialog[open]') || event.isComposing) return;
  if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
  if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
  if (event.code === 'Space') { event.preventDefault(); setPlaying(!playing); }
  if (event.code === 'KeyF') { event.preventDefault(); $('#fullscreen').click(); }
  if (event.key === 'F1') { event.preventDefault(); panelVisible = !panelVisible; document.body.classList.toggle('panel-hidden',!panelVisible); resize(); }
  if (event.code === 'KeyR') reset();
});
window.addEventListener('blur',() => { pointer = null; });
window.addEventListener('hashchange',() => navigate(hashExample().id));
new ResizeObserver(resize).observe($('#stage'));
new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting ?? true; previousNow = performance.now(); }).observe(canvas);
document.addEventListener('visibilitychange',() => { previousNow = performance.now(); });
canvas.addEventListener('webglcontextlost',event => { event.preventDefault(); controller?.abort(); runtime?.dispose(); runtime = null; loadingMessage('图形上下文已暂停','等待浏览器恢复，或点击重新加载。',true); });
canvas.addEventListener('webglcontextrestored',() => navigate(active.id));
window.addEventListener('pagehide',event => { if (!event.persisted) { controller?.abort(); runtime?.dispose(); for (const candidate of pending) candidate.dispose(); } });

function animate(now) {
  requestAnimationFrame(animate);
  const delta = Math.min(.1,Math.max(0,(now-previousNow)/1000)); previousNow = now;
  if (!runtime || loading || document.hidden || !visible) return;
  if (playing) time += delta*Number($('#speed').value);
  if (!playing && !dirty) return;
  if (now-lastDraw < (dirty ? 16 : 1000/30)) return;
  try {
    runtime.draw(time,delta,mouse,controls); dirty = false; lastDraw = now;
    const error = gl.getError(); if (error !== gl.NO_ERROR) throw new Error(`WebGL 错误 ${error}`);
    setTime(time,false);
    // setTime 更新显示，但不把稳定的暂停画面重新标为需要绘制。
    dirty = false;
    frameCount++;
    if (now-fpsStart > 1000) { $('#stats').textContent = `${canvas.width}×${canvas.height} · ${Math.round(frameCount*1000/(now-fpsStart))} FPS`; fpsStart = now; frameCount = 0; }
  } catch (error) { status(error.message,true); setPlaying(false); loadingMessage('当前示例绘制失败',error.message,true); runtime.dispose(); runtime = null; }
}
window.shadertoyGallery = Object.freeze({go,reset,get runtime(){return runtime;},get gl(){return gl;},get id(){return active.id;},get page(){return pageId();},get controls(){return controls;},get time(){return time;},get playing(){return playing;},setTime:value => {setPlaying(false);setTime(value);},setPlaying,sourceManifest});
requestAnimationFrame(animate);
const initial = hashExample();
await navigate(initial.id);
